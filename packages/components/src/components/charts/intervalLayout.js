export const CHART_INTERVAL = Symbol('dotChartInterval')
import { buildSeries, resolveCartesianColumns, toNumber } from './cartesianLayout'
import { resolveName } from './heatmapLayout'

/** Bounds follow the same x/series identity and duplicate-row rule as the marks. */
export function intervalSeries(rows, { x, y, series, lower, upper, xType = 'auto', coordinateAxis = null }) {
  const names = Object.keys(rows[0] || {})
  const spec = resolveCartesianColumns(rows, null, { x, y, series })
  const lo = resolveName(names, lower),
    hi = resolveName(names, upper)
  if (!spec || !lo || !hi) return new Map()
  const built = buildSeries(rows, spec, { xType, coordinateAxis })
  const lows = buildSeries(rows, { ...spec, ys: [lo] }, { xType, coordinateAxis })
  const highs = buildSeries(rows, { ...spec, ys: [hi] }, { xType, coordinateAxis })
  return new Map(
    built.series.map((s, i) => [
      s.key,
      new Map(
        s.points.map((p, j) => {
          const lower = toNumber(lows.series[i]?.points[j]?.y),
            upper = toNumber(highs.series[i]?.points[j]?.y)
          return [p.x, lower != null && upper != null && lower <= upper ? { lower, upper } : null]
        })
      ),
    ])
  )
}

/** Separate runs at missing/reversed bounds; never bridge an unknown interval. */
export function intervalRuns(points) {
  const runs = []
  let run = []
  for (const point of points) {
    if (point) run.push(point)
    else if (run.length) {
      runs.push(run)
      run = []
    }
  }
  if (run.length) runs.push(run)
  return runs
}
