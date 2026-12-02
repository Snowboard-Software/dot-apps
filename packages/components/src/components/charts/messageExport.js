import { exportComposition, wrapExportText } from './exportComposition'
import { measureTextBounds } from './textMeasure'

const NS = 'http://www.w3.org/2000/svg'
const node = (tag, attrs) => {
  const result = document.createElementNS(NS, tag)
  for (const [key, value] of Object.entries(attrs)) result.setAttribute(key, value)
  return result
}

// A chat image is laid out on a canvas at most 600 px wide and scaled up to
// the requested width, so its type reads the same in every client.
const CANVAS_WIDTH = 600
const PAD = 24
const GAP = 16
// Of the height a chat image is asked for, its headline and captions take
// about this much; the chart gets the rest.
const TEXT_ROOM = 72
const MIN_BODY_WIDTH = 200
const MIN_BODY_HEIGHT = 160
// The notes under the chart (its scope, assumptions and source) are set
// smaller than anything above it, at 11 px, in the app's muted warm grey
// (gray-500, 4.8:1 on white) that the subtitle shares. Each starts a line of
// its own, and a note that wraps hangs its later lines, so it needs no bullet.
const MUTED = '#78716c'
const NOTE = { size: 11, lineHeight: 15, color: MUTED }
const NOTE_GAP = 3
const NOTE_HANG = 8

const canvasWidthFor = width => Math.min(CANVAS_WIDTH, width)

/**
 * Where the chart sits in a chat image of `width` x `height` at `scale`, in
 * canvas px, and the scale that draws it at the image's own resolution. The
 * native body is laid out in it, and a Plotly-drawn body is rendered at it
 * (app/kaleido_client.py reads it off the export result), so the two fill
 * the same place. Null when the image is too narrow to hold a chart.
 */
export function messageBodySlot(width, height, scale) {
  const canvasWidth = canvasWidthFor(width)
  const slot = {
    width: canvasWidth - 2 * PAD,
    height: Math.max(MIN_BODY_HEIGHT, Math.round((height * canvasWidth) / width) - TEXT_ROOM),
    scale: (scale * width) / canvasWidth,
  }
  return slot.width < MIN_BODY_WIDTH ? null : slot
}

/** Chat images share the chart's SVG text layout, font fallback and safe serialization. */
export function messageSvg(root, body, message, width, minHeight) {
  const canvasWidth = canvasWidthFor(width)
  const contentWidth = canvasWidth - 2 * PAD
  const composition = exportComposition(root, canvasWidth)
  const titles = message.titles || []
  let logo = message._logo
  let logoWidth = logo ? Math.min(92, (30 * logo.width) / logo.height) : 0
  let logoHeight = logo ? (logoWidth * logo.height) / logo.width : 0
  const backingX = logo?.backing ? 6 : 0,
    backingY = logo?.backing ? 4 : 0,
    logoBoxWidth = logoWidth + 2 * backingX
  if (!logo?.data?.startsWith('data:image/png;base64,') || contentWidth - logoBoxWidth - GAP < 280) {
    logo = null
    logoWidth = logoHeight = 0
  }
  const titleWidth = contentWidth - (logo ? logoBoxWidth + GAP : 0)
  const headlineFont = '600 26px Inter,sans-serif'
  const lines = wrapExportText(titles[0] || '', titleWidth, headlineFont)
  const ink = measureTextBounds(lines[0] || '', headlineFont)
  const centerOffset = 26 + (ink.descent - ink.ascent) / 2
  const titleTop = PAD + (logo && lines.length ? Math.max(0, logoHeight / 2 + backingY - centerOffset) : 0)
  const logoY = lines.length ? titleTop + centerOffset - logoHeight / 2 : PAD + backingY
  lines.forEach((line, i) => composition.text(line, PAD, titleTop + 26 + i * 33, 26, 600, '#1c1917'))
  let top = Math.max(titleTop + lines.length * 33, logo ? logoY + logoHeight + backingY : PAD)
  if (titles.length > 1)
    top = composition.caption(titles.slice(1).join(' · '), PAD, top + 21, contentWidth, {
      size: 13,
      lineHeight: 19,
      color: MUTED,
    })
  top += GAP
  // Each condition of the scope (app/chart_message.py footnotes) says what it
  // includes or excludes, so it needs no heading.
  const notes = [].concat(message.filters || []).filter(Boolean)
  for (const [field, label] of [
    ['assumptions', 'Assumptions'],
    ['source', 'Source'],
  ]) {
    const value = message[field]?.trim()
    if (value) notes.push(`${label}: ${value}`)
  }
  const noteFont = composition.font(NOTE.size)
  let bottom = top + body.height + GAP
  notes.forEach((note, index) => {
    let baseline = bottom + (index ? NOTE_GAP : 0) + NOTE.size
    wrapExportText(note, contentWidth - NOTE_HANG, noteFont).forEach((line, i) => {
      composition.text(line, PAD + (i ? NOTE_HANG : 0), baseline, NOTE.size, 400, NOTE.color)
      baseline += NOTE.lineHeight
    })
    // Down to the foot of its last line.
    bottom = baseline - NOTE.size
  })
  const naturalHeight = Math.max(bottom + PAD, (minHeight * canvasWidth) / width)
  const composed = composition.finish(naturalHeight)
  const document = new DOMParser().parseFromString(composed.xml, 'image/svg+xml')
  const outer = document.documentElement
  if (message.image) {
    outer.appendChild(
      node('image', {
        href: message.image,
        x: PAD,
        y: top,
        width: body.width,
        height: body.height,
        preserveAspectRatio: 'xMidYMid meet',
      })
    )
  } else {
    const chart = new DOMParser().parseFromString(body.xml, 'image/svg+xml').documentElement
    chart.setAttribute('x', PAD)
    chart.setAttribute('y', top)
    outer.appendChild(document.importNode(chart, true))
  }
  if (logo) {
    const x = canvasWidth - PAD - logoWidth - backingX
    if (logo.backing)
      outer.appendChild(
        node('rect', {
          x: x - backingX,
          y: logoY - backingY,
          width: logoBoxWidth,
          height: logoHeight + 2 * backingY,
          rx: 5,
          fill: '#57534e',
        })
      )
    outer.appendChild(
      node('image', {
        href: logo.data,
        x,
        y: logoY,
        width: logoWidth,
        height: logoHeight,
        preserveAspectRatio: 'xMidYMid meet',
        opacity: '0.9',
      })
    )
  }
  const height = Math.ceil((composed.height * width) / canvasWidth)
  outer.setAttribute('width', width)
  outer.setAttribute('height', height)
  return { width, height, xml: new XMLSerializer().serializeToString(outer) }
}
