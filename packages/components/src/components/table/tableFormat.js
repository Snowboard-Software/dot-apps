/**
 * Value formatting for table columns. One formatter per value column, built
 * from every reading it will show, so a column lines up: one display unit
 * (no "€1.3K" above "€2.8M"), one number of decimals, the sign outside the
 * currency prefix ("−€1,234"). The face carries the reading, the cell's title
 * the precise value wherever the face rounds it. A blank stays blank; zero
 * stays zero.
 *
 * `fmt` speaks the <kpi fmt> vocabulary: integer, decimal, currency, percent,
 * percent-ratio, percent-unit, text (and `plain`, the engine's own mode for ids
 * and years). A formula's percent is a ratio (ACTUAL / TARGET - 1 = 0.04 reads
 * 4%); a query column's percent is settled once per column the way the KPI
 * tile settles it: readings that all sit within ±1.5 are ratios, anything
 * larger is already in percent.
 *
 * On screen a negative carries the true minus (U+2212): a hyphen leaves a gap
 * under tabular figures. Copy and CSV put the ASCII minus back.
 */

import { currencyCode, symbolForCurrency } from '@/utils/currencyColumns'
import { compactUrls as _compactUrls, httpUrl as _httpUrl } from './tableLinks.js'

export function compactUrls(...args) {
  return _compactUrls(...args)
}

export function httpUrl(...args) {
  return _httpUrl(...args)
}

const CURRENCY_SYMBOL = {
  USD: '$',
  EUR: '€',
  GBP: '£',
  JPY: '¥',
  CHF: 'CHF ',
  SEK: 'kr ',
  NOK: 'kr ',
  DKK: 'kr ',
}

const UNIT_SCALE = { k: [1e3, 'K'], m: [1e6, 'M'], b: [1e9, 'B'] }

const PERCENT_FMTS = new Set(['percent', 'percent-ratio', 'percent-unit'])

export const MINUS = '−'

function isPercentFmt(fmt) {
  return PERCENT_FMTS.has(String(fmt || '').toLowerCase())
}

/** A finite number from a cell, or null. Reads "1,234.5" but never a date. */
export function toNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'bigint') return Number(value)
  if (typeof value !== 'string') return null
  const text = value.trim()
  // Past 15 digits a number loses digits: an ICCID or a long account number stays text.
  if (/^[-+]?\d{16,}$/.test(text)) return null
  if (!/^[-+]?(\d{1,3}(,\d{3})+|\d+)?(\.\d+)?([eE][-+]?\d+)?$/.test(text) || !/\d/.test(text)) return null
  const number = Number(text.replace(/,/g, ''))
  return Number.isFinite(number) ? number : null
}

// A loop, not Math.max(...values): a 20,000-row column overflows the call stack.
function largestOf(values) {
  let largest = 0
  for (const value of values) if (value > largest) largest = value
  return largest
}

function median(sorted) {
  if (!sorted.length) return 0
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

// One formatter per number of decimals: building one per cell made a 20,000-row table take seconds.
const numberFormats = new Map()
function grouped(abs, decimals) {
  if (decimals === 0 && abs < 1e15) {
    // A whole number groups the same by hand as Intl does, at a third of the cost.
    const digits = String(Math.round(abs))
    return digits.length > 3 ? digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : digits
  }
  let format = numberFormats.get(decimals)
  if (!format) {
    format = new Intl.NumberFormat('en-US', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
      useGrouping: true,
    })
    numberFormats.set(decimals, format)
  }
  return format.format(abs)
}

const shownValue = text => Number(text.replace(/,/g, ''))
const roundTo = (value, places) => Math.round(value * 10 ** places) / 10 ** places

/** The fewest decimals, up to `most`, that write a magnitude whole: 253.6 carries one, 0.0004 four. Float noise carries none. */
export function decimalsCarried(magnitude, most) {
  for (let places = 0; places < most; places++) {
    if (Math.abs(roundTo(magnitude, places) - magnitude) <= magnitude * 1e-12) return places
  }
  return most
}

