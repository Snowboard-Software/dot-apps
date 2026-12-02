/**
 * A KPI tile's trend, laid out: the line (smoothed, broken over a missing
 * period), the comparison line, the high and low, the target and the tick row,
 * in the pixels of the box it draws in. Pure, so `KpiMetric` only measures the
 * box and reads the result.
 */
import { DAY_MS, periodInstant, periodTickLabels } from './format'
import { grainOfGap } from './scales'
import { measureText } from './textMeasure'

// Room the trend keeps above its highest point and below its lowest.
const SPARK_PAD_TOP = 16
const SPARK_PAD_BOTTOM = 18

// Catmull-Rom -> cubic bezier. The tension is low on purpose: a little rounded
// at the turning points, without bowing the segments between them.
function smoothPath(pts, tension = 0.55) {
  if (!pts.length) return ''
  if (pts.length < 3) return `M${pts.map(p => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' L')}`
  let d = `M${pts[0].x.toFixed(2)},${pts[0].y.toFixed(2)}`
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i]
    const p1 = pts[i]
    const p2 = pts[i + 1]
    const p3 = pts[i + 2] || p2
    const c1x = p1.x + ((p2.x - p0.x) / 6) * tension
    const c1y = p1.y + ((p2.y - p0.y) / 6) * tension
    const c2x = p2.x - ((p3.x - p1.x) / 6) * tension
    const c2y = p2.y - ((p3.y - p1.y) / 6) * tension
    d += ` C${c1x.toFixed(2)},${c1y.toFixed(2)} ${c2x.toFixed(2)},${c2y.toFixed(2)} ${p2.x.toFixed(2)},${p2.y.toFixed(2)}`
  }
  return d
}

// Regular steps from the first period with the LAST period pinned, so the one
// odd gap sits at the freshest edge (Jul, Oct, Jan, Apr … Jun), not mid-run.
function tickIndices(n, wanted) {
  const step = Math.max(1, Math.round((n - 1) / (wanted - 1)))
  const idxs = []
  for (let i = 0; i < n - 1 && idxs.length < wanted - 1; i += step) idxs.push(i)
  if (n - 1 - idxs[idxs.length - 1] < step / 2) idxs.pop()
  idxs.push(n - 1)
  return idxs
}

// The whole series decides how its periods read AND where they sit: median gap
// between parseable period timestamps -> hour/day/week/month/quarter/year (the
// time axis' own `grainOfGap`), and when every period parses, `ts` lets x be
// positioned time-true instead of by index (a series missing February should
// show the hole, not paper over it). It takes its own median gap, between
// neighbouring rows, because the breaks below measure each row's gap by it.
function seriesTime(points) {
  const all = points.map(p => (Number.isFinite(p.timestamp) ? p.timestamp : periodInstant(p.order)))
  const parsed = all.filter(Number.isFinite)
  if (parsed.length < 2) return { gran: null, ts: null, gapDays: 0 }
  const gaps = parsed
    .slice(1)
    .map((t, i) => (t - parsed[i]) / DAY_MS)
    .filter(g => g > 0)
  if (!gaps.length) return { gran: null, ts: null, gapDays: 0 }
  const gap = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)]
  const monotonic = all.every(Number.isFinite) && all[all.length - 1] > all[0]
  return { gran: grainOfGap(gap), ts: monotonic ? all : null, gapDays: gap }
}

// Periods read as the kit's time axis prints them (`formatPeriod`). An order
// is read as its text, the way `periodInstant` reads it, so a year column
// of numbers labels 2021 rather than a millisecond after 1970.
export const periodText = order => String(order)

// The tick row, measured in the font it draws in: the labels stay inside the
// chart, a gap of one em apart. A year makes them longer, so a tile without
// room for every one drops inner ticks before the year: two ticks a season
// apart read as months (`Jan 2025`, `Oct 2026`). With no room for a pair it
// keeps the latest period alone, named as that pair would have named it.
function tickRow(points, gran, xAt, chartW, wanted, tick) {
  const n = points.length
  const row = idxs => {
    const texts = periodTickLabels(
      idxs.map(i => periodText(points[i].order)),
      gran
    )
    return idxs.map((i, k) => {
      const x = xAt(i)
      const w = measureText(texts[k], tick.font)
      const align = i === 0 ? 'start' : k === idxs.length - 1 ? 'end' : 'center'
      const [left, right] = align === 'start' ? [x, x + w] : align === 'end' ? [x - w, x] : [x - w / 2, x + w / 2]
      return { x, text: texts[k], align, left, right }
    })
  }
  const fits = ticks =>
    ticks.every((t, k) => t.left >= 0 && t.right <= chartW && (k === 0 || t.left >= ticks[k - 1].right + tick.gap))
  for (let count = Math.min(n, wanted); count >= 2; count--) {
    const ticks = row(tickIndices(n, count))
    if (fits(ticks)) return ticks
  }
  const latest = row([0, n - 1]).slice(1)
  return fits(latest) ? latest : []
}

