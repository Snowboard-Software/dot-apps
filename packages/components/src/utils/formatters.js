/**
 * Shared formatting utilities for app views.
 */

import { format, isValid } from 'date-fns'

/** Capitalize the first letter of a string. */
export function capitalize(str) {
  return str.charAt(0).toUpperCase() + str.slice(1)
}

/**
 * Format a value interpolated into dashboard prose (`{{query.column}}`). Numbers,
 * including NUMERIC strings like "423706.00" and raw floats like 55.3583233941046175,
 * get thousands grouping + ≤2 decimals so they match the KPI cards instead of dumping
 * a raw value; dates, text, and anything non-numeric pass through untouched.
 */
export function formatInterpolatedValue(value) {
  const num = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN
  if (Number.isFinite(num)) return num.toLocaleString('en-US', { maximumFractionDigits: 2 })
  return String(value)
}

/** Returns the part of an email before the @ sign. */
export function shortOwner(owner) {
  return owner ? owner.split('@')[0] : ''
}

/** An app viewer as people read it: the email without a workspace suffix (`a@b.com#sales`),
 *  and the bucket of deleted users by name. */
export function viewerLabel(viewer) {
  return viewer === 'deleted' ? 'Deleted users' : String(viewer || '').replace(/#[^@]*$/, '')
}

// Dot's own timestamps are 24-hour ISO in the viewer's time zone: "2026-10-21 18:58",
// a date alone "2026-10-21", a time alone "18:58". Customer content keeps its own format.
function asDate(ts) {
  if (!ts) return null
  const d = ts instanceof Date ? ts : new Date(ts)
  return isValid(d) ? d : null
}

/** The viewer's time zone as a short name ("UTC", "GMT+1", "PST"), or "local" when unknown. */
export function localZoneName(at = new Date()) {
  try {
    const part = new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' })
      .formatToParts(at)
      .find(item => item.type === 'timeZoneName')
    return part?.value || 'local'
  } catch {
    return 'local'
  }
}

/** A time of day, 24-hour (e.g., "14:30"), or '' when invalid. */
export function formatAbsTime(ts) {
  const d = asDate(ts)
  return d ? format(d, 'HH:mm') : ''
}

/**
 * When data was computed, with the day when it is not today, in the viewer's own
 * timezone: "14:02", "yesterday, 17:02", "2026-10-12 17:02".
 */
export function formatDataTime(ts, now = Date.now()) {
  const d = asDate(ts)
  if (!d) return ''
  const time = formatAbsTime(d)
  const day = new Date(now)
  if (d.toDateString() === day.toDateString()) return time
  day.setDate(day.getDate() - 1)
  if (d.toDateString() === day.toDateString()) return `yesterday, ${time}`
  return formatDateTime(d)
}

/** Formats a date (Date or ISO string) as a relative time string (e.g., "2h ago", "3d ago"). */
export function formatRelTime(date) {
  if (!date) return ''
  const d = date instanceof Date ? date : new Date(date)
  const ms = Date.now() - d.getTime()
  const mins = Math.floor(ms / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days}d ago`
  return formatDate(d)
}

/**
 * A moment past or to come, in one short form: "3d ago", "in 6d", "in 2h", and a date once
 * it is 30 days away or more.
 */
export function formatRelWhen(date) {
  if (!date) return ''
  const d = date instanceof Date ? date : new Date(date)
  if (!isValid(d)) return ''
  const ms = d.getTime() - Date.now()
  if (ms <= 0) return formatRelTime(d)
  const mins = Math.floor(ms / 60000)
  if (mins < 1) return 'in a moment'
  if (mins < 60) return `in ${mins}m`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `in ${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 30) return `in ${days}d`
  return formatDate(d)
}

/**
 * Compact age for dense lists: "2h", "3d", "3 months". Long ages spell the unit out
 * so a stale row reads as stale without a badge.
 */
export function formatCompactAge(date) {
  if (!date) return ''
  const d = date instanceof Date ? date : new Date(date)
  const ms = Date.now() - d.getTime()
  if (!Number.isFinite(ms)) return ''
  const mins = Math.floor(ms / 60000)
  if (mins < 1) return 'now'
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days}d`
  const months = Math.floor(days / 30)
  if (months < 12) return months === 1 ? '1 month' : `${months} months`
  const years = Math.floor(days / 365)
  return years === 1 ? '1 year' : `${years} years`
}

/** How long ago, however long: "just now", "2h ago", "3 months ago". */
export function formatAgo(date) {
  const age = formatCompactAge(date)
  if (!age) return ''
  return age === 'now' ? 'just now' : `${age} ago`
}

/** A date (e.g., "2026-03-27"), or '' when invalid. */
export function formatDate(ts) {
  const d = asDate(ts)
  return d ? format(d, 'yyyy-MM-dd') : ''
}

/** A date and time (e.g., "2026-10-05 14:36"), or '' when invalid. */
export function formatDateTime(ts) {
  const d = asDate(ts)
  return d ? format(d, 'yyyy-MM-dd HH:mm') : ''
}

/** Formats a timestamp as a day heading (e.g., "Monday, 5 October"), with the year only outside this year. */
export function formatDayHeading(ts) {
  const d = ts ? new Date(ts) : null
  if (!d || Number.isNaN(d.getTime())) return ''
  const year = d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }
  return d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', ...year })
}
