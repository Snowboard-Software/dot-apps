/**
 * The scales the cartesian charts draw with, linear, band and time, with
 * nice ticks and no d3. A scale is a function from data to pixels that carries
 * its domain, range and ticks, so a chart's layout is a computation the specs
 * can check number by number.
 */

import { TICK_SPACING, TICK_LABEL_GAP } from './chartMetrics'

const NICE_FACTORS = [1, 2, 2.5, 5, 10]
const EPS = 1e-9

// Decimals a step needs so ticks print as `0.25`, never `0.25000000000000006`.
const decimalsOf = step => Math.max(0, -Math.floor(Math.log10(step)) + 1)
const roundTo = (v, step) => Number(v.toFixed(Math.min(100, decimalsOf(step))))

/**
 * The decimals `step` is written with, 0.0025 → 4, 0.002 → 3, 2.5 → 1,
 * 500 → 0, which is what a tick at that step must print to differ from its
 * neighbours: ticks 0.02, 0.022, 0.024 capped at two decimals all read "0.02".
 */
export function stepDecimals(step) {
  if (!(step > 0)) return 0
  for (let d = 0; d <= 10; d++) if (Math.abs(Number(step.toFixed(d)) - step) <= step * 1e-9) return d
  return 10
}

/**
 * A nice step (1, 2, 2.5 or 5 × 10^n) between `d0` and `d1` giving about
 * `count` ticks. Niced out to the step's multiples (`.nice()`), an axis
 * prints up to two more ticks than lie inside the data, so only a step that
 * prints at most `count + 1` that way is taken: asked for 6, an axis prints
 * at most 7 labels, never 10. An axis drawn over the data's own domain
 * (`niced: false`) prints only the multiples inside it, so the cap counts
 * those: counting the ends it never prints would leave it half the ticks it
 * has room for. Among the steps kept, the one whose count inside the data
 * lands closest to what was asked; on a tie, the one whose niced domain hugs
 * the data, then the larger step. `integer` keeps the step whole, so a count
 * axis never prints 2.5, and data below 1 then gets a 0–1 axis, not 0–10.
 */
export function tickStep(d0, d1, count = 5, { integer = false, niced = true } = {}) {
  const span = d1 - d0
  if (!(span > 0) || !(count > 0)) return 0
  const base = 10 ** Math.floor(Math.log10(span / count))
  // 20 × base, so a coarser step is always there to fall back on.
  let candidates = [...NICE_FACTORS, 20].map(f => f * base)
  if (integer) candidates = candidates.filter(c => c >= 1 && Number.isInteger(c))
  if (!candidates.length) candidates = [1, 2, 5, 10]
  const inside = c => Math.floor(d1 / c + EPS) - Math.ceil(d0 / c - EPS) + 1
  const printed = c => (niced ? Math.ceil(d1 / c - EPS) - Math.floor(d0 / c + EPS) + 1 : inside(c))
  const sparse = candidates.filter(c => printed(c) <= count + 1)
  if (sparse.length) candidates = sparse
  let best = null
  for (const c of candidates) {
    const lo = Math.floor(d0 / c + EPS)
    const hi = Math.ceil(d1 / c - EPS)
    const n = inside(c)
    const diff = Math.abs(n - count)
    const width = (hi - lo) * c
    const tie = diff === best?.diff && (width < best.width - EPS || (Math.abs(width - best.width) <= EPS && c > best.c))
    if (!best || diff < best.diff || tie) best = { c, diff, width }
  }
  return best.c
}

/** The multiples of `step` inside `[d0, d1]`. */
export function ticksFor(d0, d1, step) {
  if (!(step > 0) || !Number.isFinite(step) || !(d1 >= d0)) return []
  const start = Math.ceil(d0 / step - EPS)
  const end = Math.floor(d1 / step + EPS)
  // At large magnitudes an absolute tick index may not advance when adding
  // one. Keep the loop bounded and use the actual domain at that precision.
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end - start > 1000) return [d0, d1]
  const out = []
  for (let i = 0; i <= end - start; i++) out.push(roundTo((start + i) * step, step))
  return out
}

// A side of zero holding less than this share of the step the other side is
// niced to is a sliver, not a side of its own.
const SLIVER = 1 / 3

