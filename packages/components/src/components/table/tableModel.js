/**
 * The native table engine: one model for flat tables, row hierarchies and
 * pivots. Pure functions over the query's rows; the component only renders
 * what `buildTableModel` returns.
 *
 * A table has up to two axes. The rows axis is `group-by` (Category → Product),
 * the columns axis is `pivot` (Year → Month). Values are the `<column>`s. Every
 * value is aggregated once per (row node, column node) pair, so a subtotal, a
 * column total and the grand total all come from the same rows the table
 * shows, and a formula is recomputed at each of them instead of being summed.
 *
 * A flat table is the same model with each query row as its own leaf: no
 * levels, values read straight from the row, and an optional totals row that
 * aggregates them.
 *
 * Drill state per axis mirrors the Power BI matrix:
 *   top     the outermost level shown ("Go to the next level" moves it down)
 *   depth   levels opened under every node ("Expand all one level")
 *   open / closed   single nodes toggled against that default (+ / −)
 *
 * A search narrows the query rows before anything is aggregated, so every
 * subtotal and total re-totals over the matches, and opens the levels above
 * each match the way the tree filter's search does.
 */

import { columnWords, currencyCode } from '@/utils/currencyColumns'
import { foldText, matchRanges, searchWords } from '@/utils/treeSelection'
import { competitionRanks, evaluateFormula, formulaNames, parseFormula } from './tableFormula.js'
import {
  columnFormatter,
  compactUrls,
  httpUrl,
  humanizeColumn,
  MINUS,
  sortKeyOf,
  textColumnFormatter,
  toNumber,
} from './tableFormat.js'
import {
  holdsCalendarNumbers,
  IDENTIFIER_PAIRS,
  IDENTIFIER_WORDS,
  isIdentifierLike,
  labelWord,
} from './tableIdentifiers.js'
import { dateBucket, GRAINS, isCoarser } from './tableTime.js'

const AGGREGATIONS = ['sum', 'avg', 'min', 'max', 'count', 'distinct', 'none']
// The <kpi fmt> words an author writes. `plain`, an id's digits as written, is the engine's own.
const AUTHOR_FMTS = ['integer', 'decimal', 'currency', 'percent', 'percent-ratio', 'percent-unit', 'text']
const PERCENT_FMTS = ['percent', 'percent-ratio', 'percent-unit']
const TONES = ['positive', 'negative', 'warning', 'neutral']
// The tree filter's words: NULL is (blank), an empty string a member of its own.
const BLANK_LABEL = '(blank)'
const EMPTY_LABEL = '(empty)'
/** `sort="query"`: rows and pivot members keep the order they first appear in the query. */
const QUERY_ORDER = '__query__'
const LABEL_ORDER = '__label__'
const FLAT_ROW = '__row__'
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

// ── Spec ──────────────────────────────────────────────────────────────────

/** Resolve a written column name to the dataset's own spelling. */
function resolveName(name, columnNames) {
  if (!name) return null
  const wanted = String(name).trim()
  if (columnNames.includes(wanted)) return wanted
  const folded = columnNames.filter(c => c.toLowerCase() === wanted.toLowerCase())
  return folded.length === 1 ? folded[0] : null
}

/** "A, ORDER_DATE:month" → [{ field: 'A' }, { field: 'ORDER_DATE', grain: 'month' }] */
function parseLevels(text) {
  return String(text || '')
    .split(',')
    .map(part => part.trim())
    .filter(Boolean)
    .map(part => {
      const colon = part.lastIndexOf(':')
      if (colon > 0)
        return {
          name: part.slice(0, colon).trim(),
          grain: part
            .slice(colon + 1)
            .trim()
            .toLowerCase(),
        }
      return { name: part, grain: null }
    })
}

/**
 * "REVENUE desc" → { by: 'REVENUE', dir: 'desc' }; "REVENUE" → { by: 'REVENUE', dir: null },
 * the direction settled once the target is known. "query" alone is the query's own order;
 * a column literally named query is sorted by naming it with a direction.
 */
function parseSort(text) {
  const parts = String(text || '')
    .trim()
    .split(/\s+/)
  if (!parts[0]) return null
  const last = parts[parts.length - 1].toLowerCase()
  const dir = last === 'asc' || last === 'desc' ? last : null
  const by = (dir ? parts.slice(0, -1) : parts).join(' ')
  if (!by) return null
  if (!dir && by.toLowerCase() === 'query') return { by: QUERY_ORDER, dir: null }
  return { by, dir }
}

function isTruthy(value) {
  return value === true || value === '' || value === 'true'
}

/** The way a value sorts when no direction is given: an amount largest first; words, dates, ids and years in order. */
export function naturalDirection(value) {
  return value?.numeric && value.fmt !== 'plain' ? 'desc' : 'asc'
}

const lowered = value => (value ? String(value).trim().toLowerCase() : null)

/** The first loop among formulas reading each other by name (lowercased ids), or null. */
function formulaLoop(values) {
  const reads = new Map()
  for (const value of values) {
    if (value.formula)
      reads.set(
        value.id.toLowerCase(),
        formulaNames(value.formula).map(n => n.toLowerCase())
      )
  }
  const done = new Set()
  const walk = (name, trail) => {
    if (trail.includes(name)) return [...trail.slice(trail.indexOf(name)), name]
    if (done.has(name) || !reads.has(name)) return null
    for (const next of reads.get(name)) {
      const loop = walk(next, [...trail, name])
      if (loop) return loop
    }
    done.add(name)
    return null
  }
  for (const name of reads.keys()) {
    const loop = walk(name, [])
    if (loop) return loop
  }
  return null
}

// A value these words describe cannot be added up across rows.
const NON_ADDITIVE_WORDS = new Set([
  'avg',
  'average',
  'mean',
  'median',
  'rate',
  'ratio',
  'pct',
  'percent',
  'percentage',
  'share',
  'price',
  'score',
  'rating',
  'index',
  'nps',
  'csat',
  'per',
  // Returns and rates under their acronyms: net_irr, roas, ctr.
  'irr',
  'roi',
  'roas',
  'ctr',
  'cagr',
  // Unit economics: a CAC or an LTV is per customer, an AOV per order, a CPC per click.
  'cac',
  'ltv',
  'clv',
  'arpu',
  'arpa',
  'aov',
  'acv',
  'asp',
  'cpa',
  'cpc',
  'cpm',
  'cpl',
])
// Time adds up (billable_hours, watch_minutes, vacation_days) unless another word says each row
// measures its own: a wait (first_response_minutes, days_to_close, lead_time_days), an age
// (tenure_days, days_since_signup) or a stock's reach (inventory_days, days_of_supply). A name that
// says it is a total adds up all the same (total_time_seconds); an average never does.
const DURATION_WORDS = new Set(['minutes', 'mins', 'hours', 'hrs', 'days', 'seconds', 'secs', 'ms'])
const PER_ITEM_WORDS = new Set([
  'first',
  'response',
  'resolution',
  'time',
  'lead',
  'cycle',
  'to',
  'until',
  'age',
  'tenure',
  'since',
  'inventory',
  'supply',
  'coverage',
])
const COUNT_WORDS = new Set(['count', 'counts', 'cnt'])
const AVERAGING_WORDS = new Set(['avg', 'average', 'mean', 'median', 'per'])
// Like a count, a last word naming an amount keeps a column additive when the words before
// it only say which amount: price_amount, share_qty and score_sum add up.
const AMOUNT_WORDS = new Set(['total', 'sum', 'qty', 'quantity', 'amount', 'units', 'orders', 'value'])
const AMOUNT_QUALIFIERS = new Set(['price', 'share', 'score', 'rate'])
// "share of orders" and "price to value" relate the amount to another: a ratio.
const RATIO_CONNECTORS = new Set(['of', 'to', 'vs', 'versus'])
// Percent by name, as app/display_format.py reads it: a strong word at any scale up to
// 200; a final share, margin or rate only as a fraction, and never as an exchange rate.
const STRONG_PERCENT_WORDS = new Set(['pct', 'percent', 'percentage'])
const FRACTION_PERCENT_WORDS = new Set(['share', 'margin', 'rate'])
const NOT_PERCENT_WORDS = new Set(['per', 'exchange', 'fx', 'multiplier'])
// A final margin or growth holding fractions is a ratio; holding money, an amount.
const RATIO_WHEN_SMALL_WORDS = new Set(['margin', 'growth'])

/** The largest size a column's numbers reach: within 1.5 a percent column holds ratios (0.25), not points (25). */
function largestMagnitude(rows, field) {
  let largest = 0
  for (const row of rows) {
    const value = toNumber(row[field])
    if (value !== null && Math.abs(value) > largest) largest = Math.abs(value)
  }
  return largest
}

const NO_TRAITS = { percent: false, nonAdditive: false }

/**
 * Whether a name says its column holds an amount, by its last word (before a currency code):
 * a count of anything (rating_count, num_orders), unless the count only qualifies a last word
 * that does not add up (order_count_share); or a total, sum, quantity, amount or value of a
 * price, share, score or rate (price_amount_eur, share_qty, score_sum), unless the name
 * relates it to another (share_of_orders).
 */
function namesAnAmount(words, field) {
  const head = words[words.length - (words.length > 1 && currencyCode(field) ? 2 : 1)]
  const countFirst = words.length > 1 && (COUNT_WORDS.has(words[0]) || words[0] === 'num')
  if (COUNT_WORDS.has(head) || countFirst) return true
  if (words.some(word => COUNT_WORDS.has(word))) {
    return !NON_ADDITIVE_WORDS.has(head) && !RATIO_WHEN_SMALL_WORDS.has(head)
  }
  return (
    AMOUNT_WORDS.has(head) &&
    words.every(word => !NON_ADDITIVE_WORDS.has(word) || AMOUNT_QUALIFIERS.has(word)) &&
    !words.some(word => RATIO_CONNECTORS.has(word))
  )
}

/** What a measure's name says: percent (by the rules above) and whether it adds up. */
function nameTraits(field, rows) {
  const words = columnWords(field)
  const has = set => words.some(word => set.has(word))
  const strong = has(STRONG_PERCENT_WORDS) || String(field).includes('%')
  // An amount adds up, unless it is averaged or a percent: avg_price_amount, pct_of_total.
  if (!strong && !has(AVERAGING_WORDS) && namesAnAmount(words, field)) return NO_TRAITS
  const last = words[words.length - 1]
  let largest = null
  const peak = () => {
    if (largest === null) largest = largestMagnitude(rows, field)
    return largest
  }
  const fraction = FRACTION_PERCENT_WORDS.has(last) && !has(NOT_PERCENT_WORDS)
  const percent = (strong && peak() <= 200) || (fraction && peak() <= 1.5)
  const describing = words.filter(word => NON_ADDITIVE_WORDS.has(word))
  // A total price is the line's amount; a price alone is per unit.
  const totalPrice = describing.length > 0 && describing.every(word => word === 'price') && words.includes('total')
  // A duration after a number is the window a count covers (drafts_sent_first_7_days), not its unit.
  const duration = words.some((word, i) => DURATION_WORDS.has(word) && !/^\d+$/.test(words[i - 1] ?? ''))
  const perItem = duration && has(PER_ITEM_WORDS) && !words.some(word => word === 'total' || word === 'sum')
  const nonAdditive =
    percent || (describing.length > 0 && !totalPrice) || (RATIO_WHEN_SMALL_WORDS.has(last) && peak() <= 1.5) || perItem
  return { percent, nonAdditive }
}

