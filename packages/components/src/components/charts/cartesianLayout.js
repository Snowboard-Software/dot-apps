/**
 * The data side of the cartesian charts: which columns play x, value and
 * series, the rows turned into aligned series, stacking, and the value
 * domain. Pure functions, so bar, line and combo share one reading of the
 * rows and the specs can check it without a DOM.
 */
import { resolveName, isNumeric } from './heatmapLayout'
import { categoryName, humanizeColumn } from './format'
import { parseTime, isTimeColumn, timeGrainOf, periodPrecision, addPeriod, periodFloor } from './scales'

// Past this many marks a bar chart is a texture; past this many points a
// line is still a line. The count is the series a chart draws, which is what
// `rankSeries` has already settled: a hundred products over two years are ten
// bands over two years, and this guard is left holding what it was meant to
// hold, an x count nobody can plot.
export const MAX_BARS = 2000
export const MAX_POINTS = 10000

/** Whether categories × series is more than a reader can use. */
export function tooLarge(xCount, seriesCount, { bars = true } = {}) {
  return xCount * seriesCount > (bars ? MAX_BARS : MAX_POINTS)
}

/** A CSV attribute as a list of names, blanks dropped. */
const splitCsv = s =>
  String(s || '')
    .split(',')
    .map(t => t.trim())
    .filter(Boolean)

/* ---------------------------------------------------------------------
 * Many series: rank, keep, collapse.
 *
 * The invariant is that a chart never draws two visible series in the same
 * colour. The palette holds a finite number of slots a reader can tell
 * apart, so a chart keeps that many series and gathers the rest into one
 * honestly named tail, the rule `PieChart` already follows with
 * `Other (32)`, applied to the charts that carry series over an x.
 * ------------------------------------------------------------------ */

// A chart of three series is still a chart; a chart of forty lines is not,
// whatever palette it was given. The default reads the palette's own length
// and is clamped to this range.
export const MIN_TOP = 3
export const MAX_TOP = 12
/** The key the collapsed tail carries, so it can never collide with a column or a category. */
export const OTHER_KEY = '__other__'
// How many of the tail's own series the tooltip and the legend name. Three
// says what the tail is made of without becoming a second legend.
const TAIL_NAMES = 3

/**
 * How many named series a chart keeps: the author's `top`, or what the
 * injected palette can tell apart with one slot left for the tail. `0` (the
 * documented escape hatch) keeps every series and gives the invariant up
 * knowingly; an unwritten attribute, `''`, null, takes the default.
 */
export function resolveTop(top, paletteSlots) {
  if (top === 0 || top === '0') return 0
  const n = Number(top)
  if (Number.isFinite(n) && n >= 1) return Math.floor(n)
  return Math.max(MIN_TOP, Math.min(MAX_TOP, (Number(paletteSlots) || 0) - 1))
}

/**
 * How much of the chart a series is: the sum of the magnitudes of its points,
 * the measure a 100% stack already uses at each category. Magnitudes, so a
 * series that is large and negative ranks large, and one swinging ±5 ranks by
 * the ink it takes rather than by a net of zero.
 */
export function seriesMagnitude(s) {
  let total = 0
  for (const p of s.points || []) {
    if (p?.y != null && Number.isFinite(p.y)) total += Math.abs(p.y)
  }
  return total
}

/** Keep a reading in a list of the largest few by magnitude, largest first. */
function keepLargest(list, reading) {
  const magnitude = Math.abs(reading.y)
  let at = list.findIndex(r => Math.abs(r.y) < magnitude)
  if (at < 0) at = list.length
  if (at >= TAIL_NAMES) return
  list.splice(at, 0, reading)
  if (list.length > TAIL_NAMES) list.pop()
}

/**
 * What an **undrawn** tail holds at each x, aligned to the same xs as the
 * series that are drawn: the largest few readings by magnitude, and how many
 * of its series reported anything there. A tail that is not drawn is still
 * data the reader must be able to reach, a new SKU's one large month ranks
 * away on whole-chart magnitude, and without this the chart, its axis and its
 * tooltip would all read as though that month never happened.
 */
function tailReadings(xs, tail) {
  return xs.map((p, i) => {
    const largest = []
    let reported = 0
    for (const s of tail) {
      const y = s.points[i]?.y
      if (y == null || !Number.isFinite(y)) continue
      reported += 1
      keepLargest(largest, { name: s.name, y })
    }
    return { x: p.x, reported, largest }
  })
}

