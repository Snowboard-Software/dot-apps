/** Source-aligned circle paint and size for saved numeric scatter observations. */
import { savedColorValues, savedMarkerColors } from './nativeAnswerColorScale'
import { savedLiteralColor } from './nativeAnswerShapes'
import { savedMarkerShape, markerIsOpen } from '@/components/charts/savedMarkerShape'

const finite = value => typeof value === 'number' && Number.isFinite(value)
const vector = value => (Array.isArray(value) || value?.bdata ? savedColorValues(value) : null)

export function savedMarkerPointStyles(trace, count, fallbackColor) {
  if (!Number.isSafeInteger(count) || count < 1 || count > 10000) return null
  const marker = trace.marker || {},
    plan = savedMarkerColors(trace)
  const symbol = savedMarkerShape(marker)
  if (!symbol) return null
  const color = marker.color == null ? fallbackColor : marker.color
  if (plan ? plan.colors.length !== count : !savedLiteralColor(color)) return null
  const sizes = vector(marker.size),
    opacities = vector(marker.opacity)
  if ((sizes && sizes.length !== count) || (opacities && opacities.length !== count)) return null
  if (
    (marker.size != null && typeof marker.size === 'object' && !sizes) ||
    (marker.opacity != null && typeof marker.opacity === 'object' && !opacities)
  )
    return null
  const size = marker.size ?? 6,
    opacity = marker.opacity ?? 1,
    traceOpacity = trace.opacity ?? 1
  if (
    (!sizes && (!finite(size) || size <= 0)) ||
    (!opacities && (!finite(opacity) || opacity < 0 || opacity > 1)) ||
    !finite(traceOpacity) ||
    traceOpacity <= 0 ||
    traceOpacity > 1
  )
    return null
  const reference = marker.sizeref ?? 1,
    minimum = marker.sizemin ?? 0,
    mode = marker.sizemode ?? 'diameter'
  if (!finite(reference) || reference < 0 || !finite(minimum) || minimum < 0 || !['area', 'diameter'].includes(mode))
    return null
  const line = marker.line || {},
    rawStrokeWidth = line.width ?? 0,
    open = markerIsOpen(symbol),
    strokeWidth = open ? rawStrokeWidth || 1 : rawStrokeWidth
  if (
    !finite(rawStrokeWidth) ||
    rawStrokeWidth < 0 ||
    rawStrokeWidth > 6 ||
    (!open && strokeWidth > 0 && !savedLiteralColor(line.color))
  )
    return null
  const styles = []
  for (let index = 0; index < count; index++) {
    const value = sizes ? sizes[index] : size,
      pointOpacity = opacities ? opacities[index] : opacity
    if (!finite(value) || value < 0 || !finite(pointOpacity) || pointOpacity < 0 || pointOpacity > 1) return null
    // The bundled Plotly bubble-size function receives value / 2. Its
    // sizeref applies to array sizes only; scalar marker.size is a diameter.
    const scaled = sizes ? value / (2 * (reference || 1)) : value / 2
    const radius = sizes ? (value === 0 ? 0 : Math.max(mode === 'area' ? Math.sqrt(scaled) : scaled, minimum)) : scaled
    if (!finite(radius) || radius > 128) return null
    styles.push({
      color: plan ? plan.colors[index] : color,
      symbol,
      radius,
      opacity: pointOpacity * traceOpacity,
      strokeColor: open ? (plan ? plan.colors[index] : color) : strokeWidth > 0 ? line.color : 'none',
      strokeWidth,
      // A scale's paint encodes a value, which a dark card must not relight.
      ...(plan ? { colorScale: true } : {}),
    })
  }
  return styles
}
