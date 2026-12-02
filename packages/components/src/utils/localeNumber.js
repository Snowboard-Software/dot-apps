/**
 * Numbers in a workspace's locale (ENG-2134): `50 Mio. €`, `50 M€`, `€ 50 mln.`,
 * `R$ 50 mi`, `￥5000万`, `₹5Cr`. Intl knows each locale's words, currency
 * placement and spaces; the kit keeps deciding which unit a reading takes and
 * how many digits it prints, so a locale changes how a reading is written,
 * never how precise it is.
 *
 * A compact reading is spliced: Intl formats a sample in the chosen unit, and
 * the sample's digits are swapped for the reading's own. That keeps the
 * locale's order (`€ 1,5 mln.` beside `1,5 Mio. €`) while the unit stays the
 * one the kit chose, so a whole axis can read in one unit, which Intl's own
 * compact notation cannot promise. The minus is U+2212, as everywhere else in
 * the kit, and never on a reading whose digits are all zero.
 */
import { MINUS } from './kpiFormat'

const formats = new Map()
// One Intl.NumberFormat per locale and options: building one costs about 40
// times a call, and a chart formats every value on every layout.
function numberFormat(locale, options) {
  const key = `${locale}|${JSON.stringify(options)}`
  let format = formats.get(key)
  if (!format) {
    format = new Intl.NumberFormat(locale, options)
    formats.set(key, format)
  }
  return format
}

/** Whether Intl can format in `locale`; an unknown tag never reaches a chart. */
export function knownLocale(locale) {
  if (!locale || typeof locale !== 'string') return false
  try {
    return Intl.NumberFormat.supportedLocalesOf([locale]).length > 0
  } catch {
    return false
  }
}

// The ISO 4217 codes this engine knows. A three-letter word that only looks
// like one (`MAU`, `ARR`, `KWH`) is not money, though Intl would format it.
let currencies = null
function knownCurrencies() {
  if (!currencies) {
    try {
      currencies = new Set(Intl.supportedValuesOf('currency'))
    } catch {
      currencies = new Set()
    }
  }
  return currencies
}

/** Whether `code` is an ISO 4217 currency Intl knows. */
export function knownCurrency(code) {
  return typeof code === 'string' && knownCurrencies().has(code)
}

const NUMBER_PARTS = new Set(['integer', 'group', 'decimal', 'fraction'])

/**
 * The compact units a locale writes, largest first: `{ div, from }`, a
 * reading at or past `from` is written in units of `div`. Read from Intl, so
 * Japanese counts in 万 (10⁴) and 億 (10⁸), Indian English in lakh and crore,
 * and German names no unit below a million (`353.000 €`).
 */
const unitTables = new Map()
export function localeUnits(locale) {
  let units = unitTables.get(locale)
  if (units) return units
  // Latin digits only here, so `Number` reads the count in front of a unit
  // in a locale that writes its own (`١ مليون` in ar-EG).
  const compact = numberFormat(locale, { notation: 'compact', compactDisplay: 'short', numberingSystem: 'latn' })
  const byDiv = new Map()
  for (let power = 3; power <= 15; power++) {
    const parts = compact.formatToParts(10 ** power)
    if (!parts.some(part => part.type === 'compact')) continue
    const shown = Number(
      parts
        .filter(part => part.type === 'integer')
        .map(part => part.value)
        .join('')
    )
    const div = 10 ** power / shown
    if (Number.isFinite(div) && !byDiv.has(div)) byDiv.set(div, { div, from: 10 ** power })
  }
  units = [...byDiv.values()].sort((a, b) => b.from - a.from)
  unitTables.set(locale, units)
  return units
}

// Intl's own sign is replaced by the kit's: U+2212, and none at all where the
// digits printed are zero. `shown` is the number printed, at the decimals
// printed: read from it, not from the glyphs, which a locale may write in
// digits of its own.
function signed(parts, value, shown) {
  const minus = value < 0 && Number(shown) !== 0
  return parts
    .filter(part => part.type !== 'minusSign' || minus)
    .map(part => (part.type === 'minusSign' ? MINUS : part.value))
    .join('')
}
const atDecimals = (number, decimals) => Math.abs(number).toFixed(Math.min(decimals, 20))

const money = currency => (currency ? { style: 'currency', currency, currencyDisplay: 'narrowSymbol' } : {})
const fraction = (decimals, padDecimals) => ({
  maximumFractionDigits: decimals,
  minimumFractionDigits: padDecimals ? decimals : 0,
})

/**
 * `value` written in full in `locale`: grouped, `decimals` digits at most
 * (all of them with `padDecimals`), in `currency` when one is named.
 */
export function localeFull(value, { locale, currency = null, decimals = 0, padDecimals = false }) {
  const options = { ...money(currency), ...fraction(decimals, padDecimals) }
  return signed(numberFormat(locale, options).formatToParts(value), value, atDecimals(value, decimals))
}

/** A share in percent units (12.5 → `12,5 %`), in `locale`. */
export function localePercent(value, { locale, decimals = 0, padDecimals = false }) {
  const options = { style: 'percent', ...fraction(decimals, padDecimals) }
  return signed(numberFormat(locale, options).formatToParts(value / 100), value, atDecimals(value, decimals))
}

/**
 * `value` in the compact unit `unit` (one of `localeUnits`), its digits
 * `Math.abs(value) / unit.div` at `decimals`: `1,5 Mio. €`, `€ 1,5 mln.`.
 */
export function localeCompact(value, unit, { locale, currency = null, decimals = 0, padDecimals = false }) {
  // A sample of the same sign in the unit gives the locale's order, the
  // sign's place included (`-€ 1,5 mln.` in Dutch, `−1,5 mn kr` in Swedish).
  const template = numberFormat(locale, {
    notation: 'compact',
    compactDisplay: 'short',
    ...money(currency),
    maximumFractionDigits: 0,
  }).formatToParts(value < 0 ? -unit.from : unit.from)
  const digits = numberFormat(locale, fraction(decimals, padDecimals))
    .formatToParts(Math.abs(value) / unit.div)
    .filter(part => NUMBER_PARTS.has(part.type))
  const parts = []
  let spliced = false
  for (const part of template) {
    if (!NUMBER_PARTS.has(part.type)) parts.push(part)
    else if (!spliced) {
      parts.push(...digits)
      spliced = true
    }
  }
  return signed(parts, value, atDecimals(value / unit.div, decimals))
}

/**
 * The separators a locale writes, as Plotly's `layout.separators` names
 * them: decimal, then thousands (`,.` for de-DE, `, ` for fr-FR).
 */
export function localeSeparators(locale) {
  const parts = numberFormat(locale, { minimumFractionDigits: 1 }).formatToParts(1234567.5)
  const decimal = parts.find(part => part.type === 'decimal')?.value || '.'
  const group = parts.find(part => part.type === 'group')?.value || ''
  return decimal + group
}

// Spaces and apostrophes are one separator however a source types them.
const sameSeparator = text => (text || '').replace(/\s/g, ' ').replace(/’/g, "'")

/** Whether a figure's own `separators` are the ones `locale` writes. */
export function localeFitsSeparators(locale, separators) {
  return sameSeparator(localeSeparators(locale)) === sameSeparator(separators)
}
