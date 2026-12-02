import { attachBarObservations, savedBarPositions } from './savedBarObservations'
import { resolveName } from './heatmapLayout'
import { buildSeries, fillTimeGaps, resolveCartesianColumns, domainOf, toNumber } from './cartesianLayout'
import { nativeChartKind, truthy } from './chartProps'
import { scatterObservations, numericExtent } from './scatterLayout'
import { intervalSeries } from './intervalLayout'
import { resolvePercentFmt } from './format'
import { comboSeriesRoles } from './comboLayout'
import { positiveLogDomain } from './scales'

// Shared panel domains include every source reading, even at repeated x.
const savedObservations = (series, style) =>
  style?.lineObservations
    ? { ...series, points: style.lineObservations }
    : attachBarObservations(series, style?.observations)

export const CHART_FACET = Symbol('dotChartFacet')
export const MAX_FACETS = 12

/**
 * Whether two readings hold the same values: the same primitive or object,
 * or arrays, plain objects and Maps whose members hold the same values. A
 * grid keeps a panel's props while they compare equal, so a panel lays out
 * again only when something it draws from changed.
 */
export function equalValues(a, b) {
  if (Object.is(a, b)) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => equalValues(v, b[i]))
  if (a instanceof Map)
    return b instanceof Map && a.size === b.size && [...a].every(([key, v]) => b.has(key) && equalValues(v, b.get(key)))
  if (Object.getPrototypeOf(a) !== Object.prototype || Object.getPrototypeOf(b) !== Object.prototype) return false
  const keys = Object.keys(a)
  return (
    keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && equalValues(a[key], b[key]))
  )
}

function widenIntervalDomain(domain, rows, attrs, hiddenKeys) {
  let hasValues = false
  for (const [key, points] of intervalSeries(rows, {
    ...attrs,
    xType: attrs['x-type'] || 'auto',
    coordinateAxis: attrs['saved-axes']?.category,
  })) {
    if (hiddenKeys.has(key)) continue
    for (const bounds of points.values()) {
      if (!bounds) continue
      hasValues = true
      domain[0] = Math.min(domain[0], bounds.lower)
      domain[1] = Math.max(domain[1], bounds.upper)
    }
  }
  return hasValues
}

/** Private saved panels can use different native roles and measure formats. */
export function savedPanelPlan(chart, hidden = []) {
  if (chart.attrs.type === 'metric') return { panels: [], series: [], hasValues: false }
  const field = '__dot_saved_panel__'
  const attrs = { ...chart.attrs, facet: field }
  const rows = chart.dataset.rows.map(row => ({ ...row, [field]: 'panel' }))
  const plan = facetPlan(rows, attrs, hidden)
  if (nativeChartKind(attrs) !== 'combo' || plan.refusal) return plan
  const spec = resolveCartesianColumns(rows, chart.dataset.columns, attrs)
  const kit = buildSeries(rows, spec, {
    xType: attrs['x-type'] || 'auto',
    coordinateAxis: attrs['saved-axes']?.category,
  })
  const roles = comboSeriesRoles(kit.series, { ...attrs, longFormat: !!spec?.series })
  if (roles.message) return { ...plan, series: [], refusal: roles.message }
  const visible = roles.series
    .filter(series => !hidden.includes(series.key))
    .map(series => savedObservations(series, attrs['saved-series-styles']?.[series.name]))
  const left = visible.filter(series => series.axis !== 'right')
  const right = visible.filter(series => series.axis === 'right')
  const bars = left.filter(series => series.kind === 'bar')
  const stacked = truthy(attrs.stacked)
  const plotted = [
    ...savedBarPositions(bars, {
      stacked,
      signed: attrs['saved-stack-mode'] === 'signed',
      overlay: attrs['saved-bar-mode'] === 'overlay',
    }),
    ...left.filter(series => series.kind !== 'bar'),
  ]
  const yDomain = domainOf(plotted, { stacked, zero: bars.length > 0 || truthy(attrs['y-zero']) })
  const rightBars = right.filter(series => series.kind === 'bar')
  const rightPlotted = [
    ...savedBarPositions(rightBars, {
      stacked,
      signed: attrs['saved-stack-mode'] === 'signed',
      overlay: attrs['saved-bar-mode'] === 'overlay',
    }),
    ...right.filter(series => series.kind !== 'bar'),
  ]
  const rightDomain = domainOf(rightPlotted, {
    stacked,
    zero: rightBars.length > 0 || attrs['saved-axes']?.right?.zero || truthy(attrs['right-zero']),
  })
  const hasBounds =
    attrs.interval &&
    widenIntervalDomain(yDomain, rows, attrs, new Set([...hidden, ...right.map(series => series.key)]))
  const rightBounds =
    attrs.interval &&
    widenIntervalDomain(rightDomain, rows, attrs, new Set([...hidden, ...left.map(series => series.key)]))
  return {
    ...plan,
    hasBars: roles.series.some(series => series.kind === 'bar'),
    yDomain,
    rightDomain,
    // Settled over every series, hidden ones included, as `facetPlan` does:
    // a legend click must not switch a panel between ratio and units.
    fmt: resolvePercentFmt(
      attrs.fmt,
      roles.series.filter(series => series.axis !== 'right').flatMap(series => series.points.map(point => point.y))
    ),
    rightFmt: resolvePercentFmt(
      attrs['right-fmt'],
      roles.series.filter(series => series.axis === 'right').flatMap(series => series.points.map(point => point.y))
    ),
    hasRightValues: !!rightBounds || right.some(series => series.points.some(point => Number.isFinite(point.y))),
    hasValues: !!hasBounds || plotted.some(series => series.points.some(point => Number.isFinite(point.y))),
  }
}

