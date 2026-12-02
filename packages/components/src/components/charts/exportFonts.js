import { SELF_HOSTED_FONTS, fontSheets } from '@/utils/fontLoader'

/**
 * The faces an exported SVG draws its text in. The SVG becomes a PNG through
 * an image, which sees none of the page's fonts, so each face travels inside
 * it: only the families its text names, only the weights the browser would
 * pick for it, and only the Unicode subsets its characters fall in.
 */

const families = new Map()
const files = new Map()

/** Memoise a load per key, and forget a failure so the next export retries it. */
function once(cache, key, load) {
  if (!cache.has(key))
    cache.set(
      key,
      load().catch(error => {
        cache.delete(key)
        throw error
      })
    )
  return cache.get(key)
}

const unquote = name => name.trim().replace(/^["']|["']$/g, '')

/** The first family of a CSS stack that is self-hosted, or null. */
function selfHosted(stack) {
  return (
    String(stack || '')
      .split(',')
      .map(unquote)
      .find(name => SELF_HOSTED_FONTS.includes(name)) || null
  )
}

/** Every @font-face of a self-hosted family, as its stylesheets declare it. */
function facesOf(family) {
  return once(families, family, async () =>
    (await fontSheets(family)).flatMap(css =>
      [...css.matchAll(/@font-face\s*\{[^}]+\}/g)].map(([rule]) => ({
        rule,
        style: /font-style:\s*(\w+)/.exec(rule)?.[1] || 'normal',
        weight: Number(/font-weight:\s*(\d+)/.exec(rule)?.[1] || 400),
        ranges: (/unicode-range:\s*([^;]+)/.exec(rule)?.[1] || 'U+0-10FFFF').split(',').map(range => {
          const [low, high = low] = range.trim().slice(2).split('-')
          return [parseInt(low, 16), parseInt(high, 16)]
        }),
        url: /url\(["']?([^"')]+)["']?\)\s*format\(["']woff2["']\)/.exec(rule)?.[1],
      }))
    )
  )
}

/** The weight the browser draws `wanted` in, of those a family has (CSS Fonts 4, 5.2). */
function matchWeight(weights, wanted) {
  const up = weights.filter(weight => weight >= wanted).sort((a, b) => a - b)
  const down = weights.filter(weight => weight < wanted).sort((a, b) => b - a)
  if (up[0] === wanted) return wanted
  if (wanted < 400) return down[0] ?? up[0]
  if (wanted > 500) return up[0] ?? down[0]
  return up.find(weight => weight <= 500) ?? down[0] ?? up[0]
}

const NUMERIC_WEIGHTS = { normal: 400, bold: 700 }
const inherited = (node, name) => {
  for (let element = node; element?.getAttribute; element = element.parentNode) {
    const value = element.getAttribute(name)
    if (value) return value
  }
  return null
}

/** What the SVG's text draws: per family, style and weight, the code points. */
function drawnText(xml) {
  const doc = new DOMParser().parseFromString(xml, 'image/svg+xml')
  const drawn = new Map()
  for (const node of doc.querySelectorAll('text, tspan, textPath')) {
    const content = [...node.childNodes]
      .filter(child => child.nodeType === Node.TEXT_NODE)
      .map(child => child.data)
      .join('')
    const family = selfHosted(inherited(node, 'font-family'))
    if (!family || !content.trim()) continue
    const weight = inherited(node, 'font-weight') || '400'
    const face = {
      family,
      style: inherited(node, 'font-style') === 'italic' ? 'italic' : 'normal',
      weight: NUMERIC_WEIGHTS[weight] ?? (Number(weight) || 400),
    }
    const key = `${face.family}|${face.style}|${face.weight}`
    if (!drawn.has(key)) drawn.set(key, { ...face, points: new Set() })
    for (const char of content) drawn.get(key).points.add(char.codePointAt(0))
  }
  return [...drawn.values()]
}

/** The faces of `family` the browser draws this text with. */
function facesFor(faces, { style, weight, points }) {
  const styled = faces.filter(face => face.style === style)
  // A family without italics is slanted from its upright faces.
  const pool = styled.length ? styled : faces.filter(face => face.style === 'normal')
  const picked = matchWeight([...new Set(pool.map(face => face.weight))], weight)
  return pool.filter(
    face =>
      face.weight === picked &&
      [...points].some(point => face.ranges.some(([low, high]) => low <= point && point <= high))
  )
}

function fontData(url) {
  return once(files, url, async () => {
    if (!url) throw new Error('Chart export font is unavailable.')
    const response = await fetch(url, { credentials: 'omit' })
    if (!response.ok) throw new Error('Chart export font is unavailable.')
    const bytes = new Uint8Array(await response.arrayBuffer())
    return btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''))
  })
}

/** The @font-face rules `xml` needs to draw its text detached from the page. */
export async function embeddedFontCss(xml) {
  const needed = new Set()
  for (const text of drawnText(xml)) for (const face of facesFor(await facesOf(text.family), text)) needed.add(face)
  const rules = await Promise.all(
    [...needed].map(async face =>
      face.rule.replace(/src\s*:[^;]+;/, `src:url(data:font/woff2;base64,${await fontData(face.url)}) format('woff2');`)
    )
  )
  return rules.join('\n')
}

/**
 * Fetch every face of the family a chart draws in (its CSS stack) ahead of
 * the click that exports it, whatever weights and scripts that will need.
 */
export async function prefetchFonts(stack) {
  const family = selfHosted(stack)
  if (family) await Promise.all((await facesOf(family)).map(face => fontData(face.url)))
}
