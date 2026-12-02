import axios from '@/axiosInstance'

/** The app's data filter values: a view control never reaches a query. */
export function inheritedParamValues(app, params) {
  const definitions = app?.document?.config?.params || {}
  return Object.fromEntries(
    Object.entries(params || {}).filter(([key]) => definitions[key] && definitions[key].scope !== 'view')
  )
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
    if (!response.ok) throw new Error(response.data?.detail?.message || 'Unable to load chart details')
    data = response.data
  } else {
    const response = await axios.post(`${basePath}/queries/${encodeURIComponent(name)}`, body, { signal })
    data = response.data
  }
  return data?.dataset
}
