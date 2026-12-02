/**
 * What an annotation reads from the data.
 *
 * The four annotation tags could only ever point at a value the author had
 * already typed, so an LLM writing a dashboard either left the annotation out
 * or hardcoded a number, and a hardcoded number goes stale the moment the
 * query's window rolls forward, leaving a line labelled "Target" sitting at a
 * value nobody chose. These functions are the other half: an anchor that names
 * a **reading** (`at="max"`, `at="mean"`) and a label that can carry what it
 * resolved to (`label="Average {value}"`).
 *
 * **What a reading is over, the whole point of this file.** A computed
 * reading is over the series the chart **drew**, across the **whole chart**:
 *
 * - Not the query's rows. A tail `rankSeries` ranked away is in no mark and in
 *   no axis (see _Many series_ in the README), so a mean that included it
 *   would be a level nothing on the chart can be read against.
 * - Not the view. A number printed on the face survives a PNG and must not
 *   change when a reader zooms or clicks the legend: a mean that moves when
 *   someone toggles a legend entry is a different number with the same name.
 *   It is the same reason `rankSeries` itself is whole-chart rather than
 *   chasing a spike into a zoom.
 * - Over **one** series, which `of` names. A chart of one drawn series needs
 *   no `of`; on a chart of several there is no one series to read, so the
 *   annotation resolves to nothing and the build advises adding `of`.
 *   Pooling every series' points would answer a question nobody asked.
 *
 * Visibility and value are separate: the *value* never moves with the legend,
 * but an annotation whose series the reader has taken out is **not drawn**:
 * there is nothing on the chart left to annotate.
 *
 * Pure functions with no Vue and no DOM, so every rule above is testable.
 */
import { parseTime } from './scales'
import { compactValue, formatPeriod } from './format'

/** Words that name a **point**: a `<note>` pins to one, a `<highlight>` outlines it. */
export const POINT_WORDS = Object.freeze(['max', 'min', 'first', 'last'])
/**
 * Words that name a **level** on the value axis, which is what a `<ref-line>`
 * marks. Every point word is also a level, the peak is both a point and a
 * height, plus the two that are only ever a height.
 */
export const LEVEL_WORDS = Object.freeze(['mean', 'median', 'max', 'min', 'first', 'last'])

export const isPointWord = w => POINT_WORDS.includes(String(w))
export const isLevelWord = w => LEVEL_WORDS.includes(String(w))

/**
 * The reported points of a series, each carrying its place on the x axis.
 *
 * `y` is the **reading**: the series' own number, and on a 100% stack the
 * share that stack drew, and `at` is the **height it was drawn at**, which on
 * a stack is the top of its own segment rather than a level measured from
 * zero. On every other chart the two are the same number, which is why they
 * were one for as long as there was no stack in the picture.
 *
 * `base` is where that segment **starts**, the other end of the mark the
 * chart drew. A `<highlight>` outlines the thing its reading names, and on a
 * stack that thing is one segment of the column: an outline from the plot's
 * floor to its ceiling would claim every other series piled in it too. It is
 * null wherever one mark fills its own band, which is every chart but a stack.
 */
const reported = series =>
  (series?.points || [])
    .map((p, i) => ({
      i,
      x: p.x,
      y: p.y,
      at: p.at == null ? p.y : p.at,
      base: p.at == null || p.y0 == null ? null : p.y0,
      row: p.row,
    }))
    .filter(p => p.y != null && Number.isFinite(p.y))

/**
 * The one series a reading is taken over: the one `of` names (by series name
 * or by column, case folded, as `dash-series` and `bars` already match), or
 * the chart's only drawn series. `null` where there is no honest answer, a
 * chart of several series with no `of`, a name that matches none, or a series
 * the reader has hidden.
 *
 * The count is of every **drawn** series, hidden ones included, so taking one
 * out never re-points an unnamed reading at the survivor.
 *
 * `rebased` says the whole chart at once. On a 100% stack every reading **is**
 * a share of the mix that is drawn, so hiding any member of the stack makes
 * every share on it a different number: there is no series left whose reading
 * the picture still supports, and nothing computed is drawn until the reader
 * puts it back. It is the rule two lines above, an annotation on a series
 * that has been taken out is not drawn, applied to the chart that series
 * changed rather than only to the series itself.
 */