function columnIsNumeric(name, columns, rows) {
  const declared = columns.find(c => c.name === name)?.type
  if (declared === 'integer' || declared === 'number') return true
  if (declared === 'boolean') return false
  let seen = 0
  let numeric = 0
  for (const row of rows) {
    const value = row[name]
    if (value === null || value === undefined || value === '') continue
    // A leading zero ("000123", "01067") marks a code to keep as written, and a
    // database number never arrives with a "+": "+491701234567" is a phone number.
    if (typeof value === 'string' && /^(\+|-?0\d)/.test(value.trim())) return false
    seen++
    if (typeof value === 'number' || toNumber(value) !== null) numeric++
    if (seen >= 200) break
  }
  return seen > 0 && numeric === seen
}

// Periods written as text that read in time order as written: 2026-01, 2026-Q1, 2026-W05, 2026 H1.
const PERIOD_TEXT = /^\d{4}(?:-(?:0[1-9]|1[0-2])|[-\s]?(?:Q[1-4]|H[12]|W(?:0[1-9]|[1-4]\d|5[0-3])))$/i

/**
 * Whether a level's values are time without a grain: dates, text periods or calendar numbers.
 * A time level keeps time order under a value sort ("by quarter, then by ARR").
 */
function holdsTime(rows, field) {
  if (textFormatterFor(rows, field).kind === 'moment') return true
  const last = labelWord(columnWords(field))
  if (last && holdsCalendarNumbers(field, last, rows)) return true
  let seen = 0
  for (const row of rows) {
    const value = row[field]
    if (value === null || value === undefined || value === '') continue
    if (typeof value !== 'string' || !PERIOD_TEXT.test(value.trim())) return false
    if (++seen >= 200) break
  }
  return seen > 0
}

// Every filled value is digits a leading zero or a "+" keeps as text: a GTIN "04006381333931", a
// postcode "01067", an ICCID too long for a number, a phone number. A code, like an id kept plain.
function holdsDigitCodes(rows, field) {
  let seen = 0
  for (const row of rows) {
    const value = row[field]
    if (value === null || value === undefined || value === '') continue
    if (typeof value === 'number' ? !Number.isInteger(value) || value < 0 : !/^\+?\d+$/.test(String(value).trim())) {
      return false
    }
    if (++seen >= 200) break
  }
  return seen > 0
}

// Every filled value is a code written with letters or marks: a ticket "Q-2026-0001", a period
// "2026-W05", an order "SO-10001", a UUID; with spaces too when the name says so (an IBAN). Cut,
// two of them read the same.
function holdsTokens(rows, field) {
  const words = columnWords(field)
  const last = labelWord(words)
  const named = Boolean(last && (IDENTIFIER_WORDS.has(last) || IDENTIFIER_PAIRS.has(words.slice(-2).join(' '))))
  let seen = 0
  for (const row of rows) {
    const value = row[field]
    if (value === null || value === undefined || value === '') continue
    if (typeof value !== 'string') return false
    const text = value.trim()
    if (text.length > 40 || !/\d/.test(text) || (!named && /\s/.test(text))) return false
    if (++seen >= 200) break
  }
  return seen > 0
}

// Every filled value is an absolute web address: the column links itself.
function holdsUrls(rows, field) {
  let seen = 0
  for (const row of rows) {
    const value = row[field]
    if (value === null || value === undefined || value === '') continue
    if (typeof value !== 'string' || !/^https?:\/\/\S+$/i.test(value.trim())) return false
    seen++
  }
  return seen > 0
}

const COMPARISON = /^(<=|>=|<|>)\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)\s*(%?)$/

/** `tones` split on the commas outside quotes; a quote opens only where a value starts. */
function toneEntries(text) {
  const entries = []
  let current = ''
  let quote = ''
  for (const ch of text) {
    if (quote) {
      current += ch
      if (ch === quote) quote = ''
    } else if ((ch === '"' || ch === "'") && !current.trim()) {
      quote = ch
      current += ch
    } else if (ch === ',') {
      entries.push(current)
      current = ''
    } else current += ch
  }
  if (quote) throw new Error(`opens a ${quote} quote without closing it`)
  entries.push(current)
  return entries
}

/**
 * `tones="At risk: negative, Healthy: positive"` maps a text column's values
 * (any case) to tones; `tones="< 0.9: negative, >= 1: positive"` bands a numeric
 * one, read left to right, first match wins (`< 90%` against the figure in
 * percent). Mirrors parse_tones in app/app_table_spec.py; throws on a mistake.
 */
function parseTones(text) {
  const values = new Map()
  const bands = []
  for (const raw of toneEntries(String(text))) {
    const entry = raw.trim()
    if (!entry) throw new Error('has an empty entry')
    const quoted = entry[0] === '"' || entry[0] === "'"
    let key
    let rest
    if (quoted) {
      const close = entry.indexOf(entry[0], 1)
      key = entry.slice(1, close).trim()
      rest = entry.slice(close + 1).trim()
      if (!rest.startsWith(':')) throw new Error(`reads "${entry}"; each entry is value: tone`)
      rest = rest.slice(1)
    } else {
      const colon = entry.indexOf(':')
      if (colon < 0) throw new Error(`reads "${entry}"; each entry is value: tone`)
      key = entry.slice(0, colon).trim()
      rest = entry.slice(colon + 1)
    }
    const tone = rest.trim().toLowerCase()
    if (!TONES.includes(tone)) throw new Error(`gives "${rest.trim()}", which is not one of ${TONES.join(', ')}`)
    const comparison = quoted ? null : key.match(COMPARISON)
    if (comparison) {
      bands.push({ op: comparison[1], limit: Number(comparison[2]), percent: comparison[3] === '%', tone })
    } else if (!quoted && /^[<>]/.test(key)) {
      throw new Error(`compares "${key}"; a comparison is <, <=, > or >= and a number`)
    } else if (!key) {
      throw new Error('maps an empty value')
    } else values.set(key.toLowerCase(), tone)
  }
  if (values.size && bands.length) throw new Error('mixes values and comparisons')
  return bands.length ? { bands } : { values }
}

/**
 * A `link` template: `https://crm/r/{account_id}/view`, or one placeholder
 * holding a whole URL (`{ticket_url}`). A template writes its scheme out, so no
 * value can make it a javascript: link. Mirrors link_placeholders in
 * app/app_table_spec.py; throws on a mistake.
 */
function parseLink(template, columnNames) {
  const text = String(template ?? '').trim()
  if (!text) throw new Error('is empty')
  const parts = []
  let literal = ''
  let start = -1
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '{') {
      if (start >= 0) throw new Error('opens { inside a placeholder')
      start = i
    } else if (ch === '}') {
      if (start < 0) throw new Error('closes } with no { before it')
      const name = text.slice(start + 1, i).trim()
      if (!name) throw new Error('has an empty {}')
      parts.push(literal, { name, field: resolveName(name, columnNames) })
      literal = ''
      start = -1
    } else if (start < 0) literal += ch
  }
  if (start >= 0) throw new Error('opens { without closing it')
  parts.push(literal)
  const placeholders = parts.filter(part => typeof part === 'object')
  const whole = placeholders.length === 1 && text.startsWith('{') && text.endsWith('}')
  if (!whole && !/^https?:\/\//i.test(text)) throw new Error('must start with https:// or http://')
  const missing = placeholders.filter(part => !part.field).map(part => `{${part.name}}`)
  if (missing.length) throw new Error(`reads ${missing.join(', ')}, which the query does not return`)
  return { template: text, whole, placeholders, parts }
}

/** The href a row's values make of a template link, or null when a placeholder is blank. */
function templateHref(link, row) {
  let href = ''
  for (const part of link.parts) {
    if (typeof part === 'string') {
      href += part
      continue
    }
    const raw = row[part.field]
    if (raw === null || raw === undefined || raw === '') return null
    href += encodeURIComponent(typeof raw === 'object' ? JSON.stringify(raw) : String(raw))
  }
  return href
}

/**
 * Normalize the markup into a spec the engine can run, against the columns the
 * query returned. Problems are collected, never thrown: a table renders what it
 * can and says what it could not.
 *
 *   attrs    the <data-table> attributes
 *   columns  [{ name, type }] from the dataset
 *   rows     dataset rows (only sampled, to type untyped columns)
 *   defs     the <column> / <column-group> children, flattened:
 *            [{ attrs, group }] where group = { label, index } | null
 */