/**
 * The domain widened to the nearest nice ticks, so an axis ends on a label,
 * with the `step` it was niced to. A domain that crosses zero with only a
 * sliver on one side (a £320 refund under £26K of sales) is niced on its
 * large side alone, from zero, and keeps the sliver's end at its data:
 * niced, the sliver took a whole step, a quarter of the plot for a 2px bar,
 * and the tick it added coarsened every step above zero. The share is of the
 * large side's step, never of the range, so it reads the same at any scale.
 * `sliver` names that end, `low` or `high`, so a chart can keep its marks
 * the pixels they need past it; null otherwise.
 */
function niceWithStep(domain, count = 5, opts = {}) {
  const [d0, d1] = domain
  if (d0 < 0 && d1 > 0) {
    const low = -d0 < d1
    const [small, large] = low ? [-d0, d1] : [d1, -d0]
    const step = tickStep(0, large, count, opts)
    if (step && small < step * SLIVER) {
      const end = roundTo(Math.ceil(large / step - EPS) * step, step)
      return { domain: low ? [d0, end] : [-end, d1], step, sliver: low ? 'low' : 'high' }
    }
  }
  const step = tickStep(d0, d1, count, opts)
  if (!step) return { domain: [d0, d1], step, sliver: null }
  return {
    domain: [roundTo(Math.floor(d0 / step + EPS) * step, step), roundTo(Math.ceil(d1 / step - EPS) * step, step)],
    step,
    sliver: null,
  }
}

/** The domain widened to the nearest nice ticks (`niceWithStep`). */
export const niceDomain = (domain, count = 5, opts = {}) => niceWithStep(domain, count, opts).domain

/** The domain stretched to hold zero, the baseline bars measure from. */
export function includeZero([min, max]) {
  return [Math.min(0, min), Math.max(0, max)]
}

/**
 * A domain widened to exactly `intervals` nice steps, for a right axis that
 * must share the left axis' gridlines: the smallest nice step whose
 * `intervals` multiples cover the data, starting on a multiple below it.
 * `integer` keeps the step whole, starting the search at 1.
 */
export function alignedDomain(domain, intervals, { integer = false } = {}) {
  const [d0, d1] = domain
  const span = d1 - d0
  if (!(intervals > 0) || !(span > 0)) return { domain: [d0, d1], step: 0 }
  let base = 10 ** Math.floor(Math.log10(span / intervals))
  if (integer) base = Math.max(base, 1)
  for (let decade = 0; decade < 4; decade++) {
    for (const f of NICE_FACTORS.slice(0, 4)) {
      const c = f * base * 10 ** decade
      if (integer && !Number.isInteger(c)) continue
      const lo = Math.floor(d0 / c + EPS) * c
      const hi = lo + intervals * c
      if (hi >= d1 - EPS) return { domain: [roundTo(lo, c), roundTo(hi, c)], step: c }
    }
  }
  return { domain: [d0, d1], step: 0 }
}

/** Preserve the authored endpoint; an inverted or collapsed viewport needs fallback. */
export function resolvePartialRange(domain, partialRange) {
  if (!partialRange) return domain
  const resolved = partialRange.map((bound, index) => bound ?? domain[index])
  return resolved.every(Number.isFinite) && resolved[1] > resolved[0] && Number.isFinite(resolved[1] - resolved[0])
    ? resolved
    : null
}

/**
 * value → pixel, linear. `.ticks(count, { integer })` gives nice ticks;
 * `.nice(count)` returns a scale on the widened domain that remembers its step,
 * so its ticks always land on the domain's ends, or on zero and the far end
 * past a sliver, which its `.sliver` names (`niceWithStep`). A scale that was
 * not niced (an authored range, a zoom) ticks only inside its domain, and its
 * step is chosen for that.
 */
export function scaleLinear(domain, range, { step = 0 } = {}) {
  const [d0, d1] = domain
  const [r0, r1] = range
  const span = d1 - d0
  const k = span === 0 ? 0 : (r1 - r0) / span
  const scale = v => {
    if (v == null || v === '') return null
    const n = Number(v)
    if (!Number.isFinite(n)) return null
    return span === 0 ? (r0 + r1) / 2 : r0 + (n - d0) * k
  }
  scale.domain = () => [d0, d1]
  scale.range = () => [r0, r1]
  scale.step = () => step
  scale.invert = px => (k === 0 ? d0 : d0 + (px - r0) / k)
  scale.ticks = (count = 5, opts = {}) => ticksFor(d0, d1, step || tickStep(d0, d1, count, { ...opts, niced: false }))
  scale.nice = (count = 5, opts = {}) => {
    const niced = niceWithStep(domain, count, opts)
    return Object.assign(scaleLinear(niced.domain, range, { step: niced.step }), { sliver: niced.sliver })
  }
  return scale
}

