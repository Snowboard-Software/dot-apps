import { knownCurrency, localeFull, localePercent } from './localeNumber'
/**
 * Number formatting shared by the KPI tile, the gauge and the chart kit.
 *
 * Two conventions this has to keep straight are invisible in a rendered card
 * until they are wrong: a negative sign sits OUTSIDE the currency prefix, and
 * a percent column may arrive as a ratio (0.9) or already scaled (90).
 */

export const CURRENCY_SYMBOL = { GBP: '£', EUR: '€', USD: '$' }

// The money a symbol names where a figure writes one, beyond the three the
// kit prints itself: a figure's `R$` or `₹` is as plain a statement of its
// currency as its `€`. `¥` (yen or yuan) and `kr` (three crowns) name none.
const CODE_OF_SYMBOL = { $: 'USD', '€': 'EUR', '£': 'GBP', '₹': 'INR', R$: 'BRL', '₩': 'KRW', zł: 'PLN' }

/**
 * The ISO 4217 code an affix names: one of the symbols above, or a code Intl
 * knows (`CHF`, `SEK`), as a figure writes it in a tick prefix. Null for any
 * other text: `kr` and `¥` name more than one currency, `MAU` none.
 */
export function currencyCode(affix) {
  const text = String(affix ?? '').trim()
  if (Object.hasOwn(CODE_OF_SYMBOL, text)) return CODE_OF_SYMBOL[text]
  return knownCurrency(text) ? text : null
}

/**
 * The prefix the kit prints a currency with, outside a locale: its symbol, or
 * its code where it has none of the three (`CHF 1.2M`). Unnamed money is USD.
 */
export function currencySymbol(currency) {
  const code = (currency || 'USD').toUpperCase()
  return CURRENCY_SYMBOL[code] || PRINTED_SYMBOL[code] || `${code}\u00a0`
}
const PRINTED_SYMBOL = { INR: '₹', BRL: 'R$', KRW: '₩' }

/** The minus every reading prints: U+2212, as the table kit, d3 and Plotly print it. */
export const MINUS = '\u2212'

/**
 * The sign of a reading, taken from the digits it prints rather than from the
 * value: a negative that rounds to nothing reads `0`, never `−0` or `−$0.00`.
 */
export const minusSign = (value, digits) => (value < 0 && /[1-9]/.test(digits) ? MINUS : '')

/** Digits printed with `.` and `,` in the `separators` a figure names; unchanged without any. */
export function localizeNumberText(reading, separators = '.,') {
  if (!separators || separators === '.,') return reading
  return reading.replace(/[.,]/g, separator => separators.charAt(separator === '.' ? 0 : 1))
}

/**
 * Whether rounding carried a reading up to a thousand of its unit (`1,000`
 * at K), which then reads as one of the next unit: `1M`, never `1,000K`.
 */
export const reachesThousand = digits => parseFloat(String(digits).replace(/,/g, '')) >= 1000

/** The shared KPI comparison treatment; colors and custom symbols must be intentional. */
export function kpiDeltaReading(change, reading, { label = '', color = null, symbol, above = false } = {}) {
  const arrow = change > 0 ? '↑' : change < 0 ? '↓' : ''
  return {
    changeText: symbol != null ? `${symbol}${reading}` : arrow ? `${arrow}\u2009${reading}` : reading,
    labelText: label,
    style: color ? { color } : null,
    aria: `${change > 0 ? 'up ' : change < 0 ? 'down ' : ''}${reading}${label ? ` ${label}` : ''}`,
    ...(above ? { above: true } : {}),
  }
}

// One formatter per digit pair, built on first use. `toLocaleString` with
// options builds a new `Intl.NumberFormat` on every call, about 40 times the
// cost of reusing one, and a chart formats every value on every layout. The
// kit asks for a handful of pairs, so this stays small.
const US_NUMBER = new Map()

// Pin US locale so a `$` prefix never renders next to Indian lakhs
// (`$1,45,718`) or other browser-locale groupings.
export function fmtNum(n, maxFractionDigits, minFractionDigits = 0) {
  const key = `${minFractionDigits}:${maxFractionDigits}`
  let format = US_NUMBER.get(key)
  if (!format) {
    format = new Intl.NumberFormat('en-US', {
      minimumFractionDigits: minFractionDigits,
      maximumFractionDigits: maxFractionDigits,
    })
    US_NUMBER.set(key, format)
  }
  return format.format(n)
}

// A percent column arrives either as a ratio (0.9) or already scaled (90).
// Multiply only below 1.5, a hair above 1 so 1.0 (= 100%) still scales,
// while real percent values pass through. Avoids the 0.9 -> "0.9%" footgun.
export function asPercentUnits(num) {
  return Math.abs(num) <= 1.5 && num !== 0 ? num * 100 : num
}