/**
 * The linked axis group a saved panel's 'category' or 'value' ruler belongs
 * to. A horizontal panel's value ruler runs along its x axis, so xGroup and
 * yGroup only stand in for panels that name no role groups.
 */
export const savedGroup = (panel, role) => panel[`${role}Group`] ?? panel[role === 'category' ? 'xGroup' : 'yGroup']

// The side of the plot each saved-axes role draws its ruler on. A saved grid
// has one orientation; a horizontal chart's right axis is not linked.
const RULER_SIDES = {
  v: { category: 'bottom', left: 'left', right: 'right' },
  h: { category: 'left', left: 'bottom' },
}

/**
 * The tick labels a saved grid draws back once it has fewer columns than its
 * source. A source grid hides a ruler that a linked peer draws for it: a peer
 * in the same row for a y ruler, in the same column for an x ruler, on the
 * same physical axis with the same ticks. Reflow moves that peer to another
 * rendered row or column, so the panel draws the ruler itself, unless its
 * rendered neighbour on the ruler's side (left, right or below) is a linked
 * peer that still draws it or stands in for it. A ruler no peer draws stays
 * hidden, as the source chose. Returns one set of saved-axes roles per panel.
 */
export function restoredRulers(panels, plans, columns) {
  const restored = panels.map(() => new Set())
  const orientation = panels[0]?.chart.attrs.orientation === 'h' ? 'h' : 'v'
  for (const [role, side] of Object.entries(RULER_SIDES[orientation])) {
    const axisOf = panel => panel.chart.attrs['saved-axes']?.[role]
    const draws = panel => axisOf(panel)?.visible !== false && axisOf(panel)?.tickLabels !== false
    const group = panel =>
      role === 'right' ? panel.rightValueGroup : savedGroup(panel, role === 'category' ? 'category' : 'value')
    const line = panel => (side === 'bottom' ? panel.column : panel.row)
    const ruler = (panel, index) =>
      JSON.stringify([
        Object.fromEntries(
          Object.entries(axisOf(panel)).filter(([field]) => !['title', 'visible', 'tickLabels'].includes(field))
        ),
        role === 'category' ? panel.categoryPlan || { xs: plans[index].xs, timeX: plans[index].timeX } : null,
      ])
    const linked = (index, other) =>
      other !== index &&
      axisOf(panels[other]) &&
      axisOf(panels[other]).visible !== false &&
      line(panels[other]) === line(panels[index]) &&
      group(panels[other]) === group(panels[index]) &&
      ruler(panels[other], other) === ruler(panels[index], index)
    const neighbour = index => {
      const column = index % columns
      if (side === 'left') return column > 0 ? index - 1 : null
      if (side === 'right') return column < columns - 1 && index + 1 < panels.length ? index + 1 : null
      return index + columns < panels.length ? index + columns : null
    }
    // Walk from the side that draws the ruler, so each neighbour is settled first.
    const covered = new Set()
    const order = panels.map((_, index) => index)
    for (const index of side === 'left' ? order : order.reverse()) {
      const panel = panels[index]
      if (!axisOf(panel) || axisOf(panel).visible === false || group(panel) == null) continue
      if (draws(panel)) covered.add(index)
      else if (!Number.isInteger(panel.row) || !Number.isInteger(panel.column)) continue
      else if (covered.has(neighbour(index)) && linked(index, neighbour(index))) covered.add(index)
      else if (order.some(other => linked(index, other) && draws(panels[other]))) {
        restored[index].add(role)
        covered.add(index)
      }
    }
  }
  return restored
}

