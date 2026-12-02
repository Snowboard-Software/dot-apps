/**
 * Helpers for offline static-HTML bundle mode (`window.__DOT_APP_STATIC_BUNDLE__`).
 * Supports both single-app snapshots and multi-app bundle maps without any backend calls.
 */

export function getStaticBundle() {
  if (typeof window === 'undefined') return null
  const b = window.__DOT_APP_STATIC_BUNDLE__
  return b && typeof b === 'object' ? b : null
}

export function isStaticBundleMode() {
  return Boolean(getStaticBundle())
}

export function resolveStaticAppEntry(bundle, appId) {
  if (!bundle || typeof bundle !== 'object') return null

  const map = bundle.bundles || bundle.appsById || null
  const entry = (appId && map && map[appId]) || bundle
  const shellObj = entry.shell && typeof entry.shell === 'object' ? entry.shell : null
  const doc = entry.document || shellObj?.document || null
  const id = entry.app_id || entry.appId || entry.id || appId || bundle.active_app_id || bundle.activeAppId || 'static-app'
  const title = entry.title || shellObj?.title || doc?.title || id
  const relPath = entry.rel_path || entry.path || entry.file_path || shellObj?.rel_path || shellObj?.path || `${id}.app`

  const shell = shellObj
    ? { ...shellObj, title: shellObj.title || title, document: doc, rel_path: relPath }
    : {
        title,
        document: doc,
        rel_path: relPath,
        has_lock: Boolean(entry.has_lock ?? bundle.has_lock),
        parse_errors: Array.isArray(entry.parse_errors) ? entry.parse_errors : [],
        source_lines: entry.source_lines ?? entry.source ?? [],
      }

  const datasets =
    entry.datasets && typeof entry.datasets === 'object'
      ? entry.datasets
      : shellObj?.datasets && typeof shellObj.datasets === 'object'
        ? shellObj.datasets
        : {}

  const artifacts =
    entry.artifacts && typeof entry.artifacts === 'object'
      ? entry.artifacts
      : shellObj?.artifacts && typeof shellObj.artifacts === 'object'
        ? shellObj.artifacts
        : {}

  const paramValues =
    entry.param_values || entry.paramValues || entry.params || shellObj?.param_values || shellObj?.paramValues || {}

  const exportedAt =
    entry.exported_at ||
    entry.exportedAt ||
    bundle.exported_at ||
    bundle.exportedAt ||
    entry.data_computed_at ||
    entry.computed_at ||
    null

  const queryTelemetry = entry.query_telemetry || entry.queryTelemetry || null

  return {
    id,
    title,
    relPath,
    shell,
    document: doc,
    datasets,
    artifacts,
    paramValues: paramValues && typeof paramValues === 'object' ? { ...paramValues } : {},
    exportedAt,
    queryTelemetry,
  }
}

export function resolveStaticAppsList(bundle) {
  if (!bundle || typeof bundle !== 'object') return []
  if (Array.isArray(bundle.apps) && bundle.apps.length) {
    return bundle.apps.map(a => ({
      ...a,
      id: a.id || a.app_id || a.appId || 'static-app',
      title: a.title || a.id || a.app_id || 'Dot App',
    }))
  }
  const entry = resolveStaticAppEntry(bundle, bundle.active_app_id || bundle.activeAppId || null)
  if (!entry) return []
  return [
    {
      id: entry.id,
      title: entry.title,
      rel_path: entry.relPath,
      has_lock: Boolean(entry.shell?.has_lock),
    },
  ]
}

export function resolveStaticConfig(bundle) {
  const cfg = bundle?.config && typeof bundle.config === 'object' ? bundle.config : {}
  return {
    ...cfg,
    dev: false,
    static_snapshot: true,
    exported_at: bundle?.exported_at || bundle?.exportedAt || cfg.exported_at || null,
  }
}
