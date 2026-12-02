/**
 * The readings the chart kit prints: the compact value a mark can hold, the
 * tick an axis shows, the calendar period a time axis, a tooltip and the KPI
 * sparkline's tick row name.
 * Precise values come from `@/utils/kpiFormat`'s `preciseValueLabel`; this
 * file owns everything shorter than that, so every chart reads the same.
 */
import {
  currencySymbol,
  fmtNum,
  isPercentFmt,
  localizeNumberText,
  percentScale,
  reachesThousand,
  unitReading,
} from '@/utils/kpiFormat'
import { localeCompact, localeFull, localePercent, localeUnits } from '@/utils/localeNumber'
import { stepDecimals } from './scales'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const QUARTER_RE = /^(\d{4})-?Q([1-4])$/i
const DATE_RE = /^(\d{4})-(\d{2})(?:-(\d{2}))?/
const TIME_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/

const num = (n, digits, pad = false) => fmtNum(n, digits, pad ? digits : 0)

// The units a reading abbreviates to, largest first. B is the last: a value
// past a thousand billion reads `1,000B` rather than inventing a T. A
// reading in a locale takes that locale's units instead (`localeUnits`).
const UNITS = [
  { div: 1e9, suffix: 'B' },
  { div: 1e6, suffix: 'M' },
  { div: 1e3, suffix: 'K' },
]
// The next unit up from `unit` (null: plain units), the one a reading
// rounded up to a thousand of `unit` is read in instead.
const unitAbove = unit => (unit ? UNITS[UNITS.indexOf(unit) - 1] : UNITS.at(-1))

// A reading outside a locale: its digits in the figure's separators, its
// unit and currency around them, the sign outside both (`−€1,5M`).
const plainReading = (value, digits, { symbol = '', unit = '', separators } = {}) =>
  unitReading(value, localizeNumberText(digits, separators), { prefix: symbol, suffix: unit })

const moneyCode = (explicit, currency) => (explicit === 'currency' ? (currency || 'USD').toUpperCase() : null)

// The decimals a reading in a compact unit keeps: whole from ten of a
// thousand (`35K`), one below that and in every larger unit (`1.3M`, `35,3万`).
const unitDecimals = (unit, scaled) => (unit.div <= 1e3 && scaled >= 10 ? 0 : 1)

/**
 * The short reading a cell can hold: K/M/B, whole percents, sign outside the
 * prefix. `separators` are the figure's (Plotly's `layout.separators`): the
 * digits print in them. With a `locale` the reading is that locale's, its
 * units, words, currency and spaces (`184,1 Mio. €`, `€ 184,1 mln.`), at the
 * digits it would print anyway.
 * `decimals` widens the reading past its usual digits (`1.32M` for `1.3M`)
 * where two readings would otherwise collide, a line chart's last
 * values, and is never fewer than the reading needs to differ. `padDecimals`
 * then prints that many either way (`1.30M` beside `1.32M`), for a column of
 * readings that must line up rather than read at four precisions. The unit
 * follows the digits printed, so 999,500 reads `1M`, and the minus is U+2212,
 * only where those digits are not zero.
 */
export function compactValue(v, { fmt, currency, separators, locale, decimals = null, padDecimals = false } = {}) {
  const explicit = (fmt || '').toLowerCase()
  const pad = padDecimals && decimals != null
  const digits = usual => (decimals == null ? usual : Math.max(usual, decimals))
  if (isPercentFmt(explicit)) {
    const n = percentScale(explicit)(v)
    const abs = Math.abs(n)
    const shown = digits(abs >= 10 || abs === 0 ? 0 : 1)
    if (locale) return localePercent(n, { locale, decimals: shown, padDecimals: pad })
    return plainReading(n, num(abs, shown, pad), { unit: '%', separators })
  }
  const abs = Math.abs(v)
  // Plain digits: whole numbers from 100, a decimal from 10, cents on money.
  const plainDecimals = () => {
    if (explicit === 'integer') return [0, false]
    if (abs >= 100) return [digits(0), pad]
    if (abs >= 10) return [digits(1), pad]
    if (explicit === 'currency' && abs % 1 !== 0) return [digits(2), true]
    return [digits(abs % 1 === 0 ? 0 : 2), pad]
  }
  if (locale) return localeCompactValue(v, { explicit, currency, locale, digits, pad, plainDecimals })
  const reading = unit => {
    if (unit) return num(abs / unit.div, digits(unitDecimals(unit, abs / unit.div)), pad)
    if (explicit === 'integer') return num(Math.round(abs), 0)
    const [shown, padded] = plainDecimals()
    return explicit === 'currency' && abs % 1 !== 0 && abs < 10 ? abs.toFixed(shown) : num(abs, shown, padded)
  }
  let unit = UNITS.find(({ div }) => abs >= div)
  let text = reading(unit)
  if (reachesThousand(text) && unitAbove(unit)) {
    unit = unitAbove(unit)
    text = reading(unit)
  }
  const symbol = explicit === 'currency' ? currencySymbol(currency) : ''
  return plainReading(v, text, { symbol, unit: unit?.suffix, separators })
}

