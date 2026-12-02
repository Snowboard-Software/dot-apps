/**
 * Declarative zero-JS cross-filtering for <chart click-filter="region"> and
 * <data-table click-filter="region:col">.
 */

const MULTI_SELECT_TYPES = new Set(['multi-select', 'multi_select', 'multiselect', 'searchable_multi_select'])
const NUMERIC_COL_TYPES = new Set(['number', 'integer', 'int', 'float', 'double', 'decimal', 'numeric', 'bigint'])

/**
 * Parse a `click-filter` attribute value:
 *   "region"              -> { filterName: 'region', sourceField: null }
 *   "region:product_line" -> { filterName: 'region', sourceField: 'product_line' }
 */
export function parseClickFilter(attr) {
  if (typeof attr !== 'string') return null
  const trimmed = attr.trim()
  if (!trimmed) return null
  const colonIdx = trimmed.indexOf(':')
  if (colonIdx === -1) {
    return { filterName: trimmed, sourceField: null }
  }
  const filterName = trimmed.slice(0, colonIdx).trim()
  const sourceField = trimmed.slice(colonIdx + 1).trim() || null
  if (!filterName) return null
  return { filterName, sourceField }
}

function readRowColumn(row, col) {
  if (!row || typeof row !== 'object' || !col) return undefined
  if (Object.prototype.hasOwnProperty.call(row, col)) return row[col]
  const lower = String(col).toLowerCase()
  const matchKey = Object.keys(row).find(k => k.toLowerCase() === lower)
  return matchKey !== undefined ? row[matchKey] : undefined
}

function isMultiSelectParam(appParams, paramValues, filterName) {
  const def = appParams?.[filterName]
  if (def?.type && MULTI_SELECT_TYPES.has(String(def.type).toLowerCase())) return true
  if (Array.isArray(paramValues?.[filterName])) return true
  return false
}

/**
 * Extract the filter value from a chart point selection payload.
 */
export function extractChartFilterValue(point, { filterName, sourceField, dataset } = {}) {
  if (!point || typeof point !== 'object') return null

  const row =
    point.row ||
    point.selection?.rows?.[0] ||
    (typeof point.index === 'number' && Array.isArray(dataset?.rows) ? dataset.rows[point.index] : null) ||
    null

  if (sourceField) {
    const sfLower = sourceField.toLowerCase()
    if (sfLower === 'x') {
      return point.x ?? point.label ?? point.category ?? point.title ?? null
    }
    if (sfLower === 'series') {
      return point.selected?.name ?? point.series ?? point.selected?.key ?? null
    }
    const fromRow = readRowColumn(row, sourceField)
    if (fromRow !== undefined) return fromRow
    if (point[sourceField] !== undefined) return point[sourceField]
    return point.x ?? point.label ?? point.category ?? point.title ?? null
  }

  // Auto mode: prefer matching column on row, else fall back to x/label/category/title.
  if (row && filterName) {
    const matched = readRowColumn(row, filterName)
    if (matched !== undefined) return matched
  }
  return point.x ?? point.label ?? point.category ?? point.title ?? null
}

/**
 * Extract the filter value from a clicked table row object.
 */
export function extractTableFilterValue(row, { filterName, sourceField, columns } = {}) {
  if (!row || typeof row !== 'object') return null

  if (sourceField) {
    const val = readRowColumn(row, sourceField)
    return val !== undefined ? val : null
  }

  // Auto mode: prefer column matching filterName, else first non-numeric column.
  if (filterName) {
    const matched = readRowColumn(row, filterName)
    if (matched !== undefined) return matched
  }

  const colMeta = new Map()
  if (Array.isArray(columns)) {
    for (const c of columns) {
      if (c?.name) colMeta.set(c.name, c)
    }
  }

  const keys = Object.keys(row)
  for (const key of keys) {
    const meta = colMeta.get(key)
    if (meta) {
      const t = String(meta.type || '').toLowerCase()
      if (meta.numeric || NUMERIC_COL_TYPES.has(t)) continue
    }
    const val = row[key]
    if (val === null || val === undefined || val === '') continue
    if (typeof val === 'number') continue
    if (typeof val === 'string' && !Number.isNaN(Number(val.trim()))) continue
    return val
  }

  // Fallback to first non-null value in the row
  for (const key of keys) {
    const val = row[key]
    if (val !== null && val !== undefined && val !== '') return val
  }
  return null
}

/**
 * Compute the next `paramValues` map after clicking a value on a `click-filter` card.
 * - Multi-select: toggles `val` in the array (or clears to `null` when removing the last item).
 * - Single-select: clears to `null` if already active, otherwise sets to `val`.
 * Returns `null` if `rawValue` is empty/nullish (no-op).
 */
export function toggleClickFilterValue(paramValues, appParams, filterName, rawValue) {
  if (!filterName || rawValue === undefined || rawValue === null || rawValue === '') return null
  const current = paramValues || {}

  if (isMultiSelectParam(appParams, current, filterName)) {
    const prev = current[filterName]
    const arr = Array.isArray(prev)
      ? [...prev]
      : prev !== null && prev !== undefined && prev !== ''
        ? [prev]
        : []
    const exists = arr.some(item => String(item) === String(rawValue))
    const nextArr = exists ? arr.filter(item => String(item) !== String(rawValue)) : [...arr, rawValue]
    return { ...current, [filterName]: nextArr.length ? nextArr : null }
  }

  const prev = current[filterName]
  const same = prev !== null && prev !== undefined && prev !== '' && String(prev) === String(rawValue)
  return { ...current, [filterName]: same ? null : rawValue }
}

/**
 * Compute the next `paramValues` map with `filterName` cleared to `null`.
 */
export function clearClickFilterValue(paramValues, filterName) {
  if (!filterName) return { ...(paramValues || {}) }
  return { ...(paramValues || {}), [filterName]: null }
}

/**
 * Return a human-readable label for the active filter value, or `null` if unset.
 */
export function activeClickFilterLabel(paramValues, filterName) {
  if (!filterName || !paramValues) return null
  const val = paramValues[filterName]
  if (val === null || val === undefined || val === '') return null
  if (Array.isArray(val)) {
    const items = val.map(v => String(v ?? '').trim()).filter(Boolean)
    return items.length ? items.join(', ') : null
  }
  const str = String(val).trim()
  return str || null
}