/**
 * Rank aligned series by magnitude, keep `top` of them and collapse the rest
 * into one tail named for how many it holds (`Other (91)`), the way the pie
 * names its own. Returns `{ series, collapsed }`:
 *
 * - `sum: true`, the marks add up (a stack, a 100% stack, stacked areas), so
 *   the tail is **summed into a band** drawn last: the sum is already in the
 *   picture, the stack's height and the tooltip's total do not move, and a
 *   100% stack keeps shares of the real whole rather than silently rebasing
 *   them on the nine it kept. `collapsed` is null, the band speaks for itself.
 *   A column where some of the tail reported and some did not carries `holes`,
 *   so the band's value is known to be a sum of what was reported and not the
 *   total: one missing member of ninety-one is exactly the missing member the
 *   stack's own rule is about, and absorbing it would turn a partial total
 *   into a total.
 * - `sum: false`, the marks stand side by side (grouped bars, plain lines),
 *   so the tail is **set aside, not drawn**, and comes back as `collapsed`
 *   (`{ name, count, members, points }`) for the chart to name and to read
 *   values off. A summed line among unstacked lines would be a synthetic
 *   series the geometry makes no claim about: nothing on a line chart says
 *   lines add, so a reader comparing `Other (91)` to one product compares 91
 *   things to 1, and the sum would move the value axis every kept series is
 *   read against. `points` is what keeps that from hiding anything: the tail's
 *   own readings at every x, which the shell prints in the legend and the
 *   tooltip.
 *
 * A tail of exactly **one** keeps its own name, as the pie's does: `Other (1)`
 * tells the reader less than the name it replaced. Where nothing collapses the
 * rows' own order stands; where a tail was collapsed the kept series read in
 * rank order, so a stack piles biggest-on-the-axis with the tail on top, where
 * it disturbs the reading least.
 */
export function rankSeries(series, { top, sum = false } = {}) {
  const list = series || []
  const n = Number(top)
  if (!Number.isFinite(n) || n < 1 || list.length - n < 2) return { series: list, collapsed: null }
  const ranked = [...list].sort((a, b) => seriesMagnitude(b) - seriesMagnitude(a))
  const kept = ranked.slice(0, n)
  const tail = ranked.slice(n)
  const xs = kept[0]?.points || []
  const collapsed = {
    name: `Other (${tail.length})`,
    count: tail.length,
    members: tail.slice(0, TAIL_NAMES).map(s => s.name),
    // Original observations remain reachable even when their ink is folded.
    // References only: do not copy a hundred series' point arrays.
    sourceSeries: tail,
  }
  if (!sum) return { series: kept, collapsed: { ...collapsed, points: tailReadings(xs, tail) } }
  // A column no member of the tail reported is a hole in the band, not a zero;
  // one only some of them reported is a sum with a hole in it, and says so.
  const points = xs.map((p, i) => {
    let y = null
    let holes = false
    for (const s of tail) {
      const v = s.points[i]?.y
      if (v != null && Number.isFinite(v)) y = (y ?? 0) + v
      else holes = true
    }
    return holes && y != null ? { x: p.x, y, holes: true } : { x: p.x, y }
  })
  // The band takes the first series' kind and axis, never what a saved figure
  // recorded for that one series (`withSavedSeriesStyle`): its presentation,
  // source readings and point paint would draw and read the band as that series.
  const band = {
    ...kept[0],
    ...collapsed,
    key: OTHER_KEY,
    other: true,
    dash: undefined,
    savedStyle: undefined,
    sourcePoints: undefined,
    pointColors: null,
    points,
  }
  return { series: [...kept, band], collapsed: null }
}

/**
 * Whether a chart's series are the rows' own or the author's list. Long-format
 * series (one per value of a `series` column) and value columns nobody named
 * are whatever the query happened to return, so ranking them is the kit's job.
 * An explicit `y="m0,m1,…"` is the author naming the columns one by one, which
 * fixes the series set the way `top="0"` does, the rule the combo already
 * followed, and the only one bar, line and combo can all be right about.
 */
export function ranksSeries(spec, y) {
  return !!spec?.series || !splitCsv(y).length
}

// A number a warehouse formatted for people: `1,234` or `-1,234.5`, the
// thousands grouped in threes. `1,5` is not one, it may be a European decimal.
const GROUPED_RE = /^\s*-?\d{1,3}(,\d{3})+(\.\d+)?\s*$/