// `compactValue` in a locale: the same choice of unit and digits, on the
// locale's units. A reading whose rounding reaches the next unit's start is
// read in that unit, as 999,500 reads `1M`.
function localeCompactValue(v, { explicit, currency, locale, digits, pad, plainDecimals }) {
  const units = localeUnits(locale)
  const abs = Math.abs(v)
  const shownIn = unit => digits(unitDecimals(unit, abs / unit.div))
  const reaches = (unit, above) => {
    if (!above) return false
    const [shown] = unit ? [shownIn(unit)] : plainDecimals()
    const div = unit ? unit.div : 1
    return Number((abs / div).toFixed(Math.min(shown, 20))) * div >= above.from
  }
  let unit = units.find(u => abs >= u.from) ?? null
  const above = unit ? units[units.indexOf(unit) - 1] : units.at(-1)
  if (reaches(unit, above)) unit = above
  const code = moneyCode(explicit, currency)
  if (unit) return localeCompact(v, unit, { locale, currency: code, decimals: shownIn(unit), padDecimals: pad })
  const [shown, padded] = plainDecimals()
  return localeFull(explicit === 'integer' ? Math.round(v) : v, {
    locale,
    currency: code,
    decimals: shown,
    padDecimals: padded,
  })
}

// Whether a printed share reads what the drawing shows: a slice short of the
// whole never reads `100%`, one with a sweep of its own never `0%`.
const honestShare = (share, text) => {
  const read = Number(text.slice(0, -1))
  return (share >= 100 || read < 100) && (share <= 0 || read > 0)
}

/**
 * Shares of one whole (in percent units) as the kit prints them, all at one
 * precision, so a ring never reads `6%` beside `7.7%`: whole percents, or one
 * decimal where a whole percent would read what the drawing contradicts, a
 * slice short of the whole as `100%` or one with a sweep of its own as `0%`.
 * A sliver even one decimal cannot tell from the edge says which side of it
 * it is on, `<0.1%` or `>99.9%`, rather than widening every sibling for it.
 */
export function shareTexts(shares) {
  const whole = shares.map(share => `${num(share, 0)}%`)
  if (whole.every((text, i) => honestShare(shares[i], text))) return whole
  return shares.map(preciseShareText)
}

/** A share at the decimals a saved template names (`%{percent:.1%}`), as Plotly prints it. */
export const fixedShareText = (share, decimals) => `${num(share, decimals, true)}%`

/** One share of a whole, as `shareTexts` prints it. */
export const shareText = share => shareTexts([share])[0]

/**
 * One share at one decimal, a decimal finer than the ring's, as Plotly
 * prints a hovered share, with the ring's honest ends: a sliver that one
 * decimal cannot tell from an edge reads `<0.1%` or `>99.9%`.
 */
export function preciseShareText(share) {
  const text = `${num(share, 1, true)}%`
  return honestShare(share, text) ? text : share > 50 ? '>99.9%' : '<0.1%'
}

/**
 * Whether `cells` already are each value's share of their sum, as a ratio or
 * a percentage, rounded to the decimals they are written with: Plotly's own
 * %{percent}. A ratio written without decimals rounds every share to 0 or 1,
 * which a column of zeros or a yes/no flag matches as well, so it names no
 * share.
 */
export function repeatsShare(cells, values) {
  const total = values.reduce((sum, value) => sum + value, 0)
  const decimals = cells.map(cell => {
    const digits = typeof cell === 'number' && /^\d+(?:\.(\d+))?$/.exec(String(cell))
    return digits ? (digits[1]?.length ?? 0) : null
  })
  if (!(total > 0) || decimals.includes(null)) return false
  const scale = 10 ** Math.max(...decimals)
  return (scale > 1 ? [1, 100] : [100]).some(unit =>
    cells.every((cell, i) => Math.round(cell * scale) === Math.round((values[i] / total) * unit * scale))
  )
}

/** What a category reads as where nobody named it, NULL and the empty string alike. */
export const BLANK = '(blank)'
export const categoryName = value => (value == null || value === '' ? BLANK : String(value))

/** `gross_margin_pct` → `Gross margin pct`, for legends and series names. */
export function humanizeColumn(name) {
  const s = String(name || '')
    .replace(/[_\s]+/g, ' ')
    .trim()
  return s ? s[0].toUpperCase() + s.slice(1) : ''
}