export function resolveSeries(data, of) {
  const list = data?.series || []
  if (!list.length || data?.rebased) return null
  const wanted = String(of ?? '')
    .trim()
    .toLowerCase()
  let found = null
  if (wanted) {
    found =
      list.find(s => String(s.name ?? '').toLowerCase() === wanted || String(s.key ?? '').toLowerCase() === wanted) ??
      null
  } else if (list.length === 1) {
    found = list[0]
  }
  if (!found) return null
  const hidden = data?.hidden || []
  return hidden.includes(found.key ?? found.name) ? null : found
}

/**
 * The point a point word names, over the series' **reported** points: a series
 * that stopped reporting in October ends in October rather than at the last
 * column the chart draws. A tie goes to the earlier point, so the same rows
 * always name the same period.
 */
export function pointAt(series, word) {
  const pts = reported(series)
  if (!pts.length) return null
  if (word === 'first') return pts[0]
  if (word === 'last') return pts[pts.length - 1]
  if (word !== 'max' && word !== 'min') return null
  const better = word === 'max' ? (a, b) => a.y > b.y : (a, b) => a.y < b.y
  return pts.reduce((best, p) => (better(p, best) ? p : best), pts[0])
}

/**
 * The value a level word names. `mean` and `median` are over the reported
 * points only, an empty period is a period nobody reported, not a zero, and
 * counting it would drag every average down by however many months the query
 * happened to return blank.
 */
export function levelAt(series, word) {
  const ys = reported(series).map(p => p.y)
  if (!ys.length) return null
  if (word === 'mean') return ys.reduce((a, b) => a + b, 0) / ys.length
  if (word === 'median') {
    const sorted = [...ys].sort((a, b) => a - b)
    const mid = sorted.length >> 1
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
  }
  return pointAt(series, word)?.y ?? null
}

/**
 * A straight least-squares fit over a series' reported points, from its first
 * reported x to its last. On a time axis the independent variable is the
 * **period**, not the row number: two points in January and one in December
 * are eleven months apart, and regressing on row numbers would draw a line
 * that ends a third of the way through the year.
 *
 * Returns `{ from, to, slope, n }`, the fitted endpoints, so the caller draws
 * a line and never a value domain. A fit needs two reported points and two
 * distinct x values; anything less is not a trend.
 */
export function fitTrend(series, { timeX = false } = {}) {
  const pts = reported(series)
  if (pts.length < 2) return null
  const t = p => (timeX ? Number(p.x) : p.i)
  const n = pts.length
  let sx = 0
  let sy = 0
  let sxx = 0
  let sxy = 0
  for (const p of pts) {
    const xi = t(p)
    sx += xi
    sy += p.y
    sxx += xi * xi
    sxy += xi * p.y
  }
  const denom = n * sxx - sx * sx
  if (!denom) return null
  const slope = (n * sxy - sx * sy) / denom
  const intercept = (sy - slope * sx) / n
  const a = pts[0]
  const b = pts[pts.length - 1]
  return {
    slope,
    intercept,
    n,
    /** The fitted value at a position on the x axis, a period in ms, or a point's index. */
    at: pos => slope * pos + intercept,
    /** Where a point sits on that axis, which is what `at` is measured in. */
    posOf: p => (timeX ? Number(p.x) : p.i),
    from: { x: a.x, y: slope * t(a) + intercept },
    to: { x: b.x, y: slope * t(b) + intercept },
  }
}

/** A delta endpoint: a computed point word, or a period or category the series reported. */
function endpointOf(series, value, { timeX = false } = {}) {
  if (isPointWord(value)) return pointAt(series, value)
  const pts = reported(series)
  if (timeX) {
    const t = typeof value === 'number' ? value : parseTime(value)
    return t == null ? null : (pts.find(p => Number(p.x) === t) ?? null)
  }
  return pts.find(p => String(p.x) === String(value)) ?? null
}

