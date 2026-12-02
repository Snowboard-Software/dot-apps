/** Private saved marker shapes. The source symbol identifies the same observations in marks and legends. */
const symbols = ['circle', 'square', 'diamond', 'triangle-up']
const openLines = ['line-ew', 'line-ns']
const aliases = new Map([
  [0, 'circle'],
  [1, 'square'],
  [2, 'diamond'],
  [5, 'triangle-up'],
  [100, 'circle-open'],
  [101, 'square-open'],
  [102, 'diamond-open'],
  [105, 'triangle-up-open'],
  [141, 'line-ew-open'],
  [142, 'line-ns-open'],
])
export function savedMarkerSymbol(value) {
  if (value == null) return 'circle'
  return typeof value === 'number'
    ? aliases.get(value) || null
    : typeof value === 'string' &&
        (symbols.includes(value) ||
          (value.endsWith('-open') && [...symbols, ...openLines].includes(markerBaseSymbol(value))))
      ? value
      : null
}
export const markerBaseSymbol = symbol => (typeof symbol === 'string' ? symbol.replace(/-open$/, '') : symbol)
export const markerIsOpen = symbol => typeof symbol === 'string' && symbol.endsWith('-open')
export function savedMarkerShape(marker = {}) {
  if (
    (marker.angle != null && marker.angle !== 0) ||
    (marker.standoff != null && marker.standoff !== 0) ||
    (marker.angleref != null && marker.angleref !== 'up')
  )
    return null
  return savedMarkerSymbol(marker.symbol)
}
export function markerInkRadius(symbol, radius) {
  symbol = markerBaseSymbol(symbol)
  return (
    radius *
    (symbol === 'diamond' ? 1.3 : symbol === 'triangle-up' ? 2 / Math.sqrt(3) : openLines.includes(symbol) ? 1.4 : 1)
  )
}
/** The bundled Plotly scalar path dimensions, without rotation or standoff. */
export function markerShapePath(symbol, radius) {
  symbol = markerBaseSymbol(symbol)
  const rounded = value => Math.round(value * 100) / 100
  const r = rounded(radius)
  if (openLines.includes(symbol)) {
    const reach = rounded(radius * 1.4)
    return symbol === 'line-ew' ? `M${reach},0H-${reach}` : `M0,${reach}V-${reach}`
  }
  if (symbol === 'square') return `M${r},${r}H-${r}V-${r}H${r}Z`
  if (symbol === 'diamond') {
    const d = rounded(radius * 1.3)
    return `M${d},0L0,${d}L-${d},0L0,-${d}Z`
  }
  if (symbol === 'triangle-up') {
    const t = rounded((radius * 2) / Math.sqrt(3)),
      half = rounded(radius / 2)
    return `M-${t},${half}H${t}L0,-${r}Z`
  }
  return null
}
/**
 * A marker as the one SVG element it is drawn with, `{ tag, attrs }`: a
 * `<circle>`, or a `<path>` of the symbol's shape. `marker` holds the symbol,
 * centre and radius, and the element's own attributes, which keep their order
 * ahead of the geometry. An open symbol draws its outline in its fill and
 * still takes the pointer over its hollow middle. Marks draw these elements
 * rather than mounting a component per marker, since a scatter has thousands.
 */
export function markerElement({ symbol = 'circle', x = 0, y = 0, radius, ...attrs }) {
  if (markerIsOpen(symbol)) {
    const style = attrs.style || {}
    attrs.style = {
      ...style,
      fill: 'none',
      pointerEvents: 'all',
      stroke: style.fill ?? attrs.fill ?? 'currentColor',
      strokeWidth: Number.parseFloat(style.strokeWidth ?? attrs['stroke-width']) || 1,
    }
  }
  return markerBaseSymbol(symbol) === 'circle'
    ? { tag: 'circle', attrs: { ...attrs, cx: x, cy: y, r: radius } }
    : { tag: 'path', attrs: { ...attrs, d: markerShapePath(symbol, radius), transform: `translate(${x} ${y})` } }
}
