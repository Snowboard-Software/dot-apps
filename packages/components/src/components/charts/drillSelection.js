import { OTHER_KEY, toNumber } from './cartesianLayout'
import { categoryName } from './format'
import { addPeriod, parseTime } from './scales'
import { isNumeric } from './heatmapLayout'

// Display identities deliberately follow buildSeries, which names a series
// with `categoryName` too. Raw query identities stay alongside them because
// the renderer folds several distinct values.
const scalar = value =>
  value === null ||
  ['string', 'boolean'].includes(typeof value) ||
  (typeof value === 'number' && Number.isFinite(value))
const typedKey = value => {
  if (value instanceof Date) return `date:${value.getTime()}`
  if (value === null) return 'null'
  if (typeof value === 'object') {
    try {
      return `object:${JSON.stringify(value)}`
    } catch {
      return value
    }
  }
  return `${typeof value}:${String(value)}`
}
const distinct = values => [...new Map(values.map(value => [typedKey(value), value])).values()]
const same = (a, b) => typedKey(a) === typedKey(b)
const predicate = (column, values) =>
  values.length === 1 ? { column, op: 'eq', value: values[0] } : { column, op: 'in', values }

export function datasetMetadata(dataset, sourceRows) {
  const rowCount = dataset?.row_count ?? dataset?.rowCount ?? null
  const totalRowCount = dataset?.total_row_count ?? dataset?.totalRowCount ?? null
  const truncated =
    totalRowCount != null && totalRowCount > sourceRows.length
      ? true
      : typeof dataset?.truncated === 'boolean'
        ? dataset.truncated
        : typeof dataset?.complete === 'boolean'
          ? !dataset.complete
          : null
  return {
    status: dataset?.status || null,
    rowCount,
    totalRowCount,
    loadedRowCount: sourceRows.length,
    truncated,
    completeness: truncated === true ? 'partial' : truncated === false ? 'complete' : 'unknown',
  }
}

// An axis cadence is not proof that a query grouped by that cadence. A DATE
// on January 1 can be one day's observation or a monthly bucket. Preserve
// its written calendar precision rather than inventing a SQL time range.
function calendarGrain(value) {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  if (/^\d{4}$/.test(raw)) return 'year'
  if (/^\d{4}-\d{2}$/.test(raw)) return 'month'
  if (/^\d{4}-?Q[1-4]$/i.test(raw)) return 'quarter'
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return 'day'
  return null
}
function calendarRange(rawValues) {
  const grains = distinct(rawValues.map(calendarGrain))
  if (grains.length !== 1 || !grains[0]) return null
  const starts = distinct(rawValues.map(parseTime))
  if (starts.length !== 1 || starts[0] == null) return null
  const end = addPeriod(starts[0], grains[0])
  if (end == null) return null
  return {
    grain: grains[0],
    start: new Date(starts[0]).toISOString().slice(0, 10),
    end: new Date(end).toISOString().slice(0, 10),
    endExclusive: true,
    basis: 'calendar',
    // Calendar dates have no timezone. An app must bind a record timestamp
    // to its business timezone before it can use this as a server predicate.
    timezone: null,
  }
}

/**
 * Enrich a pinned native reading with source provenance, without changing its
 * existing x/values contract or the chart's geometry. `rows` must be the full
 * source dataset, before facet filtering, sorting, zoom or gap insertion.
 * `spec` is the resolved {x, ys, series} from resolveCartesianColumns.
 * `x` is the renderer's normalized category (ms for time axes).
 * `seriesKeys` names actual member identities for a synthetic Other mark;
 * null with selectedKey=null selects the whole period. Wide series keys are
 * measure-column names, not row dimension values.
 *
 * Filters are descriptive exact eq/in predicates on loaded source rows, not
 * SQL and not evidence that the source contains every underlying record.
 */
