/** Corner radius in SVG pixels, before each mark clamps it to its dimensions. */
export const DEFAULT_CHART_RADIUS = 6
const MAX_CHART_RADIUS = 24
export const CHART_RADIUS = Symbol('chart-radius')
export function chartRadius(value) {
  return Number.isFinite(value) && value >= 0 ? Math.min(value, MAX_CHART_RADIUS) : DEFAULT_CHART_RADIUS
}

const num = n => Math.round(n * 100) / 100

/** A path through `points`, closed when asked, drawn to the hundredth of a pixel a mark's outline is. */
export function polylinePath(points, closed = false) {
  return points.map(([x, y], i) => `${i ? 'L' : 'M'}${num(x)} ${num(y)}`).join('') + (closed ? 'Z' : '')
}

/**
 * A rectangle path with only the named corners (`tl`, `tr`, `br`, `bl`)
 * rounded, one radius for both axes of each, clamped to half the shorter
 * side: SVG would clamp a rect's rx and ry apart and draw a short, wide mark
 * as an ellipse. A bar's foot on its baseline is one of the square ones.
 */
export function roundedRect(x, y, w, h, r, corners) {
  const R = Math.max(0, Math.min(r, w / 2, h / 2))
  const at = c => (corners.includes(c) ? R : 0)
  const [tl, tr, br, bl] = [at('tl'), at('tr'), at('br'), at('bl')]
  // A square corner needs no arc: the lines on either side already meet there.
  const arc = (rr, px, py) => (rr ? `A${num(rr)} ${num(rr)} 0 0 1 ${num(px)} ${num(py)}` : '')
  return [
    `M${num(x + tl)} ${num(y)}`,
    `L${num(x + w - tr)} ${num(y)}`,
    arc(tr, x + w, y + tr),
    `L${num(x + w)} ${num(y + h - br)}`,
    arc(br, x + w - br, y + h),
    `L${num(x + bl)} ${num(y + h)}`,
    arc(bl, x, y + h - bl),
    `L${num(x)} ${num(y + tl)}`,
    arc(tl, x + tl, y),
    'Z',
  ].join('')
}
