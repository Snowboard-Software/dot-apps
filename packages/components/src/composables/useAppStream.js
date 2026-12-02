/**
 * Shape a partial CompiledApp from a `datasets` phase into the cumulative
 * previewData/currentApp ref: merge datasets/artifacts instead of replacing.
 */
export function mergeCompiledApp(prev, partial) {
  return {
    ...(prev || {}),
    ...partial,
    datasets: { ...(prev?.datasets || {}), ...partial.datasets },
    artifacts: { ...(prev?.artifacts || {}), ...partial.artifacts },
  }
}

const MULTI_VALUE_TYPES = new Set(['multi_select', 'searchable_multi_select'])
const ISO_DATE_LITERAL = /^\d{4}-\d{2}-\d{2}([ T].*)?$/
const TOGGLE_LITERALS = { true: true, 1: true, yes: true, on: true, false: false, 0: false, no: false, off: false }

function normalizeType(param) {
  return String(param?.type || '').replace(/-/g, '_')
}

/** A toggle read out of a URL is a string; the switch binds to a boolean. */
function coerceToggle(value) {
  if (typeof value === 'boolean') return value
  return TOGGLE_LITERALS[String(value).trim().toLowerCase()]
}

/**
 * Can `value` bind to a filter of this declared type? Mirrors the server's
 * `value_binds_to_type` (app/params/rewrite.py) — shape only, never option
 * membership, since `options_from` options aren't known client-side.
 */
function valueBindsToType(value, param) {
  if (value === null || value === undefined) return true
  const type = normalizeType(param)
  if (type === 'json') return true
  // A tree holds paths: arrays, or JSON-encoded paths as a link carries them.
  if (type === 'tree') {
    if (Array.isArray(value) && value.length === 0) return true
    const paths = normalizeTreeValue(value)
    return paths !== null && (!param.levels || paths.every(path => path.length <= param.levels.length))
  }
  if (Array.isArray(value)) return MULTI_VALUE_TYPES.has(type)
  // relative_date accepts {start,end} too: its "Custom range" sub-option.
  // file accepts {upload_id, filename, ...} objects or a raw upload_id string.
  if (typeof value === 'object') {
    if (type === 'file') return 'upload_id' in value || 'id' in value
    return (type === 'date_range' || type === 'relative_date') && ('start' in value || 'end' in value)
  }
  if (type === 'toggle') return coerceToggle(value) !== undefined
  const text = String(value).trim()
  if (type === 'date') return ISO_DATE_LITERAL.test(text)
  if (type === 'date_range') return text.includes('..') || ISO_DATE_LITERAL.test(text)
  if (type === 'relative_date') {
    if (text.includes('..') || ISO_DATE_LITERAL.test(text)) return true
    const presets = (param?.options || []).map(o => (o && typeof o === 'object' ? o.value : o))
    return presets.length === 0 || presets.includes(value)
  }
  return true
}

/**
 * The value a toggle turns off to. Its chip shows two states, so off is the
 * unset `null` that the guard `($p IS NULL OR col = $p)` reads as every row;
 * `false` there keeps only the false rows under an off chip (ENG-1889). A
 * hand-written switch that declares its default and has no `column`
 * (`COALESCE($p, TRUE)`) turns off to `false`, as does a view control, which
 * never reaches SQL, and a `required` toggle, which must always bind a value.
 * Mirrors `_toggle_off_value` on the server.
 */
export function toggleOffValue(param) {
  if (param?.scope === 'view' || param?.required) return false
  return param?.default != null && !param?.column ? false : null
}

/**
 * Reconcile held filter values against a document's param definitions, falling
 * back to defaults. Passing no held values yields the plain defaults map.
 *
 * A held value outlives the definition it keys into: "add presets" retypes
 * `period` from date-range to relative-date under the same name, and the held
 * `{start, end}` would then fail every query in the app (ENG-1365).
 */
export function computeParamDefaults(data, held) {
  const defs = data?.document?.config?.params
  if (!defs) return {}
  const values = {}
  for (const [name, param] of Object.entries(defs)) {
    const prev = held?.[name]
    if (prev === undefined || !valueBindsToType(prev, param)) {
      values[name] = param.default ?? null
      continue
    }
    // Widgets bind to real types, but a URL only carries strings.
    const type = normalizeType(param)
    if (type === 'tree') values[name] = normalizeTreeValue(prev)
    else if (prev !== null && MULTI_VALUE_TYPES.has(type) && !Array.isArray(prev)) values[name] = [prev]
    // A `false` from a link written while switching off still sent it means that
    // toggle's off, whatever off binds.
    else if (prev !== null && type === 'toggle') values[name] = coerceToggle(prev) || toggleOffValue(param)
    else values[name] = prev
  }
  return values
}

