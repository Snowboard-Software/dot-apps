/**
 * Date grains for table levels: `ORDER_DATE:year, ORDER_DATE:month` turns one
 * date column into a Year → Month hierarchy that sorts chronologically and
 * reads "May" under "2026", or "May 2026" when the year is not shown above it.
 *
 * A grain buckets by the calendar (weeks are ISO weeks), so a week that spans
 * two months sits under both, holding only each month's days. Numbers are
 * never dates: only strings shaped like ISO dates (and Date objects) parse.
 */

export const GRAINS = ['year', 'quarter', 'month', 'week', 'day']

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/
const ISO_MONTH_RE = /^(\d{4})-(\d{2})$/

/** {y, m (1-12), d} in UTC, or null when the value is not a date. */
function parseDateParts(value) {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null
    return { y: value.getUTCFullYear(), m: value.getUTCMonth() + 1, d: value.getUTCDate() }
  }
  if (typeof value !== 'string') return null
  const text = value.trim()
  // "2025-01", as a month column is often written, is that month's first day.
  const match = text.match(ISO_DATE_RE) || text.match(ISO_MONTH_RE)
  if (!match) return null
  const y = Number(match[1])
  const m = Number(match[2])
  const d = match[3] === undefined ? 1 : Number(match[3])
  if (m < 1 || m > 12 || d < 1 || d > 31) return null
  return { y, m, d }
}

const pad = (n, width = 2) => String(n).padStart(width, '0')

/** ISO 8601 week-year and week number of a calendar day. */
function isoWeek({ y, m, d }) {
  const date = new Date(Date.UTC(y, m - 1, d))
  const weekday = date.getUTCDay() || 7
  date.setUTCDate(date.getUTCDate() + 4 - weekday)
  const weekYear = date.getUTCFullYear()
  const yearStart = new Date(Date.UTC(weekYear, 0, 1))
  const week = Math.ceil(((date - yearStart) / 86400000 + 1) / 7)
  return { weekYear, week }
}

/**
 * The bucket a value falls in at a grain:
 *   key    sortable id ('2026-05', '2026-Q2', '2026-W21', ...)
 *   short  label under a coarser level of the same column ('May', 'Q2', 'W21', '2 May')
 *   full   label standing alone ('May 2026', 'Q2 2026', '2026-W21', '2 May 2026')
 *   year   the calendar year, so a week label can tell when its ISO year differs
 * Null when the value is not a date. Days read as the table's date cells do.
 */
export function dateBucket(value, grain) {
  const parts = parseDateParts(value)
  if (!parts) return null
  const { y, m, d } = parts
  switch (grain) {
    case 'year':
      return { key: String(y), short: String(y), full: String(y), year: y }
    case 'quarter': {
      const q = Math.ceil(m / 3)
      return { key: `${y}-Q${q}`, short: `Q${q}`, full: `Q${q} ${y}`, year: y }
    }
    case 'month':
      return { key: `${y}-${pad(m)}`, short: MONTHS[m - 1], full: `${MONTHS[m - 1]} ${y}`, year: y }
    case 'week': {
      const { weekYear, week } = isoWeek(parts)
      const full = `${weekYear}-W${pad(week)}`
      // Under a year it reads W01, unless the ISO year is the next one (29 Dec).
      return { key: full, short: weekYear === y ? `W${pad(week)}` : full, full, year: y }
    }
    case 'day': {
      const iso = `${y}-${pad(m)}-${pad(d)}`
      return { key: iso, short: `${d} ${MONTHS[m - 1]}`, full: `${d} ${MONTHS[m - 1]} ${y}`, year: y }
    }
    default:
      return null
  }
}

/** True when `outer` is a coarser grain than `inner` (year over month, ...). */
export function isCoarser(outer, inner) {
  return GRAINS.indexOf(outer) > -1 && GRAINS.indexOf(outer) < GRAINS.indexOf(inner)
}