export function resolveTableSpec({ attrs = {}, columns = [], rows = [], defs = [] }) {
  const names = columns.length ? columns.map(c => c.name) : Object.keys(rows[0] || {})
  const typed = columns.length ? columns : names.map(name => ({ name, type: null }))
  const problems = []

  const levelsOf = (text, which) =>
    parseLevels(text).flatMap(level => {
      const field = resolveName(level.name, names)
      if (!field) {
        problems.push(`${which} names ${level.name}, which the query does not return`)
        return []
      }
      if (level.grain && !GRAINS.includes(level.grain)) {
        problems.push(`${which} grain "${level.grain}" on ${level.name} is not year, quarter, month, week or day`)
        return []
      }
      // A grain over a column holding no dates fails the build. A render that meets one anyway
      // (the data changed since) groups by the values as they are, not every row under (blank).
      const filled = level.grain ? rows.filter(row => row[field] !== null && row[field] !== '').slice(0, 200) : []
      const dated = !filled.length || filled.some(row => dateBucket(row[field], level.grain))
      const grain = (dated && level.grain) || null
      return [{ field, grain, label: humanizeColumn(field), time: Boolean(grain) || holdsTime(rows, field) }]
    })

  const rowLevels = levelsOf(attrs['group-by'], 'group-by')
  const colLevels = levelsOf(attrs.pivot, 'pivot')
  for (const levels of [rowLevels, colLevels]) {
    levels.forEach((level, i) => {
      const above = levels[i - 1]
      level.withinParent = Boolean(above && above.field === level.field && isCoarser(above.grain, level.grain))
      if (level.grain) level.label = `${humanizeColumn(level.field)} (${level.grain})`
    })
  }
  const grouped = rowLevels.length > 0 || colLevels.length > 0
  const levelFields = new Set([...rowLevels, ...colLevels].map(l => l.field))

  const showBars = isTruthy(attrs['show-bars'])
  const showHeat = isTruthy(attrs['show-heatmap'])
  // The measures legacy show-heatmap may shade: numbers that are not ids, years or codes.
  const heated = new Set()

  function buildValue(a, group, index) {
    const field = a.col ? resolveName(a.col, names) : null
    if (a.col && !field) {
      problems.push(`<column col="${a.col}"> names a column the query does not return`)
      return null
    }
    if (!a.col && !a.formula) {
      problems.push('<column> needs col= or formula=')
      return null
    }
    const id = a.name || field || `value_${index}`
    let ast = null
    if (a.formula) {
      try {
        ast = parseFormula(a.formula)
      } catch (error) {
        problems.push(`formula "${a.formula}": ${error.message}`)
        return null
      }
    }
    const written = AUTHOR_FMTS.includes(lowered(a.fmt)) ? lowered(a.fmt) : null
    const textFmt = written === 'text'
    const fieldNumeric = field ? columnIsNumeric(field, typed, rows) : true
    const identifier = Boolean(!ast && field && fieldNumeric && isIdentifierLike(field, rows))
    let agg = lowered(a.agg) || ''
    const counts = agg === 'count' || agg === 'distinct'
    // A number to aggregate: not an id, a year or a column the author keeps as text.
    const measure = counts || (fieldNumeric && !identifier && !textFmt)
    const traits = !ast && !counts && measure ? nameTraits(field, rows) : NO_TRAITS
    const percent = PERCENT_FMTS.includes(written) || (!written && traits.percent)
    if (!AGGREGATIONS.includes(agg)) {
      // An id or a year shows where its rows agree; a rate, price or score shows on its
      // own rows and leaves subtotals blank, since summed it would be a bold wrong number.
      if (!measure) agg = grouped ? 'none' : 'first'
      else if (percent || traits.nonAdditive) agg = 'none'
      else agg = 'sum'
    } else if (textFmt && (agg === 'sum' || agg === 'avg')) {
      agg = grouped ? 'none' : 'first' // a column kept as text is never summed
    }
    const numeric = counts || (fieldNumeric && !textFmt)
    // "revenue_eur" has always shown euros; an explicit fmt or currency wins.
    const namedCurrency = !ast && !counts && measure && !percent ? currencyCode(field) : null
    let fmt = written
    if (!fmt && counts) fmt = 'integer'
    else if (!fmt && numeric && identifier) fmt = 'plain'
    else if (!fmt && percent) fmt = 'percent'
    else if (!fmt && namedCurrency) fmt = 'currency'
    const currency = counts ? null : a.currency || namedCurrency
    const additive = !ast && (agg === 'sum' || agg === 'count')

    let tones = null
    if (a.tones !== undefined) {
      try {
        tones = parseTones(a.tones)
      } catch (error) {
        problems.push(`<column ${id}>: tones "${a.tones}" ${error.message}`)
      }
    }
    const colorBy = lowered(a['color-by'])
    if (tones && colorBy) {
      problems.push(`<column ${id}> takes color-by or tones, not both`)
      tones = null
    } else if (tones?.values && numeric) {
      problems.push(`tones on ${id} compare its numbers instead of naming values: "< 0: negative, >= 0: positive"`)
      tones = null
    } else if (tones?.bands && !numeric) {
      problems.push(`tones on ${id} name its values instead of comparing: "At risk: negative"`)
      tones = null
    }
    let link = null
    if (a.link !== undefined) {
      try {
        link = parseLink(a.link, names)
      } catch (error) {
        problems.push(`<column ${id}>: link "${a.link}" ${error.message}`)
      }
    }
    // A column of nothing but web addresses links itself, showing each one short.
    const urlText = Boolean(field && !ast && !numeric && !textFmt && holdsUrls(rows, field))
    // An id or a code reads whole wherever it shows, with or without a leading zero.
    const code = fmt === 'plain' || Boolean(field && !ast && !numeric && holdsDigitCodes(rows, field))
    // A code with letters in it is never cut either, though its digits keep their own widths.
    const token = Boolean(!code && field && !ast && !numeric && !urlText && holdsTokens(rows, field))

    const value = {
      id,
      field,
      formula: ast,
      formulaText: a.formula || null,
      label:
        a.label ??
        humanizeColumn(field || id, {
          currency: fmt === 'currency' ? currency : null,
          flag: Boolean(field && !numeric && textFormatterFor(rows, field).kind === 'boolean'),
        }),
      // The header came from the name: it may drop the currency code the cells already show.
      namedLabel: a.label === undefined || a.label === null,
      agg,
      numeric,
      fieldNumeric,
      additive,
      fmt,
      code,
      token,
      currency,
      decimals: a.decimals ?? null,
      units: lowered(a.units),
      colorBy: colorBy || null,
      tones,
      bar: a.bar !== undefined ? isTruthy(a.bar) : null,
      width: Number(a.width) > 0 ? Number(a.width) : null,
      align: lowered(a.align),
      definition: typeof a.definition === 'string' && a.definition.trim() ? a.definition.trim() : null,
      link,
      autoLink: urlText && !link,
      urlText,
      // Search reads the words a row shows: its text and its ids, never its amounts.
      searchable: Boolean(field && !ast && (!numeric || fmt === 'plain')),
      group,
    }
    if (showHeat && measure && !colorBy && a.tones === undefined) heated.add(value)
    return value
  }

  let values = []
  if (defs.length) {
    defs.forEach(({ attrs: a, group }, index) => {
      const value = buildValue(a, group, index)
      if (value) values.push(value)
    })
  } else {
    typed.forEach(({ name }, index) => {
      if (grouped && levelFields.has(name)) return
      // A grouped table totals its numbers; its words and ids are the levels.
      if (grouped && (!columnIsNumeric(name, typed, rows) || isIdentifierLike(name, rows))) return
      const value = buildValue({ col: name }, null, index)
      if (value) values.push(value)
    })
  }

  // Formulas read other values by id, or query columns by name (summed), either in any case.
  const ids = new Set(values.map(v => v.id.toLowerCase()))
  for (const value of values) {
    if (!value.formula) continue
    for (const name of formulaNames(value.formula)) {
      if (ids.has(name.toLowerCase()) || resolveName(name, names)) continue
      problems.push(`formula "${value.formulaText}" reads ${name}, which is neither a column nor a <column name>`)
      value.broken = true
    }
  }
  const loop = formulaLoop(values)
  if (loop) {
    problems.push(`formulas read each other in a loop (${loop.join(' -> ')}); give one another name`)
    for (const value of values) if (loop.includes(value.id.toLowerCase()) && value.formula) value.broken = true
  }
  values = values.filter(v => !v.broken)

  // A header drops the currency its cells show, unless two would then read the same:
  // revenue_eur beside revenue_cad keeps "Revenue EUR" and "Revenue CAD".
  const labelled = new Map()
  for (const value of values) labelled.set(value.label, (labelled.get(value.label) || 0) + 1)
  for (const value of values) {
    if (value.namedLabel && labelled.get(value.label) > 1) value.label = humanizeColumn(value.field || value.id)
  }

  const sort = parseSort(attrs.sort)
  if (sort && sort.by !== QUERY_ORDER) {
    // A value by its id in any case, else by the query column it reads; never a formula's empty field.
    const wanted = sort.by.toLowerCase()
    const field = resolveName(sort.by, names)
    const target =
      values.find(v => v.id === sort.by) ||
      values.find(v => v.id.toLowerCase() === wanted) ||
      (field ? values.find(v => !v.formula && v.field === field) : null)
    const level = field ? rowLevels.find(l => l.field === field) : null
    if (target) {
      sort.by = target.id
      sort.dir = sort.dir || naturalDirection(target)
    } else if (level || wanted === 'label') {
      sort.by = LABEL_ORDER
      sort.dir = sort.dir || 'asc'
      // A sort naming a level orders that level alone; "label" orders every level.
      if (level) sort.level = level.field
    } else {
      problems.push(`sort names ${sort.by}, which is not a value column or a group-by level`)
      sort.by = null
    }
  }

  // Legacy show-bars draws one lane: on the sorted value when it adds up, else on the first
  // value that does. Never on a label, a percent or a rate. An authored `bar` wins.
  if (showBars && !values.some(v => v.bar === true)) {
    const open = v => v.additive && v.bar === null
    const lane = values.find(v => v.id === sort?.by && open(v)) || values.find(open)
    if (lane) lane.bar = true
  }
  for (const value of values) value.bar = Boolean(value.bar)
  // Legacy show-heatmap shades every measure with no colour of its own, rates and scores too:
  // shading compares a cell with its column, whatever adds up. A bar lane is colour enough.
  for (const value of heated) if (!value.bar) value.colorBy = 'scale'

  return {
    mode: colLevels.length ? 'pivot' : rowLevels.length ? 'grouped' : 'flat',
    rowLevels,
    colLevels,
    values,
    sort: sort && sort.by ? sort : null,
    totals: attrs.totals === undefined ? grouped : isTruthy(attrs.totals),
    pivotSubtotals: attrs['pivot-subtotals'] === undefined || isTruthy(attrs['pivot-subtotals']),
    rowsLabel: attrs['group-label'] || null,
    auto: !defs.length,
    problems,
  }
}

// ── Axis state ────────────────────────────────────────────────────────────

export function axisState(depth = 0) {
  return { top: 0, depth, open: [], closed: [] }
}

/** `expand="all"` / `expand="2"` → a starting depth for an axis of n levels. */
export function initialDepth(value, levelCount) {
  if (levelCount <= 1) return 0
  if (value === 'all') return levelCount - 1
  const n = Number(value)
  return Number.isInteger(n) && n > 0 ? Math.min(n, levelCount - 1) : 0
}

// A node opens by default when it sits within the axis depth (counted as the reader
// sees the levels) or holds a search match deeper down.
function openByDefault(state, node) {
  return (node.viewDepth ?? node.depth) <= state.depth || Boolean(node.searchOpen)
}

function isExpanded(state, node) {
  const key = node.key
  if (state.closed.includes(key)) return false
  if (state.open.includes(key)) return true
  return openByDefault(state, node)
}

export function toggleNode(state, node) {
  const expanded = isExpanded(state, node)
  const byDefault = openByDefault(state, node)
  const open = state.open.filter(k => k !== node.key)
  const closed = state.closed.filter(k => k !== node.key)
  if (expanded === byDefault) (byDefault ? closed : open).push(node.key)
  return { ...state, open, closed }
}

/** ⑂ Expand every node down one more level. */
export function expandAllOneLevel(state, levelCount) {
  const span = levelCount - state.top
  return { ...state, depth: Math.min(state.depth + 1, Math.max(span - 1, 0)), open: [], closed: [] }
}

/** ⇊ Show the next level on its own, for every node at once. */
export function goToNextLevel(state, levelCount) {
  return { top: Math.min(state.top + 1, Math.max(levelCount - 1, 0)), depth: 0, open: [], closed: [] }
}