/**
 * The ticks of a numeric axis drawn over its data's own domain, not a niced
 * one (a scatter's x, a saved figure's numeric x), `extentPx` long: it asks
 * for about one every `spacing` px, so `spacing` is the gap between two
 * ticks and a 220px axis asks for three, eight at most, then fewer until no
 * two labels come within `gap` of each other. Only the multiples inside the
 * domain print, so the step is chosen by those (`niced: false`).
 * `widthOf(value, step)` is a label's extent along the axis. It always keeps
 * two ticks inside the domain, so the axis states its scale: a coarse step
 * can leave one multiple inside [-55, 55], which reads as a lone '0', and a
 * finer step is taken then. Returns `{ values, step }`.
 */
export function numericAxisTicks(scale, extentPx, widthOf, { spacing = TICK_SPACING, gap = TICK_LABEL_GAP } = {}) {
  const [d0, d1] = [...scale.domain()].sort((a, b) => a - b)
  const at = count => {
    const step = tickStep(d0, d1, count, { niced: false })
    return { values: ticksFor(d0, d1, step), step }
  }
  const fits = ({ values, step }) => {
    const boxes = values
      .map(value => ({ px: scale(value), half: widthOf(value, step) / 2 }))
      .sort((a, b) => a.px - b.px)
    return boxes.every((box, i) => !i || box.px - box.half >= boxes[i - 1].px + boxes[i - 1].half + gap)
  }
  let count = Math.max(2, Math.min(8, Math.floor(extentPx / spacing) + 1))
  let ticks = at(count)
  while (count > 2 && !fits(ticks)) ticks = at(--count)
  while (ticks.values.length < 2 && count < 10) ticks = at(++count)
  return ticks
}

/**
 * How far inside each end of an `extent`-px range a `domain` must be drawn
 * so every mark's ink stays in it: `pads` are `[value, reach]` pairs (a
 * bubble at `value`, `reach` px round). A mark a share `t` along the domain
 * stands `low + t × (extent − low − high)` from the low end and needs `reach`
 * there, so both ends are solved together, a pass at a time, until they
 * settle. Each end takes at most a quarter of the range.
 */
export function markInsets(pads, [d0, d1], extent) {
  const span = d1 - d0
  const inside = pads.filter(([value]) => value >= d0 && value <= d1)
  if (!inside.length || !(span > 0) || !(extent > 0)) return [0, 0]
  let low = 0,
    high = 0
  for (let pass = 0; pass < 8; pass++) {
    const free = extent - low - high
    const next = [
      Math.max(0, ...inside.map(([value, reach]) => reach - ((value - d0) / span) * free)),
      Math.max(0, ...inside.map(([value, reach]) => reach - ((d1 - value) / span) * free)),
    ].map(px => Math.min(px, extent / 4))
    const moved = Math.abs(next[0] - low) + Math.abs(next[1] - high)
    ;[low, high] = next
    if (moved < 0.05) break
  }
  return [low, high]
}

/** A positive value domain, including room around a constant series without introducing zero. */
export function positiveLogDomain(values) {
  let min = Infinity,
    max = -Infinity
  for (const value of values) {
    if (!Number.isFinite(value) || value <= 0) continue
    min = Math.min(min, value)
    max = Math.max(max, value)
  }
  if (!Number.isFinite(min)) return [1, 10]
  if (min !== max) return [min, max]
  const lo = min / Math.sqrt(10),
    hi = max * Math.sqrt(10)
  return [lo > 0 ? lo : min, Number.isFinite(hi) ? hi : max]
}

/**
 * Positive logarithmic values retain their original readings; only positions
 * transform. `step` is the linear step a domain inside about a decade was
 * niced to (`.nice()`), which its ticks keep.
 */
