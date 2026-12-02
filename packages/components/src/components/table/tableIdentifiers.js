/**
 * Which query columns are labels that happen to be numeric: ids, codes and
 * calendar numbers. An app's table keeps them plain and never sums them, and a
 * DataTable the backend sent no number specs for leaves them as written.
 */

import { columnWords } from '@/utils/currencyColumns'
import { toNumber } from './tableFormat.js'

// What a column's name says it holds. An id, a code or a calendar number is a
// label that happens to be numeric: never summed, never grouped as "2,025".
// These words count only as the name's last word (`order_id`, `sku`), so
// `revenue_last_year`, `revenue_per_day` and `sku_count` stay measures.
export const IDENTIFIER_WORDS = new Set([
  'id',
  'ids',
  'key',
  'code',
  'nr',
  'no',
  'number',
  'num',
  'zip',
  'postcode',
  'postal',
  'plz',
  'uuid',
  'guid',
  'ref',
  'sku',
  'ean',
  'gtin',
  'upc',
  'isbn',
  'iban',
  'phone',
  'rank',
  'account',
  'acct',
  'konto',
  'sachkonto',
  'kostenstelle',
  'kst',
  'belegnummer',
  'kundennummer',
  'kundennr',
  'artikelnummer',
  'materialnummer',
  'kunnr',
  'matnr',
  'belnr',
  'bukrs',
  'kostl',
  'prctr',
  'lifnr',
  'werks',
])
export const IDENTIFIER_PAIRS = new Set(['cost center', 'profit center'])
// A calendar word names a label only when the values are that calendar's whole numbers:
// `order_year` holds 2025, while `revenue_last_year` holds money.
const CALENDAR_RANGES = {
  year: [1900, 2100],
  yr: [1900, 2100],
  fy: [1900, 2100],
  jahr: [1900, 2100],
  gjahr: [1900, 2100],
  quarter: [1, 4],
  month: [1, 12],
  monat: [1, 12],
  week: [1, 53],
  day: [1, 31],
  periode: [1, 16],
}
// 202601 in a `calmonth` is January 2026, a period to look up.
const PERIOD_WORDS = new Set(['period', 'periode', 'yearmonth', 'yyyymm', 'month', 'calmonth'])

/** The word a column's name ends in, unless a "per" before it makes the column a rate. */
export function labelWord(words) {
  const last = words[words.length - 1]
  return last && words[words.length - 2] !== 'per' ? last : null
}

/** Whether a column holds ids, codes or calendar numbers, by its name and its rows' values. */
export function isIdentifierLike(name, rows = []) {
  const words = columnWords(name)
  const last = labelWord(words)
  if (!last) return false
  if (IDENTIFIER_WORDS.has(last) || IDENTIFIER_PAIRS.has(words.slice(-2).join(' '))) return true
  return holdsCalendarNumbers(name, last, rows)
}

/** A calendar number by its name and values: an `order_year` of 2025, a `calmonth` of 202601. */
export function holdsCalendarNumbers(name, last, rows) {
  const range = CALENDAR_RANGES[last]
  let calendar = Boolean(range)
  let period = PERIOD_WORDS.has(last)
  if (!calendar && !period) return false
  let seen = 0
  for (const row of rows) {
    const raw = row[name]
    if (raw === null || raw === undefined || raw === '') continue
    const value = toNumber(raw)
    if (value === null || !Number.isInteger(value)) return false
    if (calendar && (value < range[0] || value > range[1])) calendar = false
    if (period && !(value >= 190001 && value <= 210012 && value % 100 >= 1 && value % 100 <= 12)) period = false
    if (!calendar && !period) return false
    if (++seen >= 200) break
  }
  return seen > 0
}