/** ↑ One level up: close the deepest open level, else bring back the level above. */
export function drillUp(state) {
  const depthOf = key => JSON.parse(key).length
  const deepestOpened = state.open.reduce((deepest, key) => Math.max(deepest, depthOf(key)), 0)
  if (deepestOpened > state.depth) return { ...state, open: state.open.filter(key => depthOf(key) < deepestOpened) }
  if (state.depth > 0) {
    const depth = state.depth - 1
    return {
      ...state,
      depth,
      open: state.open.filter(k => depthOf(k) <= depth),
      closed: state.closed.filter(k => depthOf(k) <= depth),
    }
  }
  if (state.top > 0) return { top: state.top - 1, depth: 0, open: [], closed: [] }
  return state
}

function axisAbilities(state, levelCount) {
  const span = levelCount - state.top
  return {
    up: state.depth > 0 || state.open.length > 0 || state.top > 0,
    next: levelCount > 1 && state.top < levelCount - 1,
    expand: span > 1 && state.depth < span - 1,
  }
}

// ── Trees ─────────────────────────────────────────────────────────────────

const BLANK_BUCKET = { key: null, short: BLANK_LABEL, full: BLANK_LABEL, csv: '', blank: true }
const EMPTY_BUCKET = { key: '', short: EMPTY_LABEL, full: EMPTY_LABEL, csv: '', blank: true }

/** The member a row falls in at a level; buckets are kept per value, so each label is made once. */
function levelBucket(level, row, index) {
  if (level.field === FLAT_ROW) return { key: index, short: '', full: '', csv: '' }
  const raw = row[level.field]
  if (raw === null || raw === undefined) return BLANK_BUCKET
  if (raw === '' && !level.grain) return EMPTY_BUCKET
  const cacheable = typeof raw !== 'object'
  let bucket = cacheable ? level.buckets.get(raw) : undefined
  if (bucket) return bucket
  if (level.grain) {
    const date = dateBucket(raw, level.grain)
    bucket = date ? { ...date, csv: date.full } : BLANK_BUCKET
  } else {
    const label = level.format(raw)
    const text = typeof raw === 'object' ? JSON.stringify(raw) : String(raw)
    bucket = { key: level.keyOf(raw), short: label, full: label, csv: text }
  }
  if (cacheable) level.buckets.set(raw, bucket)
  return bucket
}

class AxisTree {
  constructor(levels, top) {
    this.levels = levels.slice(top)
    this.top = top
    this.nodes = []
    this.root = this._node(null, null, 0)
  }

  _node(parent, bucket, depth) {
    const path = parent ? [...parent.path, bucket.key] : []
    const node = {
      id: this.nodes.length,
      key: JSON.stringify(path),
      path,
      depth,
      parent,
      sortKey: bucket ? bucket.key : null,
      label: bucket ? bucket.short : 'Total',
      fullLabel: bucket ? bucket.full : 'Total',
      csvLabel: bucket ? bucket.csv : 'Total',
      blank: Boolean(bucket?.blank),
      level: depth ? this.levels[depth - 1] : null,
      children: new Map(),
    }
    this.nodes.push(node)
    return node
  }

  /** The node ids from the root to this row's leaf; children keep the order they first appear in. */
  insert(row, index) {
    const ids = [0]
    let node = this.root
    for (let i = 0; i < this.levels.length; i++) {
      const bucket = levelBucket(this.levels[i], row, index)
      const childKey = bucket.key === null ? 'null' : typeof bucket.key === 'number' ? bucket.key : `s${bucket.key}`
      let child = node.children.get(childKey)
      if (!child) {
        child = this._node(node, bucket, i + 1)
        node.children.set(childKey, child)
      }
      ids.push(child.id)
      node = child
    }
    return ids
  }

  /**
   * Ragged hierarchies fold (Power BI's HideMemberIf): a member that is its
   * parent's only child and is blank or repeats the parent's label belongs to
   * the parent, so "Revenue > Revenue > Revenue" reads as one row.
   */
  fold() {
    for (const node of this.nodes) {
      const parent = node.parent
      node.folded = Boolean(
        parent && parent.depth > 0 && parent.children.size === 1 && (node.blank || node.label === parent.label)
      )
    }
  }
}

/** The deepest node a member stands for once its folded descendants join it. */
function foldEnd(node) {
  if (node.end) return node.end
  let end = node
  while (end.children.size === 1) {
    const only = end.children.values().next().value
    if (!only.folded) break
    end = only
  }
  node.end = end
  return end
}

/** The member a folded node belongs to: the node the reader sees. */
function shownNode(node) {
  let top = node
  while (top.folded) top = top.parent
  return top
}

// ── Aggregation ───────────────────────────────────────────────────────────

/** The base aggregates every value and formula needs, deduplicated. */
function planMeasures(values, columnNames) {
  const measures = []
  const index = new Map()
  const need = (key, measure) => {
    if (!index.has(key)) {
      index.set(key, measures.length)
      measures.push(measure)
    }
    return index.get(key)
  }
  const ids = new Set(values.map(v => v.id.toLowerCase()))
  for (const value of values) {
    if (value.field && !value.formula) {
      value.measure = need(`${value.agg}:${value.field}`, {
        field: value.field,
        agg: value.agg,
        numeric: value.fieldNumeric,
      })
    }
    if (value.link) {
      // The address each row resolves to: a cell links only where its rows agree on one.
      // A row with a blank placeholder reads false, which breaks the agreement.
      const { link } = value
      const field = link.placeholders[0].field
      const read = link.whole
        ? row => (typeof row[field] === 'string' && row[field].trim() ? row[field].trim() : false)
        : row => templateHref(link, row) ?? false
      value.linkMeasure = need(`link:${value.id}`, { agg: 'first', read })
    }
  }
  for (const value of values) {
    if (!value.formula) continue
    value.refs = {}
    for (const name of formulaNames(value.formula)) {
      if (ids.has(name.toLowerCase())) continue
      const field = resolveName(name, columnNames)
      if (field) value.refs[name] = need(`sum:${field}`, { field, agg: 'sum', numeric: true })
    }
  }
  return measures
}

// A (row node, column node) pair as one number: column ids stay below 2^20.
const cellKey = (rowId, colId) => rowId * 1048576 + colId

/**
 * Aggregate every measure at every (row node, column node) a row reaches.
 * `indexes` are the rows' places in the query (a flat row's identity), and
 * `opens` how many levels above each row a search opens.
 */
function aggregateRows(rows, indexes, rowTree, colTree, measures, opens) {
  const store = new Map()
  const m = measures.length
  const accFor = (r, c) => {
    const key = cellKey(r, c)
    let acc = store.get(key)
    if (!acc) {
      acc = {
        s: new Array(m).fill(0),
        n: new Array(m).fill(0),
        big: new Array(m).fill(0),
        lo: [],
        hi: [],
        first: [],
        sets: [],
      }
      store.set(key, acc)
    }
    return acc
  }
  for (let k = 0; k < rows.length; k++) {
    const row = rows[k]
    const index = indexes ? indexes[k] : k
    const rowIds = rowTree.insert(row, index)
    if (opens) for (let d = 1; d <= opens[k]; d++) rowTree.nodes[rowIds[d]].searchOpen = true
    const colIds = colTree ? colTree.insert(row, index) : [0]
    const readings = measures.map(({ field, agg, numeric, read }) => {
      const raw = read ? read(row) : row[field]
      if (agg === 'distinct') return raw
      if (agg === 'count') return raw === null || raw === undefined || raw === '' ? null : 1
      // A DECIMAL arrives as text ("9.99"): a numeric column reads it as the number it is.
      if (agg === 'first' || agg === 'none' || agg === 'min' || agg === 'max')
        return numeric ? (toNumber(raw) ?? raw) : raw
      return toNumber(raw)
    })
    for (const r of rowIds) {
      for (const c of colIds) {
        const acc = accFor(r, c)
        for (let i = 0; i < m; i++) {
          const reading = readings[i]
          if (reading === null || reading === undefined || reading === '') continue
          const { agg } = measures[i]
          acc.n[i]++
          if (agg === 'sum' || agg === 'avg' || agg === 'count') {
            const number = typeof reading === 'number' ? reading : 0
            acc.s[i] += number
            acc.big[i] = Math.max(acc.big[i], Math.abs(number))
          } else if (agg === 'min' || agg === 'max') {
            // Numbers by value; dates and text by their order (ISO dates sort as text).
            const held = agg === 'min' ? acc.lo : acc.hi
            if (held[i] === undefined || compareReadings(reading, held[i], agg === 'min' ? 'asc' : 'desc') < 0) {
              held[i] = reading
            }
          } else if (agg === 'distinct') {
            if (!acc.sets[i]) acc.sets[i] = new Set()
            acc.sets[i].add(reading)
          } else if (agg === 'first' || agg === 'none') {
            if (acc.n[i] === 1) acc.first[i] = reading
            else if (acc.first[i] !== reading) acc.first[i] = undefined
          }
        }
      }
    }
  }
  return store
}

// Addends that cancel (a sale and its full return) leave float noise where the books say zero.
const netted = (acc, i) => (Math.abs(acc.s[i]) <= acc.big[i] * 1e-9 ? 0 : acc.s[i])

/**
 * A measure at one (row node, column node). `numeric` and `leaf` decide `none` and `first`:
 * a number shows where its rows agree on the deepest level only (a share or a unit price
 * means nothing summed or picked above it), while a label shows wherever its rows agree.
 */
function readMeasure(acc, i, agg, { numeric = false, leaf = true } = {}) {
  if (!acc || !acc.n[i]) return null
  switch (agg) {
    case 'sum':
    case 'count':
      return netted(acc, i)
    case 'avg':
      return netted(acc, i) / acc.n[i]
    case 'min':
      return acc.lo[i] ?? null
    case 'max':
      return acc.hi[i] ?? null
    case 'distinct':
      return acc.sets[i] ? acc.sets[i].size : null
    case 'first':
    case 'none':
      // The value its rows agree on, else blank: a label or a non-additive value never sums.
      if (numeric && !leaf) return null
      return acc.first[i] ?? null
    default:
      return null
  }
}

// ── Search ────────────────────────────────────────────────────────────────

// Folded text per string, kept across builds: a search re-runs on every keystroke.
const foldedTexts = new Map()
function folded(text) {
  let out = foldedTexts.get(text)
  if (out === undefined) {
    if (foldedTexts.size > 200000) foldedTexts.clear()
    out = foldText(text)
    foldedTexts.set(text, out)
  }
  return out
}

/**
 * The query rows a search keeps: those whose level labels and searchable value
 * texts hold every word between them. Each kept row says how many levels above
 * it to open: those above its shallowest level that completes the match (a
 * matched parent stays folded holding all its rows), or every level when the
 * match needed a value cell.
 */
