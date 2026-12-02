import { savedCategoryOrder } from './nativeAnswerCategories'
import { savedDateValue } from './nativeAnswerFormatting'

/** Private saved-figure references retain both their axis owner and space. */
export function savedAxisRef(value, axis, defaultRef = axis) {
  const ref = value ?? defaultRef
  if (ref === 'paper') return { ref, kind: 'paper' }
  if (typeof ref !== 'string' || !['x', 'y'].includes(axis)) return null
  const match = new RegExp(`^(${axis}(?:[2-9]|[1-9][0-9]+)?)( domain)?$`).exec(ref)
  return match ? { ref: match[1], kind: match[2] ? 'domain' : 'data' } : null
}

/** Project one source coordinate without confusing a fraction with a reading. */
export function savedPaperFraction(value, domain = [0, 1]) {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    !Array.isArray(domain) ||
    domain.length !== 2 ||
    !domain.every(v => typeof v === 'number' && Number.isFinite(v)) ||
    domain[0] < 0 ||
    domain[1] > 1 ||
    domain[1] <= domain[0]
  )
    return null
  return (value - domain[0]) / (domain[1] - domain[0])
}

/** A grid's source coordinate, including categorical serials and exact dates. */
export function savedCellCoordinateReader(values, axis = {}) {
  axis = axis ?? {}
  let dates
  try {
    dates = values.map(value =>
      axis.type !== 'category' && typeof value === 'string' && /^\d{4}-\d{2}/.test(value) ? savedDateValue(value) : null
    )
  } catch {
    return null
  }
  const calendar = axis.type !== 'category' && dates.every(Number.isFinite)
  const categorical =
    axis.type === 'category' ||
    (axis.type == null &&
      values.every(value => typeof value === 'string') &&
      !values.every(value => value !== '' && Number.isFinite(Number(value))) &&
      !calendar)
  const order = categorical
    ? savedCategoryOrder(
        values.map(value => ({ value })),
        'value',
        '',
        axis
      )
    : values
  if (!order) return null
  const keys = new Map(values.map(value => [String(value), String(value)]))
  const times = calendar ? new Map(dates.map((date, index) => [date, String(values[index])])) : null
  return value => {
    if (typeof value === 'string' && keys.has(value)) return value
    if (categorical && typeof value === 'number')
      return Number.isInteger(value) ? String(order[value] ?? '') || null : null
    if (times) {
      try {
        return times.get(savedDateValue(value)) ?? null
      } catch {
        return null
      }
    }
    return typeof value === 'number' && Number.isFinite(value) ? (keys.get(String(value)) ?? null) : null
  }
}

/** Read a grid reference against original cell identities, never its sorted display order. */
export function savedHeatmapCoordinateReaders(layout, chart) {
  const cells = chart.attrs['saved-cell-readings']
  if (chart.attrs.type !== 'heatmap' || !Array.isArray(cells)) return null
  const x = savedCellCoordinateReader([...new Set(cells.map(cell => cell.x))], layout.xaxis)
  const y = savedCellCoordinateReader([...new Set(cells.map(cell => cell.y))], layout.yaxis)
  return x && y ? { x, y } : null
}

export function savedCoordinatePosition(value, axis, ref, scales, sourceDomain) {
  if (!scales) return null
  const space = savedAxisRef(ref, axis)
  if (!space) return null
  if (space.kind !== 'data') {
    const fraction = savedPaperFraction(value, space.kind === 'paper' ? sourceDomain : undefined)
    if (fraction == null) return null
    return axis === 'x' ? scales.plot.x + fraction * scales.plot.w : scales.plot.y + (1 - fraction) * scales.plot.h
  }
  if ((axis === 'x') !== !!scales.horizontal) return scales.sourceX?.(value) ?? scales.x?.(value)
  return space.ref === 'y2' ? scales.yRight?.(value) : (scales.sourceY?.(value) ?? scales.y?.(value))
}