export function buildDrillSelection({
  rows = [],
  spec,
  x,
  timeX = false,
  xGrain = null,
  seriesKeys = null,
  selectedKey = null,
  facet = null,
  chartId = null,
  source = null,
  dataset = {},
} = {}) {
  const sourceRows = Array.isArray(rows) ? rows : []
  const reasons = []
  const addReason = reason => {
    if (!reasons.includes(reason)) reasons.push(reason)
  }
  const categoryKey = timeX ? (typeof x === 'number' ? x : parseTime(x)) : String(x)
  const keyOf = value => (timeX ? parseTime(value) : String(value))
  const validSpec = !!spec?.x && Array.isArray(spec?.ys) && spec.ys.length > 0
  if (!validSpec) addReason('unresolved-columns')
  const validFacet = !facet || (typeof facet.column === 'string' && Object.hasOwn(facet, 'value'))
  if (!validFacet) addReason('unresolved-facet')
  const facetValues = facet
    ? distinct(Array.isArray(facet.rawValues) && facet.rawValues.length ? facet.rawValues : [facet.value])
    : []
  if (facetValues.length > 1) addReason('facet-identity-alias')
  const scoped = sourceRows
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => validFacet && (!facet || facetValues.some(value => same(row[facet.column], value))))
  const categoryRows = validSpec
    ? scoped.filter(({ row }) => row[spec.x] != null && row[spec.x] !== '' && keyOf(row[spec.x]) === categoryKey)
    : []
  const seriesAliases = new Map()
  if (spec?.series) {
    for (const { row } of scoped) {
      const key = categoryName(row[spec.series])
      if (!seriesAliases.has(key)) seriesAliases.set(key, new Map())
      seriesAliases.get(key).set(typedKey(row[spec.series]), row[spec.series])
    }
  }
  const knownKeys = spec?.series ? [...seriesAliases.keys()] : spec?.ys || []
  const keys = distinct(seriesKeys ?? (selectedKey == null ? knownKeys : [selectedKey]))
  const other =
    selectedKey === OTHER_KEY && seriesKeys != null && (seriesKeys.length > 1 || !seriesKeys.includes(OTHER_KEY))
  if (other && knownKeys.includes(OTHER_KEY)) addReason('synthetic-series-identity-alias')
  if (selectedKey != null && !other && !knownKeys.includes(selectedKey)) addReason('unknown-series')
  if (keys.some(key => !knownKeys.includes(key))) addReason('unknown-series')
  const keySet = new Set(keys)
  const matched = spec?.series
    ? categoryRows.filter(({ row }) => keySet.has(categoryName(row[spec.series])))
    : keys.length
      ? categoryRows
      : []
  const rawValues = distinct(matched.map(({ row }) => row[spec.x]))
  const categoryAliases = distinct(categoryRows.map(({ row }) => row[spec.x]))
  if (categoryAliases.length > 1) addReason('category-identity-alias')
  const rawSeriesValues = spec?.series ? distinct(matched.map(({ row }) => row[spec.series])) : []
  if (spec?.series) {
    for (const key of keys) {
      if (seriesAliases.get(key)?.size > 1) addReason('series-identity-alias')
    }
  }
  const measureColumns = spec?.series
    ? (spec?.ys || []).slice(0, 1)
    : (spec?.ys || []).filter(column => keySet.has(column))
  const duplicates = []
  const missingSeries = []
  const retained = new Set()
  const observationsBySeries = new Map()
  if (spec?.series) {
    for (const observation of matched) {
      const key = categoryName(observation.row[spec.series])
      if (!observationsBySeries.has(key)) observationsBySeries.set(key, [])
      observationsBySeries.get(key).push(observation)
    }
  }
  for (const key of keys) {
    const observations = spec?.series ? observationsBySeries.get(key) || [] : matched
    const last = observations.at(-1)
    const column = spec?.series ? spec.ys[0] : key
    if (!last || toNumber(last.row[column]) == null) missingSeries.push(key)
    if (last) retained.add(last.index)
    if (observations.length > 1)
      duplicates.push({ key, rowIndices: observations.map(({ index }) => index), retainedRowIndex: last.index })
  }
  if (duplicates.length) addReason('duplicate-observations')
  const filters = []
  const addFilter = (column, values) => {
    if (!values.length) return
    if (values.every(scalar)) filters.push(predicate(column, values))
    else addReason('non-scalar-filter-value')
  }
  if (validSpec) addFilter(spec.x, rawValues)
  if (spec?.series && selectedKey != null) addFilter(spec.series, rawSeriesValues)
  if (facet && validFacet) addFilter(facet.column, facetValues)
  const rawGrains = distinct(categoryAliases.map(calendarGrain))
  if (timeX && rawGrains.length > 1) addReason('mixed-calendar-precision')
  const range = timeX ? calendarRange(rawValues) : null
  return {
    chartId,
    source,
    category: { column: spec?.x || null, value: x, rawValues, timeRange: range, axisGrain: xGrain || null },
    series: { column: spec?.series || null, selectedKey, keys, rawValues: rawSeriesValues, measureColumns, other },
    facet: facet ? { ...facet } : null,
    filters,
    rowIndices: matched.map(({ index }) => index),
    retainedRowIndices: [...retained].sort((a, b) => a - b),
    rows: matched.map(({ row }) => row),
    quality: {
      missing: !keys.length || missingSeries.length === keys.length,
      missingSeries,
      gap: !categoryRows.length,
      partial: missingSeries.length > 0 && missingSeries.length < keys.length,
      duplicates,
      duplicateResolution: duplicates.length ? 'last' : null,
      aggregation: other ? 'sum-of-retained-series-values' : 'none',
      ambiguous: reasons.length > 0,
      reasons,
    },
    dataset: datasetMetadata(dataset, sourceRows),
  }
}