/** A value as a number, reading grouped thousands; null when it is not one. */
export function toNumber(v) {
  if (isNumeric(v)) return Number(v)
  if (typeof v === 'string' && GROUPED_RE.test(v)) return Number(v.replace(/,/g, ''))
  return null
}
const blank = v => v == null || v === ''
const columnNames = (rows, columns) => (columns?.length ? columns.map(c => c.name) : Object.keys(rows[0]))
const hasNumbers = (rows, n) => rows.some(r => toNumber(r[n]) != null)
const allBlank = (rows, n) => rows.every(r => blank(r[n]))

/**
 * Resolve the column roles from explicit attrs or from the shape of the rows.
 *
 * `x` is the category or time column (the first column when not named), `y`
 * one value column or a CSV of them (wide rows: one series per column),
 * `series` a long-format column whose distinct values become the series. When
 * neither `y` nor `series` is named every column of numbers (or blanks) but x
 * is a series. Names fold case through `resolveName`; a named column missing
 * from the rows is never guessed around. A named value column only has to
 * hold some numbers, the author said what it is, and a cell of `n/a` in it
 * reads as empty, but one with no numbers at all (a note column) is refused,
 * since a blank plot with a 0–1 axis says nothing; `textValueColumns` names
 * it and what it holds. Null when no reading works.
 */
export function resolveCartesianColumns(rows, columns, { x, y, series } = {}) {
  if (!rows?.length) return null
  const names = columnNames(rows, columns)
  const numericOrBlank = n => rows.every(r => blank(r[n]) || toNumber(r[n]) != null)
  const numeric = names.filter(n => hasNumbers(rows, n) && numericOrBlank(n))
  const xCol = x ? resolveName(names, x) : null
  if (x && !xCol) return null
  const seriesCol = series ? resolveName(names, series) : null
  if (series && !seriesCol) return null
  const wanted = splitCsv(y)
  const ys = wanted.map(n => resolveName(names, n))
  // An all-null value column is still a value column: the chart says every
  // value is empty, which is more than "needs a value column" would.
  if (ys.some(n => !n || !(hasNumbers(rows, n) || allBlank(rows, n)))) return null
  const xName = xCol || names.find(n => n !== seriesCol && !ys.includes(n))
  if (!xName) return null
  let yCols = ys
  if (!yCols.length) {
    const candidates = numeric.filter(n => n !== xName && n !== seriesCol)
    yCols = seriesCol ? candidates.slice(0, 1) : candidates
  }
  if (!yCols.length) return null
  return { x: xName, ys: yCols, series: seriesCol }
}

/**
 * The named value columns that hold no numbers, each with a sample of what it
 * holds instead, for the chart's message: `[{ name: 'note', sample: 'n/a' }]`.
 */
export function textValueColumns(rows, columns, { y } = {}) {
  if (!rows?.length) return []
  const names = columnNames(rows, columns)
  return splitCsv(y)
    .map(n => resolveName(names, n))
    .filter(n => n && !hasNumbers(rows, n) && !allBlank(rows, n))
    .map(n => ({ name: n, sample: String(rows.find(r => !blank(r[n]))[n]) }))
}

/**
 * What a bar, line or combo chart says when no reading of its rows works:
 * the named value columns that hold text, each with what it holds, or else
 * the columns the query returned. `chart` is what the reader is looking at
 * ("bar chart"), `x` the column it needs beside a value, `values` what it
 * calls its value columns. The rows hold at least one row.
 */
export function cartesianRowsMessage(rows, columns, { y, chart, x = 'an x column', values = 'value column' }) {
  const text = textValueColumns(rows, columns, { y })
  if (text.length) {
    const held = text.map(t => `${t.name} holds text (${t.sample})`).join('; ')
    return `This ${chart} needs numbers in its ${values}: ${held}.`
  }
  return `This ${chart} needs ${x} and a value column. The query returned: ${columnNames(rows, columns).join(', ')}.`
}

/**
 * Rows → `{ xs, timeX, xGrain, series }` with every series aligned to `xs`
 * (one point per x, `y` null where the rows had none, so a line breaks and a
 * bar is absent). Time x (every value a period) sorts chronologically and
 * `xs` are ms timestamps; numeric categories sort numerically, anything else
 * keeps first appearance, or, with `sort` `desc`/`asc`, the order of totals.
 * A repeated (x, series) pair is a query without its GROUP BY: the last row
 * wins, as in the heatmap, so a duplicate label never draws twice.
 */