function searchRows(rows, words, levels, values, textOf) {
  const fields = [
    ...levels.map(level => row => folded(levelBucket(level, row, 0).full)),
    ...values.map(value => row => {
      const raw = row[value.field]
      return raw === null || raw === undefined || raw === '' ? '' : folded(textOf(value, raw))
    }),
  ]
  const kept = []
  const indexes = []
  const opens = []
  rows.forEach((row, i) => {
    let deepest = -1
    for (const word of words) {
      let at = -1
      for (let f = 0; f < fields.length && at < 0; f++) if (fields[f](row).includes(word)) at = f
      if (at < 0) return
      if (at > deepest) deepest = at
    }
    kept.push(row)
    indexes.push(i)
    opens.push(deepest < levels.length ? deepest : Math.max(levels.length - 1, 0))
  })
  return { kept, indexes, opens }
}

// ── Model ─────────────────────────────────────────────────────────────────

function compareNodes(a, b, dir) {
  // Blank members sit last whichever way the rest runs, as in the tree filter.
  if (a.blank !== b.blank) return a.blank ? 1 : -1
  const ka = a.sortKey
  const kb = b.sortKey
  if (ka === null && kb === null) return 0
  const order = typeof ka === 'number' && typeof kb === 'number' ? ka - kb : collator.compare(String(ka), String(kb))
  return dir === 'desc' ? -order : order
}

function compareReadings(a, b, dir) {
  const blankA = a === null || a === undefined || Number.isNaN(a)
  const blankB = b === null || b === undefined || Number.isNaN(b)
  if (blankA && blankB) return 0
  if (blankA) return 1
  if (blankB) return -1
  const order = typeof a === 'number' && typeof b === 'number' ? a - b : collator.compare(String(a), String(b))
  return dir === 'desc' ? -order : order
}

/** Something a column's values alone decide, kept per dataset and built once. */
function perDataset(build) {
  const kept = new WeakMap()
  return (rows, field) => {
    let byField = kept.get(rows)
    if (!byField) kept.set(rows, (byField = new Map()))
    let made = byField.get(field)
    if (!made) {
      made = build(rows.map(row => row[field]))
      byField.set(field, made)
    }
    return made
  }
}
// A text column's formatter, and a column of web addresses' short texts: what tells its
// rows apart is read from every row the query returned, so a search never changes it.
const textFormatterFor = perDataset(textColumnFormatter)
const urlTextsFor = perDataset(compactUrls)

// The column formats each drill state settled on with no search, per dataset and spec.
const settledByRows = new WeakMap()
function settledFormats(spec, rows) {
  let bySpec = settledByRows.get(rows)
  if (!bySpec) settledByRows.set(rows, (bySpec = new WeakMap()))
  let byState = bySpec.get(spec)
  if (!byState) bySpec.set(spec, (byState = new Map()))
  return byState
}

/** A threshold or value tone for one cell, or null. */
function toneOf(tones, raw, text, formatter) {
  if (tones.values) {
    const shown = text ? tones.values.get(text.trim().toLowerCase()) : null
    if (shown) return shown
    // The value as the query returns it counts too: "true" for a flag that reads Yes.
    return raw === null || raw === undefined || raw === ''
      ? null
      : tones.values.get(String(raw).trim().toLowerCase()) || null
  }
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null
  for (const band of tones.bands) {
    // `< 90%` reads the figure as the column shows it in percent: a ratio 0.93 is 93.
    const scale = band.percent ? (formatter.percent ? formatter.percentScale : 100) : 1
    const value = Math.round(raw * scale * 1e9) / 1e9
    const hit =
      band.op === '<'
        ? value < band.limit
        : band.op === '<='
          ? value <= band.limit
          : band.op === '>'
            ? value > band.limit
            : value >= band.limit
    if (hit) return band.tone
  }
  return null
}

// Text whose digits line up like a figure's: times of day and durations. A date's day and month
// vary in width, so its digits could not line up; tabular ones would only widen it.
const TABULAR_KINDS = new Set(['time', 'duration'])
// Text that is never cut: those, and dates and timestamps.
const WHOLE_KINDS = new Set(['time', 'duration', 'moment'])
// How many of a column's longest texts may be left out of its width: one in fifty, from 20 rows.
const outliers = count => (count < 20 ? 0 : Math.ceil(0.02 * count))

/**
 * Build everything the component draws.
 *   spec   from resolveTableSpec
 *   rows   the query rows
 *   view   { rows: axisState, cols: axisState, sort, visibleValues: [ids] | null, search: string | null }
 */