/** A heatmap cell binds both axes, preserving long and wide source identities. */
export function buildHeatmapDrillSelection({ rows = [], spec, x, y, chartId = null, source = null, dataset = {} }) {
  const sourceRows = Array.isArray(rows) ? rows : []
  const reasons = []
  const validSpec = !!spec?.y && (spec.wide ? spec.xColumns?.includes(x) : !!spec.x && !!spec.value)
  if (!validSpec) reasons.push('unresolved-columns')
  const matched = sourceRows
    .map((row, index) => ({ row, index }))
    .filter(
      ({ row }) =>
        validSpec &&
        row[spec.y] != null &&
        String(row[spec.y]) === y &&
        (spec.wide ? Object.hasOwn(row, x) : row[spec.x] != null && String(row[spec.x]) === x)
    )
  const rawX = spec?.wide ? [x] : distinct(matched.map(({ row }) => row[spec.x]))
  const rawY = distinct(matched.map(({ row }) => row[spec.y]))
  if (rawX.length > 1 || rawY.length > 1) reasons.push('cell-identity-alias')
  const column = spec?.wide ? x : spec?.value
  const last = matched.at(-1)
  const missing = !last || !isNumeric(last.row[column])
  const filters = []
  for (const [key, values] of [
    [spec?.x, rawX],
    [spec?.y, rawY],
  ]) {
    if (!key || !values.length) continue
    if (values.every(scalar)) filters.push(predicate(key, values))
    else reasons.push('non-scalar-filter-value')
  }
  const duplicates =
    matched.length > 1 ? [{ key: column, rowIndices: matched.map(r => r.index), retainedRowIndex: last.index }] : []
  if (duplicates.length) reasons.push('duplicate-observations')
  return {
    chartId,
    source,
    category: { column: spec?.x || null, value: x, rawValues: rawX, timeRange: null, axisGrain: null },
    series: {
      column: null,
      selectedKey: column,
      keys: [column],
      rawValues: [],
      measureColumns: [column],
      other: false,
    },
    cell: {
      x: { column: spec?.x || null, value: x, rawValues: rawX },
      y: { column: spec?.y || null, value: y, rawValues: rawY },
      measureColumn: column,
      wide: !!spec?.wide,
    },
    facet: null,
    filters,
    rowIndices: matched.map(r => r.index),
    retainedRowIndices: last ? [last.index] : [],
    rows: matched.map(r => r.row),
    quality: {
      missing,
      missingSeries: missing ? [column] : [],
      gap: !matched.length,
      partial: false,
      duplicates,
      duplicateResolution: duplicates.length ? 'last' : null,
      aggregation: 'none',
      ambiguous: reasons.length > 0,
      reasons,
    },
    dataset: datasetMetadata(dataset, sourceRows),
  }
}