// The single rule for how a percent number scales, read by the KPI face, the
// gauge's arc, its target tick and the hover. A second copy would let the arc
// fill to a different number than the one printed inside it.
export function percentScale(fmt) {
  const explicit = (fmt || '').toLowerCase()
  if (explicit === 'percent-ratio') return num => num * 100
  if (explicit === 'percent-unit') return num => num
  return asPercentUnits
}

export const isPercentFmt = fmt => (fmt || '').toLowerCase().startsWith('percent')

/**
 * The unit a KPI reads in: the prefix and suffix around its digits, whether
 * those digits abbreviate (`$1.8M`), and whether a percent is declared in
 * percent units. Explicit v2 attrs win; a v1 card names its unit only in its
 * `request` prose. Resolved here once for `formatKpi` and for every reading
 * printed beside the headline, so a trend's high and low under `€1.8M` read
 * `€180K`, never a bare `180K`.
 */
export function kpiUnit({ fmt, currency, request, prefix: customPrefix, suffix: customSuffix } = {}) {
  let prefix = ''
  let suffix = ''
  let abbreviate = true
  // Percentage-point language is an explicit unit declaration, a 0.5pp
  // change must never auto-multiply into "50%".
  let declaredUnit = false
  const explicit = (fmt || '').toLowerCase()
  if (explicit === 'percent' || explicit === 'percent-ratio' || explicit === 'percent-unit') {
    suffix = '%'
    abbreviate = false
    declaredUnit = explicit === 'percent-unit'
  } else if (explicit === 'currency') {
    prefix = CURRENCY_SYMBOL[(currency || 'USD').toUpperCase()] || '$'
  } else if (explicit === 'integer' || explicit === 'decimal') {
    // nothing special, abbreviate remains true
  } else {
    const r = (request || '').toLowerCase()
    if (/percentage[ -]?points?/.test(r)) {
      // A percentage-point quantity is labeled 'pp', "0.5%" would name
      // a different quantity. Not '%', and never auto-multiplied.
      suffix = 'pp'
      abbreviate = false
      declaredUnit = true
    } else if (/percent|%/.test(r)) {
      suffix = '%'
      abbreviate = false
    } else if (/gbp|£/.test(r)) {
      prefix = '£'
    } else if (/eur|€/.test(r)) {
      prefix = '€'
    } else if (/currency|usd|\$|revenue|amount|value|price|cost|sales/.test(r)) {
      prefix = '$'
    }
  }
  if (customPrefix !== undefined && customPrefix !== null && customPrefix !== '') {
    prefix = String(customPrefix)
  }
  if (customSuffix !== undefined && customSuffix !== null && customSuffix !== '') {
    suffix = String(customSuffix)
  }
  return { explicit, prefix, suffix, abbreviate, declaredUnit }
}

/**
 * The `fmt` and `currency` a precise reading of a KPI takes, from the unit its face
 * reads in (`kpiUnit`): its own format, or the one its `request` prose names, so the
 * exact value printed beside a rounded face never drops the face's `%` or `£`. Null
 * for percentage points, which a precise reading has no format for.
 */
export function preciseKpiFormat({ fmt, currency, request, prefix, suffix } = {}) {
  const unit = kpiUnit({ fmt, currency, request, prefix, suffix })
  const affixes = {
    ...(prefix !== undefined && prefix !== null && prefix !== '' ? { prefix: String(prefix) } : {}),
    ...(suffix !== undefined && suffix !== null && suffix !== '' ? { suffix: String(suffix) } : {}),
  }
  if (unit.suffix === 'pp') return null
  if (unit.suffix === '%') return { fmt: isPercentFmt(unit.explicit) ? fmt : 'percent', ...affixes }
  if (unit.prefix && !affixes.prefix)
    return {
      fmt: 'currency',
      currency: unit.explicit === 'currency' ? currency : CODE_OF_SYMBOL[unit.prefix],
      ...affixes,
    }
  return { fmt, currency, ...affixes }
}

/** Whether `formatKpi` writes `num` in millions or billions, as it does from a million up. */
export const kpiAbbreviates = (num, unit) => unit.abbreviate && Math.abs(num) >= 1e6