/**
 * The trend of `series` drawn in a `width` x `height` box. `wide` gives the
 * tick row room for five periods rather than three; `formatBound` prints the
 * high and low; `tick` is the tick row's `{ font, gap }`; `mini` draws the
 * bare line of a compact tile; `target` is the goal's value, or null.
 */
export function buildSpark(series, { width, height, wide, formatBound, tick, mini = false, target = null }) {
  const { points, n, hasCompare } = series
  const { gran, ts, gapDays } = seriesTime(points)
  const ys = points.map(p => p.y)
  const domain = hasCompare ? ys.concat(points.map(p => p.prev).filter(v => v != null)) : ys
  const dataMin = Math.min(...domain)
  const dataMax = Math.max(...domain)
  const min = target == null ? dataMin : Math.min(dataMin, target)
  const max = target == null ? dataMax : Math.max(dataMax, target)
  const span = ts ? ts[n - 1] - ts[0] : 0
  const xAt = ts && span > 0 ? i => ((ts[i] - ts[0]) / span) * width : i => (i / (n - 1)) * width
  const padTop = mini ? 6 : SPARK_PAD_TOP
  const padBottom = mini ? 6 : SPARK_PAD_BOTTOM
  const yAt = v =>
    max === min ? height / 2 : height - padBottom - ((v - min) / (max - min)) * (height - padTop - padBottom)
  const targetY = target == null ? null : yAt(target)

  const pts = points.map((p, i) => ({ x: xAt(i), y: yAt(p.y), prevY: p.prev == null ? null : yAt(p.prev) }))

  // A missing period breaks the line into segments instead of being bridged:
  // the hole is data too. Threshold: ~1.75x the series' own cadence.
  const broken = i => !series.connectGaps && ts && gapDays > 0 && (ts[i] - ts[i - 1]) / DAY_MS > gapDays * 1.75
  const segments = []
  let seg = [pts[0]]
  for (let i = 1; i < n; i++) {
    if (broken(i)) {
      segments.push(seg)
      seg = []
    }
    seg.push(pts[i])
  }
  segments.push(seg)
  const pathOf = segs =>
    segs
      .filter(sg => sg.length)
      .map(sg => (series.linear ? `M${sg.map(p => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' L')}` : smoothPath(sg)))
      .join(' ')

  const prevSegments = []
  let prevSeg = []
  for (let i = 0; i < n; i++) {
    if (pts[i].prevY == null || (prevSeg.length && broken(i))) {
      if (prevSeg.length) prevSegments.push(prevSeg)
      prevSeg = []
    }
    if (pts[i].prevY != null) prevSeg.push({ x: pts[i].x, y: pts[i].prevY })
  }
  if (prevSeg.length) prevSegments.push(prevSeg)

  // Bounds label the data envelope; the target owns its separate labelled line.
  // Mini tiles are pure sparklines: no envelope, no ticks; hover is the axis.
  const bounds = mini
    ? []
    : dataMax === dataMin
      ? [{ y: yAt(dataMax), text: formatBound(dataMax), kind: 'max' }]
      : [
          { y: yAt(dataMax), text: formatBound(dataMax), kind: 'max' },
          { y: yAt(dataMin), text: formatBound(dataMin), kind: 'min' },
        ]
  const visibleBounds = bounds.filter(b => {
    if (targetY == null) return true
    if (b.y === targetY) return false
    // Keep labels out of the target line and avoid stacking high/low labels
    // when a distant goal compresses a nearly flat series into a few pixels.
    b.labelBelow = b.kind === 'max' && b.y > targetY && b.y - targetY < 18
    return b.kind !== 'max' || dataMax === dataMin || yAt(dataMin) - b.y >= 24
  })

  return {
    w: width,
    height,
    gran,
    path: pathOf(segments),
    comparePath: hasCompare ? pathOf(prevSegments) : '',
    hasCompare,
    bounds: visibleBounds,
    targetY,
    min,
    max,
    // A metric crossing zero gets its baseline marked; min/max alone can't show it.
    zeroY: min < 0 && max > 0 ? yAt(0) : null,
    latest: pts[n - 1],
    pts,
    ticks: mini ? [] : tickRow(points, gran, xAt, width, wide ? 5 : 3, tick),
  }
}
