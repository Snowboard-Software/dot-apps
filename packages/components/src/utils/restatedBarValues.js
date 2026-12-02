/**
 * Which bars of a trace a note restates (ENG-1960). Charts often label every
 * bar ("$900k") and also note its end with the value and a count ("$0.9M · 4
 * opportunities"); the bar then prints its value once, in the note, and the
 * tooltip still reads it. A note restates a bar when it is anchored at the
 * bar's end on the bar's own axes (its category, and its value on the value
 * axis to half a percent, so a rounded anchor counts) and prints the bar's
 * value at the note's own precision, so "$0.9M" restates 900,000 although the
 * label reads "$900k". A target or threshold note at the bar is another number
 * and leaves the label. The native chart and the Plotly drawn in the browser
 * use this rule, and `values_printed_once` (app/plotly_fit.py) applies it
 * to images; tests/fixtures/restated_bar_values.json holds the two to the
 * same cases.
 */
import { decodeY } from './viewTransforms'

// A number as text prints it: "22", "1,250.5", "$0.9M", "12%".
const READING = /(?<![\w.,])(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(bn|[kKmMbBGT%])?(?!\d|[.,]\d|[A-Za-z])/g
const MAGNITUDE = { k: 1e3, m: 1e6, b: 1e9, bn: 1e9, g: 1e9, t: 1e12 }

/**
 * Whether `text` prints `value`: at the precision it prints it to, and to
 * within 5% of it. "$0.9M" prints 912,000. "$2M" only rounds to 2.4M, and a
 * note that coarse names another number, such as a target.
 */
function statesValue(text, value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return false
  for (const [, whole, fraction = '', suffix = ''] of text.replace(/<[^>]*>/g, ' ').matchAll(READING)) {
    const number = Number(`${whole.replaceAll(',', '')}.${fraction || '0'}`)
    const step = 10 ** -fraction.length
    const unit = suffix.toLowerCase()
    // A share is written either as the fraction it is or in percent.
    const candidates =
      unit === '%' ? [Math.abs(value), Math.abs(value) * 100] : [Math.abs(value) / (MAGNITUDE[unit] || 1)]
    const close = candidate =>
      Math.abs(number - candidate) <= Math.min(step / 2, 0.05 * candidate) + 1e-9 * Math.max(1, candidate)
    if (candidates.some(close)) return true
  }
  return false
}

/**
 * Per trace of `traces`, one flag per bar: whether a note of `layout` restates
 * its value. A stacked segment ends where the segments under it leave off
 * (with `barmode` 'relative', those of its own sign), so a note at the top of
 * a stack restates the segment that ends there, not every segment of that value.
 */
export function restatedBars(layout, traces) {
  const notes = (Array.isArray(layout?.annotations) ? layout.annotations : []).filter(
    note => note && note.visible !== false && typeof note.text === 'string'
  )
  const stacked = ['stack', 'relative'].includes(layout?.barmode)
  const reached = new Map()
  // Half a percent of the larger of the two, as values_printed_once reads it (math.isclose).
  const atEnd = (position, end) =>
    typeof position === 'number' && Math.abs(position - end) <= 0.005 * Math.max(Math.abs(position), Math.abs(end))
  return traces.map(trace => {
    if (trace?.type !== 'bar') return []
    const [at, measure] = trace.orientation === 'h' ? ['y', 'x'] : ['x', 'y']
    const categories = decodeY(trace[at]) || [],
      values = decodeY(trace[measure]) || []
    const axes = [trace.xaxis || 'x', trace.yaxis || 'y']
    const mine = notes.filter(note => (note.xref || 'x') === axes[0] && (note.yref || 'y') === axes[1])
    return categories.map((category, i) => {
      const value = values[i]
      let end = value
      if (stacked && typeof value === 'number' && Number.isFinite(value)) {
        const stack = JSON.stringify([...axes, at, category, layout.barmode === 'relative' && value < 0])
        end = (reached.get(stack) || 0) + value
        reached.set(stack, end)
      }
      return mine.some(note => note[at] === category && atEnd(note[measure], end) && statesValue(note.text, value))
    })
  })
}
