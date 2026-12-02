import { nextTick, watch, reactive } from 'vue'
import { useAppStore } from '@/stores/appStore'
import { chartTooltipExtensions, CHART_DETAIL_KINDS } from '@/components/charts/chartTooltipRegistry'
import { nativeChartKind } from '@/components/charts/chartProps'
import { createChartDetails } from '@/stores/apps/chartDetails'
import { markAppRuntimeError } from '@/utils/errorTracking'

/**
 * `window.dot` — data access for app-authored <script> blocks.
 *
 * Query results flow in from the app runtime (and re-flow on every filter
 * change or refresh), so authored JS renders live data into custom HTML
 * instead of hard-coding values:
 *
 *   const rows = await dot.data('retention')       // [{cohort: '2026-01', m1: 45.2, ...}, ...]
 *   dot.onData('retention', rows => render(rows))  // fires now if loaded + on every update
 *
 * Installed by the app surfaces (AppPage, EmbedAppPage, AppPreview) around
 * the same context object they provide to DashboardRenderer.
 */

let installation = null

// Owner = the structural node id of the app <script> currently executing
// (set by DotHtmlAsset around synchronous inline-script insertion). Lets an
// edited/removed script's registrations be disposed instead of firing
// against DOM the re-render replaced. Registrations made after an `await`
// run outside the injection window and stay owner-less (zone tracking does
// not exist) — those keep the surface-lifetime behavior.
let currentScriptOwner = null

export function beginAppScriptOwner(ownerId) {
  currentScriptOwner = ownerId
}

export function endAppScriptOwner() {
  currentScriptOwner = null
}

export function disposeAppScriptListeners(ownerId) {
  if (ownerId == null || !installation) return
  for (const [dispose, owner] of [...installation.tooltips]) if (owner === ownerId) dispose()
  for (const cbs of installation.listeners.values()) {
    for (const [cb, owner] of [...cbs]) if (owner === ownerId) cbs.delete(cb)
  }
  for (const cbs of installation.changeListeners.values()) {
    for (const [cb, owner] of [...cbs]) if (owner === ownerId) cbs.delete(cb)
  }
  // Abandon (never settle) the owner's pending dot.data() promises rather
  // than rejecting: a rejection would fire the dead script's catch paths and
  // reportError, feeding phantom failures into the repair loop.
  for (const [name, list] of [...installation.waiters]) {
    const keep = list.filter(w => w.owner !== ownerId)
    if (keep.length) installation.waiters.set(name, keep)
    else installation.waiters.delete(name)
  }
}

const reportListenerError = (operation, e) => {
  console.warn(`${operation} failed`, e)
  const error = markAppRuntimeError(e, operation)
  // reportError re-raises via window 'error' with the author's creation-site
  // attribution, so AppPreview's capture routes it to the repair loop.
  if (typeof window.reportError === 'function') window.reportError(error)
  else
    setTimeout(() => {
      throw error
    })
}

// Mirrors MAX_STATE_BYTES in app/lite_storage_app_state.py — checked client
// side so an over-quota write is reported to the author, not silently refused.
export const MAX_STATE_BYTES = 256 * 1024

// The renderer reads current markup, so cached Plotly artifacts can still be
// native charts. Keep artifact kinds only for contexts without a document; a
// KPI artifact is keyed by its strip, which names no tile.
//
// A KPI tile answers to the id its author wrote, which the parser keeps as
// `tile-id`: a tile on its strip's query takes the strip's card id. A strip,
// or a tile with no id of its own, is `kpi-unnamed`, and an id more than one
// target answers to is `shared`, so either mistake names itself.
function tooltipChartKinds(context) {
  if (!context.document?.body)
    return new Map(
      Object.entries(context.artifacts || {})
        .filter(([, artifact]) => artifact.kind !== 'kpi')
        .map(([id, artifact]) => [id, artifact.kind])
    )
  const kinds = new Map()
  const unnamed = new Set()
  const add = (id, kind) => kinds.set(id, kinds.has(id) ? 'shared' : kind)
  const visit = node => {
    if (!node) return
    const attrs = node.attrs || {}
    if (node.tag === 'chart' || node.tag === 'dot-chart-card') {
      const id = attrs.id || attrs.source
      if (id) add(id, nativeChartKind(attrs))
    } else if (node.tag === 'kpi' && attrs['tile-id']) add(attrs['tile-id'], 'kpi')
    else if ((node.tag === 'kpi' || node.tag === 'kpis') && attrs.id) unnamed.add(attrs.id)
    for (const child of node.children || []) visit(child)
  }
  visit(context.document.body)
  for (const id of unnamed) if (!kinds.has(id)) kinds.set(id, 'kpi-unnamed')
  return kinds
}