export function scaleLog(domain, range, { step = 0 } = {}) {
  const [d0, d1] = domain
  const logDomain = domain.map(Math.log10)
  const linear = scaleLinear(logDomain, range)
  const scale = value => {
    if (value == null || value === '') return null
    const n = Number(value)
    return Number.isFinite(n) && n > 0 ? linear(Math.log10(n)) : null
  }
  scale.domain = () => [d0, d1]
  scale.range = () => [...range]
  scale.step = () => step
  scale.invert = pixel => (pixel === range[0] ? d0 : pixel === range[1] ? d1 : 10 ** linear.invert(pixel))
  // Whole decades are a log axis' nice ends, but data inside one is
  // flattened by them: 100 to 210 drawn over 100 to 1K fills a third of the
  // plot and reads against two ticks with nothing between them. Data under
  // a decade wide is niced to a linear step instead, and where that would
  // take its low end to zero, which a log axis cannot hold, the low end stays
  // where the data starts.
  scale.nice = (count = 5, opts = {}) => {
    if (d1 < 10 * d0) {
      const niced = niceWithStep(domain, count, opts)
      const [lo, hi] = niced.domain
      if (niced.step && hi >= d1 && Number.isFinite(hi))
        return scaleLog([lo > 0 ? lo : d0, hi], range, { step: niced.step })
    }
    const lo = 10 ** Math.floor(logDomain[0]),
      hi = 10 ** Math.ceil(logDomain[1])
    return scaleLog([lo > 0 ? lo : d0, Number.isFinite(hi) ? hi : d1], range)
  }
  scale.ticks = (count = 5, opts = {}) => {
    const first = Math.ceil(logDomain[0]),
      last = Math.floor(logDomain[1])
    if (step || last - first < 1) return scaleLinear(domain, range, { step }).ticks(count, opts)
    const every = Math.max(1, Math.ceil((last - first) / Math.max(1, count - 1)))
    const ticks = []
    for (let exponent = first; exponent <= last; exponent += every) ticks.push(10 ** exponent)
    if (ticks.at(-1) !== 10 ** last) ticks.push(10 ** last)
    return ticks
  }
  return scale
}

/**
 * label → band centre, with `.band(label)` → `{ x, w }`, `.bandwidth()`,
 * `.step()` and `.index(px)` (the nearest band, for hover). Paddings are
 * fractions of the step, as in d3: `paddingInner: 1, paddingOuter: 0` spreads
 * bandless points from edge to edge, the line chart's layout.
 */
export function scaleBand(labels, range, { paddingInner = 0.2, paddingOuter = 0.1 } = {}) {
  const n = labels.length
  const [r0, r1] = range
  const width = r1 - r0
  const units = n - paddingInner + 2 * paddingOuter
  const step = n && units > EPS ? width / units : width
  const bandwidth = Math.max(0, step * (1 - paddingInner))
  const start = n && units > EPS ? r0 + paddingOuter * step : r0 + (width - bandwidth) / 2
  const index = new Map(labels.map((l, i) => [String(l), i]))
  const scale = label => {
    const i = index.get(String(label))
    return i == null ? null : start + i * step + bandwidth / 2
  }
  scale.band = label => {
    const i = index.get(String(label))
    return i == null ? null : { x: start + i * step, w: bandwidth }
  }
  scale.bandwidth = () => bandwidth
  scale.step = () => step
  scale.domain = () => labels
  scale.range = () => [r0, r1]
  scale.index = px => {
    if (!n) return null
    const i = step > 0 ? Math.round((px - start - bandwidth / 2) / step) : 0
    return Math.max(0, Math.min(n - 1, i))
  }
  return scale
}

const YEAR_RE = /^(\d{4})$/
const MONTH_RE = /^(\d{4})-(\d{2})$/
const QUARTER_RE = /^(\d{4})-?Q([1-4])$/i
// A trailing zone is `Z`, `+02:00`, `+0200` or Postgres' bare `+00`.
const DATE_TIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?(?:Z|[+-]\d{2}(?::?\d{2})?)?$/

function utc(y, mo, d, h = 0, mi = 0, s = 0) {
  // Date.UTC reads a year below 100 as 19xx, so `0000-01-01` is not a period.
  if (y < 100 || mo < 1 || mo > 12 || d < 1 || h > 23 || mi > 59 || s > 60) return null
  // Day 0 of the next month is the last day of this one: `2025-02-31` is not a date.
  if (d > new Date(Date.UTC(y, mo, 0)).getUTCDate()) return null
  const t = Date.UTC(y, mo - 1, d, h, mi, s)
  return Number.isFinite(t) ? t : null
}