export function partitionFacets(rows, column) {
  let resolved = resolveName(Object.keys(rows[0] || {}), column)
  if (!resolved) {
    for (const row of rows) {
      resolved = resolveName(Object.keys(row), column)
      if (resolved) break
    }
  }
  if (!resolved) return []
  const groups = new Map()
  for (const row of rows) {
    const raw = row[resolved]
    const key = raw == null ? 'null' : `${typeof raw}:${String(raw)}`
    if (!groups.has(key))
      groups.set(key, {
        key,
        value: raw ?? null,
        rawValues: new Set(),
        column: resolved,
        name: raw == null ? '(blank)' : String(raw),
        rows: [],
      })
    const group = groups.get(key)
    group.rawValues.add(raw)
    group.rows.push(row)
  }
  return [...groups.values()].map(group => ({ ...group, rawValues: [...group.rawValues] }))
}

/** Reindex panels against one x union; never manufacture a zero for an absent reading. */
export function alignFacetKit(kit, shared) {
  if (!shared?.xs) return kit
  return {
    ...kit,
    xs: shared.xs,
    timeX: shared.timeX,
    xGrain: shared.xGrain,
    series: kit.series.map(series => {
      const points = new Map(series.points.map(p => [p.x, p]))
      return { ...series, points: shared.xs.map(x => points.get(x) || { x, y: null }) }
    }),
  }
}

