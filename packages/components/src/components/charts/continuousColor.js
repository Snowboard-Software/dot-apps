/** A bounded continuous color ruler shared by saved heatmap cells and their key. */
import { color as parseColor } from 'd3-color'

export function continuousColorStops(stops) {
  if (!Array.isArray(stops) || stops.length < 2 || stops.length > 64) return null
  const result = []
  for (const stop of stops) {
    if (
      !Array.isArray(stop) ||
      stop.length !== 2 ||
      !Number.isFinite(stop[0]) ||
      stop[0] < 0 ||
      stop[0] > 1 ||
      (result.length && stop[0] < result.at(-1)[0]) ||
      typeof stop[1] !== 'string' ||
      stop[1].length > 120
    )
      return null
    const rgb = parseColor(stop[1])?.rgb()
    // Translucent colors need contrast against the actual card background.
    if (!rgb || rgb.opacity !== 1 || ![rgb.r, rgb.g, rgb.b].every(Number.isFinite)) return null
    result.push([stop[0], rgb.formatRgb()])
  }
  return result[0][0] === 0 && result.at(-1)[0] === 1 ? result : null
}

export function continuousColorScale({ min, max, stops }) {
  const normalized = continuousColorStops(stops)
  if (!normalized || !Number.isFinite(min) || !Number.isFinite(max) || !Number.isFinite(max - min) || max <= min)
    return null
  const colors = normalized.map(([at, color]) => [at, parseColor(color).rgb()])
  return value => {
    const position = Math.max(0, Math.min(1, (value - min) / (max - min)))
    let index = 0
    // Equal stops express a threshold. Select the right-hand color at it.
    while (index < colors.length - 2 && position >= colors[index + 1][0]) index++
    const [start, from] = colors[index],
      [end, to] = colors[index + 1]
    const t = end === start ? 0 : (position - start) / (end - start)
    return `rgb(${['r', 'g', 'b'].map(key => Math.round(from[key] + (to[key] - from[key]) * t)).join(', ')})`
  }
}
