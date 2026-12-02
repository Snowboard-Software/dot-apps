/**
 * Web addresses in table cells: which values are links, and the short text each one shows.
 * Shared by both tables, the native app table and the chat's DataTable, so they link alike.
 * A module of its own so the chat's table loads only these, not the native table's formats.
 */

const HTTP_START = /^https?:\/\/\S+$/i

/** The address when `value` is an absolute http(s) URL, else null. Never javascript:, data: or mailto:. */
export function httpUrl(value) {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (!HTTP_START.test(text)) return null
  try {
    const url = new URL(text)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null
  } catch {
    return null
  }
}

// Path parts that say what to do with a record, never which one: Salesforce's /view, a sheet's
// /edit, a pull request's /files.
const URL_VERBS = new Set([
  'view',
  'edit',
  'show',
  'open',
  'preview',
  'details',
  'detail',
  'overview',
  'summary',
  'files',
  'commits',
  'checks',
  'changes',
  'activity',
  'history',
  'settings',
  'index.html',
])
// About as long as a link's text gets: past it, the middle goes.
const URL_TEXT_MOST = 30

const decodePart = text => {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

/** Text cut in the middle, so both ends stay: "very-long-sl…purposes-40". */
function middleCut(text, most = URL_TEXT_MOST) {
  if (text.length <= most) return text
  const head = Math.ceil((most - 1) / 2)
  return `${text.slice(0, head)}…${text.slice(text.length - (most - 1 - head))}`
}

const isVerb = part => URL_VERBS.has(part.toLowerCase())
// A slug is words for search engines: "very-long-slug-for-seo-purposes-40".
const isSlug = part => {
  const words = part.split(/[-_+]/)
  return part.length > 40 || (words.length >= 3 && words.filter(w => /^\p{L}{2,}$/u.test(w)).length * 2 >= words.length)
}
// An id names a record: 000041, OPS-1234, 0065g00000AbCdEAAZ, 4961, a UUID.
const isIdLike = part => /\d/.test(part) && !isSlug(part)

function parseUrl(value) {
  let url
  try {
    url = new URL(String(value).trim())
  } catch {
    return null
  }
  return {
    host: url.host.replace(/^www\./i, ''),
    parts: url.pathname.split('/').filter(Boolean).map(decodePart),
    query: [...url.searchParams],
  }
}

/**
 * One address alone: its site, unless the column's rows all share it, and the
 * part of its path that names the record.
 */
function urlAlone(url, withHost = true) {
  const parts = url.parts.filter(part => !isVerb(part))
  const named = parts.filter(isIdLike).at(-1) ?? parts.filter(part => !isSlug(part)).at(-1) ?? parts.at(-1)
  if (!named) return middleCut(url.host)
  let text = withHost ? afterHost(url, named, url.parts.length > 1) : middleCut(named)
  // A short query can be what names the record (record?id=123); a long one is state, not a name.
  const query = url.query.map(([key, value]) => `${key}=${value}`).join('&')
  if (query && !isIdLike(named) && text.length + query.length < URL_TEXT_MOST) text += `?${query}`
  return text
}

/** The site whole, then the part that names the record, cut in its middle when the two run long. */
function afterHost(url, part, skipped) {
  const lead = `${url.host}/${skipped ? '…/' : ''}`
  return lead + middleCut(part, Math.max(12, URL_TEXT_MOST - lead.length))
}

/** The query keys whose values differ between addresses. */
function queryKeysThatVary(urls) {
  const keys = new Set(urls.flatMap(url => url.query.map(([key]) => key)))
  return [...keys].filter(key => new Set(urls.map(url => url.query.find(([k]) => k === key)?.[1])).size > 1)
}

/**
 * The short text of every web address in a column, by what tells its rows
 * apart: a site every row shares goes (the full address stays on hover), the
 * part of the path that varies stays, the id in it first (000041, OPS-1234),
 * never a verb (/view, /edit) and a slug only when nothing else varies, and a
 * text still too long loses its middle. Returns value => text.
 */
export function compactUrls(values) {
  const parsed = new Map()
  for (const value of values) {
    if (typeof value !== 'string' || parsed.has(value)) continue
    const url = parseUrl(value)
    if (url) parsed.set(value, url)
    // A few thousand addresses show the column's shape.
    if (parsed.size >= 5000) break
  }
  const urls = [...parsed.values()]
  const sharedHost = urls.length > 1 && urls.every(url => url.host === urls[0].host)
  // Paths compare part by part in the shape most addresses have; an address of another shape reads alone.
  const lengths = new Map()
  for (const url of urls) lengths.set(url.parts.length, (lengths.get(url.parts.length) || 0) + 1)
  const [length, count] = [...lengths].reduce((most, entry) => (entry[1] > most[1] ? entry : most), [0, 0])
  const shaped = count > 1 && count * 2 > urls.length ? urls.filter(url => url.parts.length === length) : []
  const positions = [...Array(shaped.length ? length : 0).keys()].filter(
    i => new Set(shaped.map(url => url.parts[i])).size > 1
  )
  const mostly = test =>
    new Set(positions.filter(i => shaped.filter(url => test(url.parts[i])).length * 2 > shaped.length))
  const verbs = mostly(isVerb)
  const slugs = mostly(isSlug)
  const ids = mostly(isIdLike)
  const named = positions.filter(i => !verbs.has(i))
  const chosen =
    [named.filter(i => ids.has(i)), named.filter(i => !slugs.has(i)), named].find(list => list.length) ?? []
  const queryKeys = shaped.length && !chosen.length ? queryKeysThatVary(shaped) : []

  const texts = new Map()
  return value => {
    const raw = typeof value === 'string' ? value : String(value ?? '')
    if (texts.has(raw)) return texts.get(raw)
    const url = parsed.get(raw) ?? parseUrl(raw)
    let text = raw
    if (url) {
      const inShape = shaped.length > 0 && url.parts.length === length
      const path = inShape
        ? chosen
            .map(i => url.parts[i])
            .filter(Boolean)
            .join('/')
        : ''
      const query =
        inShape && !path
          ? url.query
              .filter(([key]) => queryKeys.includes(key))
              .map(([key, v]) => `${key}=${v}`)
              .join('&')
          : ''
      if (path) text = sharedHost ? middleCut(path) : afterHost(url, path, chosen.length < length)
      else if (query && sharedHost) text = middleCut(query)
      else text = urlAlone(url, !sharedHost)
    }
    if (texts.size < 50000) texts.set(raw, text)
    return text
  }
}
