import { ref, computed, onBeforeUnmount } from 'vue'
import { computeParamDefaults } from '@/composables/useAppStream'
import { readParamValuesFromQuery, writeParamValuesToQuery } from '@/utils/appParamUrl'
import { useAppStore } from '@/stores/appStore'
import { useDatasetFreshness } from '@/stores/appFreshness/datasetFreshness'
import { getApiBaseUrl } from '@/axiosInstance'
import { getStaticBundle, isStaticBundleMode, resolveStaticAppEntry } from '@/utils/staticBundle'

function trimBase(url) {
  return String(url ?? getApiBaseUrl() ?? '').replace(/\/+$/, '')
}

function encodeAppPath(id) {
  return String(id || '')
    .split('/')
    .map(encodeURIComponent)
    .join('/')
}

function readWindowQueryObject() {
  if (typeof window === 'undefined') return {}
  const sp = new URLSearchParams(window.location.search)
  const out = {}
  for (const key of sp.keys()) {
    const all = sp.getAll(key)
    out[key] = all.length > 1 ? all : all[0]
  }
  return out
}

const HISTORY_COALESCE_MS = 450

function buildWindowTargetUrl(queryObj) {
  if (typeof window === 'undefined') return ''
  const url = new URL(window.location.href)
  const next = new URLSearchParams()
  // Preserve shell-level query params like ?app=...
  const appParam = url.searchParams.get('app')
  if (appParam) next.set('app', appParam)
  for (const [k, v] of Object.entries(queryObj || {})) {
    if (v === undefined) continue
    if (Array.isArray(v)) {
      for (const item of v) next.append(k, String(item))
    } else {
      next.set(k, String(v))
    }
  }
  const qs = next.toString()
  return `${url.pathname}${qs ? `?${qs}` : ''}${url.hash}`
}

function currentWindowRelativeUrl() {
  if (typeof window === 'undefined') return ''
  return `${window.location.pathname}${window.location.search}${window.location.hash}`
}

function writeWindowQueryObject(queryObj, { push = false } = {}) {
  if (typeof window === 'undefined' || !window.history) return false
  try {
    const nextUrl = buildWindowTargetUrl(queryObj)
    const currentUrl = currentWindowRelativeUrl()
    if (nextUrl === currentUrl) return false
    if (push && typeof window.history.pushState === 'function') {
      window.history.pushState(null, '', nextUrl)
      return true
    }
    if (typeof window.history.replaceState === 'function') {
      window.history.replaceState(window.history.state, '', nextUrl)
      return true
    }
  } catch {
    /* history API may be restricted on file:// or sandboxed origins */
  }
  return false
}

function diffParamKeys(prev, next) {
  const keys = new Set([...Object.keys(prev || {}), ...Object.keys(next || {})])
  const changed = []
  for (const k of keys) {
    if (JSON.stringify(prev?.[k]) !== JSON.stringify(next?.[k])) {
      changed.push(k)
    }
  }
  return changed.sort().join(',')
}

/**
 * Parse an SSE stream from a Fetch Response body.
 * Supports both named `event: <name>` + `data: <json>` frames and bare
 * `data: {"type": "<name>", ...}` frames.
 */
async function readSseStream(response, onEvent, signal) {
  const reader = response.body?.getReader()
  if (!reader) return
  const decoder = new TextDecoder()
  let buffer = ''

  const dispatchBlock = block => {
    if (!block.trim()) return
    let eventName = 'message'
    const dataLines = []
    for (const rawLine of block.split(/\r?\n/)) {
      if (rawLine.startsWith(':')) continue
      const idx = rawLine.indexOf(':')
      const field = idx === -1 ? rawLine : rawLine.slice(0, idx)
      let val = idx === -1 ? '' : rawLine.slice(idx + 1)
      if (val.startsWith(' ')) val = val.slice(1)
      if (field === 'event') eventName = val.trim() || 'message'
      else if (field === 'data') dataLines.push(val)
    }
    if (!dataLines.length) return
    const rawData = dataLines.join('\n')
    let parsed = rawData
    try {
      parsed = JSON.parse(rawData)
    } catch {
      /* keep raw string */
    }
    const effectiveEvent =
      eventName !== 'message' ? eventName : (parsed && typeof parsed === 'object' && parsed.type) || 'message'
    onEvent(effectiveEvent, parsed)
  }

  try {
    while (true) {
      if (signal?.aborted) break
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const parts = buffer.split(/\r?\n\r?\n/)
      buffer = parts.pop() || ''
      for (const part of parts) dispatchBlock(part)
    }
    if (buffer.trim()) dispatchBlock(buffer)
  } finally {
    try {
      reader.releaseLock()
    } catch {
      /* ignore */
    }
  }
}