/**
 * From one point to another: how much and what percent. Endpoints are a
 * period or category the series reported, or one of the point words.
 *
 * The percent is off the **magnitude** of the base, so a loss deepening from
 * −100 to −150 reads −50%, not +50%. A base of zero has no percent at all,
 * the chart says how much it changed and prints no ratio, rather than an
 * infinity nobody reported.
 */
export function deltaBetween(series, from, to, opts = {}) {
  const a = endpointOf(series, from, opts)
  const b = endpointOf(series, to, opts)
  if (!a || !b) return null
  const change = b.y - a.y
  return { from: a, to: b, change, percent: a.y === 0 ? null : (change / Math.abs(a.y)) * 100 }
}

/**
 * The series' own value at a period or category the author wrote out, so a
 * note pinned to March can say what March was without the author repeating
 * the number. `null` where there is no one series, or nothing reported there.
 */
export function valueAtX(data, of, x) {
  const series = resolveSeries(data, of)
  if (!series) return null
  const timeX = !!data?.timeX
  const t = timeX ? (typeof x === 'number' ? x : parseTime(x)) : null
  const p = (series.points || []).find(pt => (timeX ? Number(pt.x) === t : String(pt.x) === String(x)))
  return p && p.y != null && Number.isFinite(p.y) ? p.y : null
}

/**
 * The readings each annotation's label fills (`label="Average {value}"`, a
 * note's `text`), the ones its component hands `fillTemplate`. The parser
 * refuses any other by name (`ANNOTATION_READINGS_BY_TAG` in app_parser.py),
 * and tests/fixtures/native_chart_contract.json holds the two to each other: a
 * reading the build accepted and the component never filled drew nothing. A
 * delta stands between two x values, so it names them `{from}` and `{to}` and
 * has no one `{x}`; a band spans a range and has no one reading at all; and a
 * level has no x, so a reference line has an `{x}` only where it stands at one.
 */
export const READINGS = Object.freeze({
  note: Object.freeze(['value', 'x']),
  highlight: Object.freeze(['value', 'x']),
  'ref-line': Object.freeze(['value', 'x']),
  trend: Object.freeze(['value', 'x']),
  delta: Object.freeze(['delta', 'from', 'percent', 'to', 'value']),
  'ref-band': Object.freeze([]),
})

const PLACEHOLDER = /\{(\w+)\}/g

/** The placeholders a label asks for, in order, so the build can refuse a typo. */
export function templateKeys(template) {
  return [...String(template ?? '').matchAll(PLACEHOLDER)].map(m => m[1])
}

/**
 * A label with its readings filled in. `ok` is false when one of them has no
 * value: the chart must never print a number the rows do not support, so the
 * annotation is not drawn at all rather than standing there reading
 * `Average {value}`.
 */
export function fillTemplate(template, values) {
  const raw = template == null ? '' : String(template)
  if (!raw) return { text: '', ok: true }
  let ok = true
  const text = raw.replace(PLACEHOLDER, (whole, key) => {
    const v = values?.[key]
    if (v == null || v === '') {
      ok = false
      return whole
    }
    return String(v)
  })
  return { text, ok }
}

/** A reading as the face prints it: compact, in the chart's own format. */
export const readingText = (v, opts) => (v == null || !Number.isFinite(v) ? null : compactValue(v, opts))

/**
 * Whether `text` already prints `reading` as a number of its own: "95%
 * decision threshold" prints 95%, while "Target 1000" does not print 100 nor
 * "Q4 2025 plan" 5, whose digits are only part of a longer number. A digit or
 * a separator on either side continues the number; a full stop after it ends
 * the sentence instead.
 */