// What each period string reads, null included: the compiler, the series
// and every layout pass parse the same x values again. Past MAX_PARSED
// strings it starts over.
const MAX_PARSED = 10000
const parsedPeriods = new Map()

/**
 * A period as ms since the epoch, or null when the value is not one. Accepts
 * `YYYY`, `YYYY-MM`, `YYYY-MM-DD`, `YYYY-MM-DDTHH:MM(:SS)` (a space for the T
 * and a trailing zone are tolerated; the wall-clock time is kept as written,
 * which is what a reader expects to see on the axis), `YYYY-Qn` and Dates.
 * Numbers are categories: a column of 2019…2025 draws as years either way,
 * and a column of four-digit codes must never become a timeline.
 */
export function parseTime(value) {
  if (value == null || value === '') return null
  if (value instanceof Date) {
    const t = value.getTime()
    return Number.isNaN(t) ? null : t
  }
  if (typeof value !== 'string') return null
  let t = parsedPeriods.get(value)
  if (t === undefined) {
    t = parsePeriod(value)
    if (parsedPeriods.size >= MAX_PARSED) parsedPeriods.clear()
    parsedPeriods.set(value, t)
  }
  return t
}

function parsePeriod(value) {
  const s = value.trim()
  let m = DATE_TIME_RE.exec(s)
  if (m) return utc(+m[1], +m[2], +m[3], m[4] ? +m[4] : 0, m[5] ? +m[5] : 0, m[6] ? +m[6] : 0)
  m = MONTH_RE.exec(s)
  if (m) return utc(+m[1], +m[2], 1)
  m = QUARTER_RE.exec(s)
  if (m) return utc(+m[1], (+m[2] - 1) * 3 + 1, 1)
  m = YEAR_RE.exec(s)
  if (m && +m[1] >= 1900 && +m[1] <= 2100) return utc(+m[1], 1, 1)
  return null
}

/** True when every non-empty value is a period (and there is at least one). */
export function isTimeColumn(values) {
  let seen = 0
  for (const v of values) {
    if (v == null || v === '') continue
    if (parseTime(v) == null) return false
    seen += 1
  }
  return seen > 0
}

/** The precision a single period was written at: `2025` → year, `2025-03-01T14:00` → hour. */
export function periodPrecision(value) {
  if (typeof value !== 'string') return 'day'
  const s = value.trim()
  if (QUARTER_RE.test(s)) return 'quarter'
  if (YEAR_RE.test(s)) return 'year'
  if (MONTH_RE.test(s)) return 'month'
  return /[T ]\d{2}:\d{2}/.test(s) ? 'hour' : 'day'
}

/** The cadence a typical gap of `days` between periods reads as. */
export function grainOfGap(days) {
  if (days < 0.75) return 'hour'
  if (days <= 2.5) return 'day'
  if (days <= 10) return 'week'
  if (days <= 45) return 'month'
  if (days <= 130) return 'quarter'
  return 'year'
}

/**
 * The cadence of a series from the median gap between its timestamps, the
 * rule the KPI sparkline shares, so a daily series that crosses the 1st never
 * reads as monthly. Null with fewer than two distinct timestamps.
 */
export function timeGrainOf(timestamps) {
  const ts = [...new Set(timestamps)].sort((a, b) => a - b)
  if (ts.length < 2) return null
  const gaps = ts
    .slice(1)
    .map((t, i) => (t - ts[i]) / 86400e3)
    .sort((a, b) => a - b)
  return grainOfGap(gaps[Math.floor(gaps.length / 2)])
}

const HOUR_MS = 3600e3
// Calendar intervals a time axis may tick at, finest first.
const INTERVALS = [
  ['hour', 1],
  ['hour', 2],
  ['hour', 3],
  ['hour', 6],
  ['hour', 12],
  ['day', 1],
  ['day', 2],
  ['week', 1],
  ['week', 2],
  ['month', 1],
  ['month', 2],
  ['month', 3],
  ['month', 6],
  ['year', 1],
  ['year', 2],
  ['year', 5],
  ['year', 10],
  ['year', 20],
  ['year', 50],
  ['year', 100],
]
const UNIT_RANK = { hour: 0, day: 1, week: 2, month: 3, year: 4 }
const GRAIN_RANK = { hour: 0, day: 1, week: 2, month: 3, quarter: 3, year: 4 }