/**
 * Map a runtime/preview stream failure to a product state the UI can render,
 * instead of a raw "HTTP 503". `code` is the server's
 * `AppRuntimeUnavailable.detail.code`; `status` is the HTTP status. A brand-new
 * app whose first build hasn't finished is `building` (retryable — it usually
 * completes in seconds); a build that failed is `failed`; a moved/superseded
 * build is `stale`.
 */
export function mapRuntimeError(status, code) {
  // A dead env pin fails closed with 409 environment_unavailable. It must be
  // checked BEFORE the generic 409 'stale build' branch (which is retryable and
  // would loop the poll re-sending the dead header with a misleading message).
  if (code === 'environment_unavailable') {
    return {
      state: 'env_unavailable',
      retryable: false,
      message: 'This environment is no longer available. Switched back to Production.',
    }
  }
  if (code === 'no_build') {
    return {
      state: 'building',
      retryable: true,
      message: 'This app is building…',
    }
  }
  if (code === 'build_not_ready' || code === 'build_queued') {
    // Another reader's rebuild is in flight, or this app is waiting for a
    // rebuild slot. Empty message so the server's reason wins downstream —
    // after a deploy it says the app is being rebuilt at the current
    // version, which explains the wait.
    return { state: 'building', retryable: true, message: '' }
  }
  if (code === 'build_failed') {
    // Terminal build failure. Empty message so the server's specific reason
    // (e.g. "data source unavailable: authentication failed") wins downstream.
    return { state: 'failed', retryable: false, message: '' }
  }
  if (code === 'runtime_failed' || code === 'missing_shell' || code === 'invalid_shell') {
    return {
      state: 'failed',
      retryable: false,
      message: "This app's last build failed. Rebuild to try again.",
    }
  }
  if (code === 'draft_changed') {
    // The preview's source no longer matches the chat's session file (the chat
    // rewrote app.app while this request waited at its gate). Re-sending the
    // same source can only 409 again — the caller must re-read the session and
    // compile that, which AppPreview does on this state.
    return { state: 'draft_changed', retryable: true, message: 'This draft changed. Reloading…' }
  }
  if (code === 'draft_busy') {
    // The draft's chat is mid-turn and holds its execution gate; the source is
    // unchanged, so the caller retries the same request once the turn finishes.
    return {
      state: 'busy',
      retryable: true,
      message: 'This draft is still being updated. Wait for the active request, then try again.',
    }
  }
  if (status === 409 || code === 'stale_build_id') {
    return { state: 'stale', retryable: true, message: 'This app was just updated. Reloading…' }
  }
  // 404 = no such app; 403 = access denied (_check_app_access). Retrying helps
  // neither, and the shared copy intentionally doesn't reveal which (existence).
  if (status === 404 || status === 403) {
    return {
      state: 'not_found',
      retryable: false,
      message: "This app doesn't exist, or you don't have access to it.",
    }
  }
  return { state: 'error', retryable: false, message: 'Something went wrong loading this app. Please try again.' }
}

/**
 * Consume an NDJSON phase stream from an app runtime or preview endpoint.
 *
 * The server emits one JSON object per newline-terminated line:
 *   {"phase": "structure", "data": CompiledApp}
 *   {"phase": "datasets",  "data": CompiledApp}
 *   {"phase": "artifact",  "card_id": str, "data": ArtifactResult}   (0..N)
 *   {"phase": "done", "data": {data_computed_at}}
 *   {"phase": "ping", "interval_s": 20}                               (while nothing else is ready)
 *   {"phase": "confirmed", "queries": [str], "computed_at": {name: iso}}
 *
 * The member page asks (`stale_first`) for a viewer's expired result to be sent first,
 * marked `stale: "revalidating"`; `confirmed` then says this run read the same rows, and a
 * second `datasets` line replaces them when it did not.
 *
 * A server that pings arms a watchdog: three intervals without a line mean the connection
 * died without closing (a laptop that slept, a proxy that dropped it), and the stream fails
 * with 'Connection lost' instead of waiting forever. One that never pings is never watched.
 *
 * @param {string} url - endpoint URL (e.g. `/api/apps/${id}/runtime/stream`)
 * @param {object} payload - JSON body
 * @param {{
 *   onStructure?: (data: object) => void,
 *   onDatasets?:  (data: object) => void,
 *   onArtifact?:  (cardId: string, data: object) => void,
 *   onDone?:      (data: object) => void,
 *   onError?:     (err: Error) => void,
 * }} handlers
 * @param {{ headers?: object }} [options] - `headers` are sent along with the request's own
 * @returns {{ promise: Promise<void>, abort: () => void }}
 */
import { getBearerToken } from '@/utils/workspaceAuth'
import { normalizeTreeValue } from '@/utils/treeSelection'
import { withEnvHeader, recoverFromDeadEnvironmentPin } from '@/utils/envHeader'

/**
 * Headers for a raw `fetch` to an app runtime endpoint, which the axios interceptor never
 * sees: the CSRF header, the tab's environment, and the iframe Bearer threaded through so
 * auth from embedded / workspace contexts (see PR #2894) keeps working.
 */