export function buildSeries(rows, spec, { sort = 'none', xType = 'auto', coordinateAxis = null } = {}) {
  const empty = { xs: [], timeX: false, xGrain: null, series: [] }
  if (!rows?.length || !spec) return empty
  const rawX = rows.map(r => r[spec.x]).filter(v => v != null && v !== '')
  const numericX = coordinateAxis?.coordinate?.kind === 'linear'
  const calendarX = !numericX && rawX.length > 0 && isTimeColumn(rawX)
  const timeX = xType !== 'category' && calendarX
  const keyOf = timeX ? v => parseTime(v) : numericX ? v => String(Number(v)) : v => String(v)
  const xIndex = new Map()
  const xs = []
  const addX = v => {
    const k = keyOf(v)
    if (k == null) return null
    if (!xIndex.has(k)) {
      xIndex.set(k, xs.length)
      xs.push(k)
    }
    return xIndex.get(k)
  }
  if (!numericX && !timeX && coordinateAxis?.categories) coordinateAxis.categories.forEach(addX)
  const list = []
  const seriesIndex = new Map()
  const addSeries = (name, key) => {
    if (!seriesIndex.has(key)) {
      seriesIndex.set(key, list.length)
      list.push({ name, key, values: new Map() })
    }
    return list[seriesIndex.get(key)]
  }
  if (spec.series) {
    const valueCol = spec.ys[0]
    for (const r of rows) {
      if (r[spec.x] == null || r[spec.x] === '') continue
      const xi = addX(r[spec.x])
      if (xi == null) continue
      // A null group is still data; it reads as blank rather than vanishing.
      const label = categoryName(r[spec.series])
      addSeries(label, label).values.set(xi, toNumber(r[valueCol]))
    }
  } else {
    spec.ys.forEach(col => addSeries(humanizeColumn(col), col))
    for (const r of rows) {
      if (r[spec.x] == null || r[spec.x] === '') continue
      const xi = addX(r[spec.x])
      if (xi == null) continue
      spec.ys.forEach((col, si) => list[si].values.set(xi, toNumber(r[col])))
    }
  }
  const order = xs.map((_, i) => i)
  if (timeX) order.sort((a, b) => xs[a] - xs[b])
  else if ((numericX || xType !== 'category') && xs.every(isNumeric))
    order.sort((a, b) => Number(xs[a]) - Number(xs[b]))
  if (!timeX && (sort === 'desc' || sort === 'asc')) {
    const totals = xs.map((_, i) => list.reduce((sum, s) => sum + (s.values.get(i) ?? 0), 0))
    order.sort((a, b) => (sort === 'desc' ? totals[b] - totals[a] : totals[a] - totals[b]))
  }
  const orderedXs = order.map(i => xs[i])
  const series = list.map(s => ({
    name: s.name,
    key: s.key,
    points: order.map(i => ({ x: xs[i], y: s.values.get(i) ?? null })),
  }))
  let xGrain = null
  if (calendarX) {
    const times = timeX ? orderedXs : orderedXs.map(parseTime).sort((a, b) => a - b)
    xGrain = times.length >= 2 ? timeGrainOf(times) : periodPrecision(rawX[0])
  }
  return { xs: orderedXs, timeX, xGrain, series }
}

// What a period at each cadence spans, to tell a missing period from a
// month that is simply 31 days long.
const NOMINAL_MS = {
  hour: 3600e3,
  day: 86400e3,
  week: 7 * 86400e3,
  month: 30.44 * 86400e3,
  quarter: 91.3 * 86400e3,
  year: 365.25 * 86400e3,
}

// A fill invents periods the rows never carried. Past this many times the
// real ones it is a cadence guess read off a dense cluster rather than a gap:
// three daily rows in 2020 beside one in 2025 are four points, not 1,975
// empty days.
const MAX_FILL_RATIO = 10
// Periods whose length is not the same every time: February is shorter than
// the offset a January 31 row carries.
const VARIABLE_PERIODS = new Set(['month', 'quarter', 'year'])