// The abbreviation a tick takes: the largest unit its value reaches whose
// reading at `step` needs at most two decimals, so 1,000 next to 1,000.5
// prints in full rather than as "1K" twice.
const tickFits = (unit, step) => !step || stepDecimals(step / unit.div) <= 2
const tickUnit = (abs, step) => UNITS.find(unit => abs >= unit.div && tickFits(unit, step)) ?? null

/**
 * An axis tick: whole numbers, K/M/B for thousands and up, `%` for percent
 * formats, the currency prefix with the sign outside it, its digits in the
 * figure's `separators`. `step` is the nice step the ticks stand on, and
 * decides the decimals, every tick then differs from its neighbours, which a
 * two-decimal cap cannot promise at 0.002; with no step up to two decimals
 * are kept where they exist (`2.5K`, `0.25`).
 * `integer` rounds a tick whole.
 *
 * With a `locale` the tick is that locale's (`50 Mio. €`, `50 M€`), and the
 * whole axis reads in one unit, the one its farthest tick `reach` takes: a
 * German axis to 1.2 million reads `0,2 Mio. €` … `1,2 Mio. €`, never
 * `200.000 €` beside `1 Mio. €`, since German names no unit for thousands.
 */
export function formatTick(v, { fmt, currency, separators, locale, reach = null, step = 0 } = {}) {
  if (v == null || !Number.isFinite(Number(v))) return ''
  const value = Number(v)
  const explicit = (fmt || '').toLowerCase()
  const decimals = (s, fallback = 2) => (s > 0 ? stepDecimals(s) : fallback)
  if (isPercentFmt(explicit)) {
    const n = percentScale(explicit)(value)
    // A bare `percent` scales its value by 100 only when it reads as a ratio;
    // the step must scale with the value it sits under.
    const factor = value !== 0 && Math.abs(n / value) > 1.5 ? 100 : 1
    const shown = decimals(step * factor)
    if (locale) return localePercent(n, { locale, decimals: shown })
    return plainReading(n, num(Math.abs(n), shown), { unit: '%', separators })
  }
  const abs = Math.abs(value)
  if (locale) {
    const code = moneyCode(explicit, currency)
    const basis = Math.max(abs, Math.abs(reach ?? 0))
    const unit = value === 0 ? null : localeUnits(locale).find(u => basis >= u.from && tickFits(u, step))
    if (unit) return localeCompact(value, unit, { locale, currency: code, decimals: decimals(step / unit.div) })
    if (explicit === 'integer') return localeFull(Math.round(value), { locale, currency: code })
    return localeFull(value, { locale, currency: code, decimals: decimals(step) })
  }
  const reading = unit => {
    if (unit) return num(abs / unit.div, decimals(step / unit.div))
    return explicit === 'integer' ? num(Math.round(abs), 0) : num(abs, decimals(step))
  }
  let unit = tickUnit(abs, step)
  let text = reading(unit)
  const above = unitAbove(unit)
  if (reachesThousand(text) && above && tickFits(above, step)) {
    unit = above
    text = reading(unit)
  }
  const symbol = explicit === 'currency' ? currencySymbol(currency) : ''
  return plainReading(value, text, { symbol, unit: unit?.suffix, separators })
}

/**
 * Settle the `percent` convention for a whole axis at once. `percent` reads a
 * value as a ratio when it is small (0.62 → 62%), which is right per value but
 * wrong per axis: ticks at 1 and 2 must not read "100%" and "2%". When the
 * largest magnitude on the axis is at most 1.5 every value is a ratio,
 * otherwise every value is already in percent units.
 */
export function resolvePercentFmt(fmt, values) {
  if ((fmt || '').toLowerCase() !== 'percent') return fmt
  let maxAbs = 0
  for (const v of values) if (v != null && Number.isFinite(Number(v))) maxAbs = Math.max(maxAbs, Math.abs(Number(v)))
  return maxAbs > 0 && maxAbs <= 1.5 ? 'percent-ratio' : 'percent-unit'
}

const pad2 = n => String(n).padStart(2, '0')

// The calendar parts of a period, from an ISO-like string, a ms timestamp or
// a Date. Timestamps read in UTC, the calendar the ISO strings are written in.
function periodParts(value) {
  if (value instanceof Date || typeof value === 'number') {
    const d = new Date(value)
    if (Number.isNaN(d.getTime())) return null
    return {
      year: String(d.getUTCFullYear()),
      month: d.getUTCMonth() + 1,
      day: d.getUTCDate(),
      time: `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`,
      quarter: null,
    }
  }
  const str = String(value)
  const q = QUARTER_RE.exec(str)
  if (q) return { year: q[1], month: (Number(q[2]) - 1) * 3 + 1, day: null, time: null, quarter: Number(q[2]) }
  const m = DATE_RE.exec(str)
  if (!m) return null
  const t = TIME_RE.exec(str)
  return {
    year: m[1],
    month: Number(m[2]),
    day: m[3] ? Number(m[3]) : null,
    time: t ? `${t[4]}:${t[5]}` : null,
    quarter: null,
  }
}

