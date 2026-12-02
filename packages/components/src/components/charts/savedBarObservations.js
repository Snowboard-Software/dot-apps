import { stackSeries } from './cartesianLayout'

/** Keep repeated source observations inside their existing category and series. */
export function attachBarObservations(series, observations) {
  if (!observations) return series
  const groups = new Map()
  for (const observation of observations) {
    const key = String(observation.x)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(observation)
  }
  return {
    ...series,
    points: series.points.map(point => {
      const items = groups.get(String(point.x))
      if (!items) return point
      const values = items.map(item => item.y).filter(Number.isFinite)
      return { ...point, y: values.length ? values.reduce((sum, value) => sum + value, 0) : null, observations: items }
    }),
  }
}

/**
 * A funnel's piles stand centred on zero, as Plotly lays a funnel about the
 * value axis it hides: a lone bar spans half its value to either side, and a
 * stack its whole category's total. Funnel values are never negative.
 */
function centredPiles(series, stacked) {
  const totals = []
  if (stacked)
    for (const item of series)
      item.points.forEach((point, i) => {
        if (point.y1 != null) totals[i] = Math.max(totals[i] ?? 0, point.y1)
      })
  return series.map(item => ({
    ...item,
    points: item.points.map((point, i) => {
      if (point.y == null) return point
      const half = stacked ? totals[i] / 2 : point.y / 2
      return stacked ? { ...point, y0: point.y0 - half, y1: point.y1 - half } : { ...point, y0: -half, y1: half }
    }),
  }))
}

/**
 * Plotly groups duplicate bars within a trace, but never merges their
 * readings. `centred` lays the piles out as a funnel's (`centredPiles`); a
 * funnel's stages never repeat, so it has no observations to group.
 */
export function savedBarPositions(
  series,
  { stacked = false, signed = false, overlay = false, percent = false, centred = false } = {}
) {
  if (!series.some(item => item.points.some(point => point.observations))) {
    const piled = stacked ? stackSeries(series, { signed, percent }) : series
    return centred ? centredPiles(piled, stacked) : piled
  }
  const globalPositive = new Map(),
    globalNegative = new Map()
  const result = series.map(item => {
    const positive = stacked ? globalPositive : new Map(),
      negative = stacked ? globalNegative : new Map()
    return {
      ...item,
      points: item.points.map(point => {
        const observations = (point.observations || [{ x: point.x, y: point.y }]).map(observation => {
          if (!Number.isFinite(observation.y)) return { ...observation, y0: null, y1: null }
          const accumulator = signed || observation.y >= 0 ? positive : negative
          const y0 = overlay ? 0 : accumulator.get(point.x) || 0
          const y1 = y0 + observation.y
          if (!overlay) accumulator.set(point.x, y1)
          return { ...observation, y0, y1 }
        })
        const span = observations.flatMap(observation => [observation.y0, observation.y1]).filter(Number.isFinite)
        return {
          ...point,
          observations,
          y0: span.length ? Math.min(...span) : null,
          y1: span.length ? Math.max(...span) : null,
        }
      }),
    }
  })
  // Rounded ends belong to the outside of each pile, never its internal seams.
  const endpoints = new Map()
  for (const item of result)
    for (const point of item.points)
      for (const observation of point.observations) {
        if (observation.y0 == null || observation.y0 === observation.y1) continue
        const key = JSON.stringify([stacked ? '' : item.key, point.x, observation.y >= 0])
        const previous = endpoints.get(key)
        if (!previous || (observation.y >= 0 ? observation.y1 >= previous.y1 : observation.y1 <= previous.y1))
          endpoints.set(key, observation)
      }
  const outer = new Set(endpoints.values())
  for (const item of result)
    for (const point of item.points)
      for (const observation of point.observations) observation.outer = overlay || outer.has(observation)
  return result
}