const asText = value => (value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value))

/**
 * The display unit `auto` picks: the largest unit that leaves at least four in
 * five non-zero readings at 1 or more, so most cells keep a whole digit.
 */
function autoUnit(magnitudes) {
  const nonZero = magnitudes.filter(v => v > 0)
  if (!nonZero.length) return null
  for (const unit of ['b', 'm', 'k']) {
    const [scale] = UNIT_SCALE[unit]
    if (scale === 1e3 && largestOf(nonZero) < 1e4) continue
    const atLeastOne = nonZero.filter(v => v >= scale).length
    if (atLeastOne / nonZero.length >= 0.8) return unit
  }
  return null
}

/**
 * `units="compact"`: a unit per figure, "$1.2M" beside "$340K" beside "$950".
 * B and M keep one decimal, K none; below a thousand, cents only when the
 * column holds them there. A figure that rounds up into the next unit takes it
 * ("1.0M", never "1,000K"). Returns [scale, unit, places].
 */
function compactUnit(magnitude, small, written) {
  const places = tier => written ?? tier
  if (roundTo(magnitude, places(small)) < 1e3) return [1, '', places(small)]
  if (roundTo(magnitude / 1e3, places(0)) < 1e3) return [1e3, 'K', places(0)]
  if (roundTo(magnitude / 1e6, places(1)) < 1e3) return [1e6, 'M', places(1)]
  return [1e9, 'B', places(1)]
}

/**
 * Build the formatter for one value column.
 *   spec:     { fmt, currency, decimals, units, formula, ratio, signed, totals }
 *             `signed` prints + on positives (sign-coloured columns); `totals`
 *             are the readings on total rows and columns, which settle a
 *             percent column's decimals with the body but never its unit.
 *   readings: every number the column will show (totals excluded)
 * Returns { format(v), precise(v), numeric, percent, percentScale }.
 */
