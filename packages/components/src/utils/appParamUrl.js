/**
 * Filter selections <-> URL query string.
 *
 * A link is a value snapshot read back against whatever the app has become
 * since, so nothing here is trusted: values are reconciled against the current
 * param definitions on every load. The wire format is the one the
 * public embed endpoint already speaks (`api_public_app` in app/routers/apps.py):
 * repeated keys for multi-values, `{name}_start`/`{name}_end` for ranges.
 */

const MULTI_VALUE_TYPES = new Set(['multi_select', 'searchable_multi_select'])
// URL controls, not filters. These ride the same query string.
// `version` is the app version being looked at (AppPage), not a filter either.
// `verify_scripts` and `structure_only` are the flags a host's own renders add
// to the embed URL (EmbedAppPage buildParams).
// The server keeps the same set (PAGE_LINK_KEYS in dot_apps.params.rewrite).
const RESERVED_KEYS = new Set([
  'app',
  'theme',
  'refresh',
  'auth_checked',
  'version',
  'env',
  'active_groups',
  '__dot_view',
  'verify_scripts',
  'structure_only',
])

function normalizeType(param) {
  return String(param?.type || '').replace(/-/g, '_')
}

/** The kind of value a filter takes, by its type: both multi-selects take the same list. */
function valueShape(param) {
  return MULTI_VALUE_TYPES.has(normalizeType(param)) ? 'multi_select' : normalizeType(param)
}

/** The keys a link carries a filter's value under: a range rides `_start`/`_end`. */
function linkKeys(name) {
  return [name, `${name}_start`, `${name}_end`]
}

/**
 * Declared key -> the own name a link may give a filter declared inside
 * `<section scope="filters">` (key `"{section}.{name}"`): `currency` for
 * `financials.currency`, as its markup and SQL call it. A name several sections
 * declare sets each. Not when a key the name would ride is taken: by a file-level
 * filter of that name, by another filter's link key (`date` must not read a filter
 * named `date_start`; between two section filters, neither name is taken) or by the
 * page itself. Nor when the filters of that name take different kinds of value (a
 * list in one section, a single value in another). The server takes names by the
 * same rule (`section_filter_names` in dot_apps.params.rewrite).
 */
function linkNames(paramDefs) {
  const taken = new Set([...RESERVED_KEYS, ...Object.keys(paramDefs || {}).flatMap(linkKeys)])
  const candidates = []
  const shapes = {}
  for (const [key, param] of Object.entries(paramDefs || {})) {
    const name = param?.section ? param.name : null
    if (!name || linkKeys(name).some(k => taken.has(k))) continue
    candidates.push([key, name])
    shapes[name] = (shapes[name] || new Set()).add(valueShape(param))
  }
  const names = candidates.filter(([, name]) => shapes[name].size === 1)
  // Two names that share a link key (a range `date` and a `date_start`) would both read it.
  const shareAKey = (name, other) => other !== name && linkKeys(other).some(k => linkKeys(name).includes(k))
  return Object.fromEntries(names.filter(([, name]) => !names.some(([, other]) => shareAKey(name, other))))
}

function namedIn(query, name) {
  return linkKeys(name).some(key => query?.[key] !== undefined)
}

function queryList(query, key) {
  const raw = query?.[key]
  if (raw === undefined) return []
  return (Array.isArray(raw) ? raw : [raw]).map(String)
}

/** Filter names a query mentions, folding `x_start`/`x_end` back to `x`. */
function candidateNames(query) {
  const names = new Set()
  for (const key of Object.keys(query || {})) {
    if (RESERVED_KEYS.has(key)) continue
    const range = key.match(/^(.+)_(start|end)$/)
    names.add(range ? range[1] : key)
  }
  return names
}

/**
 * Read filter values out of a route query.
 *
 * `paramDefs` is optional: on the very first load the app's definitions
 * haven't arrived yet, and the URL alone still says enough: repeated keys are
 * multi-values, `_start`/`_end` pairs are ranges. Reconciliation against the
 * real definitions happens once they land.
 */
export function readParamValuesFromQuery(query, paramDefs = null) {
  const values = {}
  const names = paramDefs ? Object.keys(paramDefs) : candidateNames(query)
  const ownNames = linkNames(paramDefs)

  for (const name of names) {
    const param = paramDefs?.[name]
    const type = normalizeType(param)
    // A section filter's own name stands in for its key when the link lacks the key.
    const own = ownNames[name]
    const key = own && !namedIn(query, name) && namedIn(query, own) ? own : name

    const start = query?.[`${key}_start`]
    const end = query?.[`${key}_end`]
    if (start !== undefined || end !== undefined) {
      values[name] = { start: start ? String(start) : null, end: end ? String(end) : null }
      continue
    }

    const present = queryList(query, key)
    if (present.length === 0) continue
    // `?region=` is how a user says "I cleared this", which is not the same as
    // leaving the filter out and inheriting whatever the default becomes.
    if (present.length === 1 && present[0] === '') {
      values[name] = null
      continue
    }
    if (present.length > 1 || MULTI_VALUE_TYPES.has(type) || type === 'tree') {
      // A tree's paths ride one JSON-encoded path per repeated key.
      values[name] = present
    } else if (type === 'date_range' && /[,/]/.test(present[0])) {
      // Older embed links wrote a range as `?period=start,end`.
      const [from, to] = present[0].split(/[,/]/)
      values[name] = { start: from || null, end: to || null }
    } else if (type === 'toggle') {
      values[name] = ['true', '1', 'yes', 'on'].includes(present[0].toLowerCase())
    } else if (type === 'number') {
      const parsed = Number(present[0])
      values[name] = Number.isNaN(parsed) ? present[0] : parsed
    } else {
      values[name] = present[0]
    }
  }
  return values
}