export function installAppDataSdk(getContext) {
  const listeners = new Map()
  const changeListeners = new Map() // control-state listeners: name -> Map(cb -> owner); '' key = any change
  // Each `dot.component` render, with how it finds its node and the node it last painted.
  const components = new Map()
  const waiters = new Map()
  const tooltips = new Map()
  let previewing = false
  let seen = {}
  let seenState = {}

  const appStore = useAppStore()
  const declaredNames = () => new Set((getContext()?.queries || []).map(q => q?.name).filter(Boolean))
  const undeclared = name =>
    `unknown query '${name}'. Declared queries: ${[...declaredNames()].join(', ') || '(none)'}.`
  const unknownQuery = (operation, name) => new Error(`${operation}: ${undeclared(name)}`)
  const datasetFor = name => (getContext()?.datasets || {})[name]
  // view-scope control state lives in the singleton appStore (the same ref
  // DotChartCard reads and DotFilterBar writes), so read it directly.
  const stateValues = () => ({ ...(appStore.viewValues || {}) })

  // A result shown first while its query runs again (the member page), or rows another version
  // of the app left on screen while this one runs: a listener sees them, marked, and
  // `dot.data()` waits for the real one. Rows kept on screen while a filter change or Refresh
  // runs are not marked: `dot.data()` returns them, and `onData` brings the answer.
  const shownFirst = ds => ds?.stale === 'revalidating' || ds?.stale === 'other_version'
  const dataMeta = ds => ({ columns: ds.columns || [], stale: ds.stale || null, computedAt: ds.computed_at || null })

  const api = {
    data(name) {
      const ds = datasetFor(name)
      if (ds?.status === 'failed' && ds.error) {
        return Promise.reject(new Error(`dot.data('${name}'): ${ds.error}`))
      }
      if (Array.isArray(ds?.rows) && !shownFirst(ds)) return Promise.resolve(ds.rows)
      if (!declaredNames().has(name)) {
        return Promise.reject(unknownQuery('dot.data', name))
      }
      return new Promise((resolve, reject) => {
        if (!waiters.has(name)) waiters.set(name, [])
        waiters.get(name).push({ resolve, reject, owner: currentScriptOwner })
      })
    },
    onData(name, cb) {
      if (!listeners.has(name)) listeners.set(name, new Map())
      listeners.get(name).set(cb, currentScriptOwner)
      const ds = datasetFor(name)
      if (Array.isArray(ds?.rows)) {
        try {
          cb(ds.rows, dataMeta(ds))
        } catch (e) {
          reportListenerError(`dot.onData('${name}')`, e)
        }
      }
      return () => listeners.get(name)?.delete(cb)
    },
    columns(name) {
      return datasetFor(name)?.columns || []
    },
    params() {
      return { ...(getContext()?.paramValues || {}) }
    },
    queries() {
      return [...declaredNames()]
    },
    // Execute a declared query through the hosting surface. Never accept SQL
    // or a connection from authored JavaScript. Data filters travel with it.
    query(name, overrides = {}, { signal } = {}) {
      if (previewing) throw new Error('dot.query is unavailable during tooltip preview')
      return (async () => {
        if (!declaredNames().has(name)) throw unknownQuery('dot.query', name)
        if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides))
          throw new TypeError('dot.query overrides must be declared data parameters')
        const context = getContext()
        if (typeof context?.requestDataset !== 'function') throw new Error('dot.query is unavailable on this surface')
        signal?.throwIfAborted()
        const identity = context.appIdentity
        const result = await context.requestDataset(name, overrides, { signal })
        signal?.throwIfAborted()
        if (getContext()?.appIdentity !== identity) throw new DOMException('App changed', 'AbortError')
        if (result?.status !== 'completed' || !Array.isArray(result.rows))
          throw new Error(result?.error || 'Unable to load chart details')
        return result
      })()
    },
    // ── saved state — the sandbox's localStorage (ENG-1143) ───────────
    // Apps render in an opaque origin where every browser store throws, so
    // anything meant to outlive the page goes server-side, per viewer. Reads
    // and writes are synchronous against state hydrated with the app; writes
    // are sent in the background, so this drops into `localStorage` call sites.
    // Member-gated apps only — an anonymous viewer has no identity to key on.
    //
    // `set()` returning true means QUEUED, not saved. `dot.store.persists`
    // says whether writing is possible at all, `dot.store.error` reports the
    // last failure, and `dot.store.flush()` resolves once the write is out.
    store: {
      get persists() {
        return !!getContext()?.savedStateWritable
      },
      get error() {
        return getContext()?.savedStateError ?? null
      },
      get(key) {
        const saved = getContext()?.savedState
        return saved && key in saved ? saved[key] : null
      },
      set(key, value) {
        // Reject what cannot survive the round trip instead of letting
        // JSON.stringify quietly discard it. The return value only reports the
        // top level: a nested undefined/function/symbol is dropped from an
        // object and turned into null inside an array, losing the author's work
        // with no error. The replacer is called for every member, including the
        // top one, so it is the only place that sees all of them.
        // NaN and +/-Infinity are typeof 'number' but have no JSON form, so
        // they serialize to null: set() would report success, keep the number in
        // memory, and the server echo would later replace it with null.
        JSON.stringify(value, (_k, v) => {
          const t = typeof v
          const bad = t === 'undefined' || t === 'function' || t === 'symbol' || (t === 'number' && !Number.isFinite(v))
          if (bad) {
            throw new TypeError(`dot.store.set('${key}'): value must be JSON-serializable`)
          }
          return v
        })
        const saved = getContext()?.savedState
        if (!saved) return false
        saved[key] = value
        getContext()?.persistSavedState?.(key, false)
        return true
      },
      remove(key) {
        const saved = getContext()?.savedState
        if (!saved) return false
        delete saved[key]
        getContext()?.persistSavedState?.(key, true)
        return true
      },
      keys() {
        return Object.keys(getContext()?.savedState || {})
      },
      flush() {
        return Promise.resolve(getContext()?.flushSavedState?.())
      },
    },
    // ── control state (scope="view") — session_state analog ───────────
    state() {
      return stateValues()
    },
    get(name) {
      return stateValues()[name]
    },
    set(name, value) {
      appStore.setViewValue(name, value)
    },
    onChange(names, cb) {
      if (typeof names === 'function') {
        cb = names
        names = ''
      }
      const keys = names === '' || names == null ? [''] : Array.isArray(names) ? names : [names]
      for (const k of keys) {
        if (!changeListeners.has(k)) changeListeners.set(k, new Map())
        changeListeners.get(k).set(cb, currentScriptOwner)
      }
      try {
        cb(stateValues())
      } catch (e) {
        reportListenerError('dot.onChange', e)
      }
      return () => {
        for (const k of keys) changeListeners.get(k)?.delete(cb)
      }
    },
    onView(names, cb) {
      return api.onChange(names, cb)
    },
    // Extend the detail view of a supported native chart.
    // The platform composes its chart, table and actions; the author supplies
    // query-backed content, without reaching into the renderer's DOM.
    tooltip(chartId, opts) {
      const operation = `dot.tooltip('${chartId}')`
      if (typeof chartId !== 'string' || !chartId.trim() || typeof opts?.render !== 'function')
        throw new TypeError('dot.tooltip requires a chart ID and a render function')
      if (opts.preview !== undefined && typeof opts.preview !== 'function')
        throw new TypeError('dot.tooltip preview must be a synchronous function')
      if (opts.drillLabel !== undefined && (typeof opts.drillLabel !== 'string' || !opts.drillLabel.trim()))
        throw new TypeError('dot.tooltip drillLabel must be a non-empty action label')
      const input = opts.sources ?? []
      const names = typeof input === 'string' ? [input] : input
      if (!Array.isArray(names) || names.some(name => typeof name !== 'string' || !name.trim()))
        throw new TypeError(`${operation}: sources must be a query name or an array of query names, e.g. ['mix'].`)
      const sources = [...new Set(names.map(name => name.trim()))]
      // A malformed call throws. A registration the app cannot take is reported through
      // the channel a thrown error reaches, and the script goes on: the registration a
      // card deleted by hand leaves behind must not cost the drills registered after it.
      const refusal = tooltipRefusal(chartId, opts, sources)
      if (refusal) {
        reportListenerError(operation, refusal)
        return () => {}
      }
      const extension = reactive({
        drillLabel: opts.drillLabel?.trim() || '',
        revision: 0,
        selectionRevision: 0,
        ...createChartDetails({
          render: opts.render,
          preview: opts.preview
            ? context => {
                previewing = true
                try {
                  return opts.preview(context)
                } finally {
                  previewing = false
                }
              }
            : undefined,
          readContext() {
            if (getContext()?.dataError) return { status: 'error' }
            if (getContext()?.dataPending) return { status: 'loading' }
            const data = {},
              datasets = {}
            for (const name of sources) {
              const ds = datasetFor(name)
              if (ds?.status === 'failed') return { status: 'error' }
              if (!Array.isArray(ds?.rows) || (ds.status && ds.status !== 'completed')) return { status: 'loading' }
              data[name] = ds.rows
              datasets[name] = ds
            }
            return {
              status: 'ready',
              data,
              datasets,
              state: stateValues(),
              view: stateValues(),
              params: api.params(),
              dot: api,
            }
          },
          reportError: error => reportListenerError(operation, error),
        }),
      })
      const run = () => extension.revision++
      const stopData = watch(() => sources.map(datasetFor), run)
      const stopState = api.onChange(opts.deps?.length ? opts.deps : '', run)
      const stopTheme = watch(() => [getContext()?.theme, getContext()?.chartColorPalette], run, { deep: true })
      const invalidateSelection = () => {
        extension.selectionRevision++
        run()
      }
      const stopParams = watch(() => getContext()?.paramValues, invalidateSelection, { deep: true })
      const stopRuntime = watch(
        () => [getContext()?.dataPending, getContext()?.dataError],
        ([pending, error]) => {
          if (pending || error) invalidateSelection()
          else run()
        }
      )
      const dispose = () => {
        stopData()
        stopState()
        stopTheme()
        stopParams()
        stopRuntime()
        if (chartTooltipExtensions.get(chartId) === extension) chartTooltipExtensions.delete(chartId)
        tooltips.delete(dispose)
      }
      tooltips.set(dispose, currentScriptOwner)
      chartTooltipExtensions.set(chartId, extension)
      return dispose
    },
    // Register a custom component that re-renders when its control deps change
    // (or any control, if deps omitted). Fires once immediately. Disposed with
    // the owning <script> via the same owner machinery as onData/onChange.
    component(elOrId, opts) {
      const render = opts?.render
      const deps = opts?.deps
      const find = () => (typeof elOrId === 'string' ? document.getElementById(elOrId) : elOrId)
      const run = () => {
        const el = find()
        components.set(run, { find, painted: el?.isConnected ? el : null })
        if (el && typeof render === 'function') {
          try {
            render({ el, state: stateValues(), dot: api })
          } catch (e) {
            reportListenerError('dot.component', e)
          }
        }
      }
      const stopRun = api.onChange(deps && deps.length ? deps : '', run)
      return () => {
        components.delete(run)
        stopRun()
      }
    },
  }

  // Why `dot.tooltip` may not register `chartId`, or null: what the target is, an id
  // already registered, and its sources. The markup is judged as soon as it is in,
  // while the data still loads: the member page runs an app's scripts then, and a
  // tile sharing an id would open another tile's records. A context without markup
  // is judged by its artifacts, once they are in. The report names the call, so a
  // refusal's words start at what is wrong.
  function tooltipRefusal(chartId, opts, sources) {
    const context = getContext()
    if (context?.document?.body || (context?.artifacts && !context.dataPending)) {
      const kinds = tooltipChartKinds(context)
      const available = [...kinds]
        .filter(([, kind]) => CHART_DETAIL_KINDS.has(kind))
        .map(([id]) => id)
        .slice(0, 20)
        .join(', ')
      const supported = available ? `Supported chart and KPI IDs: ${available}.` : ''
      if (!kinds.has(chartId))
        return new Error(
          `Unknown chart ID '${chartId}'. ${supported || 'No chart or KPI tile here takes a dot.tooltip registration.'}`
        )
      const kind = kinds.get(chartId)
      const refuse = message => new TypeError([message, supported].filter(Boolean).join(' '))
      if (kind === 'shared') return refuse(`'${chartId}' names more than one chart or KPI tile. Give each its own id.`)
      if (kind === 'kpi-unnamed')
        return refuse(
          `'${chartId}' is a KPI strip or a tile without an id of its own. ` +
            'Give the tile an id, <kpi id="open-deals" ...>, and register that id.'
        )
      if (!CHART_DETAIL_KINDS.has(kind))
        return refuse(
          `'${chartId}' is ${kind || 'a non-native chart'}, which does not support tooltip extensions or records drills. ` +
            'Use a native bar, line, area, combo, heatmap or treemap chart, or a <kpi> tile, for this drill.' +
            (kind === 'scatter' ? ' Scatter and density currently support exact hover and Keep/Exclude.' : '')
        )
      if (kind === 'kpi' && opts.preview)
        return new TypeError(
          `'${chartId}' is a KPI tile: a click opens its records and it has no hover preview. ` +
            'Remove preview and return the records from render.'
        )
    }
    if (chartTooltipExtensions.has(chartId)) return new Error(`'${chartId}' is already registered.`)
    for (const name of sources) {
      if (!declaredNames().has(name)) return new Error(undeclared(name))
      if (context?.queries.find(query => query.name === name)?.on_demand)
        return new Error(
          `source '${name}' is on-demand and cannot supply a loaded preview. Remove it from sources and call dot.query('${name}', overrides, {signal}) inside render instead.`
        )
    }
    return null
  }

  const sweep = datasets => {
    const next = datasets || {}
    for (const [name, ds] of Object.entries(next)) {
      if (ds === seen[name]) continue
      if (ds?.status === 'failed' && ds.error) {
        const err = new Error(`dot.data('${name}'): ${ds.error}`)
        for (const w of waiters.get(name) || []) w.reject(err)
        waiters.delete(name)
        continue
      }
      if (!Array.isArray(ds?.rows)) continue
      if (!shownFirst(ds)) {
        for (const w of waiters.get(name) || []) w.resolve(ds.rows)
        waiters.delete(name)
      }
      for (const cb of listeners.get(name)?.keys() || []) {
        try {
          cb(ds.rows, dataMeta(ds))
        } catch (e) {
          reportListenerError(`dot.onData('${name}')`, e)
        }
      }
    }
    seen = next
  }

  const stop = watch(() => getContext()?.datasets, sweep, { immediate: true })

  // Fire control-state listeners when viewValues changes (immutably replaced
  // by setViewValue, so a shallow watch suffices).
  const sweepState = vals => {
    const next = vals || {}
    const changed = []
    for (const k of new Set([...Object.keys(seenState), ...Object.keys(next)])) {
      if (seenState[k] !== next[k]) changed.push(k)
    }
    seenState = { ...next }
    if (!changed.length) return
    const snap = { ...next }
    const fired = new Set()
    const fire = cb => {
      if (fired.has(cb)) return
      fired.add(cb)
      try {
        cb(snap)
      } catch (e) {
        reportListenerError('dot.onChange', e)
      }
    }
    for (const cb of changeListeners.get('')?.keys() || []) fire(cb)
    for (const k of changed) for (const cb of changeListeners.get(k)?.keys() || []) fire(cb)
  }
  const stopState = watch(() => appStore.viewValues, sweepState, { immediate: true })

  // Registrations and in-flight data listeners belong to one app, even when
  // the hosting route reuses its component instance for the next app.
  const stopIdentity = watch(
    () => getContext()?.appIdentity,
    () => {
      for (const dispose of [...tooltips.keys()]) dispose()
      listeners.clear()
      changeListeners.clear()
      components.clear()
      waiters.clear()
      seen = {}
      seenState = {}
    },
    { flush: 'sync' }
  )

  // Re-deliver every loaded dataset to its `onData` listeners, and re-run each
  // `dot.component` whose node is in the page now but was not the one it painted.
  //
  // A listener fires when it registers and on every update after that. Those
  // two moments cover everything until the DOM a script paints into mounts
  // later than both: a `lazy` tab opened for the first time, an `<if>` whose
  // condition comes true. An app script that paints into such a node (look it
  // up, bail if it is absent) then renders into nothing and is never asked
  // again, so the node keeps its own placeholder for good. One customer
  // dashboard sat on "Loading hierarchy..." that way.
  //
  // So the moment that DOM appears is one scripts have to hear about. It is a
  // re-delivery of rows they already asked for, not a new event to learn. A
  // component knows its node, so only one whose node is new renders again; a
  // plain `onChange` is not replayed, since nothing changed and it may refetch
  // or redraw.
  const replayListeners = () => {
    for (const [name, cbs] of listeners) {
      const ds = datasetFor(name)
      if (!Array.isArray(ds?.rows)) continue
      for (const cb of [...cbs.keys()]) {
        try {
          cb(ds.rows, { columns: ds.columns || [] })
        } catch (e) {
          reportListenerError(`dot.onData('${name}')`, e)
        }
      }
    }
    // Only a component still registered: a disposed script must not paint.
    const registered = new Set([...changeListeners.values()].flatMap(cbs => [...cbs.keys()]))
    for (const [run, { find, painted }] of [...components]) {
      if (!registered.has(run)) components.delete(run)
      else if (find()?.isConnected && find() !== painted) run()
    }
  }

  installation = { api, stop, stopState, stopIdentity, listeners, changeListeners, waiters, replayListeners, tooltips }
  window.dot = api
  return installation
}

/** Re-deliver loaded datasets to app script listeners, and re-run components
 * whose node was missing: see `replayListeners`.
 *
 * A no-op when no app SDK is installed, so a surface that never served an app
 * script can call it without checking. */
export function replayListeners() {
  installation?.replayListeners?.()
}

let replayQueued = false

/** `replayListeners` once the DOM that just mounted is in the page, one replay
 * for everything that mounts in the same tick. Call it from a child's
 * `@vue:mounted`: Vue fires that again when an async component's chunk
 * resolves, so a node that appears late is still painted, which a tick after
 * whatever revealed it would miss. */
export function replayListenersSoon() {
  if (replayQueued) return
  replayQueued = true
  nextTick(() => {
    replayQueued = false
    replayListeners()
  })
}

export function uninstallAppDataSdk(handle) {
  if (!handle || handle !== installation) return
  for (const dispose of [...handle.tooltips.keys()]) dispose()
  handle.stop()
  handle.stopState?.()
  handle.stopIdentity?.()
  handle.listeners.clear()
  handle.changeListeners?.clear()
  handle.waiters.clear()
  if (window.dot === handle.api) delete window.dot
  installation = null
}