export function columnFormatter(spec = {}, readings = []) {
  const fmt = String(spec.fmt || '').toLowerCase()
  if (fmt === 'text') {
    return { numeric: false, format: asText, precise: asText, percent: false, percentScale: 1 }
  }
  if (fmt === 'plain') {
    // Ids, codes and years: the digits as written, never summed or rounded.
    const plain = v => (v === null || v === undefined || Number.isNaN(v) ? '' : String(v))
    return { numeric: true, format: plain, precise: plain, percent: false, percentScale: 1 }
  }
  const numbers = readings.filter(v => typeof v === 'number' && Number.isFinite(v))
  const magnitudes = numbers.map(Math.abs)

  let percentScale = 1
  if (fmt === 'percent-ratio') percentScale = 100
  else if (fmt === 'percent') percentScale = spec.formula || (spec.ratio ?? largestOf(magnitudes) <= 1.5) ? 100 : 1
  const percent = isPercentFmt(fmt)

  const code = String(spec.currency || (fmt === 'currency' ? 'USD' : '')).toUpperCase()
  const prefix = fmt === 'currency' ? (CURRENCY_SYMBOL[code] ?? symbolForCurrency(code) ?? `${code} `) : ''

  const asked = percent ? '' : String(spec.units || '').toLowerCase()
  const compact = asked === 'compact'
  let unit = null
  if (asked === 'auto') unit = autoUnit(magnitudes)
  else if (UNIT_SCALE[asked]) unit = asked
  const [scale, unitSuffix] = unit ? UNIT_SCALE[unit] : [1, '']

  const scaledMagnitudes = magnitudes.map(v => (v * (percent ? percentScale : 1)) / scale).sort((a, b) => a - b)
  const typical = median(scaledMagnitudes)
  const allIntegers = scaledMagnitudes.every(v => Number.isInteger(v))

  const written =
    spec.decimals === null || spec.decimals === undefined || spec.decimals === '' ? NaN : Number(spec.decimals)
  const writtenDecimals = Number.isInteger(written) ? Math.max(0, Math.min(6, written)) : null
  let decimals = writtenDecimals
  // compact: below a thousand, cents only when the column holds cents there.
  const compactSmall =
    compact && magnitudes.some(v => v < 1e3 && Math.abs(roundTo(v, 2) - Math.round(v)) > 1e-9) ? 2 : 0
  if (decimals === null && !compact) {
    if (fmt === 'integer') decimals = 0
    else if (fmt === 'decimal') decimals = 2
    else if (percent) {
      // One count of decimals down the column, totals included: one decimal when any
      // reading sits below 10% (a 0.2% share never reads 0%) or just short of 100%.
      const shown = [...magnitudes, ...(spec.totals || []).filter(Number.isFinite).map(Math.abs)].map(
        v => v * percentScale
      )
      decimals = shown.some(v => (v > 0 && v < 10) || (v >= 99.5 && v < 100)) ? 1 : 0
    } else if (unit) decimals = typical > 0 && typical < 10 ? 1 : 0
    else if (allIntegers || typical >= 1000) decimals = 0
    // Cents add nothing to a column of six-figure amounts.
    else if (fmt === 'currency' && largestOf(magnitudes) >= 1e5) decimals = 0
    else {
      // The decimals the readings carry ("253.6", never "253.60"), at most two once any reads 1 or
      // more, and two significant digits in a column of small readings: a 0.0345 rate reads 0.035.
      const small = largestOf(scaledMagnitudes) < 1 && typical > 0 && typical < 0.1
      const most = small ? 1 - Math.floor(Math.log10(typical)) : 2
      let carried = 0
      for (const magnitude of scaledMagnitudes) {
        carried = Math.max(carried, decimalsCarried(magnitude, most))
        if (carried === most) break
      }
      // Money keeps its cents.
      decimals = fmt === 'currency' && !small ? 2 : carried
    }
    decimals = Math.max(0, Math.min(6, decimals))
  }

  const suffixFor = unitText => (percent ? '%' : unitText)

  // How a figure shows: the unit it is divided into, the decimals it keeps, and its digits.
  function faceOf(magnitude) {
    const [divisor, unitText, places] = compact
      ? compactUnit(magnitude, compactSmall, writtenDecimals)
      : [scale, unitSuffix, decimals]
    return { divisor, unitText, places, digits: grouped(magnitude / divisor, places) }
  }

  function format(value) {
    if (value === null || value === undefined || Number.isNaN(value)) return ''
    if (typeof value !== 'number') return String(value)
    const scaled = value * (percent ? percentScale : 1)
    const magnitude = Math.abs(scaled)
    const { divisor, unitText, places, digits } = faceOf(magnitude)
    const shown = magnitude / divisor
    const minus = scaled < 0 ? MINUS : ''
    const suffix = suffixFor(unitText)
    // In the "<" and ">" forms only a loss keeps its sign: the colour already says a gain.
    if (scaled !== 0 && shown < 0.5 * 10 ** -places && shownValue(digits) === 0) {
      // Not zero, just smaller than the column shows: say so, never "€0K".
      return `${minus}<${prefix}${grouped(10 ** -places, places)}${suffix}`
    }
    if (percent && magnitude < 100 && magnitude >= 99.5 && shownValue(digits) >= 100) {
      // Just short of the whole never reads as the whole.
      const near = Math.max(places, 1)
      return `${minus}>${grouped(100 - 10 ** -near, near)}%`
    }
    const sign = minus || (spec.signed && scaled > 0 ? '+' : '')
    return `${sign}${prefix}${digits}${suffix}`
  }

  /**
   * The figure at its own precision, for the cell's title: "€0.0004" under "<€1", "0.035"
   * under "0.04", "€1,234,567" under "€1.2M". Money shows cents from a unit up. Blank when
   * the face already says it all: "€1,156.00" and "25.0%" hide nothing.
   */
  function precise(value) {
    if (value === null || value === undefined || Number.isNaN(value)) return ''
    if (typeof value !== 'number') return String(value)
    const scaled = value * (percent ? percentScale : 1)
    const magnitude = Math.abs(scaled)
    const face = faceOf(magnitude)
    const carried = decimalsCarried(magnitude, 10)
    // Two significant digits at least, of the figure and, under a ">99.9%", of its gap to the whole.
    const significant = magnitude ? 1 - Math.floor(Math.log10(magnitude)) : 0
    const gap = percent && magnitude < 100 ? 1 - Math.floor(Math.log10(100 - magnitude)) : 0
    let places = Math.min(carried, Math.max(2, significant, gap, face.places + 1))
    // Money in cents from a unit up; below one, in as many places as the figure needs.
    if (fmt === 'currency') places = !carried ? 0 : magnitude >= 1 ? 2 : Math.max(2, Math.min(carried, significant))
    const digits = grouped(magnitude, places)
    const exact = shownValue(digits)
    if (Math.abs(shownValue(face.digits) * face.divisor - exact) <= Math.max(exact, 1) * 1e-9) return ''
    // Never a negative zero.
    return `${scaled < 0 && exact !== 0 ? MINUS : ''}${prefix}${digits}${percent ? '%' : ''}`
  }

  return { numeric: true, format, precise, percent, percentScale, decimals }
}