/** Compute each panel first: pooling rows would overwrite repeated x/series across facets. */
export function facetPlan(rows, attrs, hidden = []) {
  const panels = partitionFacets(rows, attrs.facet)
  if (!panels.length || panels.length > MAX_FACETS) return { panels, series: [] }
  const hiddenKeys = new Set(hidden)
  const kind = nativeChartKind(attrs)
  if (['bar', 'line'].includes(kind) && (!attrs.x || !attrs.y))
    return { panels, series: [], refusal: 'Specify x and y columns for consistent panel roles.' }
  if (kind === 'scatter') {
    const all = scatterObservations(rows, attrs).points
    const points = all.filter(p => !hiddenKeys.has(p.series))
    const series = [...new Set(all.map(p => p.series))].map(key => ({ key, name: key }))
    return {
      panels,
      series,
      xDomain: numericExtent(
        points.map(p => p.x),
        !!attrs['saved-axes']?.category?.coordinate?.zero,
        0.1
      ),
      yDomain: numericExtent(
        points.map(p => p.y),
        !!attrs['saved-axes']?.left?.coordinate?.zero,
        0.1
      ),
      sizeFmt: resolvePercentFmt(
        attrs['size-fmt'],
        all.map(p => p.size)
      ),
      maxSize: all.reduce((max, p) => Math.max(max, p.size || 0), 0),
      fmt: resolvePercentFmt(
        attrs.fmt,
        all.map(p => p.y)
      ),
      xFmt: resolvePercentFmt(
        attrs['x-fmt'],
        all.map(p => p.x)
      ),
      hasValues: points.length > 0,
      timeX: false,
      percent: false,
    }
  }
  const xType = attrs['x-type'] || 'auto'
  const coordinateAxis = attrs['saved-axes']?.category
  const withGaps = kit =>
    attrs['saved-series-styles']
      ? {
          ...kit,
          series: kit.series.map(series => savedObservations(series, attrs['saved-series-styles'][series.name])),
        }
      : fillTimeGaps(kit)
  const kits = panels.map(panel =>
    withGaps(buildSeries(panel.rows, resolveCartesianColumns(panel.rows, null, attrs), { xType, coordinateAxis }))
  )
  const nonempty = kits.filter(kit => kit.xs.length)
  if (nonempty.some(kit => kit.timeX) && nonempty.some(kit => !kit.timeX))
    return { panels, series: [], refusal: 'Facet panels mix dates and categories. Use one consistent x-axis type.' }
  const timeX = nonempty.every(kit => kit.timeX)
  const xs = [...new Set(kits.flatMap(kit => kit.xs))]
  if (timeX || (xType !== 'category' && xs.every(x => toNumber(x) != null))) xs.sort((a, b) => Number(a) - Number(b))
  const globalKit = buildSeries(rows, resolveCartesianColumns(rows, null, attrs), { xType, coordinateAxis })
  if (!timeX && ['asc', 'desc'].includes(attrs.sort)) {
    const totals = new Map(xs.map(x => [x, 0]))
    for (const kit of kits)
      for (const series of kit.series)
        for (const point of series.points) totals.set(point.x, totals.get(point.x) + (point.y || 0))
    xs.sort((a, b) => (totals.get(a) - totals.get(b)) * (attrs.sort === 'asc' ? 1 : -1))
  }
  const aligned = withGaps({ ...globalKit, xs, series: [{ key: 'extent', points: xs.map(x => ({ x, y: 1 })) }] })
  const series = [...new Map(kits.flatMap(kit => kit.series.map(s => [s.key, { key: s.key, name: s.name }]))).values()]
  const mode =
    attrs.mode ||
    (attrs.type === 'stacked-bar-100' ? 'stacked-100' : attrs.type === 'stacked-bar' ? 'stacked' : 'grouped')
  const percent = kind === 'bar' && mode === 'stacked-100'
  const stacked =
    kind === 'bar'
      ? ['stacked', 'stacked-100'].includes(mode)
      : (attrs.type === 'area' || truthy(attrs.area)) && truthy(attrs.stacked)
  const plotted = kits.flatMap(kit => {
    const visible = kit.series.filter(s => !hiddenKeys.has(s.key))
    const source = stacked ? alignFacetKit({ ...kit, series: visible }, aligned).series : visible
    return savedBarPositions(source, {
      stacked,
      percent,
      signed: attrs['saved-stack-mode'] === 'signed',
      overlay: attrs['saved-bar-mode'] === 'overlay',
    })
  })
  const yDomain =
    attrs['saved-axes']?.left?.scale === 'log'
      ? positiveLogDomain(plotted.flatMap(series => series.points.map(point => point.y)))
      : domainOf(plotted, {
          stacked,
          zero: kind === 'bar' || attrs.type === 'area' || truthy(attrs.area) || truthy(attrs['y-zero']),
        })
  let hasValues = plotted.some(series => series.points.some(point => Number.isFinite(point.y)))
  if (attrs.interval && !percent) {
    for (const panel of panels) {
      if (widenIntervalDomain(yDomain, panel.rows, attrs, hiddenKeys)) hasValues = true
    }
  }
  return {
    panels,
    series,
    percent,
    xs: aligned.xs,
    timeX,
    xGrain: aligned.xGrain,
    yDomain,
    hasValues,
    fmt: resolvePercentFmt(
      attrs.fmt,
      kits.flatMap(kit => kit.series.flatMap(s => s.points.map(p => p.y)))
    ),
  }
}
