import axios from '@/axiosInstance'
import { requestRefusal } from '@/utils/errorTracking'

/** The app's data filter values: a view control never reaches a query. */
export function inheritedParamValues(app, params) {
  const definitions = app?.document?.config?.params || {}
  return Object.fromEntries(
    Object.entries(params || {}).filter(([key]) => definitions[key] && definitions[key].scope !== 'view')
  )
}

// What the page's broker answers with no words of its own means for the script that asked.
const REFUSALS = {
  413: 'dot.query overrides are too large',
  429: 'Too many dot.query calls at once: run them one after another or a few at a time',
}

// A refused request in words the agent reading it can act on: the server's own when it has
// some (FastAPI's 422 lists the fields it could not take), otherwise what the status means.
function refusalMessage(status, detail) {
  if (typeof detail?.message === 'string' && detail.message) return detail.message
  const [invalid] = Array.isArray(detail) ? detail : []
  if (typeof invalid?.msg === 'string') {
    const field = (Array.isArray(invalid.loc) ? invalid.loc : []).filter(part => part !== 'body').join('.')
    return `dot.query was refused: ${field ? `${field}: ` : ''}${invalid.msg}`
  }
  return REFUSALS[status] || 'Unable to load chart details'
}

// The visible AppBuild and filter snapshot travel with every drill. A newer
// dashboard must never accidentally supply a detail for an older selection.
export async function requestAppDataset(
  { basePath, app, params, broker, sourceSha },
  name,
  overrides,
  { signal } = {}
) {
  const inherited = inheritedParamValues(app, params)
  const body = JSON.parse(JSON.stringify({ build_id: app?.build?.build_id, param_values: inherited, overrides }))
  if (sourceSha) body.source_sha256 = sourceSha
  if (!body.build_id) throw new Error('Chart details require a ready app build')
  signal?.throwIfAborted()
  let data
  if (broker) {
    const response = await broker.query(name, body, { signal })
    signal?.throwIfAborted()
    // Marked when the answer says Dot failed (a draft the agent is writing, a timeout), so the
    // app's error capture never files it as the app's, while a request the app got wrong is.
    if (!response.ok) throw requestRefusal(refusalMessage(response.status, response.data?.detail), response.status)
    data = response.data
  } else {
    const response = await axios.post(`${basePath}/queries/${encodeURIComponent(name)}`, body, { signal })
    data = response.data
  }
  return data?.dataset
}