/**
 * A period missing from the rows is a gap, not a bridge. On a time x, every
 * period the data's own cadence expects between two neighbouring points and
 * finds absent (more than one and a half periods apart) is inserted with a
 * null in every series, so a line breaks over the month nobody reported
 * instead of running straight across it, a business-day series breaks at
 * its weekends, which is what its rows say.
 *
 * The periods are counted from each neighbour's own period rather than from
 * its timestamp, and dated the way that neighbour dates its periods: rows on
 * the 1st get the 1st, month-end rows (`last_day()`, an EOM snapshot) get a
 * month end. Counting from the timestamp put a second April beside a real
 * April 30 and left the two a day apart, which is the smallest gap the axis
 * then measures its bands by. Categorical rows, a lone point, a fill that
 * would pass `MAX_POINTS` for the series it carries, and one that would
 * invent far more periods than the rows hold come back as they were.
 */
export function fillTimeGaps(built) {
  const { xs, timeX, xGrain, series } = built
  const nominal = NOMINAL_MS[xGrain]
  if (!timeX || !nominal || xs.length < 2) return built
  // The fill answers to the limit the shell enforces, periods × series, not
  // periods, so a gap-filled chart never asks to draw what it then refuses.
  const maxPeriods = Math.min(Math.floor(MAX_POINTS / Math.max(1, series.length)), xs.length * (MAX_FILL_RATIO + 1))
  // Where in its period a row is dated, kept inside the inserted period. Only
  // the calendar periods vary in length, so only they need the guard: a month
  // end lands on the end of a shorter month rather than in the next month,
  // while an hour, a day and a week always hold their neighbour's offset.
  const dateLike = (t, offset) => {
    const span = addPeriod(t, xGrain) - t
    const room = VARIABLE_PERIODS.has(xGrain) ? span - NOMINAL_MS.day : span
    return t + Math.min(offset, Math.max(0, room))
  }
  const filled = []
  const holes = new Set()
  for (let i = 0; i < xs.length; i++) {
    const a = xs[i]
    filled.push(a)
    const b = xs[i + 1]
    if (b == null || b - a <= 1.5 * nominal) continue
    const floor = periodFloor(a, xGrain)
    const offset = a - floor
    const stop = periodFloor(b, xGrain)
    for (let t = addPeriod(floor, xGrain); t != null && t < stop; t = addPeriod(t, xGrain)) {
      if (filled.length + 1 > maxPeriods) return built
      const dated = dateLike(t, offset)
      filled.push(dated)
      holes.add(dated)
    }
  }
  if (!holes.size) return built
  return {
    ...built,
    xs: filled,
    series: series.map(s => {
      const byX = new Map(s.points.map(p => [p.x, p]))
      return { ...s, points: filled.map(x => byX.get(x) ?? { x, y: null }) }
    }),
  }
}

/**
 * Stack aligned series: each point gains `y0`/`y1`, positives piling up from
 * zero and negatives down, a null point staying null. A point whose column is
 * missing a series beneath it is also marked `partial`: its base is the sum of
 * what happened to be reported, not the total, so the marks can break there
 * instead of drawing a collapse that never happened and the tooltip can say
 * its total is incomplete. A point that carries `holes`, a collapsed band
 * some of whose own members reported nothing here, is partial in the same
 * way and makes the column partial from there up: its height is a sum of what
 * was reported, and the series it stands for are as absent as a named one
 * would be. `percent` scales every stack to 100 in magnitude:
 * each value's share of the sum of magnitudes at that x, so positives and
 * negatives together fill 100 (a category of one sign fills it alone) and a
 * single negative series never reads as -100% on every bar. Returns new
 * series; the input is untouched.
 */
export function stackSeries(series, { percent = false, signed = false } = {}) {
  const n = series[0]?.points.length ?? 0
  const pos = new Array(n).fill(0)
  const neg = new Array(n).fill(0)
  // An absent value has an unknown size and an unknown sign, so from it on
  // neither lane of that column is a total any more.
  const incomplete = new Array(n).fill(false)
  const magnitude = new Array(n).fill(0)
  if (percent) {
    for (const s of series)
      s.points.forEach((p, i) => {
        if (p.y != null) magnitude[i] += Math.abs(p.y)
      })
  }
  const share = (v, i) => {
    if (!percent) return v
    return magnitude[i] ? (v / magnitude[i]) * 100 : 0
  }
  const stacked = (p, i, y0, y1) => (incomplete[i] ? { ...p, y0, y1, partial: true } : { ...p, y0, y1 })
  return series.map(s => ({
    ...s,
    points: s.points.map((p, i) => {
      if (p.y == null) {
        incomplete[i] = true
        return { ...p, y0: null, y1: null }
      }
      const v = share(p.y, i)
      // A band with holes is drawn, it has a value, but from it on the
      // column's total is a sum of what was reported.
      if (p.holes) incomplete[i] = true
      if (signed || v >= 0) {
        const y0 = pos[i]
        pos[i] += v
        return stacked(p, i, y0, pos[i])
      }
      const y0 = neg[i]
      neg[i] += v
      return stacked(p, i, y0, neg[i])
    }),
  }))
}

