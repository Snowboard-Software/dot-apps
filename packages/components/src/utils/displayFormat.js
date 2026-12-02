/**
 * Applies the per-column display specs (`column_formats`) resolved by the
 * backend (app/display_format.py). The specs are mechanical, so this stays a
 * dumb mirror of the Python applier: no heuristics on the client.
 *
 *   formatCell(123245000.13, {prefix: '$', decimals: 0})        // '$123,245,000'
 *   formatCell(0.345, {multiply: 100, decimals: 1, suffix: '%'}) // '34.5%'
 *   formatCell(8045, {kind: 'duration', unit: 's'})              // '2h 14m'
 */

import { knownLocale, localeSeparators } from './localeNumber'

// The separators an org's notes may set, as build_display_style accepts them
const THOUSANDS_SEPARATORS = new Set([',', '.', ' ', "'", ''])
const DECIMAL_SEPARATORS = new Set(['.', ','])
/**
 * "1,234.5": what the backend writes into every spec and chart when the notes chose nothing
 * (DISPLAY_STYLE_DEFAULTS), and what every figure in an app reads in (fmtNum pins en-US).
 */
export const EN_US_SEPARATORS = Object.freeze({ thousands: ',', decimal: '.' })

const allowedPair = (thousands, decimal) =>
  THOUSANDS_SEPARATORS.has(thousands) && DECIMAL_SEPARATORS.has(decimal) && thousands !== decimal
    ? { thousands, decimal }
    : null

/**
 * The separators an org's notes chose, from its compiled number style
 * (`display_style_cache.style`), checked the way build_display_style checks them: a locale the
 * notes name decides them, as `_locale_separators` reads it (any space is ' ', ’ is "'"). The
 * cache keeps only what the notes stated, so null means the org chose none.
 */
export function styleSeparators(style) {
  if (knownLocale(style?.locale)) {
    const [decimal, group] = localeSeparators(style.locale)
    const thousands = /\s/.test(group || '') ? ' ' : group === '’' ? "'" : (group ?? '')
    const fromLocale = allowedPair(thousands, decimal)
    if (fromLocale) return fromLocale
  }
  return allowedPair(style?.thousands_separator, style?.decimal_separator)
}

/** The separators of a shared chat's Plotly pair (the decimal, then the thousands: ",." is "1.234,5"), or null. */
export function plotlySeparators(pair) {
  const [decimal, thousands] = typeof pair === 'string' ? pair : ''
  return styleSeparators({ decimal_separator: decimal, thousands_separator: thousands })
}

/**
 * Whether the reader's own locale (navigator.languages) writes 12345.6 as "12,345.6", so an
 * en-US figure cannot mislead them. A German reader gets false: "12,345" reads to them as twelve
 * point three. So does a browser whose languages Intl cannot read.
 */
export function readerWritesEnUs() {
  try {
    const languages = navigator.languages?.length ? [...navigator.languages] : navigator.language
    const parts = new Intl.NumberFormat(languages).formatToParts(12345.6)
    const mark = type => parts.find(part => part.type === type)?.value
    return mark('group') === ',' && mark('decimal') === '.'
  } catch {
    return false
  }
}

/** "12345.6": no thousands mark, so no reader takes a figure for another number. */
export const UNGROUPED = Object.freeze({ thousands: '', decimal: '.' })

const isEnUs = pair => pair?.thousands === ',' && pair?.decimal === '.'

/**
 * The separators a reader is shown a pair in. en-US is what nobody chose: the backend writes it
 * into every spec when the org's notes chose no style, and an app writes every figure in it. It
 * reaches a reader only when their own locale writes numbers that way or their org chose it;
 * anyone else gets the figure ungrouped. Any other pair is the org's choice and stays.
 */
export function separatorsForReader(pair, orgChoice) {
  return isEnUs(pair) && !isEnUs(orgChoice) && !readerWritesEnUs() ? UNGROUPED : pair
}

/**
 * An UNGROUPED figure without the zeros a spec padded its fraction with: "12.5%" for "12.500%".
 * Three decimals is the one width a reader whose locale groups with '.' takes for a thousands
 * group (twelve thousand five hundred); one or two cannot be read that way.
 */
export function unpadded(text) {
  return text.replace(/\.(\d{3})(?!\d)/, (_, digits) => {
    const kept = digits.replace(/0+$/, '')
    return kept ? `.${kept}` : ''
  })
}

// The name words for which resolve_column_formats sends no spec, so the column renders as written:
// `_PLAIN_TOKENS` in app/display_format.py, word for word (the parity spec reads that file).
export const PLAIN_TOKENS = new Set([
  'id',
  'ids',
  'uuid',
  'guid',
  'code',
  'number',
  'no',
  'nr',
  'ref',
  'zip',
  'postal',
  'phone',
  'sku',
  'year',
  'yr',
  'fy',
  'quarter',
  'month',
  'week',
  'day',
  'hour',
  'minute',
  'ts',
  'timestamp',
  'epoch',
])

/**
 * Whether the backend leaves a column as written by its name: a plain word anywhere in it, split
 * as column_name_tokens splits it (`created_ts`, `year_of_birth`, `signup_epoch`). A table that
 * came without specs follows the same rule, so an older answer reads a column as a new one does.
 */