// ── Text-like values: dates, times, durations, flags, lists ────────────────

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
// A day or a moment as databases send them: 2026-02-02, 2026-02-02T05:07:11.563,
// 2026-04-07 23:39:51+02:00, ...Z.
const ISO_MOMENT =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?$/i
// An ISO 8601 duration as an interval serializes: PT6H7M, P1DT2H35M, -PT30S.
const ISO_DURATION =
  /^([-+])?P(?:(\d+(?:[.,]\d+)?)W)?(?:(\d+(?:[.,]\d+)?)D)?(?:T(?:(\d+(?:[.,]\d+)?)H)?(?:(\d+(?:[.,]\d+)?)M)?(?:(\d+(?:[.,]\d+)?)S)?)?$/i
// A time of day as a TIME column serializes: 03:11:00, 21:17:00.123.
const ISO_TIME = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?$/

const pad = n => String(n).padStart(2, '0')

function zoneOf(text) {
  if (!text) return null
  if (/^z$/i.test(text)) return '+00:00'
  const digits = text.replace(':', '')
  return `${digits.slice(0, 3)}:${digits.slice(3, 5) || '00'}`
}

const zoneMinutes = zone => (zone[0] === '-' ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(4, 6)))

/**
 * Whether a column's offsets name more than one zone. A database serializes every timestamp
 * in its session's zone, so a year of Berlin times reads +01:00 in winter and +02:00 in
 * summer: two offsets an hour apart are one zone through daylight saving.
 */
function severalZones(zones) {
  const offsets = [...new Set(zones)]
  if (offsets.length < 2) return false
  return !(
    offsets.length === 2 &&
    offsets.every(Boolean) &&
    Math.abs(zoneMinutes(offsets[0]) - zoneMinutes(offsets[1])) === 60
  )
}

/** The parts of a time of day, or null. */
function parseTime(value) {
  if (typeof value !== 'string') return null
  const m = value.trim().match(ISO_TIME)
  if (!m || +m[1] > 24 || +m[2] > 59 || +(m[3] ?? 0) > 59) return null
  return { h: +m[1], mi: +m[2], s: +(m[3] ?? 0), fraction: m[4] ? Number(`0.${m[4]}`) : 0 }
}

/** The parts of an ISO date or timestamp, or null. */
function parseMoment(value) {
  if (typeof value !== 'string') return null
  const m = value.trim().match(ISO_MOMENT)
  if (!m) return null
  const [, y, mo, d, h, mi, s, fraction, zone] = m
  if (+mo < 1 || +mo > 12 || +d < 1 || +d > 31) return null
  return {
    y: +y,
    mo: +mo,
    d: +d,
    timed: h !== undefined,
    h: +(h ?? 0),
    mi: +(mi ?? 0),
    s: +(s ?? 0),
    fraction: fraction ? Number(`0.${fraction}`) : 0,
    zone: zoneOf(zone),
  }
}