/**
 * A filter the viewer emptied: nothing chosen, no items, or a date range with
 * neither bound ("Clear dates" leaves `{start: null, end: null}`).
 */
export function isClearedParamValue(value) {
  if (value === null || value === '') return true
  if (Array.isArray(value)) return value.length === 0
  return typeof value === 'object' && ('start' in value || 'end' in value) && !value.start && !value.end
}

/**
 * Encode filter values as a route query, keeping only what the viewer actually
 * chose. Values still at their default are left out so an untouched app keeps a
 * clean URL; a filter cleared away from a non-null default is written as an
 * explicit empty so it survives the round trip.
 */
export function writeParamValuesToQuery(values, paramDefs) {
  const query = {}
  for (const [name, param] of Object.entries(paramDefs || {})) {
    const value = values?.[name]
    // Absent means "no opinion" (the app hasn't loaded yet); empty means the
    // viewer actually cleared the filter, which has to be written down.
    if (value === undefined) continue

    const fallback = param?.default ?? null
    if (isClearedParamValue(value)) {
      if (fallback !== null) query[name] = ''
    } else if (Array.isArray(value)) {
      query[name] = value.map(v => (Array.isArray(v) ? JSON.stringify(v) : String(v)))
    } else if (typeof value === 'object') {
      if (value.start) query[`${name}_start`] = String(value.start)
      if (value.end) query[`${name}_end`] = String(value.end)
    } else if (String(value) !== String(fallback)) {
      query[name] = String(value)
    }
  }
  return query
}

/** Everything on a query that isn't a filter, kept when filters are rewritten. */
export function stripParamQuery(query, paramDefs) {
  const names = [...Object.keys(paramDefs || {}), ...Object.values(linkNames(paramDefs))]
  const owned = new Set(names.flatMap(linkKeys))
  return Object.fromEntries(Object.entries(query || {}).filter(([key]) => !owned.has(key)))
}

/** Merge a filter query into a URL, preserving anything already on it. */
export function withParamQuery(url, query) {
  const target = new URL(url, window.location.origin)
  for (const [key, value] of Object.entries(query || {})) {
    target.searchParams.delete(key)
    for (const entry of Array.isArray(value) ? value : [value]) target.searchParams.append(key, entry)
  }
  return target.toString()
}

/** Manual-export display state travels separately from query/filter values. */
export function writeViewValuesToQuery(values, paramDefs) {
  const selected = {}
  for (const [name, def] of Object.entries(paramDefs || {})) {
    const key = def?.name || name
    if (def?.scope === 'view' && Object.hasOwn(values || {}, key)) selected[key] = values[key]
  }
  return Object.keys(selected).length ? { __dot_view: JSON.stringify(selected) } : {}
}

export function readViewValuesFromQuery(query, paramDefs) {
  let snapshot
  try {
    snapshot = JSON.parse(query?.__dot_view || '{}')
  } catch {
    return {}
  }
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return {}
  const values = {}
  for (const [name, def] of Object.entries(paramDefs || {})) {
    const key = def?.name || name
    if (def?.scope === 'view' && Object.hasOwn(snapshot, key)) values[key] = snapshot[key]
  }
  return values
}

/** Ask carries typed filters separately from the chat route's app/mode/c keys. */
export function readAskParamsFromQuery(query) {
  try {
    const values = JSON.parse(query?.__dot_filters || '{}')
    return values && typeof values === 'object' && !Array.isArray(values) ? values : {}
  } catch {
    return {}
  }
}

/** A published app link always opens Production, even from a tab in an environment. */
export function productionAppUrl(origin, appId, values, paramDefs) {
  const base = `${origin}/apps/${encodeURIComponent(appId)}?env=production`
  return withParamQuery(base, writeParamValuesToQuery(values, paramDefs))
}

/** Whether a filter snapshot fits the sandbox broker and token-bearing embed URL.
 * Refuse the whole snapshot when it does not: dropping one path changes the data. */
export function paramQueryFits(values, paramDefs) {
  return appQueryFits(writeParamValuesToQuery(values, paramDefs))
}

/** Check the actual encoded route, including typed Ask snapshots and view state. */
export function appQueryFits(query) {
  const pairs = Object.entries(query).flatMap(([key, value]) =>
    (Array.isArray(value) ? value : [value]).map(item => [key, item])
  )
  return pairs.length <= 1000 && new URLSearchParams(pairs).toString().length <= 8000
}
