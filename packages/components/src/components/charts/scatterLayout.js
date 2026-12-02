import { toNumber } from './cartesianLayout'
import { resolveName } from './heatmapLayout'

/** One observation per input row, including repeated x/y pairs. */
export function scatterObservations(rows, { x, y, size, series, label }) {
  const names = Object.keys(rows[0] || {})
  const wanted = { x, y, size, series, label }
  const columns = Object.fromEntries(
    Object.entries(wanted).map(([key, name]) => [key, name ? resolveName(names, name) : null])
  )
  if (Object.entries(wanted).some(([key, name]) => name && !columns[key])) return { points: [], skipped: rows.length }
  ;({ x, y, size, series, label } = columns)
  const points = []
  let skipped = 0
  for (const [index, row] of rows.entries()) {
    const xv = toNumber(row[x]),
      yv = toNumber(row[y]),
      area = size ? toNumber(row[size]) : null
    if (xv == null || yv == null || (size && (area == null || area < 0))) {
      skipped++
      continue
    }
    points.push({
      key: index,
      x: xv,
      y: yv,
      size: area,
      series: series ? String(row[series] ?? 'Unspecified') : '',
      label: label ? String(row[label] ?? '') : `Observation ${index + 1}`,
      row,
    })
  }
  return { points, skipped }
}

export function numericExtent(values, zero = false, padding = 0.05) {
  if (!values.length) return null
  let lo = Infinity,
    hi = -Infinity
  for (const value of values) {
    lo = Math.min(lo, value)
    hi = Math.max(hi, value)
  }
  if (zero) {
    lo = Math.min(0, lo)
    hi = Math.max(0, hi)
  }
  const pad = lo === hi ? Math.max(Math.abs(lo) * 0.05, 0.5) : (hi - lo) * padding
  // Padding must not introduce a negative range for nonnegative observations
  // (or a positive range for wholly negative ones). Constant zero stays centred.
  const start = lo - (zero && lo === 0 ? 0 : pad)
  const end = hi + pad
  return [lo >= 0 && hi > 0 ? Math.max(0, start) : start, hi <= 0 && lo < 0 ? Math.min(0, end) : end]
}

/** Area is proportional to size; zero is an unfilled anchor, never a positive bubble. */
export const bubbleRadius = (size, maximum, maxRadius = 22) => (maximum > 0 ? maxRadius * Math.sqrt(size / maximum) : 0)

/**
 * The marks that can reach past an end of the `key` axis, as `[value, reach]`
 * pairs (`reach` the px a mark's ink extends from its centre): at each end,
 * a mark is kept only if no mark further out is at least as round, so a
 * cloud of thousands leaves a handful, as Plotly's padded extremes do.
 */
export function markExtremes(marks, key) {
  const sorted = [...marks].sort((a, b) => a[key] - b[key])
  const front = ordered => {
    const kept = []
    for (const mark of ordered) if (mark.reach > (kept.at(-1)?.[1] ?? 0)) kept.push([mark[key], mark.reach])
    return kept
  }
  return [...front(sorted), ...front(sorted.reverse())]
}

/** Exact two-dimensional counts. Every bin retains its original observations. */
export function scatterBins(points, xDomain, yDomain, width = 400, height = 240, seriesOrder = []) {
  if (!xDomain || !yDomain) return []
  const [x0, x1] = xDomain,
    [y0, y1] = yDomain
  if (!(x1 > x0 && y1 > y0)) return []
  const columns = Math.max(1, Math.min(60, Math.floor(width / 12)))
  const rows = Math.max(1, Math.min(45, Math.floor(height / 12)))
  const dx = (x1 - x0) / columns,
    dy = (y1 - y0) / rows
  const bins = new Map()
  for (const point of points) {
    const col = Math.min(columns - 1, Math.max(0, Math.floor((point.x - x0) / dx)))
    const row = Math.min(rows - 1, Math.max(0, Math.floor((point.y - y0) / dy)))
    const key = `bin-${row}-${col}`
    let bin = bins.get(key)
    if (!bin) {
      bin = {
        key,
        col,
        row,
        x0: x0 + col * dx,
        x1: x0 + (col + 1) * dx,
        y0: y0 + row * dy,
        y1: y0 + (row + 1) * dy,
        points: [],
      }
      bins.set(key, bin)
    }
    bin.points.push(point)
  }
  const rank = new Map(seriesOrder.map((name, index) => [name, index]))
  return [...bins.values()]
    .sort((a, b) => a.row - b.row || a.col - b.col)
    .map(bin => {
      const counts = new Map()
      for (const point of bin.points) counts.set(point.series, (counts.get(point.series) || 0) + 1)
      let offset = 0
      const series = [...counts]
        .sort(([a], [b]) => (rank.get(a) ?? Infinity) - (rank.get(b) ?? Infinity))
        .map(([name, count]) => {
          const part = { name, count, offset: offset / bin.points.length, share: count / bin.points.length }
          offset += count
          return part
        })
      return { ...bin, series }
    })
}