/** Seconds in an ISO 8601 duration, or null. */
function parseDuration(value) {
  if (typeof value !== 'string') return null
  const m = value.trim().match(ISO_DURATION)
  if (!m || !m.slice(2).some(Boolean)) return null
  const part = i => (m[i] ? Number(m[i].replace(',', '.')) : 0)
  const seconds = ((part(2) * 7 + part(3)) * 24 + part(4)) * 3600 + part(5) * 60 + part(6)
  return m[1] === '-' ? -seconds : seconds
}

/**
 * A column's kind, from its values: 'moment' (ISO dates and timestamps),
 * 'duration' (ISO durations), 'time' (times of day), 'boolean', or null for
 * anything else. Every filled value must agree.
 */
function valueKind(values) {
  const filled = values.filter(v => v !== null && v !== undefined && v !== '')
  if (!filled.length) return null
  if (filled.every(v => typeof v === 'boolean')) return 'boolean'
  if (filled.every(v => parseMoment(v))) return 'moment'
  if (filled.every(v => parseDuration(v) !== null)) return 'duration'
  if (filled.every(v => parseTime(v))) return 'time'
  return null
}

/**
 * What a value of a kind sorts by: a moment by its instant (an offset counts),
 * a duration by its length, a time by the seconds since midnight. Anything else
 * sorts as itself.
 */
export function sortKeyOf(kind) {
  if (kind === 'moment') {
    return value => {
      const p = parseMoment(value)
      if (!p) return value
      const [sign, hours, minutes] = p.zone
        ? [p.zone[0] === '-' ? -1 : 1, +p.zone.slice(1, 3), +p.zone.slice(4)]
        : [1, 0, 0]
      return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s, p.fraction * 1000) - sign * (hours * 60 + minutes) * 60000
    }
  }
  if (kind === 'duration') return value => parseDuration(value) ?? value
  if (kind === 'time') {
    return value => {
      const p = parseTime(value)
      return p ? p.h * 3600 + p.mi * 60 + p.s + p.fraction : value
    }
  }
  return value => value
}

function durationText(total) {
  let rest = Math.abs(total)
  const parts = []
  for (const [size, unit] of [
    [86400, 'd'],
    [3600, 'h'],
    [60, 'm'],
  ]) {
    const count = Math.floor(rest / size)
    rest -= count * size
    if (count) parts.push(`${count}${unit}`)
  }
  const seconds = roundTo(rest, 3)
  if (seconds) parts.push(`${seconds}s`)
  return `${total < 0 ? MINUS : ''}${parts.join(' ') || '0s'}`
}

/** A flag reads Yes or No, a list "bio, vegan" (blank when empty), an object its JSON. */
function displayValue(value) {
  if (value === null || value === undefined) return ''
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (Array.isArray(value)) {
    return value
      .map(item => (item !== null && typeof item === 'object' ? JSON.stringify(item) : asText(item)))
      .filter(Boolean)
      .join(', ')
  }
  return asText(value)
}

// A flag says Yes or No on hover too, and a list shows every item already: its JSON adds nothing.
const exactValue = value => (typeof value === 'boolean' || Array.isArray(value) ? displayValue(value) : asText(value))

/**
 * The formatter for a column that is not a number, from every value it holds,
 * one format per column:
 *   timestamps   "2 Feb 2026, 05:07": seconds only when any are non-zero, the
 *                offset only when the rows are in more than one zone, no time
 *                when every one is midnight
 *   days         "2 Feb 2026"; when every one starts a month, "Feb 2026"
 *   durations    "6h 7m", "1d 2h 35m"
 *   times        "03:11": seconds only when any are non-zero
 *   flags        Yes / No; lists "bio, vegan"; objects stay JSON
 * The ISO text shows on hover where the face leaves something out; sort and CSV
 * keep the raw value.
 */
