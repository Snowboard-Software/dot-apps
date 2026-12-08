/**
 * Helpers for offline static-HTML bundle mode (`window.__DOT_APP_STATIC_BUNDLE__`).
 * Supports v1 single-app snapshots and v2 multi-app gallery bundles without any backend calls.
 */

export function getStaticBundle() {
  if (typeof window === 'undefined') return null
  const b = window.__DOT_APP_STATIC_BUNDLE__
  return b && typeof b === 'object' ? b : null
}

export function isStaticBundleMode() {
  return Boolean(getStaticBundle())
}

function normalizeStaticText(val) {
  if (!val) return ''
  if (typeof val === 'string') return val.trim() ? val : ''
  if (Array.isArray(val)) {
    const joined = val.join('\n')
    return joined.trim() ? joined : ''
  }
  if (typeof val === 'object') {
    if (typeof val.sql === 'string') return val.sql
    if (typeof val.content === 'string') return val.content
    if (typeof val.compiled_sql === 'string') return val.compiled_sql
    const entries = val.queries && typeof val.queries === 'object' ? val.queries : val
    const sections = []
    for (const [k, v] of Object.entries(entries)) {
      const sqlText =
        typeof v === 'string'
          ? v
          : v && typeof v === 'object'
            ? v.sql || v.compiled_sql || v.compiled_query || ''
            : ''
      if (sqlText && String(sqlText).trim()) {
        sections.push(`-- ${k}\n${String(sqlText).trim()}`)
      }
    }
    if (sections.length) return sections.join('\n\n')
    try {
      return JSON.stringify(val, null, 2)
    } catch {
      return ''
    }
  }
  return ''
}

function getStaticAppsDataMap(bundle) {
  if (!bundle || typeof bundle !== 'object') return null
  const map = bundle.apps_data || bundle.appsData || bundle.bundles || bundle.appsById || null
  return map && typeof map === 'object' && !Array.isArray(map) ? map : null
}

function findStaticAppMeta(bundle, appId) {
  if (!bundle || typeof bundle !== 'object') return null
  if (Array.isArray(bundle.apps) && bundle.apps.length) {
    if (appId) {
      const match = bundle.apps.find(a => (a?.id || a?.app_id || a?.appId) === appId)
      if (match) return match
    }
    if (bundle.apps.length === 1 && !appId) return bundle.apps[0]
  }
  if (bundle.app && typeof bundle.app === 'object') {
    const metaId = bundle.app.id || bundle.app.app_id || bundle.app.appId
    if (!appId || !metaId || metaId === appId) return bundle.app
  }
  return null
}

export function isStaticGalleryBundle(bundle) {
  if (!bundle || typeof bundle !== 'object') return false
  const list = resolveStaticAppsList(bundle)
  if (list.length <= 1) return false
  if (bundle.mode === 'gallery') return true
  if (bundle.version === 2 && !bundle.active_app_id && !bundle.activeAppId) return true
  if (getStaticAppsDataMap(bundle) && !bundle.active_app_id && !bundle.activeAppId) return true
  return false
}