export function buildTableModel(spec, rows, view = {}) {
  const rowState = view.rows || axisState()
  const colState = view.cols || axisState()
  const flat = spec.mode === 'flat'
  const columnNames = rows.length ? Object.keys(rows[0]) : []

  const allValues = spec.values.map(v => ({ ...v }))
  const shown = view.visibleValues ? allValues.filter(v => view.visibleValues.includes(v.id)) : allValues
  let values = shown.length ? shown : allValues
  const measures = planMeasures(allValues, columnNames)
  const byId = new Map(allValues.map(v => [v.id, v]))
  const byFoldedId = new Map(allValues.map(v => [v.id.toLowerCase(), v]))

  // A value that is not a number reads one way down its column: dates, times, durations, flags.
  const textFormatters = new Map()
  const textFormatter = value => {
    let formatter = textFormatters.get(value)
    if (!formatter) {
      formatter =
        value.fmt === 'text'
          ? columnFormatter({ fmt: 'text' })
          : value.field
            ? textFormatterFor(rows, value.field)
            : textColumnFormatter([])
      textFormatters.set(value, formatter)
    }
    return formatter
  }
  const textOf = (value, raw) => (value.numeric ? String(raw) : textFormatter(value).format(raw))

  // Levels read their values the way cells do: Yes/No, "2 Feb 2026", "6h 7m".
  const deriveLevel = level => {
    if (level.grain) return { ...level, buckets: new Map() }
    const formatter = textFormatterFor(rows, level.field)
    const durationKey = formatter.kind === 'duration' ? sortKeyOf('duration') : null
    return {
      ...level,
      buckets: new Map(),
      format: formatter.format,
      keyOf: raw =>
        durationKey
          ? durationKey(raw)
          : typeof raw === 'number'
            ? raw
            : typeof raw === 'object'
              ? JSON.stringify(raw)
              : String(raw),
    }
  }

  // A flat table groups by row identity: every query row is its own leaf.
  const rowLevels = flat ? [{ field: FLAT_ROW, grain: null, label: '' }] : spec.rowLevels.map(deriveLevel)
  const colLevels = spec.colLevels.map(deriveLevel)
  const rowTop = Math.min(rowState.top, Math.max(rowLevels.length - 1, 0))
  const rowTree = new AxisTree(rowLevels, rowTop)
  const colTree = colLevels.length ? new AxisTree(colLevels, Math.min(colState.top, colLevels.length - 1)) : null

  // ── Search: narrow the query rows before anything adds up.
  const words = searchWords(view.search)
  let kept = rows
  let indexes = null
  let opens = null
  if (words.length) {
    const levels = flat ? [] : rowTree.levels
    ;({ kept, indexes, opens } = searchRows(
      rows,
      words,
      levels,
      values.filter(v => v.searchable),
      textOf
    ))
  }

  const store = aggregateRows(kept, indexes, rowTree, colTree, measures, opens)
  if (!flat) rowTree.fold()
  if (colTree) colTree.fold()

  const colNodes = colTree ? colTree.nodes : [{ id: 0, key: '[]', depth: 0, parent: null, children: new Map() }]
  const formulaCache = new Map()
  const scopes = new Map()
  const rankCache = new Map()

  function valueAt(value, rowNode, colNode) {
    if (!value.formula) {
      const leaf = rowNode.children.size === 0 && colNode.children.size === 0
      const acc = store.get(cellKey(rowNode.id, colNode.id))
      return readMeasure(acc, value.measure, value.agg, { numeric: value.fieldNumeric, leaf })
    }
    let cache = formulaCache.get(value.id)
    if (!cache) formulaCache.set(value.id, (cache = new Map()))
    const key = cellKey(rowNode.id, colNode.id)
    if (cache.has(key)) return cache.get(key)
    cache.set(key, null) // a formula that reads itself sees a blank, not a loop
    let result = evaluateFormula(value.formula, { row: rowNode, col: colNode }, scopeOf(value))
    if (typeof result === 'number' && !Number.isFinite(result)) result = null
    cache.set(key, result)
    return result
  }

  /** `rank(x)`: competition rank among the row's siblings in the same column member. */
  function rankOf(value, arg, cell) {
    const top = shownNode(cell.row)
    const parent = top.parent
    if (!parent) return null // the grand total stands alone
    let groups = rankCache.get(arg)
    if (!groups) rankCache.set(arg, (groups = new Map()))
    const groupKey = cellKey(parent.id, cell.col.id)
    let ranks = groups.get(groupKey)
    if (!ranks) {
      const siblings = [...parent.children.values()]
      const readings = siblings.map(sibling => {
        const reading = evaluateFormula(arg, { row: foldEnd(sibling), col: cell.col }, scopeOf(value))
        return typeof reading === 'number' && Number.isFinite(reading) ? reading : null
      })
      const places = competitionRanks(readings)
      ranks = new Map(siblings.map((sibling, i) => [sibling.id, places[i]]))
      groups.set(groupKey, ranks)
    }
    return ranks.get(top.id) ?? null
  }

  function scopeOf(value) {
    let scope = scopes.get(value.id)
    if (scope) return scope
    scope = {
      read(name, cell) {
        const other = byId.get(name) || byFoldedId.get(name.toLowerCase())
        if (other && other !== value) return valueAt(other, cell.row, cell.col)
        const i = value.refs?.[name]
        if (i === undefined) return null
        return readMeasure(store.get(cellKey(cell.row.id, cell.col.id)), i, 'sum')
      },
      total: cell => ({ row: rowTree.root, col: cell.col }),
      // One level up as the reader sees it: a folded member's parent is its row's parent.
      parent: cell => {
        const top = shownNode(cell.row)
        return top.parent ? { row: top.parent, col: cell.col } : null
      },
      rank: (arg, cell) => rankOf(value, arg, cell),
    }
    scopes.set(value.id, scope)
    return scope
  }

  // ── Sorting
  const sort = view.sort || spec.sort
  // The author's order: rows and pivot members as they first appear in the query.
  const queryOrder = spec.sort?.by === QUERY_ORDER
  const rowSort = sort && sort.by !== QUERY_ORDER ? sort : null
  const sortValue = rowSort && rowSort.by !== LABEL_ORDER ? byId.get(rowSort.by) : null
  const sortCol = (() => {
    const node = rowSort?.col ? colNodes.find(n => n.key === rowSort.col) : null
    return node ? foldEnd(node) : colNodes[0]
  })()
  // A hierarchy reads largest first by what adds up; failing that, by a value that shows on
  // its parents. Never by a rate that is blank above its leaves.
  const defaultValue =
    values.find(v => v.additive) ||
    values.find(v => v.numeric && (v.formula || !['none', 'first'].includes(v.agg))) ||
    null
  const sortKeys = new Map()
  const sortKeyFor = value => {
    if (!sortKeys.has(value.id)) {
      sortKeys.set(value.id, value.numeric ? v => v : sortKeyOf(textFormatter(value).kind))
    }
    return sortKeys.get(value.id)
  }

  // A label sort orders the level it names, or every level when it names "label".
  const namesLevel = (order, level) => order?.by === LABEL_ORDER && (!order.level || order.level === level.field)
  // A value sort over nothing but time (months alone, year > month) orders the time itself:
  // kept in time order, it would order nothing.
  const onlyTime = rowTree.levels.every(level => level.time)

  function orderChildren(node) {
    const children = [...node.children.values()]
    if (flat && !rowSort) return children
    const level = children[0]?.level
    if (!level) return children
    if (namesLevel(rowSort, level)) return children.sort((a, b) => compareNodes(a, b, rowSort.dir))
    if (level.time && !(sortValue && onlyTime)) {
      // "By quarter, then by ARR": the quarters stay in time order, in the author's direction
      // when their sort names them, and only the accounts inside each follow the value.
      if (namesLevel(spec.sort, level)) return children.sort((a, b) => compareNodes(a, b, spec.sort.dir))
      return queryOrder ? children : children.sort((a, b) => compareNodes(a, b, 'asc'))
    }
    // A level no sort names keeps the table's own order: the query's, or largest first.
    const byValue = sortValue || (queryOrder || flat ? null : defaultValue)
    if (!byValue) return queryOrder ? children : children.sort((a, b) => compareNodes(a, b, 'asc'))
    const dir = sortValue ? rowSort.dir : 'desc'
    const keyOf = sortKeyFor(byValue)
    const tie = queryOrder ? (a, b) => a.id - b.id : (a, b) => compareNodes(a, b, 'asc')
    return children
      .map(child => ({ child, key: keyOf(valueAt(byValue, foldEnd(child), sortCol)) }))
      .sort((a, b) => compareReadings(a.key, b.key, dir) || tie(a.child, b.child))
      .map(entry => entry.child)
  }

  // ── Visible columns
  const colEntries = []
  if (colTree) {
    const walk = (node, depth) => {
      const children = [...node.children.values()]
      if (!queryOrder) children.sort((a, b) => compareNodes(a, b, 'asc'))
      for (const child of children) {
        child.viewDepth = depth
        const end = foldEnd(child)
        const expandable = end.children.size > 0
        if (expandable && isExpanded(colState, child)) {
          walk(end, depth + 1)
          // A parent with one child shows that child alone: its subtotal would repeat it.
          if (spec.pivotSubtotals && end.children.size > 1)
            colEntries.push({ node: child, readNode: end, kind: 'subtotal' })
        } else {
          colEntries.push({ node: child, readNode: end, kind: 'member', expandable })
        }
      }
    }
    walk(colTree.root, 1)
    if (spec.totals) colEntries.push({ node: colTree.root, readNode: colTree.root, kind: 'grand' })
  } else {
    colEntries.push({ node: colNodes[0], readNode: colNodes[0], kind: 'grand' })
  }

  // ── Visible rows
  const body = []
  const visit = (node, depth) => {
    for (const child of orderChildren(node)) {
      child.viewDepth = depth
      const end = foldEnd(child)
      const expandable = !flat && end.children.size > 0
      const expanded = expandable && isExpanded(rowState, child)
      body.push({ node: child, cellNode: end, depth, expandable, expanded })
      if (expanded) visit(end, depth + 1)
    }
  }
  visit(rowTree.root, 1)

  // An auto table leaves out a rate that is blank on every row it shows: an empty column
  // reads as broken. It comes back when the reader opens the rows that hold it.
  if (spec.auto && !flat) {
    const shows = value =>
      body.some(row => colEntries.some(column => valueAt(value, row.cellNode, column.readNode) !== null))
    values = values.filter(value => value.additive || value.formula || shows(value))
  }

  // ── Rules between columns: where the outermost member changes beside an opened group,
  // before the grand total, between members holding several values, and between groups.
  const topOf = node => {
    let top = node
    while (top.parent && top.parent.depth > 0) top = top.parent
    return top
  }
  const openedTops = new Set()
  if (colTree) {
    for (const entry of colEntries) {
      if (entry.kind === 'subtotal' || (entry.kind === 'member' && entry.node.depth > 1))
        openedTops.add(topOf(entry.node))
    }
  }
  const entryEdge = (entry, e) => {
    if (!colTree || e === 0) return null
    if (entry.kind === 'grand') return 'total'
    const top = topOf(entry.node)
    const before = topOf(colEntries[e - 1].node)
    // Several values under each member: every member is ruled off, its subtotal too, and where
    // the outermost member changes (2023 to 2024) the rule is a stronger one.
    if (values.length > 1) return top !== before && openedTops.size ? 'top' : 'member'
    if (entry.kind === 'subtotal') return null // "Q1 Q2 Q3 Q4 Total" reads as one block
    return top !== before && (openedTops.has(top) || openedTops.has(before)) ? 'member' : null
  }
  const bodyColumns = []
  colEntries.forEach((entry, e) => {
    const first = entryEdge(entry, e)
    values.forEach((value, i) => {
      const edge = i === 0 ? first : value.group?.index !== values[i - 1].group?.index ? 'group' : null
      bodyColumns.push({
        key: `${entry.node.key}|${value.id}`,
        value,
        colNode: entry.node,
        readNode: entry.readNode,
        kind: entry.kind,
        edge,
        isTotal: colTree ? entry.kind !== 'member' : false,
      })
    })
  })

  // ── Header rows
  const header = buildHeader(
    colTree,
    colEntries,
    values,
    bodyColumns.map(column => column.edge)
  )

  const hasMeasure = values.some(v => v.formula || (v.numeric && v.fmt !== 'plain'))
  // A search that matched nothing has nothing to total.
  const totalRow =
    spec.totals && values.length && (!flat || hasMeasure) && kept.length ? { node: rowTree.root, total: true } : null

  // ── Cells, formatting and cell modes
  const readingsByValue = new Map(values.map(v => [v.id, []]))
  const totalsByValue = new Map(values.map(v => [v.id, []]))
  const grid = body.map(entry =>
    bodyColumns.map(column => {
      const raw = valueAt(column.value, entry.cellNode, column.readNode)
      if (raw !== null && raw !== undefined)
        (column.isTotal ? totalsByValue : readingsByValue).get(column.value.id).push(raw)
      return raw
    })
  )
  const totalGrid = totalRow ? bodyColumns.map(column => valueAt(column.value, rowTree.root, column.readNode)) : null
  totalGrid?.forEach((raw, c) => {
    if (typeof raw === 'number') totalsByValue.get(bodyColumns[c].value.id).push(raw)
  })

  // A search narrows the rows, never how they read: each column keeps the unit and decimals it
  // settled on over every query row in the same drill state, so typing never turns a column
  // from full figures into billions.
  const settled = settledFormats(spec, rows)
  const stateKey = JSON.stringify([rowState, colState, view.visibleValues || null])
  if (words.length && !settled.has(stateKey)) buildTableModel(spec, rows, { ...view, search: null })
  const before = words.length ? settled.get(stateKey) : null
  const formatters = new Map(
    values.map(value => [
      value.id,
      before?.get(value.id) ||
        (value.numeric
          ? columnFormatter(
              {
                fmt: value.fmt,
                currency: value.currency,
                decimals: value.decimals,
                units: value.units,
                formula: Boolean(value.formula),
                ratio:
                  value.fmt !== 'percent' || value.formula || !value.field
                    ? null
                    : largestMagnitude(rows, value.field) <= 1.5,
                signed: value.colorBy === 'sign' || value.colorBy === 'sign-inverse',
                totals: totalsByValue.get(value.id).filter(v => typeof v === 'number'),
              },
              readingsByValue.get(value.id).filter(v => typeof v === 'number')
            )
          : textFormatter(value)),
    ])
  )
  if (!words.length) {
    if (settled.size >= 32) settled.delete(settled.keys().next().value)
    settled.set(stateKey, formatters)
  }

  // Bars and shading compare a cell with its siblings: one scale per value per row depth
  // over every visible row, so an opened category's products fill their lane among
  // themselves instead of shrinking beside their parent. The zero line keeps one place
  // down the column. Total rows and columns take neither, and nor does an open parent
  // (cellOf): the rows under it are its parts, and its subtotal drawn on its own scale
  // beside them would outdraw a larger figure. Power BI formats values, not subtotals.
  // It still counts in its siblings' scale, so a closed sibling's bar keeps its size.
  const scales = new Map()
  const signs = new Map()
  body.forEach((entry, r) => {
    bodyColumns.forEach((column, c) => {
      const raw = grid[r][c]
      const { value } = column
      if (column.isTotal || typeof raw !== 'number' || (!value.bar && value.colorBy !== 'scale')) return
      const scaleKey = `${value.id}|${entry.depth}`
      // max and min take in zero (a bar's axis); lo and hi are the readings' own ends (shading).
      const range = scales.get(scaleKey) || { max: 0, min: 0, lo: raw, hi: raw, value }
      range.max = Math.max(range.max, raw)
      range.min = Math.min(range.min, raw)
      range.lo = Math.min(range.lo, raw)
      range.hi = Math.max(range.hi, raw)
      scales.set(scaleKey, range)
      const sign = signs.get(value.id) || { negative: false, positive: false }
      if (raw < 0) sign.negative = true
      if (raw > 0) sign.positive = true
      signs.set(value.id, sign)
    })
  })
  const isDiverging = valueId => Boolean(signs.get(valueId)?.negative && signs.get(valueId)?.positive)
  // A bar lane's zero line sits where the column's own extents put it, as Excel's automatic axis
  // does: a column with a token loss keeps nearly its whole lane for its gains, and a mostly
  // negative one ends its bars beside their figures. Each side reaches as far as its longest
  // bar at any depth (as a share of that depth's extent), so the line keeps one place down the
  // column: `zero` is its place in the lane, `span` the lane a whole extent takes.
  const axes = new Map()
  for (const { max, min, value } of scales.values()) {
    const extent = Math.max(max, -min)
    if (!value.bar || !extent) continue
    const reach = axes.get(value.id) || { negative: 0, positive: 0 }
    reach.negative = Math.max(reach.negative, -min / extent)
    reach.positive = Math.max(reach.positive, max / extent)
    axes.set(value.id, reach)
  }
  for (const reach of axes.values()) {
    const both = reach.negative + reach.positive
    reach.zero = reach.negative / both
    reach.span = 1 / both
  }

  const urls = new Map()
  const safeUrl = text => {
    if (!urls.has(text)) urls.set(text, httpUrl(text))
    return urls.get(text)
  }
  // Where the search words sit in a text, worked out once per distinct text.
  const matchesIn = new Map()
  const matchesOf = text => {
    if (!matchesIn.has(text)) matchesIn.set(text, matchRanges(text, words))
    return matchesIn.get(text)
  }

  // `linkNode` is the row node a link reads its rows from; null on the total row. An `open`
  // parent's cells take no bar and no shade.
  function cellOf(column, raw, depth, linkNode, open = false) {
    const { value } = column
    const formatter = formatters.get(value.id)
    const text = formatter.format(raw)
    const cell = {
      text,
      title: formatter.precise(raw),
      blank: text === '',
      tone: null,
      mark: null,
      bar: null,
      shade: null,
      href: null,
      matches: null,
    }
    const totalCell = !linkNode || column.isTotal
    if (value.urlText && typeof raw === 'string' && safeUrl(raw)) {
      // A web address reads short; the whole address shows on hover and opens on click.
      cell.text = urlTextsFor(rows, value.field)(raw)
      cell.title = raw.trim()
      if (value.autoLink && !totalCell) cell.href = safeUrl(raw)
    }
    if (value.link && !totalCell) {
      const reading = readMeasure(store.get(cellKey(linkNode.id, column.readNode.id)), value.linkMeasure, 'first')
      if (typeof reading === 'string') cell.href = value.link.whole ? safeUrl(reading) : reading
    }
    if (words.length && value.searchable && cell.text) cell.matches = matchesOf(cell.text)
    if (value.tones) {
      cell.tone = toneOf(value.tones, raw, cell.text, formatter)
      // A word takes a dot before it; a figure takes the tone as its colour.
      if (cell.tone && !value.numeric) cell.mark = 'dot'
    } else if (
      typeof raw === 'number' &&
      (value.colorBy === 'sign' || value.colorBy === 'sign-inverse') &&
      raw !== 0 &&
      /[1-9]/.test(text)
    ) {
      cell.tone = raw > 0 === (value.colorBy === 'sign') ? 'positive' : 'negative'
    }
    if (typeof raw !== 'number' || totalCell || open) return cell
    const range = scales.get(`${value.id}|${depth}`)
    if (!range) return cell
    const extent = Math.max(Math.abs(range.max), Math.abs(range.min))
    const axis = axes.get(value.id)
    if (value.bar && axis && raw !== 0) {
      // From the column's one zero line, leftwards for a loss.
      const length = (Math.abs(raw) / extent) * axis.span * 100
      const zero = axis.zero * 100
      cell.bar = { from: raw < 0 ? zero - length : zero, width: length, negative: raw < 0 }
    }
    if (value.colorBy === 'scale' && extent > 0) {
      // As a spreadsheet's colour scale: each column across its own readings, the lowest faint
      // and the highest full, so scores from 3.2 to 4.8 differ as much as revenue from 0 to 9M.
      // Only a column with gains and losses stays centred on zero, each sign in its own hue.
      const { lo, hi } = range
      const share =
        lo < 0 && hi > 0
          ? Math.abs(raw) / extent
          : hi === lo
            ? 0.5
            : hi > 0
              ? (raw - lo) / (hi - lo)
              : (hi - raw) / (hi - lo)
      cell.shade = { opacity: 0.06 + 0.5 * share, negative: raw < 0 }
    }
    return cell
  }

  const labelFor = entry => {
    if (flat) return ''
    const node = entry.node
    return node.level?.withinParent && entry.depth > 1 ? node.label : node.fullLabel
  }

  const rowsOut = body.map((entry, r) => {
    const label = labelFor(entry)
    const parent = entry.depth > 1 ? shownNode(entry.node.parent) : null
    return {
      key: entry.node.key,
      depth: entry.depth,
      label,
      labelMatches: words.length && label ? matchesOf(label) : null,
      blank: entry.node.blank,
      expandable: entry.expandable,
      expanded: entry.expanded,
      node: entry.node,
      parentKey: parent ? parent.key : null,
      cells: bodyColumns.map((column, c) => cellOf(column, grid[r][c], entry.depth, entry.cellNode, entry.expanded)),
    }
  })

  const blankCell = () => ({
    text: '',
    title: '',
    blank: true,
    tone: null,
    mark: null,
    bar: null,
    shade: null,
    href: null,
    matches: null,
  })
  // A flat table's total row names itself in its first label column, as the CSV does.
  const totalLabelColumn = flat
    ? bodyColumns.findIndex(column => !column.value.numeric || column.value.fmt === 'plain')
    : -1
  // A column totals where it adds up or computes, and an earliest or latest date totals as one:
  // the total row shows the first launch of all, as each category's row shows its own.
  const totals = value => value.numeric || value.formula || value.agg === 'min' || value.agg === 'max'
  const totalOut = totalRow
    ? {
        key: '__total__',
        depth: 0,
        label: 'Total',
        total: true,
        cells: bodyColumns.map((column, c) => {
          if (c === totalLabelColumn) return { ...blankCell(), text: 'Total', title: 'Total', blank: false }
          return totals(column.value) ? cellOf(column, totalGrid[c], 0, null) : blankCell()
        }),
      }
    : null

  // Figures and durations align right; words left, and so do ids, codes and years, whether or
  // not one has a leading zero.
  const alignOf = value => {
    const formatter = formatters.get(value.id)
    const figure = (formatter.numeric && value.fmt !== 'plain') || formatter.kind === 'duration'
    return value.align || (figure ? 'right' : 'left')
  }
  // Digits set at one width, so they line up down the column: figures, codes, times and durations.
  const tabularOf = value => {
    const formatter = formatters.get(value.id)
    return Boolean(formatter.numeric || value.code || TABULAR_KINDS.has(formatter.kind))
  }
  // A reading that is never cut, on screen or on paper: cut, a figure, a code, a date or a time
  // reads as another one ("12 Mar 202…", "4400" for 440000).
  const wholeOf = value => Boolean(tabularOf(value) || value.token || WHOLE_KINDS.has(formatters.get(value.id).kind))

  // ── Widths: the longest texts each column shows, body and total, for the component to measure.
  // Texts of one length can differ in width ("23 May" against "11 Jun"), so those tying the fifth
  // longest are kept too. A text column a reader may see cut is sized without its longest 2% when
  // they run far past the rest: one 87-character name among 1,500 twelve-character ones ends in an
  // ellipsis, with its title, rather than set the width of every row. Under 20 rows none is left out.
  const lengths = bodyColumns.map(() => new Map())
  for (const row of rowsOut) {
    row.cells.forEach((cell, c) => {
      if (cell.text) lengths[c].set(cell.text.length, (lengths[c].get(cell.text.length) || 0) + 1)
    })
  }
  const widest = bodyColumns.map((column, c) => {
    let cutoff = Infinity
    if (!wholeOf(column.value)) {
      const counts = [...lengths[c].entries()].sort((a, b) => a[0] - b[0])
      const filled = counts.reduce((sum, [, n]) => sum + n, 0)
      let rank = filled - 1 - outliers(filled)
      for (const [length, n] of counts) {
        if ((rank -= n) >= 0) continue
        cutoff = Math.max(length + 4, Math.ceil(1.25 * length))
        break
      }
    }
    return { longest: 0, top: [], cutoff }
  })
  const consider = (c, text) => {
    if (!text) return
    const slot = widest[c]
    if (text.length > slot.longest) slot.longest = text.length
    if (text.length > slot.cutoff) return
    const top = slot.top
    if (top.length >= 5 && text.length < top[4].length) return
    if (top.length >= 12 && text.length <= top[top.length - 1].length) return
    if (top.includes(text)) return
    top.push(text)
    top.sort((a, b) => b.length - a.length)
    while (top.length > 12 || (top.length > 5 && top[top.length - 1].length < top[4].length)) top.pop()
  }
  for (const row of rowsOut) row.cells.forEach((cell, c) => consider(c, cell.text))
  totalOut?.cells.forEach((cell, c) => consider(c, cell.text))
  // The row labels likeliest to set the label column's width: long, or deep in the indent. As in
  // a text column, one name far longer than the rest ends in an ellipsis rather than set the width.
  const rowHeaderWidest = []
  if (!flat) {
    const reach = candidate => candidate.text.length + 2 * candidate.depth
    const reaches = rowsOut.map(row => reach({ text: row.label || '', depth: row.depth })).sort((a, b) => a - b)
    const p98 = reaches[reaches.length - 1 - outliers(reaches.length)] || 0
    const cutoff = Math.max(p98 + 4, Math.ceil(1.25 * p98))
    const offer = (text, depth) => {
      const candidate = { text, depth }
      const full = rowHeaderWidest.length === 8
      if (!text || reach(candidate) > cutoff || (full && reach(candidate) <= reach(rowHeaderWidest[7]))) return
      if (rowHeaderWidest.some(held => held.text === text && held.depth === depth)) return
      rowHeaderWidest.push(candidate)
      rowHeaderWidest.sort((a, b) => reach(b) - reach(a))
      if (rowHeaderWidest.length > 8) rowHeaderWidest.pop()
    }
    for (const row of rowsOut) offer(row.label, row.depth)
    if (totalOut) offer('Total', 1)
  }

  // The column a reader names a flat table's rows by: its first column of words, never a code, a
  // date or a time, a flag or a bare web address (Product, not SKU; Region, not Last sold), else
  // its first column. A hierarchy names its rows in its row labels.
  const named = bodyColumns.findIndex(({ value }, c) => {
    const { numeric, kind } = formatters.get(value.id)
    return !numeric && !wholeOf(value) && kind !== 'boolean' && !value.urlText && lengths[c].size > 0
  })
  const identity = flat ? Math.max(named, 0) : -1

  const levelLabels = rowTree.levels.map(l => l.label)
  // The levels whose labels show: a folded hierarchy can show level 4 at the third indent.
  const deepest = body.reduce((most, entry) => Math.max(most, entry.node.depth), 1)
  const shownRowLevels = flat ? [] : levelLabels.slice(0, deepest)
  // A pivot showing one value names it once, in the corner, since no header cell does.
  const single = spec.mode === 'pivot' && values.length === 1 ? values[0] : null
  const cornerOf = levels =>
    flat ? null : [spec.rowsLabel || levels.join(' › ') || '', single?.label].filter(Boolean).join(' · ')

  const columnsOut = bodyColumns.map((column, c) => ({
    key: column.key,
    valueId: column.value.id,
    colKey: column.colNode.key,
    label: column.value.label,
    align: alignOf(column.value),
    numeric: formatters.get(column.value.id).numeric,
    // An id or a code, kept whole like a figure.
    code: Boolean(column.value.code),
    tabular: tabularOf(column.value),
    whole: wholeOf(column.value),
    identity: c === identity,
    bar: Boolean(column.value.bar),
    diverging: isDiverging(column.value.id),
    // Where the bar lane's zero line sits, in percent of the lane from its left edge.
    zero: column.value.bar ? (axes.get(column.value.id)?.zero ?? 0) * 100 : null,
    width: column.value.width,
    groupStart: Boolean(column.edge),
    edge: column.edge,
    isTotal: column.isTotal,
    subtotal: column.kind === 'subtotal',
    kind: column.kind,
    definition: column.value.definition,
    link: Boolean(column.value.link || column.value.autoLink),
    numCh: widest[c].longest,
    widest: widest[c].top,
  }))
  // Dimension headings start at the left of their period; value headings align with their figures.
  for (const row of header) {
    for (const cell of row)
      if (cell.colspan === 1 && cell.kind !== 'group')
        cell.align = cell.kind === 'member' ? 'left' : columnsOut[cell.start]?.align
  }

  // Exports: one column per row level, the path of each row's deepest member.
  const levelCount = flat ? 0 : rowTree.levels.length
  const pathLabels = (node, read) => {
    const labels = new Array(levelCount).fill('')
    if (levelCount) for (let n = node; n && n.depth > 0; n = n.parent) labels[n.depth - 1] = read(n)
    return labels
  }
  const labelsOf = node => {
    const labels = []
    for (let n = node; n && n.depth > 0; n = n.parent) if (!n.folded) labels.unshift(n.label)
    return labels
  }
  const headerFor = column => {
    const path = column.colNode.depth
      ? labelsOf(column.colNode).join(' › ')
      : column.kind === 'grand' && spec.colLevels.length
        ? 'Total'
        : ''
    const subtotal = column.kind === 'subtotal' ? ' › Total' : ''
    return [path + subtotal, values.length > 1 || !path ? column.value.label : ''].filter(Boolean).join(' · ')
  }
  const exportHead = () => [...levelLabels.slice(0, levelCount), ...bodyColumns.map(headerFor)]

  return {
    mode: spec.mode,
    columns: columnsOut,
    header,
    corner: {
      label: cornerOf(shownRowLevels),
      // What it reads with every level open, the most it can grow to: the header keeps room for it.
      fullLabel: cornerOf(levelLabels),
      levels: levelLabels,
      definition: single?.definition ?? null,
    },
    rows: rowsOut,
    totalRow: totalOut,
    rowCount: rows.length,
    search: words.length ? { query: String(view.search).trim(), matched: kept.length, total: rows.length } : null,
    expandable: !flat && rowTree.nodes.some(node => node.depth > 0 && !node.folded && foldEnd(node).children.size > 0),
    hiddenRows: body.some(entry => entry.expandable && !entry.expanded),
    rowHeaderWidest,
    axes: {
      rows: {
        levels: flat ? [] : spec.rowLevels.map(l => l.label),
        ...axisAbilities(rowState, flat ? 0 : spec.rowLevels.length),
      },
      cols: { levels: spec.colLevels.map(l => l.label), ...axisAbilities(colState, spec.colLevels.length) },
    },
    sort: sort ? { by: sort.by, dir: sort.dir, col: sort.col || null } : null,
    // Time levels read in time order, so no value is the sort a viewer sees there.
    defaultSortValue: !sort && !flat && !rowTree.levels[0]?.time ? defaultValue?.id || null : null,
    /** The table as shown, for CSV: one column per row level, raw values. */
    exportGrid() {
      // A list or an object leaves as the JSON the query returned, never "[object Object]".
      const raw = value =>
        value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : value
      const lines = [exportHead()]
      body.forEach((entry, r) => lines.push([...pathLabels(entry.cellNode, n => n.csvLabel), ...grid[r].map(raw)]))
      if (totalOut) {
        const labels = new Array(levelCount).fill('')
        // As on screen: a label column's total is blank, never the value its rows happen to share.
        const cells = totalGrid.map((value, c) => (totals(bodyColumns[c].value) ? raw(value) : ''))
        if (levelCount) labels[0] = 'Total'
        else if (totalLabelColumn >= 0) cells[totalLabelColumn] = 'Total'
        lines.push([...labels, ...cells])
      }
      return lines
    },
    /**
     * The table as the reader sees it, for the clipboard: formatted text with the
     * ASCII minus (pasted figures still parse), each cell's link, one column per
     * row level, the total row last.
     */
    exportView() {
      const ascii = text => String(text ?? '').replace(new RegExp(MINUS, 'g'), '-')
      const levelCells = labels => labels.map(text => ({ text, href: null }))
      const out = rowsOut.map((row, r) => ({
        cells: [
          ...levelCells(pathLabels(body[r].cellNode, n => n.fullLabel)),
          ...row.cells.map(cell => ({ text: ascii(cell.text), href: cell.href })),
        ],
      }))
      if (totalOut) {
        const labels = new Array(levelCount).fill('')
        if (levelCount) labels[0] = 'Total'
        out.push({
          total: true,
          cells: [...levelCells(labels), ...totalOut.cells.map(cell => ({ text: ascii(cell.text), href: null }))],
        })
      }
      return {
        head: exportHead(),
        rows: out,
        numeric: [...new Array(levelCount).fill(false), ...columnsOut.map(column => column.numeric)],
      }
    },
  }
}