/** The air two grouped bars keep, and the thinnest and thickest a bar is drawn. */
const BAR_GAP = 2
const BAR_MIN_THICK = 1
const BAR_MAX_THICK = 64

/**
 * How the bars of one category share its band: how thick each is, the air
 * between them, the width of the whole group, and **where each series' own
 * lane is centred** relative to the band's centre.
 *
 * `BarMarks` draws from this, through `barSeriesLanes`, and the chart shell
 * reads the same answer to tell an annotation where the series it names was
 * actually drawn (`seriesX` in `CHART_SCALES`). Two copies of this arithmetic
 * is how a note reading `Nordics peak` comes to sit on the seam between the
 * DACH bar and the Nordics one, with only its height to say which of the two
 * it means.
 *
 * `grouped` is a chart of several bar series that are not stacked; a stack and
 * a single series are one bar wide, so every lane is the band's own centre.
 */
function barLanes({ count = 1, bandwidth = 0, bandStep = 0, grouped = false } = {}) {
  const n = Math.max(1, count)
  const side = grouped && n > 1
  let gap = 0
  let thick = bandwidth
  if (side) {
    gap = Math.min(BAR_GAP, Math.max(0, (bandwidth - n * BAR_MIN_THICK) / (n - 1)))
    thick = (bandwidth - gap * (n - 1)) / n
  }
  if (thick < BAR_MIN_THICK) thick = Math.max(thick, Math.min(BAR_MIN_THICK, bandStep / n))
  thick = Math.min(BAR_MAX_THICK, thick)
  const groupW = side ? n * thick + gap * (n - 1) : thick
  return {
    thick,
    gap,
    groupW,
    /** The centre of lane `i`, as an offset from the category band's centre. */
    offset: i => (side ? -groupW / 2 + i * (thick + gap) + thick / 2 : 0),
  }
}

/** Drawing and annotation anchors share one lane plan, including saved overlays. */
export function barSeriesLanes(series, { bandwidth, bandStep, stacked = false, overlay = false, axisGroups = false }) {
  const groups = new Map()
  for (const item of series.filter(s => !s.kind || s.kind === 'bar')) {
    const key = axisGroups ? item.axis || 'left' : 'all'
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(item)
  }
  const result = new Map()
  for (const group of groups.values()) {
    const grouped = group.length > 1 && !stacked && !overlay
    const lanes = barLanes({ count: group.length, bandwidth, bandStep, grouped })
    group.forEach((item, index) => result.set(item.key, { ...lanes, grouped, offset: lanes.offset(index) }))
  }
  return result
}

/**
 * `[min, max]` of the values (of the stacks when `stacked`, a series without
 * a stack, a line among stacked bars, counts its own value), holding zero when
 * asked or when both signs occur. No values → `[0, 1]`; one value → a span
 * from zero to it, so a flat series still has an axis.
 */
export function domainOf(series, { stacked = false, zero = false } = {}) {
  let min = Infinity
  let max = -Infinity
  const see = v => {
    if (v == null || !Number.isFinite(v)) return
    if (v < min) min = v
    if (v > max) max = v
  }
  for (const s of series) {
    for (const p of s.points) {
      if ((stacked || p.observations) && p.y1 != null) {
        see(p.y0)
        see(p.y1)
      } else see(p.y)
    }
  }
  if (!Number.isFinite(min)) return [0, 1]
  if (zero || (min < 0 && max > 0)) {
    min = Math.min(0, min)
    max = Math.max(0, max)
  }
  if (min === max) {
    if (min === 0) return [0, 1]
    return min > 0 ? [0, min] : [min, 0]
  }
  return [min, max]
}

export const CARTESIAN_VIEW = Symbol('cartesianView')
export { applyNativeViewTransforms } from '@/utils/viewTransforms'