// An interval finer than the data's own cadence: monthly bars never get weekly
// ticks, quarters never single months, years never Jan/Jul.
function finerThan([unit, n], grain) {
  const g = GRAIN_RANK[grain]
  if (g == null) return false
  if (UNIT_RANK[unit] < g) return true
  return grain === 'quarter' && unit === 'month' && n < 3
}

function floorTo(t, [unit, n]) {
  const d = new Date(t)
  const y = d.getUTCFullYear()
  const mo = d.getUTCMonth()
  const day = d.getUTCDate()
  switch (unit) {
    case 'hour':
      return Date.UTC(y, mo, day, Math.floor(d.getUTCHours() / n) * n)
    case 'day':
      return Date.UTC(y, mo, day)
    case 'week':
      // Weeks tick on Mondays.
      return Date.UTC(y, mo, day - ((d.getUTCDay() + 6) % 7))
    case 'month':
      return Date.UTC(y, Math.floor(mo / n) * n, 1)
    default:
      return Date.UTC(Math.floor(y / n) * n, 0, 1)
  }
}

function addInterval(t, [unit, n]) {
  const d = new Date(t)
  switch (unit) {
    case 'hour':
      return t + n * HOUR_MS
    case 'day':
      return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + n)
    case 'week':
      return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 7 * n)
    case 'month':
      return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1)
    default:
      return Date.UTC(d.getUTCFullYear() + n, 0, 1)
  }
}

const GRAIN_INTERVAL = {
  hour: ['hour', 1],
  day: ['day', 1],
  week: ['week', 1],
  month: ['month', 1],
  quarter: ['month', 3],
  year: ['year', 1],
}

/** The period after `t` at `grain` (a `timeGrainOf` cadence): the next hour, day, Monday, month, quarter or year. */
export function addPeriod(t, grain) {
  const iv = GRAIN_INTERVAL[grain]
  return iv ? addInterval(t, iv) : null
}

/**
 * The start of the period `t` falls in, at `grain`: the 1st of its month, its
 * Monday, its midnight, the first month of its quarter. A row dated at the end
 * of its period (`last_day()`, a month-end snapshot) still names the period it
 * belongs to, so counting periods from it never invents one beside it.
 */
export function periodFloor(t, grain) {
  const iv = GRAIN_INTERVAL[grain]
  return iv ? floorTo(t, iv) : null
}

// How a tick at this interval reads: quarterly data ticking every three or
// six months reads in quarters; anything else reads at its unit.
function labelGrain([unit, n], dataGrain) {
  if (unit === 'month' && n >= 3 && dataGrain === 'quarter') return 'quarter'
  return unit
}

// How ticks at the data's own points read: the finest calendar part they are
// written to, so four months read as months and five fiscal years as months
// of their years, never a year label repeated, and never finer than the
// data's own cadence, the floor the calendar intervals keep too, so one
// timestamped row among dates cannot turn its tick into a bare clock time.
function pointGrain(points, grain) {
  const ds = points.map(t => new Date(t))
  const coarse = GRAIN_RANK[grain] > GRAIN_RANK.hour
  if (!coarse && !ds.every(d => d.getUTCHours() === 0 && d.getUTCMinutes() === 0)) return 'hour'
  if (!ds.every(d => d.getUTCDate() === 1)) return 'day'
  if (grain === 'year' && ds.every(d => d.getUTCMonth() === 0)) return 'year'
  if (grain === 'quarter' && ds.every(d => d.getUTCMonth() % 3 === 0)) return 'quarter'
  return 'month'
}

// Every tick of `iv` inside [t0, t1], aligned to the calendar (even years,
// Mondays); `anchor` aligns a multi-unit interval to the first period instead,
// so a narrow axis over 2023–2025 shows 2023 and 2025 rather than the one
// even year inside it.
function ticksAt(iv, t0, t1, { anchor = false } = {}) {
  const out = []
  let t = floorTo(t0, anchor ? [iv[0], 1] : iv)
  for (let guard = 0; t <= t1 && guard < 1000; guard++) {
    if (t >= t0) out.push(t)
    t = addInterval(t, iv)
  }
  return out
}