/**
 * Header rows for the column axis. Without a pivot it is one row of value
 * labels (plus a row of column-group labels when any group is named). With a
 * pivot, one row per visible column level, then the value labels when there
 * is more than one value. Every cell knows the body column it starts at
 * (`start`) and the rule on its left (`edge`).
 */
function buildHeader(colTree, colEntries, values, edges) {
  const multi = values.length > 1
  const span = multi ? values.length : 1
  const valueCell = (key, value, colKey, start) => ({
    key,
    label: value.label,
    colspan: 1,
    kind: 'value',
    valueId: value.id,
    colKey,
    start,
    definition: value.definition,
    edge: edges[start] ?? null,
    groupStart: Boolean(edges[start]),
  })
  if (!colTree) {
    const rows = []
    const named = values.some(v => v.group?.label)
    if (named) {
      const groupRow = []
      values.forEach((value, i) => {
        const group = value.group
        const last = groupRow[groupRow.length - 1]
        if (last && group && last.groupIndex === group.index) last.colspan++
        else
          groupRow.push({
            key: `g${i}`,
            label: group?.label || '',
            colspan: 1,
            groupIndex: group?.index ?? null,
            kind: 'group',
            start: i,
            edge: edges[i] ?? null,
            groupStart: Boolean(edges[i]),
          })
      })
      rows.push(groupRow)
    }
    rows.push(values.map((value, i) => valueCell(`v|${value.id}`, value, '[]', i)))
    return rows
  }

  // A folded member belongs to its parent's header cell.
  const chainOf = node => {
    const chain = []
    for (let n = node; n && n.depth > 0; n = n.parent) if (!n.folded) chain.unshift(n)
    return chain
  }
  const depthOf = entry =>
    entry.kind === 'grand' ? 1 : chainOf(entry.node).length + (entry.kind === 'subtotal' ? 1 : 0)
  const levels = colEntries.reduce((most, entry) => Math.max(most, depthOf(entry)), 1)
  const stacks = colEntries.map(entry => {
    const stack = new Array(levels).fill(null)
    if (entry.kind === 'grand') {
      stack[0] = { id: 'grand', label: 'Total', rowspan: levels, kind: 'total', node: entry.node }
      for (let r = 1; r < levels; r++) stack[r] = 'covered'
      return stack
    }
    const chain = chainOf(entry.node)
    chain.forEach((node, i) => {
      const own = i === chain.length - 1
      const label = node.level?.withinParent && i > 0 ? node.label : node.fullLabel
      if (own && entry.kind === 'member') {
        stack[i] = {
          id: node.key,
          label,
          rowspan: levels - i,
          kind: 'member',
          node,
          expandable: entry.expandable,
          expanded: false,
        }
        for (let r = i + 1; r < levels; r++) stack[r] = 'covered'
      } else {
        stack[i] = { id: `${node.key}#group`, label, rowspan: 1, kind: 'group', node, expandable: true, expanded: true }
      }
    })
    if (entry.kind === 'subtotal') {
      const at = chain.length
      stack[at] = {
        id: `${entry.node.key}#total`,
        label: 'Total',
        rowspan: levels - at,
        kind: 'subtotal',
        node: entry.node,
      }
      for (let r = at + 1; r < levels; r++) stack[r] = 'covered'
    }
    return stack
  })

  const rows = []
  for (let r = 0; r < levels; r++) {
    const row = []
    stacks.forEach((stack, i) => {
      const cell = stack[r]
      if (cell === 'covered' || cell === null) return
      const last = row[row.length - 1]
      if (last && last.id === cell.id && last.endIndex === i - 1) {
        last.colspan += span
        last.endIndex = i
        return
      }
      const start = i * span
      row.push({
        ...cell,
        key: `${r}|${cell.id}|${i}`,
        colspan: span,
        endIndex: i,
        start,
        colKey: cell.node?.key ?? '[]',
        valueId: multi ? null : values[0]?.id,
        edge: edges[start] ?? null,
        groupStart: Boolean(edges[start]),
      })
    })
    rows.push(row)
  }
  if (multi) {
    const valueRow = []
    colEntries.forEach((entry, i) =>
      values.forEach((value, v) =>
        valueRow.push(valueCell(`v|${entry.node.key}|${value.id}|${i}`, value, entry.node.key, i * span + v))
      )
    )
    rows.push(valueRow)
  }
  return rows
}