export function resolveStaticAppEntry(bundle, appId) {
  if (!bundle || typeof bundle !== 'object') return null

  const dataMap = getStaticAppsDataMap(bundle)
  const appMeta = findStaticAppMeta(bundle, appId)

  let entry = null
  if (dataMap) {
    if (appId) {
      entry = dataMap[appId] || null
      if (!entry) return null
    } else {
      const fallbackId =
        bundle.active_app_id ||
        bundle.activeAppId ||
        appMeta?.id ||
        appMeta?.app_id ||
        appMeta?.appId ||
        Object.keys(dataMap)[0]
      entry = (fallbackId && dataMap[fallbackId]) || null
      if (!entry) return null
    }
  } else {
    entry = bundle
  }

  const shellObj = entry.shell && typeof entry.shell === 'object' ? entry.shell : null
  const doc = entry.document || shellObj?.document || null
  const id =
    entry.app_id ||
    entry.appId ||
    entry.id ||
    shellObj?.id ||
    appMeta?.id ||
    appMeta?.app_id ||
    appMeta?.appId ||
    appId ||
    bundle.active_app_id ||
    bundle.activeAppId ||
    'static-app'
  const title = entry.title || shellObj?.title || doc?.title || appMeta?.title || id
  const relPath =
    entry.rel_path ||
    entry.path ||
    entry.file_path ||
    shellObj?.rel_path ||
    shellObj?.path ||
    appMeta?.rel_path ||
    appMeta?.path ||
    `${id}.app`

  const source = normalizeStaticText(
    entry.source ??
      entry.raw_source ??
      shellObj?.source ??
      shellObj?.source_lines ??
      entry.source_lines ??
      appMeta?.source ??
      (!dataMap ? bundle.source ?? bundle.source_lines : null)
  )

  const compiledSql = normalizeStaticText(
    entry.compiled_sql ??
      entry.compiledSql ??
      entry.lock_source ??
      entry.lock_content ??
      entry.lockfile ??
      entry.lock_sql ??
      shellObj?.compiled_sql ??
      shellObj?.compiledSql ??
      shellObj?.lock_source ??
      appMeta?.compiled_sql ??
      appMeta?.compiledSql ??
      (!dataMap ? bundle.compiled_sql ?? bundle.compiledSql ?? bundle.lock_source ?? bundle.lockfile : null)
  )

  const explicitLockPath =
    entry.lock_path ??
    entry.lock_filename ??
    shellObj?.lock_path ??
    shellObj?.lock_filename ??
    appMeta?.lock_path ??
    appMeta?.lock_filename ??
    (!dataMap ? bundle.lock_path ?? bundle.lock_filename : null)

  const hasLock = Boolean(
    shellObj?.has_lock ??
      entry.has_lock ??
      appMeta?.has_lock ??
      (!dataMap ? bundle.has_lock : false) ??
      Boolean(explicitLockPath)
  )

  const lockPath =
    typeof explicitLockPath === 'string' && explicitLockPath.trim()
      ? explicitLockPath.trim()
      : hasLock && relPath
        ? `${relPath}.lock`
        : null

  const shell = shellObj
    ? {
        ...shellObj,
        title: shellObj.title || title,
        document: doc,
        rel_path: relPath,
        has_lock: hasLock,
      }
    : {
        title,
        document: doc,
        rel_path: relPath,
        has_lock: hasLock,
        parse_errors: Array.isArray(entry.parse_errors) ? entry.parse_errors : [],
        source_lines: entry.source_lines ?? (source ? source.split(/\r?\n/) : []),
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
    bundle.config?.exported_at ||
    bundle.config?.exportedAt ||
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
    source: source || null,
    compiledSql: compiledSql || null,
    hasLock,
    lockPath,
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
  const dataMap = getStaticAppsDataMap(bundle)
  if (dataMap) {
    const keys = Object.keys(dataMap)
    if (keys.length) {
      return keys.map(key => {
        const entry = resolveStaticAppEntry(bundle, key)
        return {
          id: entry?.id || key,
          title: entry?.title || key,
          rel_path: entry?.relPath || `${key}.app`,
          has_lock: Boolean(entry?.hasLock),
        }
      })
    }
  }
  const entry = resolveStaticAppEntry(bundle, bundle.active_app_id || bundle.activeAppId || null)
  if (!entry) return []
  return [
    {
      ...(bundle.app && typeof bundle.app === 'object' ? bundle.app : {}),
      id: entry.id,
      title: entry.title,
      rel_path: entry.relPath,
      has_lock: Boolean(entry.hasLock || entry.shell?.has_lock),
    },
  ]
}

export function resolveStaticConfig(bundle) {
  const cfg = bundle?.config && typeof bundle.config === 'object' ? bundle.config : {}
  return {
    ...cfg,
    dev: false,
    static: true,
    static_snapshot: true,
    exported_at: cfg.exported_at || cfg.exportedAt || bundle?.exported_at || bundle?.exportedAt || null,
  }
}
