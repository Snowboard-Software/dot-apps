let context = null

// A character of the kit's sans at 12px, the width the estimate below is
// anchored on. It scales with the size asked for: a headless run at a larger
// chart text scale must measure a larger label, or every layout decision the
// specs make is taken at the wrong size.
const EST_CHAR_W = 6.6
const EST_AT_PX = 12

/** The px size out of a CSS font shorthand (`600 14px 'Inter', sans-serif`). */
function sizeOf(font) {
  const px = /(\d+(?:\.\d+)?)px/.exec(String(font ?? ''))
  return px ? parseFloat(px[1]) : EST_AT_PX
}

/** A character estimate, used where canvas is unavailable (jsdom, happy-dom). */
const estimate = (s, font) => (s.length * EST_CHAR_W * sizeOf(font)) / EST_AT_PX

// Widths already measured, by font and then text. One layout asks for the
// same labels many times (a four-panel facet grid asked 6,270 times), and a
// chart lays out again on every resize. A width read before its face loaded
// is the fallback's, so nothing is kept or served while a face is loading,
// and what was kept is dropped when a face loads or new faces are declared
// (an app theme's stylesheet arrives lazily, and its faces may load before
// the next layout). Each face is watched through its own `loaded` promise,
// since Safari never fires the font set's loadingdone event. Past
// MAX_MEASURED widths it starts over.
const MAX_MEASURED = 10000
const measured = new Map()
let measuredCount = 0
let facesDeclared = -1
const facesWatched = new WeakSet()

function forgetMeasured() {
  measured.clear()
  measuredCount = 0
}

/** Forget the widths kept once faces have been declared since, and watch the new ones load. */
function watchFaces() {
  const fonts = document.fonts
  if (!fonts || fonts.size === facesDeclared) return
  facesDeclared = fonts.size
  forgetMeasured()
  fonts.forEach(face => {
    if (face.status === 'loaded' || facesWatched.has(face)) return
    facesWatched.add(face)
    // A face that fails to load leaves the fallback, which is what was measured.
    face.loaded.then(forgetMeasured, () => {})
  })
}

function remember(font, text, width) {
  if (measuredCount >= MAX_MEASURED) forgetMeasured()
  if (!measured.has(font)) measured.set(font, new Map())
  measured.get(font).set(text, width)
  measuredCount += 1
}

/** The canvas context widths are read from, or false where there is none (jsdom, happy-dom). */
function canvasContext() {
  if (context === null) {
    const canvas = document.createElement('canvas')
    context = canvas.getContext?.('2d') || false
  }
  return context
}

function canvasWidth(text, font) {
  context.font = font
  return context.measureText(text).width
}

/** Pixel width of `text` in `font`; a character estimate where canvas is unavailable (jsdom). */
export function measureText(text, font = "12px Inter, 'Inter Fallback', sans-serif") {
  const s = String(text ?? '')
  if (typeof document === 'undefined' || !canvasContext()) return estimate(s, font)
  watchFaces()
  // Chromium marks a face loaded a task before it settles the face's `loaded`
  // promise, and the font set says loading until after: meanwhile a width
  // kept from before would be the fallback's.
  if (document.fonts?.status === 'loading') return canvasWidth(s, font)
  const known = measured.get(font)?.get(s)
  if (known !== undefined) return known
  const width = canvasWidth(s, font)
  remember(font, s, width)
  return width
}

/** Ink bounds from the same canvas used for widths, with headless-test estimates. */
export function measureTextBounds(text, font = "12px Inter, 'Inter Fallback', sans-serif") {
  const width = measureText(text, font)
  // The width may have come from the cache, which leaves the canvas at another font.
  if (context) context.font = font
  const metrics = context ? context.measureText(String(text ?? '')) : {}
  return {
    width,
    ascent: metrics.actualBoundingBoxAscent ?? sizeOf(font) * 0.8,
    descent: metrics.actualBoundingBoxDescent ?? sizeOf(font) * 0.2,
  }
}

/** Longest prefix of `text` that fits `maxPx`, with an ellipsis when it was cut. */
export function fitLabel(text, maxPx, font) {
  const s = String(text ?? '')
  if (measureText(s, font) <= maxPx) return s
  let lo = 0
  let hi = s.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (measureText(s.slice(0, mid).trimEnd() + '…', font) <= maxPx) lo = mid
    else hi = mid - 1
  }
  return lo === 0 ? '…' : s.slice(0, lo).trimEnd() + '…'
}

/**
 * `text` cut in its middle to fit `maxPx`: its end, in up to half the room,
 * kept after the ellipsis, its start before it. For names that a cut at the
 * end would leave reading alike, since what tells them apart is often their
 * end (Branch office A, Branch office B).
 */
export function endCut(text, maxPx, font) {
  const s = String(text ?? '')
  if (measureText(s, font) <= maxPx) return s
  const chars = Array.from(s)
  const tailOf = n =>
    chars
      .slice(chars.length - n)
      .join('')
      .trimStart()
  let lo = 0
  let hi = chars.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (measureText(tailOf(mid), font) <= maxPx / 2) lo = mid
    else hi = mid - 1
  }
  const tail = tailOf(lo)
  return fitLabel(chars.slice(0, chars.length - lo).join(''), maxPx - measureText(tail, font), font) + tail
}