export function textColumnFormatter(values) {
  const filled = values.filter(v => v !== null && v !== undefined && v !== '')
  const kind = valueKind(filled)
  // A date column repeats its values: each is read once.
  const remembered = read => {
    const seen = new Map()
    return value => {
      if (typeof value !== 'string') return read(value)
      let text = seen.get(value)
      if (text === undefined) {
        text = read(value)
        if (seen.size < 50000) seen.set(value, text)
      }
      return text
    }
  }
  if (kind === 'moment') {
    const parts = filled.map(parseMoment)
    const midnight = parts.every(p => !p.timed || (p.h === 0 && p.mi === 0 && p.s === 0 && p.fraction === 0))
    const monthly = midnight && parts.every(p => p.d === 1)
    const seconds = parts.some(p => p.s !== 0 || p.fraction !== 0)
    const zoned = severalZones(parts.map(p => p.zone))
    const format = remembered(value => {
      const p = parseMoment(value)
      if (!p) return displayValue(value)
      if (monthly) return `${MONTHS[p.mo - 1]} ${p.y}`
      const day = `${p.d} ${MONTHS[p.mo - 1]} ${p.y}`
      if (midnight) return day
      const time = `${pad(p.h)}:${pad(p.mi)}${seconds ? `:${pad(p.s)}` : ''}`
      const zone = zoned && p.zone ? ` ${p.zone === '+00:00' ? 'UTC' : p.zone}` : ''
      return `${day}, ${time}${zone}`
    })
    // The ISO text on hover only where the face leaves something out: a fraction of a second, or
    // the offset a column in one zone drops.
    const precise = value => {
      const p = parseMoment(value)
      return p && (p.fraction || (p.zone && !zoned)) ? asText(value) : format(value)
    }
    return { numeric: false, kind, format, precise }
  }
  if (kind === 'duration') {
    const format = remembered(value => {
      const seconds = parseDuration(value)
      return seconds === null ? displayValue(value) : durationText(seconds)
    })
    return { numeric: false, kind, format, precise: format }
  }
  if (kind === 'time') {
    const seconds = filled.some(value => {
      const p = parseTime(value)
      return p.s !== 0 || p.fraction !== 0
    })
    const format = remembered(value => {
      const p = parseTime(value)
      return p ? `${pad(p.h)}:${pad(p.mi)}${seconds ? `:${pad(p.s)}` : ''}` : displayValue(value)
    })
    // A fraction of a second is the one thing the face drops.
    return {
      numeric: false,
      kind,
      format,
      precise: value => (parseTime(value)?.fraction ? asText(value) : format(value)),
    }
  }
  return { numeric: false, kind, format: displayValue, precise: exactValue }
}

// ── Headers ────────────────────────────────────────────────────────────────

// Words a header writes as people do. Shared in spirit with the report renderer's ACRONYMS.
// None is an ordinary word in a column name: "pos" (a player's position) and "anz" (German
// Anzahl) stay out.
const ACRONYMS = Object.fromEntries(
  [
    'ARR MRR NRR GRR ACV TCV ARPU ARPA LTV CLV CAC CPA CPC CPI CPL CPM CTR ROAS ROI IRR NPV CAGR EPS PE',
    'NPS CSAT KPI AOV GMV COGS EBIT EBITDA VAT FTE SLA OKR ETA DAU WAU MAU MQL SQL SEO PPC UTM CTA SMS xG xA',
    'YTD MTD QTD WTD TTM LTM YoY MoM QoQ WoW',
    'ID IDs SKU EAN GTIN IBAN UUID URL ISO PLZ GL AR AP PO IP API CRM ERP SaaS B2B B2C AWS GCP AI LLM UI UX QA',
    // Inventory classes: "abc_class" reads "ABC class".
    'ABC XYZ',
    'CPU GPU vCPU GB TB kWh MWh EU US UK EMEA APAC AMER LATAM DACH MENA',
  ]
    .join(' ')
    .split(' ')
    .map(word => [word.toLowerCase(), word])
)
// A share of a hundred, however the name spells it.
const PERCENT_WORDS = new Set(['pct', 'percent', 'percentage'])
// A last word that says how the warehouse stores a value, which no reader needs: "created_ts".
const STORAGE_WORDS = new Set(['ts', 'e164'])
// A unit the cells do not show: it reads in parentheses after the name, "Weight (kg)".
const UNIT_WORDS = {
  kg: 'kg',
  km: 'km',
  cm: 'cm',
  mm: 'mm',
  ml: 'ml',
  lb: 'lb',
  lbs: 'lbs',
  oz: 'oz',
  kwh: 'kWh',
  mwh: 'MWh',
}
// A currency code that is never an ordinary word ("eur", "usd"; "all" or "cad" may be one): a
// name of one such word is the only kind currencyCode reads as a code on its own.
const isCurrencyWord = lower => /^[a-z]{3}$/.test(lower) && currencyCode(lower) !== null