export function printsReading(text, reading) {
  if (!text || !reading) return false
  // A German reading's spaces are no-break (`50 Mio. €`); an author types plain ones.
  const plain = value => value.replace(/[\u00a0\u202f]/g, ' ')
  const escaped = plain(reading).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?<![\\d.,])${escaped}(?![\\d]|[.,]\\d)`).test(plain(text))
}

/** A reading with its sign always shown, a change of +8% and one of −8% must never read alike. */
export const signedText = (v, opts) => {
  const text = readingText(v, opts)
  if (text == null) return null
  // Only a change that prints a digit has a direction to show: +0 says the
  // reading rose when what it printed is that it did not move.
  return v > 0 && /[1-9]/.test(text) ? `+${text}` : text
}

/** Whether an axis' own reading is a percentage of something. */
const isPercentReading = opts => /^percent/i.test(String(opts?.fmt ?? ''))

/**
 * A **change** in a reading, signed. Where the reading is itself a percentage
 * the change is in percentage **points** and says so: a margin going 20% → 90%
 * rose 70 points and grew by 350%, and printing `+70% (+350%)` puts two
 * different meanings of the same symbol side by side with nothing telling them
 * apart. A change of 70 points is `+70pp`.
 */
export const changeText = (v, opts) => {
  const text = signedText(v, opts)
  if (text == null || !isPercentReading(opts)) return text
  return `${text.replace(/%$/, '')}pp`
}

/** An x as the axis prints it: a formatted period on a time axis, the category itself otherwise. */
export const xText = (x, { timeX = false, xGrain = '' } = {}) =>
  x == null ? null : timeX ? formatPeriod(x, xGrain || 'day') : String(x)

/**
 * A computed anchor, resolved against the chart's own data, or `null` when
 * the chart cannot answer honestly, in which case the annotation draws
 * nothing.
 *
 * `want` is `point` (a `<note>`, a `<highlight>`) or `level` (a `<ref-line>`).
 * A grid's point carries its row as well as its column, so a note on a heatmap
 * names one cell.
 */
export function resolveAnchor(data, { at, of, want = 'point' } = {}) {
  if (!at || !data) return null
  const series = resolveSeries(data, of)
  if (!series) return null
  if (want === 'level') {
    const y = levelAt(series, at)
    return y == null ? null : { series, x: null, y, value: y }
  }
  const p = pointAt(series, at)
  if (!p) return null
  // On a grid the reading names a cell: its column is the x and its row the y.
  // On a ring there is no value axis at all, so the slice's own label is the
  // whole anchor, a `y` there would send the note looking for a scale the
  // chart does not provide.
  // A cartesian point is anchored where it was **drawn** (`at`) while its
  // reading stays the series' own number: on a stack those differ, and a note
  // pinned to the level instead of the segment lands in the middle of the
  // band it claims to mark.
  const cartesian = !series.grid && data.kind !== 'pie'
  const y = series.grid ? p.row : cartesian ? p.at : null
  // Where that mark starts, for an annotation that outlines it rather than
  // pointing at it. Null everywhere a mark fills its own band.
  return { series, x: p.x, y, value: p.y, base: cartesian ? p.base : null }
}

/**
 * Whether the axis an annotation names carries a reading at all, read from
 * the **rows the chart drew**, never from the scales it computed.
 *
 * A value registered on a side nothing was measured on *creates* that axis:
 * a `<ref-line axis="right">` on a chart of one series grew a second axis,
 * took the ticks and the margin a real one takes, and stood its target at a
 * height nothing on the chart can be read against. The left axis is the
 * chart's own value axis and a reference may be the only reading on it; a
 * right axis exists because a series was measured there, so an annotation
 * that names one the rows never reported draws nothing.
 */
export function sideReports(data, axis = 'left') {
  if (!data || data.kind !== 'cartesian') return false
  const side = axis === 'right' ? 'right' : 'left'
  return (data.series || []).some(
    s => (s.axis || 'left') === side && (s.points || []).some(p => p && Number.isFinite(p.y))
  )
}

/**
 * What a computed reading is over, said in words, for the annotation's own
 * `<title>`. The face carries the reading; this carries where it came from, so
 * a reader who wonders what "Average" averaged can hover and find out.
 */
export function readingProvenance(word, series, { data, value, opts } = {}) {
  const over = reported(series).length
  const unit = data?.timeX ? 'periods' : data?.kind === 'grid' ? 'cells' : 'points'
  const name = series?.name ? ` of ${series.name}` : ''
  const reading = value == null ? '' : `: ${compactValue(value, opts)}`
  return `${word}${name}${reading}, over the ${over} reported ${unit} this chart draws.`
}