// How far apart a label's shorter forms are, and how many there are at most:
// about two characters a step, so a cut takes little more than the room it
// had to find, and few enough that a crowded chart's placement stays cheap.
const CUT_STEP_PX = 12
const CUT_MOST = 8

/**
 * A label's forms, widest first, for one that may be shortened to fit where
 * it can stand: the text as `maxPx` holds it (`fitLabel`), then cut a step at
 * a time, each with an ellipsis, down to its first word. `keep` is never cut,
 * a reference's reading, since a number cut short reads as another number:
 * the words after it are cut, or where it ends the label, the words before
 * it, which leave it the separator that joins them ("Monthly av… · $148K").
 */
export function labelCuts(text, maxPx, font, keep = '') {
  const s = String(text ?? '')
  const { head, part, tail } = cutParts(s, keep)
  const fixed = measureText(head + tail, font)
  const form = px => head + fitLabel(part, px - fixed, font) + tail
  const first = form(maxPx)
  const word = /^\s*\S+/.exec(part)?.[0] ?? part
  if (word.length >= part.trimEnd().length) return [first]
  const least = head + word + '…' + tail
  const [from, to] = [measureText(first, font), measureText(least, font)]
  if (to >= from) return [first]
  const out = [first]
  const step = Math.max(CUT_STEP_PX, (from - to) / CUT_MOST)
  for (let px = from - step; px > to; px -= step) out.push(form(px))
  out.push(least)
  return [...new Set(out)]
}

// A reference's capsule: at most 260px wide, its 8px of padding a side
// included, and never wider than the plot it stands in.
const PILL_MAX_W = 260
const PILL_PAD = 16

/**
 * A reference label's forms (`labelCuts`, `keep` never cut), each with the
 * width of the capsule that holds it. `RefLine` and `RefBand` both take their
 * labels from here, so a line and a band never size one label two ways.
 */
export function pillForms(text, plotW, font, keep = '') {
  const room = Math.min(PILL_MAX_W, plotW ?? PILL_MAX_W) - PILL_PAD
  return labelCuts(text, room, font, keep).map(form => ({
    text: form,
    w: Math.min(room, Math.ceil(measureText(form, font))) + PILL_PAD,
  }))
}

function cutParts(s, keep) {
  const at = keep ? s.indexOf(keep) : -1
  if (at < 0) return { head: '', part: s, tail: '' }
  const end = at + keep.length
  if (s.slice(end).trim()) return { head: s.slice(0, end), part: s.slice(end), tail: '' }
  const [, name, joint] = /^([\s\S]*?)([\s·:=-]*)$/.exec(s.slice(0, at))
  return { head: '', part: name, tail: joint + s.slice(at) }
}

/**
 * Where a line may break: `\s` less the no-break spaces (U+00A0, the figure
 * space U+2007, the narrow U+202F and U+FEFF). Text writes `10\u202f%` or
 * `Summer\u202f2023` to hold the two together, as the screen does, so an
 * image neither breaks there nor prints an ordinary space instead.
 */
export const BREAKABLE_SPACE = /[\t\n\v\f\r \u1680\u2000-\u2006\u2008-\u200a\u2028\u2029\u205f\u3000]+/
// Just after a no-break space, where an oversized token breaks first.
const AFTER_NO_BREAK_SPACE = /(?<=[\u00a0\u2007\u202f\ufeff])/

/**
 * Wrap complete text; split oversized tokens without dropping any characters.
 * A token wider than a line breaks at its no-break spaces before it is cut
 * by character, since a cut there still leaves whole words.
 */
export function wrapText(value, width, font) {
  const fits = text => measureText(text, font) <= width
  // Each piece with what joins it to the one before: a space between words,
  // nothing inside a word, whose no-break spaces its pieces keep.
  const pieces = String(value ?? '')
    .split(BREAKABLE_SPACE)
    .filter(Boolean)
    .flatMap(word => {
      if (fits(word)) return [[' ', word]]
      const [first, ...rest] = word.split(AFTER_NO_BREAK_SPACE)
      return [[' ', first], ...rest.map(part => ['', part])]
    })
  const lines = []
  let line = ''
  for (const [space, word] of pieces) {
    const next = line ? `${line}${space}${word}` : word
    if (fits(next)) {
      line = next
      continue
    }
    if (line) {
      lines.push(line)
      line = ''
    }
    const characters = Array.from(word)
    let offset = 0
    while (offset < characters.length) {
      let lo = 1,
        hi = characters.length - offset
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2)
        if (fits(characters.slice(offset, offset + mid).join(''))) lo = mid
        else hi = mid - 1
      }
      const chunk = characters.slice(offset, offset + lo).join('')
      offset += lo
      if (offset < characters.length) lines.push(chunk)
      else line = chunk
    }
  }
  if (line) lines.push(line)
  return lines
}