/** An acronym as people write it, plural too ("kpis" reads "KPIs"), or null. */
function acronym(lower) {
  if (ACRONYMS[lower]) return ACRONYMS[lower]
  // Two letters and an s ("pos", "ars") are words or codes of their own.
  const single = lower.length > 3 && lower.endsWith('s') ? ACRONYMS[lower.slice(0, -1)] : null
  return single ? `${single}s` : null
}

/**
 * "gross_margin_pct" → "Gross margin %", "customer_nps" → "Customer NPS": the
 * column's own words, readable. A trailing currency code goes when the column
 * is formatted in that currency ("revenue_eur" shown in euros reads "Revenue").
 * Unit words read the same in any case: "completion_rate_PERCENT" is
 * "Completion rate %", and an all-caps warehouse name is words ("ORG_ID" reads
 * "Org ID"). A storage suffix goes ("midnight_ts" reads "Midnight"), a unit
 * reads in parentheses ("weight_kg" is "Weight (kg)"), and a Yes/No column
 * (`flag`) drops its "is": "is_organic" reads "Organic".
 */
export function humanizeColumn(name, { currency = null, flag = false } = {}) {
  const raw = String(name ?? '').trim()
  if (!raw) return ''
  // A name someone wrote with spaces keeps its spelling; an identifier reads in lower case.
  const written = /\s/.test(raw) && raw !== raw.toUpperCase() && raw !== raw.toLowerCase()
  const spaced = /\s/.test(raw)
    ? raw
    : raw.replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2').replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2')
  const words = spaced.replace(/_+/g, ' ').split(/\s+/).filter(Boolean)
  if (words.length > 1 && STORAGE_WORDS.has(words[words.length - 1].toLowerCase())) words.pop()
  if (flag && words.length > 1 && /^(is|has)$/i.test(words[0])) words.shift()
  const unit = words.length > 1 ? UNIT_WORDS[words[words.length - 1].toLowerCase()] : null
  if (unit) words.pop()
  const code = currencyCode(raw)
  if (words.length > 1 && code && currency && code === String(currency).toUpperCase()) {
    words.pop()
    // "Umsatz in EUR" reads "Umsatz", not "Umsatz in".
    if (words.length > 1 && /^(in|en|i)$/i.test(words[words.length - 1])) words.pop()
  }
  const text = words
    .map((word, i) => {
      const lower = word.toLowerCase()
      // A name that is only "pct" says Percent; beside other words it is the % sign.
      if (PERCENT_WORDS.has(lower)) return words.length > 1 ? '%' : 'Percent'
      const known = acronym(lower)
      if (known) return known
      if (/^(q[1-4]|fy\d{2,4}|h[12]|p\d{2})$/.test(lower)) return word.toUpperCase()
      // A currency code that stays reads as one: "Revenue CAD" beside "Revenue EUR", "USD revenue".
      if (isCurrencyWord(lower) || (code && i === words.length - 1 && lower === code.toLowerCase())) {
        return lower.toUpperCase()
      }
      return written ? word : lower
    })
    .join(' ')
  return text.charAt(0).toUpperCase() + text.slice(1) + (unit ? ` (${unit})` : '')
}