export function appRequestHeaders(extra) {
  const headers = withEnvHeader({ 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', ...extra })
  const bearer = getBearerToken()
  if (bearer) headers['Authorization'] = `Bearer ${bearer}`
  return headers
}

export function createAppStream(url, payload, handlers, { headers: extraHeaders } = {}) {
  const abort = new AbortController()
  let watchdog = null
  let watchMs = 0
  let stalled = false
  const rearm = () => {
    if (!watchMs) return
    clearTimeout(watchdog)
    watchdog = setTimeout(() => {
      stalled = true
      abort.abort()
    }, watchMs)
  }
  // `unreached`: no answer arrived (a dropped, refused or stalled connection), as opposed
  // to an error the server sent or a bug in handling what it sent.
  const lost = () => Object.assign(new Error('Connection lost'), { unreached: true })
  const unreached = err => {
    if (err?.name !== 'AbortError') err.unreached = true
    return err
  }

  const promise = (async () => {
    try {
      const headers = appRequestHeaders(extraHeaders)

      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        credentials: 'include',
        signal: abort.signal,
      }).catch(err => {
        throw unreached(err)
      })
      if (!res.ok) {
        // Surface the server's structured AppRuntimeUnavailable code so callers
        // can render a "building / failed" state instead of a raw "HTTP 503".
        let code = null
        let message = null
        let envUnavailable = false
        let detail = null
        try {
          detail = (await res.json())?.detail
          if (detail && typeof detail === 'object') {
            code = detail.code ?? null
            message = detail.message ?? null
            envUnavailable = detail.error === 'environment_unavailable'
          } else if (typeof detail === 'string') {
            message = detail
          }
        } catch {
          // non-JSON error body — fall back to the status code
        }
        if (envUnavailable) {
          // The raw fetch bypasses the axios interceptor's recovery, so clear
          // the dead pin here and mark the error non-retryable (via code) so the
          // runtime poll loop stops instead of re-sending the dead env header.
          recoverFromDeadEnvironmentPin()
          code = 'environment_unavailable'
        }
        const err = new Error(message || `HTTP ${res.status}`)
        err.status = res.status
        err.code = code
        // The whole detail, for callers that need more than code + message — a
        // refused version build names the query that no longer compiles.
        err.detail = detail
        throw err
      }

      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let gotDone = false

      while (true) {
        const { done, value } = await reader.read().catch(err => {
          throw unreached(err)
        })
        if (done) break
        rearm()
        buffer += decoder.decode(value, { stream: true })

        const lines = buffer.split('\n')
        buffer = lines.pop() // keep incomplete trailing line

        for (const line of lines) {
          if (abort.signal.aborted) {
            if (stalled) throw lost()
            return
          }
          if (!line.trim()) continue
          const msg = JSON.parse(line)
          if (msg.phase === 'ping') {
            // Bounded, so a malformed interval can neither disarm the watchdog nor fire it at once.
            const interval = Math.min(Math.max(Number(msg.interval_s) || 20, 5), 120)
            watchMs = 3 * interval * 1000
            rearm()
          } else if (msg.phase === 'confirmed') handlers.onConfirmed?.(msg.queries || [], msg.computed_at || {})
          else if (msg.phase === 'structure') handlers.onStructure?.(msg.data)
          else if (msg.phase === 'datasets') handlers.onDatasets?.(msg.data)
          else if (msg.phase === 'artifact') handlers.onArtifact?.(msg.card_id, msg.data)
          else if (msg.phase === 'done') {
            gotDone = true
            handlers.onDone?.(msg.data)
          } else if (msg.phase === 'error') {
            // A terminal error the runtime emits mid-stream (e.g. the draft
            // changed under a queued request). Carry its code/status so onError
            // maps it exactly as a non-200 response would.
            const err = new Error(msg.message || `HTTP ${msg.status || 500}`)
            err.status = msg.status ?? null
            err.code = msg.code ?? null
            throw err
          }
        }
      }
      // Stream ended without a terminal "done" event: treat as error so callers
      // clear their loading state instead of hanging on refreshing/chartsCompiling.
      // A body cut short (a proxy closing it) is a dropped connection, so it retries.
      if (!gotDone && !abort.signal.aborted) {
        throw unreached(new Error('Stream ended unexpectedly'))
      }
    } catch (caught) {
      // An abort the watchdog made is a lost connection; any other is a cancellation and resolves.
      if (caught.name === 'AbortError' && !stalled) return
      const e = stalled ? lost() : caught
      handlers.onError?.(e)
      // Re-throw so `await stream.promise` distinguishes success from failure;
      // callers like AppPage.loadAndExecute skip post-success work (e.g.
      // markFetched) when the stream actually failed.
      throw e
    } finally {
      clearTimeout(watchdog)
    }
  })()

  return { promise, abort: () => abort.abort() }
}