/**
 * A period as an axis prints it, in the reading the KPI sparkline uses so a
 * month looks the same on every card: `14:00`, `Jul 14`, `Jul 2025`,
 * `Q3 2025`, `2025`. `grain` is the cadence of the whole series (hour, day,
 * week, month, quarter, year); `full` is the tooltip's wordier form
 * (`Jul 14, 2025`, `Week of Jul 14, 2025`, `Jul 14, 06:00`). A value that is
 * not a period comes back as it was.
 */
export function formatPeriod(value, grain, { full = false } = {}) {
  if (value == null) return ''
  const p = periodParts(value)
  if (!p) return String(value)
  if (p.quarter) return `Q${p.quarter} ${p.year}`
  const mon = MONTHS[p.month - 1]
  if (!mon) return String(value)
  const day = p.day ?? 1
  if (grain === 'hour') {
    const hhmm = p.time || '00:00'
    return full ? `${mon} ${day}, ${hhmm}` : hhmm
  }
  if (grain === 'day' || grain === 'week') {
    const d = `${mon} ${day}`
    if (!full) return d
    return grain === 'week' ? `Week of ${d}, ${p.year}` : `${d}, ${p.year}`
  }
  if (grain === 'quarter') return `Q${Math.ceil(p.month / 3)} ${p.year}`
  if (grain === 'year') return p.year
  if (grain === 'month') return `${mon} ${p.year}`
  return p.day && p.day !== 1 ? `${mon} ${p.day}` : `${mon} ${p.year}`
}

export const DAY_MS = 86400e3
// About two months: ticks this far apart say nothing a month does not.
const MONTH_TICK_MS = 56 * DAY_MS
const instant = p => Date.UTC(+p.year, p.month - 1, p.day ?? 1, ...(p.time || '00:00').split(':').map(Number))

/**
 * The UTC instant a period's text names (`2025`, `2025-Q3`, `2025-07`,
 * `2025-07-14`, `2025-07-14T06:00`), NaN for text that names none. It reads
 * the value as text, so a number is a year or nothing, never a millisecond
 * after 1970: a KPI's period column of years stays years.
 */
export function periodInstant(value) {
  const str = String(value)
  if (/^\d{4}$/.test(str)) return Date.UTC(+str, 0, 1)
  const p = periodParts(str)
  return p ? instant(p) : NaN
}

/**
 * A row of period ticks, labelled as a row so it says when it is, the way a
 * time axis would label the same data. `grain` is the series' cadence.
 * - Day and week ticks about two months apart or more read as months with
 *   their year: `Jan 2025 … Oct 2026`.
 * - Closer ones that cross a year print it on the first tick and wherever it
 *   changes: `Nov 15, 2025`, `Dec 8`, `Jan 23, 2026`.
 * - Hourly ticks a day apart or more read as days; closer ones that cross a
 *   day name it the same way (`Oct 1`, `23:00`, `Oct 2, 22:00`), a midnight
 *   tick by its day alone, as a time axis does.
 * Ticks within one day or one year, and every other grain, read as
 * `formatPeriod` prints each of them.
 */
export function periodTickLabels(values, grain) {
  const labels = values.map(v => formatPeriod(v, grain))
  if (values.length < 2 || !['hour', 'day', 'week'].includes(grain)) return labels
  const parts = values.map(periodParts)
  if (parts.some(p => !p || p.quarter || !MONTHS[p.month - 1])) return labels
  const times = parts.map(instant)
  const nearest = Math.min(...times.slice(1).map((t, i) => t - times[i]))
  if (grain === 'hour') {
    if (nearest >= DAY_MS) return periodTickLabels(values, 'day')
    const day = p => `${p.year}-${p.month}-${p.day}`
    if (parts.every(p => day(p) === day(parts[0]))) return labels
    return labels.map((text, i) => {
      if (i && day(parts[i]) === day(parts[i - 1])) return text
      return parts[i].time === '00:00'
        ? formatPeriod(values[i], 'day')
        : formatPeriod(values[i], 'hour', { full: true })
    })
  }
  if (nearest >= MONTH_TICK_MS) return values.map(v => formatPeriod(v, 'month'))
  if (parts.every(p => p.year === parts[0].year)) return labels
  return labels.map((text, i) => (i && parts[i].year === parts[i - 1].year ? text : `${text}, ${parts[i].year}`))
}