/**
 * The header rows restricted to a band of body columns, for printing a wide
 * table in bands: spans are clipped to the band, and a label spanning into it
 * from outside repeats there (`continued`). `columnIndexes` are body column
 * indexes in order; cells come back with `start` and `colspan` within the band.
 */
export function bandHeader(model, columnIndexes) {
  const band = [...columnIndexes].sort((a, b) => a - b)
  const place = new Map(band.map((column, position) => [column, position]))
  // A member's total in a band holding only part of the member names what it covers: under
  // "2024, continued" over Jul to Dec, "2024 total" is the whole year's, not the six months'.
  const paths = model.columns.map(column => {
    try {
      return JSON.parse(column.colKey || '[]')
    } catch {
      return []
    }
  })
  const within = (c, path) => path.every((part, i) => paths[c][i] === part)
  const partial = path => paths.some((_, c) => !place.has(c) && within(c, path))
  return model.header.map(row => {
    const out = []
    for (const cell of row) {
      const start = cell.start ?? 0
      let run = null
      for (let column = start; column < start + (cell.colspan || 1); column++) {
        const position = place.get(column)
        if (position === undefined) {
          run = null
          continue
        }
        if (run && position === run.start + run.colspan) {
          run.colspan++
          continue
        }
        const edge = position === 0 ? null : (model.columns[column]?.edge ?? null)
        const split = cell.kind === 'subtotal' && cell.node?.path && partial(cell.node.path)
        run = {
          ...cell,
          key: `${cell.key}|${position}`,
          label: split ? `${cell.node.fullLabel ?? cell.node.label} total` : cell.label,
          start: position,
          colspan: 1,
          continued: column > start,
          edge,
          groupStart: Boolean(edge),
        }
        out.push(run)
      }
    }
    return out.sort((a, b) => a.start - b.start)
  })
}