export function namedAsWritten(name) {
  return String(name ?? '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .some(token => PLAIN_TOKENS.has(token))
}

/** A figure written "1,234.5" in other separators: "1.234,5" for {thousands: '.', decimal: ','}. */
export function withSeparators(text, { thousands = ',', decimal = '.' } = {}) {
  if (thousands === ',' && decimal === '.') return text
  return text.replace(/[,.]/g, mark => (mark === ',' ? thousands : decimal))
}

// Ungrouped fixed-decimal text, half-even like the Python Decimal mirror
function fixedDecimals(num, decimals) {
  const body = Math.abs(num).toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
    useGrouping: false,
    roundingMode: 'halfEven',
  })
  const sign = num < 0 && Number(body) !== 0 ? '-' : ''
  return `${sign}${body}`
}

// Humanized duration; null sends negatives down the grouped-number path
function formatDuration(num, unit) {
  const seconds = unit === 'ms' ? num / 1000 : num
  if (seconds < 0) return null
  if (seconds >= 86400) {
    const days = Math.floor(seconds / 86400)
    const hours = Math.floor((seconds % 86400) / 3600)
    return hours ? `${days}d ${hours}h` : `${days}d`
  }
  if (seconds >= 3600) {
    const hours = Math.floor(seconds / 3600)
    const minutes = Math.floor((seconds % 3600) / 60)
    return minutes ? `${hours}h ${minutes}m` : `${hours}h`
  }
  if (seconds >= 60) {
    const minutes = Math.floor(seconds / 60)
    const secs = Math.floor(seconds % 60)
    return secs ? `${minutes}m ${secs}s` : `${minutes}m`
  }
  return `${fixedDecimals(seconds, 1).replace(/\.0$/, '')}s`
}

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB']

function formatBytes(num) {
  let magnitude = Math.abs(num)
  let unit = BYTE_UNITS[0]
  for (unit of BYTE_UNITS) {
    if (magnitude < 1024 || unit === 'TB') break
    magnitude /= 1024
  }
  const body = fixedDecimals(magnitude, 1).replace(/\.0$/, '')
  const sign = num < 0 && body !== '0' ? '-' : ''
  return `${sign}${body} ${unit}`
}

// Epoch → UTC 'YYYY-MM-DD HH:MM' (date only at exact midnight); null when out of range
function formatTimestamp(num, unit) {
  const date = new Date(unit === 'ms' ? num : num * 1000)
  const year = date.getUTCFullYear()
  if (Number.isNaN(date.getTime()) || year < 1 || year > 9999) return null
  const pad = n => String(n).padStart(2, '0')
  const day = `${year}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
  const midnight =
    date.getUTCHours() === 0 &&
    date.getUTCMinutes() === 0 &&
    date.getUTCSeconds() === 0 &&
    date.getUTCMilliseconds() === 0
  return midnight ? day : `${day} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`
}

export function formatCell(value, spec) {
  if (value === null || value === undefined || value === '') return ''
  if (typeof value === 'number' && Number.isNaN(value)) return ''
  if (!spec) return String(value)

  // Integers beyond Number.MAX_SAFE_INTEGER arrive as BigInt (Arrow int64) or
  // digit strings — group them digit-wise so precision is never lost. The
  // Python mirror uses the same exact-digit path for plain-scale integers.
  const raw = typeof value === 'bigint' ? value.toString() : String(value).trim()

  const kind = spec.kind
  if (kind === 'duration' || kind === 'bytes' || kind === 'timestamp' || kind === 'year' || kind === 'coordinate') {
    const num = typeof value === 'number' ? value : Number(raw)
    if (!Number.isFinite(num)) return String(value)
    if (kind === 'bytes') return formatBytes(num)
    if (kind === 'year') return String(Math.trunc(num))
    if (kind === 'coordinate') return fixedDecimals(num, spec.decimals ?? 5)
    const formatted =
      kind === 'duration' ? formatDuration(num, spec.unit ?? 's') : formatTimestamp(num, spec.unit ?? 's')
    if (formatted !== null) return formatted
    // negative durations / out-of-range epochs fall through to the grouped-number path
  }

  const plainScale = (spec.multiply ?? 1) === 1 && (spec.divisor ?? 1) === 1
  if (plainScale && /^-?\d+$/.test(raw) && !Number.isSafeInteger(Number(raw))) {
    const negative = raw.startsWith('-')
    const digits = negative ? raw.slice(1) : raw
    const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, spec.thousands ?? ',')
    const decimals = spec.decimals ?? 0
    const fraction = decimals > 0 ? `${spec.decimal ?? '.'}${'0'.repeat(decimals)}` : ''
    return `${negative ? '-' : ''}${spec.prefix ?? ''}${grouped}${fraction}${spec.suffix ?? ''}`
  }

  const num = typeof value === 'number' ? value : Number(raw)
  if (!Number.isFinite(num)) return String(value)

  const scaled = (num * (spec.multiply ?? 1)) / (spec.divisor ?? 1)
  const decimals = spec.decimals ?? 0
  let body = Math.abs(scaled).toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
    useGrouping: true,
    // Match Python's banker's rounding on .5 boundaries (older engines
    // ignore unknown options — they fall back to half-up, cosmetic only)
    roundingMode: 'halfEven',
  })
  // Sign comes from the ROUNDED magnitude so -0.4 at 0 decimals is '0', not '-0'
  const sign = scaled < 0 && Number(body.replace(/,/g, '')) !== 0 ? '-' : ''
  body = withSeparators(body, { thousands: spec.thousands ?? ',', decimal: spec.decimal ?? '.' })
  return `${sign}${spec.prefix ?? ''}${body}${spec.suffix ?? ''}`
}
