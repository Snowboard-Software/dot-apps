import { ref, computed, onBeforeUnmount } from 'vue'
import { computeParamDefaults } from '@/composables/useAppStream'
import { readParamValuesFromQuery, writeParamValuesToQuery } from '@/utils/appParamUrl'
import { useAppStore } from '@/stores/appStore'
import { getApiBaseUrl } from '@/axiosInstance'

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
  const dataAsOf = ref(null)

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

  async function streamRuntime(id, { forceRefresh = false, paramsOverride = null } = {}) {
    if (!id) return
    if (streamAbort) streamAbort.abort()
    const controller = new AbortController()
    streamAbort = controller
    streaming.value = true
    runtimeError.value = null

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
        if (json?.datasets) datasets.value = { ...datasets.value, ...json.datasets }
        if (json?.artifacts) artifacts.value = { ...artifacts.value, ...json.artifacts }
        dataAsOf.value = json?.data_computed_at || json?.computed_at || new Date().toISOString()
        return
      }

      let latestTimestamp = null

      await readSseStream(
        res,
        (eventName, payload) => {
          if (controller.signal.aborted) return
          if (eventName === 'dataset' && payload && typeof payload === 'object') {
            const ds = payload.dataset && typeof payload.dataset === 'object' ? payload.dataset : payload
            const name = payload.name || payload.query_name || ds.query_name
            if (name) {
              datasets.value = { ...datasets.value, [name]: ds }
              if (ds.computed_at) latestTimestamp = ds.computed_at
            }
          } else if (eventName === 'datasets' && payload && typeof payload === 'object') {
            const map = payload.datasets || payload
            datasets.value = { ...datasets.value, ...map }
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
            }
          }
        },
        controller.signal
      )

      if (!controller.signal.aborted) {
        dataAsOf.value = latestTimestamp || new Date().toISOString()
      }
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) return
      runtimeError.value = err?.message || 'Failed to stream app runtime'
    } finally {
      if (streamAbort === controller) {
        streamAbort = null
        streaming.value = false
      }
    }
  }

  async function loadApp(id, { preserveParams = false, forceRefresh = false } = {}) {
    if (!id) return
    cancelInFlight()
    lastHistoryPush = { at: 0, key: null }
    activeAppId.value = id
    loadingShell.value = true
    runtimeError.value = null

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
        await streamRuntime(id, { forceRefresh })
      }
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) return
      runtimeError.value = err?.message || 'Failed to load app'
      loadingShell.value = false
    } finally {
      if (shellAbort === controller) shellAbort = null
    }
  }

  function updateParamValues(next) {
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
      streamRuntime(activeAppId.value, { paramsOverride: paramValues.value })
    }
  }

  function refresh({ forceRefresh = true } = {}) {
    if (!activeAppId.value) return
    return streamRuntime(activeAppId.value, { forceRefresh })
  }

  function reloadFromDisk() {
    if (!activeAppId.value) return
    return loadApp(activeAppId.value, { preserveParams: true, forceRefresh: true })
  }

  function syncParamsFromUrl() {
    if (!activeAppId.value) return
    lastHistoryPush = { at: 0, key: null }
    if (!documentAst.value) {
      return loadApp(activeAppId.value, { preserveParams: false })
    }
    const defs = documentAst.value.config?.params || {}
    const held = syncUrl ? readParamValuesFromQuery(readWindowQueryObject(), defs) : {}
    paramValues.value = computeParamDefaults({ document: documentAst.value }, held)
    return streamRuntime(activeAppId.value, { forceRefresh: false })
  }

  async function requestDataset(name, extraParams = {}, { signal } = {}) {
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

  onBeforeUnmount(cancelInFlight)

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
    dataAsOf,
    loadApp,
    updateParamValues,
    refresh,
    reloadFromDisk,
    syncParamsFromUrl,
    requestDataset,
    cancelInFlight,
  }
}