// Months run 28 to 31 days and quarters 90 to 92. Laid out by the
// millisecond, February's bar stands nearer March's than January's does to
// February's, and the gaps between a year of equal bars jump from month to
// month. A month or quarter axis counts in months instead: each month one
// unit wide, linear inside it. Days, weeks and hours keep the plain clock,
// where every period is as long as the next.
const monthStart = m => Date.UTC(Math.floor(m / 12), m - 12 * Math.floor(m / 12), 1)
const MONTH_CLOCK = Object.freeze({
  units: t => {
    const d = new Date(t)
    const m = d.getUTCFullYear() * 12 + d.getUTCMonth()
    const start = monthStart(m)
    return m + (t - start) / (monthStart(m + 1) - start)
  },
  time: u => {
    const m = Math.floor(u)
    const start = monthStart(m)
    return start + (u - m) * (monthStart(m + 1) - start)
  },
})
const PLAIN_CLOCK = Object.freeze({ units: t => t, time: u => u })

/**
 * The clock a time axis at `grain` (a `timeGrainOf` cadence) is laid out on:
 * `units(ms)`, in which equal periods are equal distances, and its inverse
 * `time(units)`. Months on a month or quarter axis, milliseconds otherwise.
 */
export const periodClock = grain => (grain === 'month' || grain === 'quarter' ? MONTH_CLOCK : PLAIN_CLOCK)

/**
 * ms → pixel over `[t0, t1]`, linear on the grain's clock (`periodClock`)
 * so a year of months stands evenly. `grain` is the data's own cadence and
 * `points` its timestamps, ascending. `.ticks(count, { fits })` never ticks finer than
 * the grain (monthly bars get no Mondays): with no more than `count` points
 * the ticks are the points themselves; otherwise the calendar interval (hours,
 * days, Mondays, months, years) whose tick count is closest to `count` among
 * those `fits(ticks, grain)` accepts, an interval leaving fewer than two ticks
 * taken only when nothing finer fits. Ticks stay inside the points' range,
 * a bar chart's domain padding is for the bars, not for labels. Sets `.grain`
 * to how the ticks read (`hour`, `day`, `week`, `month`, `quarter`, `year`),
 * which `formatPeriod` takes. Accepts period strings too.
 */
export function scaleTime(domain, range, { grain = null, points = null } = {}) {
  const clock = periodClock(grain)
  const linear = scaleLinear(domain.map(clock.units), range)
  const scale = v => {
    const t = typeof v === 'number' ? v : parseTime(v)
    return t == null ? null : linear(clock.units(t))
  }
  scale.domain = () => [...domain]
  scale.range = linear.range
  scale.invert = px => clock.time(linear.invert(px))
  scale.grain = grain || 'day'
  scale.ticks = (count = 5, { fits = null } = {}) => {
    const [t0, t1] = domain
    if (!(t1 > t0)) return t1 === t0 ? [t0] : []
    const lo = points?.length ? Math.max(t0, points[0]) : t0
    const hi = points?.length ? Math.min(t1, points[points.length - 1]) : t1
    const inside = ticks => ticks.filter(t => t >= lo && t <= hi)
    const accept = (ticks, g) => ticks.length > 0 && (!fits || fits(ticks, g))
    if (points?.length && points.length <= count) {
      const own = inside(points)
      const g = pointGrain(own, grain)
      if (accept(own, g)) {
        scale.grain = g
        return own
      }
    }
    let best = null
    let coarsest = null
    for (const iv of INTERVALS) {
      if (finerThan(iv, grain)) continue
      const g = labelGrain(iv, grain)
      let ticks = inside(ticksAt(iv, t0, t1))
      if (ticks.length < 2 && iv[1] > 1) ticks = inside(ticksAt(iv, t0, t1, { anchor: true }))
      if (!ticks.length) continue
      coarsest = { ticks, g }
      if (!accept(ticks, g)) continue
      // Fewer than two ticks is no axis; a finer interval that fits keeps its place.
      if (ticks.length < 2 && best) continue
      const score = Math.abs(Math.log(ticks.length / count))
      if (!best || best.ticks.length < 2 || score < best.score) best = { ticks, g, score }
    }
    const pick = best || coarsest
    if (!pick) return []
    scale.grain = pick.g
    return pick.ticks
  }
  return scale
}