// Exported for test: the two conventions this has to keep straight, a
// negative sign outside the currency prefix, and a percent column that may
// arrive as a ratio, are invisible in the rendered card until they're wrong.
export function formatKpi(num, options = {}) {
  const unit = kpiUnit(options)
  const { explicit, suffix, declaredUnit } = unit
  // Percent values: agents and humans BOTH write `0.9` meaning 90% (the
  // ratio convention Plotly's `tickformat: ',.0%'` uses) AND `90` meaning
  // 90% (the "already a percent" convention). `percent` auto-detects on
  // magnitude, but any such heuristic has a wrong zone (a 1200% DRAM spike
  // stored as the ratio 12 would render "12%"), so `percent-ratio` (always
  // ×100) and `percent-unit` (never ×100) declare the convention outright.
  // All three live in `percentScale`, which the gauge reads too.
  const value = suffix === '%' && !declaredUnit ? percentScale(explicit)(num) : num
  return unitReading(value, kpiDigits(value, unit), unit)
}

/** Digits inside their unit, with the sign OUTSIDE the prefix: "−$7.3B", not "$−7.3B". */
export const unitReading = (value, digits, { prefix, suffix }) =>
  `${minusSign(value, digits)}${prefix}${digits}${suffix}`

function kpiDigits(value, unit) {
  const { abbreviate, explicit, suffix } = unit
  const abs = Math.abs(value)
  if (kpiAbbreviates(value, unit)) {
    const millions = fmtNum(abs / 1e6, 1)
    return abs < 1e9 && !reachesThousand(millions) ? `${millions}M` : `${fmtNum(abs / 1e9, 1)}B`
  }
  if (abbreviate && abs >= 1e3) return fmtNum(Math.round(abs), 0)
  if (explicit === 'integer') return fmtNum(Math.round(abs), 0)
  if (value % 1 === 0) return fmtNum(abs, 0)
  // Decimal magnitude rule: precision shrinks as numbers grow, so a
  // row of mixed KPIs (e.g. 2.49, 10.01, 145.7) reads as one block
  // instead of three different precisions side by side.
  if (suffix === '%' || suffix === 'pp') return fmtNum(abs, 1)
  if (abs >= 100) return fmtNum(Math.round(abs), 0)
  if (abs >= 1) return fmtNum(abs, 1)
  return fmtNum(abs, 2)
}

// The gauge face abbreviates ($14.6M, 50.1%); the hover is where the
// precision lives, without dumping a raw double at the reader. `decimals`
// prints exactly that many, where a saved figure's own format fixed them
// (`,.0f`, `.2f`): that reading is the one its author asked for.
export function preciseValueLabel(
  value,
  { fmt, currency, prefix: customPrefix, suffix: customSuffix, decimals = null, separators, locale } = {}
) {
  if (!isFinite(value)) return '\u2014'
  const explicit = (fmt || '').toLowerCase()
  const resolvedSuffix = customSuffix !== undefined && customSuffix !== null ? String(customSuffix) : ''
  const resolvedPrefix = customPrefix !== undefined && customPrefix !== null ? String(customPrefix) : ''
  if (isPercentFmt(explicit)) {
    const n = percentScale(explicit)(value)
    if (locale && !resolvedPrefix && !resolvedSuffix)
      return localePercent(n, { locale, decimals: decimals ?? 2, padDecimals: true })
    const text = Math.abs(n).toFixed(decimals ?? 2)
    return unitReading(n, localizeNumberText(text, separators), {
      prefix: resolvedPrefix,
      suffix: resolvedSuffix || '%',
    })
  }
  const digits = explicit === 'integer' ? 0 : 2
  const abs = Math.abs(value)
  // A precise reading prints the decimals the value HAS and never the ones it
  // has not. Money carrying cents is written with both of them (€1,234.50,
  // never €1,234.5); a whole amount is written whole, because the ".00" on
  // €2,105,913 is two digits that say nothing at that magnitude, and this one
  // reading serves every chart tooltip and the KPI gauge's hover alike. A
  // magnitude rule would have to round real cents away somewhere, and the
  // hover is where the real number lives. The test reads the fraction alone,
  // so a large magnitude cannot lose it to floating point.
  const cents = explicit === 'currency' && Math.round((abs % 1) * 100) % 100 !== 0
  const [most, pad] =
    decimals != null ? [decimals, true] : [explicit === 'currency' || explicit === 'decimal' ? digits : 4, cents]
  if (locale && !resolvedPrefix && !resolvedSuffix) {
    const code = explicit === 'currency' ? (currency || 'USD').toUpperCase() : null
    return localeFull(value, { locale, currency: code, decimals: most, padDecimals: pad })
  }
  const text = fmtNum(abs, most, pad ? (decimals ?? 2) : 0)
  // Sign outside the currency prefix, "−$1,234.50", not "$−1,234.50", the
  // same convention the face uses, so hovering never contradicts it.
  const prefix = resolvedPrefix || (explicit === 'currency' ? currencySymbol(currency) : '')
  return unitReading(value, localizeNumberText(text, separators), { prefix, suffix: resolvedSuffix })
}