/**
 * Standalone Dot Apps runtime composable:
 *   1. Fetches `GET /api/apps/{id}/shell`
 *   2. Reconciles URL/default filter values & view control defaults
 *   3. Streams `POST /api/apps/{id}/runtime/stream` SSE (`dataset`, `artifact`, `done`, `error`)
 *   4. Exposes `refresh()`, `updateParamValues()`, `requestDataset()`, and parse error diagnostics
 */
export function useStandaloneRuntime({ baseUrl = () => '', syncUrl = true } = {}) {
  const appStore = useAppStore()
  const freshness = useDatasetFreshness()

  const activeAppId = ref(null)
  const shell = ref(null)
  const documentAst = ref(null)
  const datasets = ref({})
  const artifacts = ref({})
  const paramValues = ref({})
  const parseErrors = ref([])
  const sourceLines = ref([])
  const filePath = ref('')
  const loadingShell = ref(false)
  const streaming = ref(false)
  const runtimeError = ref(null)
  const shellError = ref(null)
  const dataAsOf = ref(null)
  const queryTelemetry = ref({})
  const runWallTimeMs = ref(0)

  let shellAbort = null
  let streamAbort = null
  let lastHistoryPush = { at: 0, key: null }

  const getBase = () => trimBase(typeof baseUrl === 'function' ? baseUrl() : baseUrl)

  const appParams = computed(() => documentAst.value?.config?.params || {})
  const queries = computed(() => documentAst.value?.queries || [])
  const theme = computed(() => documentAst.value?.config?.theme || {})
  const appTitle = computed(() => documentAst.value?.title || shell.value?.title || activeAppId.value || '')
  const hasLock = computed(() => Boolean(shell.value?.has_lock))

  function cancelInFlight() {
    if (shellAbort) {
      shellAbort.abort()
      shellAbort = null
    }
    if (streamAbort) {
      streamAbort.abort()
      streamAbort = null
    }
  }

  function dataOnlyParams(values) {
    const defs = appParams.value
    const out = {}
    for (const [k, v] of Object.entries(values || {})) {
      if (defs[k]?.scope === 'view') continue
      out[k] = v
    }
    return out
  }

  function initViewControls(doc) {
    const defs = doc?.config?.params || {}
    const viewDefaults = {}
    for (const [name, def] of Object.entries(defs)) {
      if (def?.scope === 'view') {
        viewDefaults[name] = def.default ?? null
      }
    }
    appStore.resetViewValues(viewDefaults)
  }

  function expectedQueryNames() {
    return (documentAst.value?.queries || [])
      .filter(q => q?.name && !q.on_demand && q.trigger !== 'action')
      .map(q => q.name)
  }

  function queryDefByName(name) {
    return (documentAst.value?.queries || []).find(q => q?.name === name) || null
  }

  function nowMs() {
    return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now()
  }

  function recordDatasetTelemetry(name, ds, payload, runStartPerf) {
    if (!name || !ds || typeof ds !== 'object') return
    const qDef = queryDefByName(name)
    const prev = queryTelemetry.value[name] || {}
    const elapsed = Math.max(0, Math.round(nowMs() - runStartPerf))
    const execMs =
      typeof ds.execution_time_ms === 'number'
        ? ds.execution_time_ms
        : typeof payload?.execution_time_ms === 'number'
          ? payload.execution_time_ms
          : Math.max(0, elapsed - (typeof prev.started_offset_ms === 'number' ? prev.started_offset_ms : 0))
    const startedOffset =
      typeof prev.started_offset_ms === 'number'
        ? prev.started_offset_ms
        : typeof payload?.started_offset_ms === 'number'
          ? payload.started_offset_ms
          : typeof payload?.offset_ms === 'number'
            ? payload.offset_ms
            : Math.max(0, elapsed - execMs)
    const lang = ds.query_language || payload?.query_language || qDef?.type || prev.query_language || prev.language || 'sql'
    const rowCount =
      typeof ds.row_count === 'number'
        ? ds.row_count
        : Array.isArray(ds.rows)
          ? ds.rows.length
          : 0
    queryTelemetry.value = {
      ...queryTelemetry.value,
      [name]: {
        ...prev,
        name,
        language: lang,
        query_language: lang,
        inputs: Array.isArray(qDef?.inputs) ? qDef.inputs : Array.isArray(prev.inputs) ? prev.inputs : [],
        status: ds.status || (ds.error ? 'failed' : 'completed'),
        offset_ms: startedOffset,
        started_offset_ms: startedOffset,
        startedAt: prev.startedAt || Date.now() - execMs,
        execution_time_ms: execMs,
        served_from: ds.served_from ?? payload?.served_from ?? null,
        stdout: ds.stdout ?? payload?.stdout ?? '',
        row_count: rowCount,
        error: ds.error || null,
        compiled_query: ds.compiled_query ?? payload?.compiled_query ?? qDef?.body ?? null,
        warehouse_sql: ds.warehouse_sql ?? payload?.warehouse_sql ?? null,
      },
    }
  }

  async function streamRuntime(id, { forceRefresh = false, paramsOverride = null, gesture = null } = {}) {
    if (!id) return
    if (isStaticBundleMode()) return
    if (streamAbort) streamAbort.abort()
    const controller = new AbortController()
    streamAbort = controller
    streaming.value = true
    runtimeError.value = null

    const expectedNames = expectedQueryNames()
    const effectiveGesture = gesture || (forceRefresh ? 'refresh' : 'open')
    freshness.begin(effectiveGesture, datasets.value, expectedNames)

    const runStartPerf = nowMs()
    const initialTelemetry = {}
    for (const q of documentAst.value?.queries || []) {
      if (!q?.name) continue
      if (q.on_demand || q.trigger === 'action') continue
      initialTelemetry[q.name] = {
        name: q.name,
        language: q.type || 'sql',
        query_language: q.type || 'sql',
        inputs: Array.isArray(q.inputs) ? q.inputs : [],
        status: 'pending',
        offset_ms: 0,
        started_offset_ms: 0,
        startedAt: null,
        execution_time_ms: 0,
        served_from: null,
        stdout: '',
        row_count: 0,
        error: null,
        compiled_query: q.body || null,
        warehouse_sql: null,
      }
    }
    queryTelemetry.value = initialTelemetry

    const base = getBase()
    const payloadParams = dataOnlyParams(paramsOverride ?? paramValues.value)

    try {
      const res = await fetch(`${base}/api/apps/${encodeAppPath(id)}/runtime/stream`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        body: JSON.stringify({
          params: payloadParams,
          refresh: forceRefresh,
          force_refresh: forceRefresh,
        }),
        signal: controller.signal,
        credentials: 'same-origin',
      })

      if (!res.ok) {
        const errBody = await res.json().catch(() => null)
        throw new Error(errBody?.detail || errBody?.error || `Runtime stream failed (HTTP ${res.status})`)
      }

      const contentType = res.headers.get('content-type') || ''
      if (contentType.includes('application/json')) {
        // Fallback if a runtime returns JSON directly instead of SSE
        const json = await res.json()
        if (json?.datasets) {
          datasets.value = { ...datasets.value, ...json.datasets }
          for (const [name, ds] of Object.entries(json.datasets)) {
            freshness.dataset(name, ds)
            recordDatasetTelemetry(name, ds, null, runStartPerf)
          }
        }
        if (json?.artifacts) artifacts.value = { ...artifacts.value, ...json.artifacts }
        dataAsOf.value = json?.data_computed_at || json?.computed_at || new Date().toISOString()
        runWallTimeMs.value = Math.max(0, Math.round(nowMs() - runStartPerf))
        return
      }

      let latestTimestamp = null
      let reportedWallMs = null

      await readSseStream(
        res,
        (eventName, payload) => {
          if (controller.signal.aborted) return
          if (eventName === 'query_start' && payload && typeof payload === 'object') {
            const name = payload.query_name || payload.name
            if (name) {
              const qDef = queryDefByName(name)
              const prev = queryTelemetry.value[name] || {}
              const offsetMs =
                typeof payload.offset_ms === 'number'
                  ? payload.offset_ms
                  : typeof payload.started_offset_ms === 'number'
                    ? payload.started_offset_ms
                    : Math.max(0, Math.round(nowMs() - runStartPerf))
              const lang = payload.query_language || payload.language || qDef?.type || prev.language || 'sql'
              queryTelemetry.value = {
                ...queryTelemetry.value,
                [name]: {
                  ...prev,
                  name,
                  language: lang,
                  query_language: lang,
                  inputs: Array.isArray(qDef?.inputs) ? qDef.inputs : prev.inputs || [],
                  status: 'running',
                  offset_ms: offsetMs,
                  started_offset_ms: offsetMs,
                  startedAt: Date.now(),
                },
              }
            }
          } else if (eventName === 'dataset' && payload && typeof payload === 'object') {
            const ds = payload.dataset && typeof payload.dataset === 'object' ? payload.dataset : payload
            const name = payload.name || payload.query_name || ds.query_name
            if (name) {
              datasets.value = { ...datasets.value, [name]: ds }
              freshness.dataset(name, ds)
              recordDatasetTelemetry(name, ds, payload, runStartPerf)
              if (ds.computed_at) latestTimestamp = ds.computed_at
            }
          } else if (eventName === 'datasets' && payload && typeof payload === 'object') {
            const map = payload.datasets || payload
            datasets.value = { ...datasets.value, ...map }
            for (const [name, ds] of Object.entries(map)) {
              freshness.dataset(name, ds)
              recordDatasetTelemetry(name, ds, null, runStartPerf)
            }
          } else if (eventName === 'artifact' && payload && typeof payload === 'object') {
            const art = payload.artifact && typeof payload.artifact === 'object' ? payload.artifact : payload
            const cardId = payload.card_id || art.card_id
            if (cardId) {
              artifacts.value = { ...artifacts.value, [cardId]: art }
            }
          } else if (eventName === 'artifacts' && payload && typeof payload === 'object') {
            const map = payload.artifacts || payload
            artifacts.value = { ...artifacts.value, ...map }
          } else if (eventName === 'error') {
            const msg =
              typeof payload === 'string'
                ? payload
                : payload?.message || payload?.error || payload?.detail || 'Query execution error'
            runtimeError.value = msg
          } else if (eventName === 'done') {
            if (payload && typeof payload === 'object') {
              const ts = payload.computed_at || payload.data_computed_at
              if (ts) latestTimestamp = ts
              if (typeof payload.wall_time_ms === 'number') reportedWallMs = payload.wall_time_ms
              else if (typeof payload.duration_ms === 'number') reportedWallMs = payload.duration_ms
            }
          }
        },
        controller.signal
      )

      if (!controller.signal.aborted) {
        dataAsOf.value = latestTimestamp || new Date().toISOString()
        runWallTimeMs.value =
          reportedWallMs != null ? Math.max(0, Math.round(reportedWallMs)) : Math.max(0, Math.round(nowMs() - runStartPerf))
      }
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) return
      runtimeError.value = err?.message || 'Failed to stream app runtime'
    } finally {
      if (streamAbort === controller) {
        freshness.settle(expectedNames)
        streamAbort = null
        streaming.value = false
      }
    }
  }

  async function loadApp(id, { preserveParams = false, forceRefresh = false } = {}) {
    if (!id) return
    cancelInFlight()
    lastHistoryPush = { at: 0, key: null }
    const identityChanged = activeAppId.value !== id
    if (identityChanged) {
      shell.value = null
      documentAst.value = null
      datasets.value = {}
      artifacts.value = {}
      paramValues.value = {}
      parseErrors.value = []
      sourceLines.value = []
      filePath.value = ''
      dataAsOf.value = null
      appStore.resetViewValues({})
    }
    if (!preserveParams || identityChanged) {
      freshness.reset()
      queryTelemetry.value = {}
      runWallTimeMs.value = 0
    }
    activeAppId.value = id
    loadingShell.value = true
    runtimeError.value = null
    shellError.value = null

    const staticBundle = getStaticBundle()
    if (staticBundle) {
      const entry = resolveStaticAppEntry(staticBundle, id)
      if (!entry) {
        const msg = `App "${id}" is not available in this static bundle`
        shellError.value = msg
        runtimeError.value = msg
        loadingShell.value = false
        streaming.value = false
        return
      }
      const data = entry.shell || {}
      const doc = entry.document || null
      shell.value = data
      documentAst.value = doc
      filePath.value = entry.relPath || `${id}.app`

      const rawErrors = data?.parse_errors || data?.errors || []
      parseErrors.value = Array.isArray(rawErrors) ? rawErrors : []

      const rawLines = data?.source_lines
      if (Array.isArray(rawLines) && rawLines.length) {
        sourceLines.value = rawLines
      } else if (typeof rawLines === 'string' && rawLines) {
        sourceLines.value = rawLines.split(/\r?\n/)
      } else if (typeof entry.source === 'string' && entry.source) {
        sourceLines.value = entry.source.split(/\r?\n/)
      } else if (typeof data?.source === 'string' && data.source) {
        sourceLines.value = data.source.split(/\r?\n/)
      } else {
        sourceLines.value = []
      }

      const hydratedDatasets = entry?.datasets && typeof entry.datasets === 'object' ? { ...entry.datasets } : {}
      const hydratedArtifacts = entry?.artifacts && typeof entry.artifacts === 'object' ? { ...entry.artifacts } : {}
      datasets.value = hydratedDatasets
      artifacts.value = hydratedArtifacts

      if (doc) {
        const held = preserveParams ? paramValues.value : entry?.paramValues || {}
        paramValues.value = computeParamDefaults({ document: doc }, held)
        initViewControls(doc)
      } else {
        paramValues.value = entry?.paramValues ? { ...entry.paramValues } : {}
      }

      const expectedNames = expectedQueryNames()
      freshness.begin('open', hydratedDatasets, expectedNames)
      const runStartPerf = nowMs()
      if (entry?.queryTelemetry && typeof entry.queryTelemetry === 'object') {
        queryTelemetry.value = { ...entry.queryTelemetry }
        for (const [name, ds] of Object.entries(hydratedDatasets)) {
          freshness.dataset(name, ds)
        }
      } else {
        for (const [name, ds] of Object.entries(hydratedDatasets)) {
          freshness.dataset(name, ds)
          recordDatasetTelemetry(name, ds, null, runStartPerf)
        }
      }
      freshness.settle(expectedNames)

      let totalWallMs = 0
      for (const tel of Object.values(queryTelemetry.value)) {
        const end = (Number(tel?.started_offset_ms) || 0) + (Number(tel?.execution_time_ms) || 0)
        if (end > totalWallMs) totalWallMs = end
      }
      runWallTimeMs.value = totalWallMs
      dataAsOf.value = entry?.exportedAt || null
      loadingShell.value = false
      streaming.value = false
      return
    }

    const controller = new AbortController()
    shellAbort = controller
    const base = getBase()

    try {
      const res = await fetch(`${base}/api/apps/${encodeAppPath(id)}/shell`, {
        signal: controller.signal,
        credentials: 'same-origin',
      })
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        throw new Error(data?.detail || data?.error || `Failed to load app shell (HTTP ${res.status})`)
      }
      if (controller.signal.aborted) return

      shell.value = data
      shellError.value = null
      const doc = data?.document || null
      documentAst.value = doc
      filePath.value = data?.rel_path || data?.path || data?.file_path || `${id}.app`

      const rawErrors = data?.parse_errors || data?.errors || []
      parseErrors.value = Array.isArray(rawErrors) ? rawErrors : []

      const rawLines = data?.source_lines
      if (Array.isArray(rawLines)) {
        sourceLines.value = rawLines
      } else if (typeof rawLines === 'string') {
        sourceLines.value = rawLines.split(/\r?\n/)
      } else if (typeof data?.source === 'string') {
        sourceLines.value = data.source.split(/\r?\n/)
      } else {
        sourceLines.value = []
      }

      // Seed initial datasets/artifacts from shell if provided (reset on app switch)
      datasets.value = data?.datasets && typeof data.datasets === 'object' ? { ...data.datasets } : {}
      artifacts.value = data?.artifacts && typeof data.artifacts === 'object' ? { ...data.artifacts } : {}

      if (doc) {
        const defs = doc.config?.params || {}
        const held = preserveParams
          ? paramValues.value
          : syncUrl
            ? readParamValuesFromQuery(readWindowQueryObject(), defs)
            : {}
        paramValues.value = computeParamDefaults({ document: doc }, held)
        initViewControls(doc)
      } else {
        paramValues.value = {}
      }

      loadingShell.value = false

      if (doc && parseErrors.value.length === 0) {
        await streamRuntime(id, { forceRefresh, gesture: preserveParams ? 'refresh' : 'open' })
      }
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) return
      const msg = err?.message || 'Failed to load app'
      shellError.value = msg
      runtimeError.value = msg
      loadingShell.value = false
    } finally {
      if (shellAbort === controller) shellAbort = null
    }
  }

  function updateParamValues(next) {
    if (isStaticBundleMode()) {
      const defs = documentAst.value?.config?.params || {}
      let anyViewChange = false
      const updated = { ...paramValues.value }
      for (const [k, v] of Object.entries(next || {})) {
        if (defs[k]?.scope === 'view') {
          updated[k] = v
          appStore.setViewValue(k, v)
          anyViewChange = true
        }
      }
      if (anyViewChange) {
        paramValues.value = updated
      }
      return
    }
    const prev = paramValues.value
    const keySig = diffParamKeys(prev, next)
    paramValues.value = { ...next }
    if (syncUrl && documentAst.value?.config?.params) {
      const encoded = writeParamValuesToQuery(paramValues.value, documentAst.value.config.params)
      const now = Date.now()
      const withinBurst = Boolean(keySig) && keySig === lastHistoryPush.key && now - lastHistoryPush.at < HISTORY_COALESCE_MS
      const changed = writeWindowQueryObject(encoded, { push: !withinBurst })
      if (changed) {
        lastHistoryPush = { at: now, key: keySig }
      }
    }
    if (activeAppId.value) {
      streamRuntime(activeAppId.value, { paramsOverride: paramValues.value, gesture: 'filter' })
    }
  }

  function refresh({ forceRefresh = true } = {}) {
    if (!activeAppId.value || isStaticBundleMode()) return
    if (!shell.value || !documentAst.value || shellError.value || parseErrors.value.length > 0) {
      return loadApp(activeAppId.value, { preserveParams: false, forceRefresh })
    }
    return streamRuntime(activeAppId.value, { forceRefresh, gesture: 'refresh' })
  }

  function reloadFromDisk() {
    if (!activeAppId.value || isStaticBundleMode()) return
    return loadApp(activeAppId.value, { preserveParams: true, forceRefresh: true })
  }

  function syncParamsFromUrl() {
    if (!activeAppId.value || isStaticBundleMode()) return
    lastHistoryPush = { at: 0, key: null }
    if (!documentAst.value) {
      return loadApp(activeAppId.value, { preserveParams: false })
    }
    const defs = documentAst.value.config?.params || {}
    const held = syncUrl ? readParamValuesFromQuery(readWindowQueryObject(), defs) : {}
    paramValues.value = computeParamDefaults({ document: documentAst.value }, held)
    return streamRuntime(activeAppId.value, { forceRefresh: false, gesture: 'filter' })
  }

  async function requestDataset(name, extraParams = {}, { signal } = {}) {
    if (isStaticBundleMode()) {
      if (datasets.value?.[name]) return datasets.value[name]
      throw new Error(`Query "${name}" is not available in this static snapshot`)
    }
    const id = activeAppId.value
    if (!id) throw new Error('No active app')
    const base = getBase()
    const mergedParams = { ...dataOnlyParams(paramValues.value), ...(extraParams || {}) }
    const res = await fetch(`${base}/api/apps/${encodeAppPath(id)}/queries/${encodeURIComponent(name)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ params: mergedParams }),
      signal,
      credentials: 'same-origin',
    })
    const payload = await res.json().catch(() => null)
    if (!res.ok) {
      throw new Error(payload?.detail || payload?.error || `Query "${name}" failed (HTTP ${res.status})`)
    }
    return payload?.dataset || payload
  }

  onBeforeUnmount(() => {
    cancelInFlight()
    freshness.reset()
  })

  return {
    activeAppId,
    shell,
    documentAst,
    datasets,
    artifacts,
    paramValues,
    appParams,
    queries,
    theme,
    appTitle,
    hasLock,
    parseErrors,
    sourceLines,
    filePath,
    loadingShell,
    streaming,
    runtimeError,
    shellError,
    dataAsOf,
    freshness,
    queryTelemetry,
    runWallTimeMs,
    loadApp,
    updateParamValues,
    refresh,
    reloadFromDisk,
    syncParamsFromUrl,
    requestDataset,
    cancelInFlight,
  }
}
