import { listOf } from './chartProps'

/** Resolve the existing combo roles before any stacking or axis planning. */
export function comboSeriesRoles(series, { bars, lines, right, longFormat = false } = {}) {
  if (!series.length) return { series: [] }
  const fold = value => String(value ?? '').toLowerCase()
  const unknown = []
  const keysFor = raw => {
    const keys = new Set()
    for (const token of listOf(raw)) {
      const hits = series.filter(s => fold(s.name) === fold(token) || fold(s.key) === fold(token))
      if (!hits.length) unknown.push(token)
      for (const s of hits) keys.add(s.key)
    }
    return keys
  }
  const barred = keysFor(bars)
  const lined = keysFor(lines)
  const onRight = keysFor(right)
  if (unknown.length)
    return {
      series: [],
      message: `Nothing to draw: no series here is named ${unknown.join(', ')}. This chart has: ${series.map(s => s.name).join(', ')}.`,
    }
  const both = series.filter(s => barred.has(s.key) && lined.has(s.key)).map(s => s.name)
  if (both.length)
    return {
      series: [],
      message: `Nothing to draw: ${both.join(', ')} is named as both a bar and a line. Name it once.`,
    }
  if (onRight.size === series.length)
    return {
      series: [],
      message: 'Nothing to draw: every series is on the right axis. Leave at least one on the left.',
    }
  const kindOf = (s, index) => {
    if (barred.has(s.key)) return 'bar'
    if (lined.has(s.key)) return 'line'
    if (barred.size) return 'line'
    if (lined.size) return 'bar'
    return longFormat || index === 0 ? 'bar' : 'line'
  }
  return {
    series: series.map((s, index) => ({
      ...s,
      kind: kindOf(s, index),
      axis: onRight.has(s.key) ? 'right' : undefined,
    })),
  }
}
