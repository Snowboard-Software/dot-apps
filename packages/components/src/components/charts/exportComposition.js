import { serializeSvg, svgXmlToPngBlob, resolveBackground } from './svgToPng'
import { BREAKABLE_SPACE, measureText, wrapText as wrapExportText } from './textMeasure'
import { chartFileStem, saveFile } from '@/utils/download'
import { markerShapePath, markerBaseSymbol, markerIsOpen } from './savedMarkerShape'

const NS = 'http://www.w3.org/2000/svg'
// Secondary text in the kit's own muted tone, light or dark.
const MUTED = 'hsl(var(--muted-foreground, 24 5% 45%))'

/** Room around a downloaded or fixed-size chart, so a pasted image is not cropped at its text. */
export const EXPORT_PAD = 20

/** Export the explanation, not the interactive actions next to it. */
export function exportCaptionText(source) {
  const clone = source.cloneNode(true)
  clone
    .querySelectorAll('button, input, select, textarea, [role="button"], [aria-hidden="true"]')
    .forEach(node => node.remove())
  return clone.textContent.replace(new RegExp(BREAKABLE_SPACE.source, 'g'), ' ').trim()
}

/**
 * The labels a chart had no room for, in the words its shed count shows on
 * hover. An image cannot hover, so it prints them under the chart instead.
 */
export function shedCaption(svg) {
  return svg?.querySelector('[data-test="chart-shed-count"] title')?.textContent.trim() || ''
}

const element = (tag, attrs = {}) => {
  const node = document.createElementNS(NS, tag)
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value))
  return node
}

export { wrapText as wrapExportText } from './textMeasure'

/** Shared SVG primitives; callers retain their own single-chart or panel geometry. */
export function exportComposition(root, width) {
  const style = getComputedStyle(root)
  const outer = element('svg', { xmlns: NS })
  const font = size => `${size}px ${style.fontFamily}`
  const colors = new Map()
  // How far right the drawing reaches: a fixed box centres a narrow metric by it.
  let inkWidth = 0
  // Where the title, the legend, each chart and each caption were placed, so the export page can say what an
  // image drew (drawnFacts.js). Kept beside the drawing, never in it: the SVG, and so every image, is unchanged.
  const regions = { title: null, subtitle: null, legend: null, charts: [], captions: [] }
  const grow = (key, x, y, w, h) => {
    const box = regions[key]
    if (!box) regions[key] = { x, y, width: w, height: h }
    else {
      const right = Math.max(box.x + box.width, x + w),
        bottom = Math.max(box.y + box.height, y + h)
      box.x = Math.min(box.x, x)
      box.y = Math.min(box.y, y)
      box.width = right - box.x
      box.height = bottom - box.y
    }
  }
  function resolveColor(color) {
    if (!String(color).includes('var(')) return color
    if (colors.has(color)) return colors.get(color)
    // Resolve inherited theme tokens while attached; the exported SVG has no app stylesheet.
    const probe = element('svg', { width: 0, height: 0, 'aria-hidden': 'true' })
    probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none'
    const swatch = element('rect')
    swatch.style.fill = color
    probe.appendChild(swatch)
    root.appendChild(probe)
    try {
      const resolved = getComputedStyle(swatch).fill
      colors.set(color, resolved)
      return resolved
    } finally {
      probe.remove()
    }
  }
  function text(value, x, y, size = 12, weight = 400, color = style.color) {
    inkWidth = Math.max(inkWidth, x + measureText(value, `${weight} ${font(size)}`))
    const node = element('text', {
      x,
      y,
      fill: color,
      'font-family': style.fontFamily,
      'font-size': size,
      'font-weight': weight,
    })
    node.textContent = value
    outer.appendChild(node)
    return node
  }
  /**
   * The title, its subtitle in the muted tone, then the legend, each block a
   * fixed lead below the last line drawn. Returns where the chart starts.
   */
  function header(name, legend, { subtitle = '', gap = 18 } = {}) {
    let baseline = 0
    for (const line of wrapExportText(name, width, `600 ${font(16)}`)) {
      text(line, 0, (baseline += 20), 16, 600)
      grow('title', 0, baseline - 16, measureText(line, `600 ${font(16)}`), 20)
    }
    if (subtitle) {
      const muted = { size: 12, lineHeight: 18, color: resolveColor(MUTED) }
      baseline = caption(subtitle, 0, baseline ? baseline + 19 : 14, width, muted) - muted.lineHeight
      regions.subtitle = regions.captions.pop()
    }
    // Use the same reading size as the live chart, including compact message exports.
    const legendSize = parseFloat(style.getPropertyValue('--dot-chart-legend-size')) || 12
    const legendLine = Math.ceil(legendSize * 1.5)
    const legendRow = legendLine + 4
    let x = 0,
      y = baseline ? baseline + 24 : 14,
      rowHeight = legendRow
    for (const item of legend) {
      const lines = wrapExportText(item.name, Math.max(1, Math.min(320, width - 24)), font(legendSize))
      const entry = Math.max(0, ...lines.map(line => measureText(line, font(legendSize)))) + 32
      if (x && x + entry > width) {
        x = 0
        y += rowHeight
        rowHeight = legendRow
      }
      if (item.marker) {
        if (item.shape === 'line')
          outer.appendChild(
            element('line', {
              x1: x - 3,
              x2: x + 11,
              y1: y - 5,
              y2: y - 5,
              stroke: resolveColor(item.color),
              'stroke-width': 2,
              ...(item.dash ? { 'stroke-dasharray': item.dash } : {}),
            })
          )
        const paint = markerIsOpen(item.marker)
          ? { fill: 'none', stroke: resolveColor(item.markerColor || item.color), 'stroke-width': 1 }
          : { fill: resolveColor(item.markerColor || item.color) }
        outer.appendChild(
          markerBaseSymbol(item.marker) === 'circle'
            ? element('circle', { cx: x + 4, cy: y - 5, r: 3, ...paint })
            : element('path', {
                d: markerShapePath(item.marker, 3),
                transform: `translate(${x + 4} ${y - 5})`,
                ...paint,
              })
        )
      } else
        outer.appendChild(element('rect', { x, y: y - 9, width: 8, height: 8, fill: resolveColor(item.color), rx: 1 }))
      lines.forEach((line, index) => text(line, x + 14, y + index * legendLine, legendSize))
      grow('legend', x, y - legendSize, entry - 18, lines.length * legendLine)
      rowHeight = Math.max(rowHeight, lines.length * legendLine + 4)
      x += entry
    }
    if (legend.length) baseline = y + rowHeight - legendRow
    return baseline ? baseline + gap : 0
  }
  function chart(svg, x, y) {
    const box = svg.getBoundingClientRect()
    inkWidth = Math.max(inkWidth, x + box.width)
    const clone = new DOMParser().parseFromString(
      serializeSvg(svg, { width: box.width, height: box.height }),
      'image/svg+xml'
    ).documentElement
    // The count's words reach the image as a caption (shedCaption); its pill
    // alone would only say that something is missing. Removed from the
    // parsed copy, since serializeSvg pairs the live nodes with their copies
    // by position to inline their styles. The axis' words it stood on show.
    for (const node of clone.querySelectorAll('[data-test="chart-shed-count"]')) node.remove()
    for (const node of clone.querySelectorAll('[data-under-count]')) {
      node.setAttribute('visibility', 'visible')
      node.style.setProperty('visibility', 'visible')
    }
    clone.setAttribute('x', String(x))
    clone.setAttribute('y', String(y))
    outer.appendChild(document.importNode(clone, true))
    regions.charts.push({ x, y, width: box.width, height: box.height })
  }
  function card(node, x, y) {
    const bounds = node.getBoundingClientRect(),
      css = getComputedStyle(node)
    inkWidth = Math.max(inkWidth, x + bounds.width)
    outer.appendChild(
      element('rect', {
        x,
        y,
        width: bounds.width,
        height: bounds.height,
        rx: parseFloat(css.borderTopLeftRadius) || 0,
        fill: css.backgroundColor || 'none',
        stroke: css.borderTopColor || 'none',
        'stroke-width': parseFloat(css.borderTopWidth) || 0,
      })
    )
  }
  /** Serialize laid-out HTML text, including wrapped lines and the live numeric font. */
  function htmlText(node, x, y) {
    const box = node.getBoundingClientRect(),
      css = getComputedStyle(node)
    const size = parseFloat(css.fontSize) || 13
    const lineHeight = parseFloat(css.lineHeight) || size * 1.2
    const transform = value =>
      css.textTransform === 'uppercase'
        ? value.toUpperCase()
        : css.textTransform === 'lowercase'
          ? value.toLowerCase()
          : value
    const options = {
      size,
      lineHeight,
      color: css.color,
      weight: css.fontWeight || 400,
      family: css.fontFamily,
      spacing: css.letterSpacing,
      numeric: css.fontVariantNumeric,
      opacity: css.opacity,
    }
    const lines = []
    // These shared labels contain plain text. Range keeps the browser's wrapping,
    // so the export does not have to approximate it with a second layout engine.
    if (node.childNodes.length === 1 && node.firstChild.nodeType === Node.TEXT_NODE) {
      const range = document.createRange()
      let offset = 0
      for (const char of node.textContent) {
        range.setStart(node.firstChild, offset)
        range.setEnd(node.firstChild, (offset += char.length))
        const rect = range.getBoundingClientRect()
        if (!rect.height) continue
        let line = lines.at(-1)
        if (!line || Math.abs(line.top - rect.top) > 1) {
          line = { text: '', left: rect.left, top: rect.top, bottom: rect.bottom }
          lines.push(line)
        }
        line.text += char
        line.left = Math.min(line.left, rect.left)
      }
    }
    if (!lines.length)
      return caption(transform(node.textContent), x, y + size, box.width, options) - lineHeight + size * 0.2
    for (const line of lines) {
      const item = text(
        transform(line.text.trimEnd()),
        x + line.left - box.left,
        y + line.top - box.top,
        size,
        options.weight,
        options.color
      )
      item.setAttribute('dominant-baseline', 'text-before-edge')
      if (options.family) item.setAttribute('font-family', options.family)
      if (options.spacing) item.setAttribute('letter-spacing', options.spacing)
      if (options.numeric) item.setAttribute('font-variant-numeric', options.numeric)
      if (options.opacity) item.setAttribute('opacity', options.opacity)
    }
    return y + lines.at(-1).bottom - box.top
  }
  // Metrics use the same HTML presentation in apps and saved figures.
  function metric(reading, x, y) {
    const origin = reading.getBoundingClientRect()
    for (const node of reading.querySelectorAll('.dot-kpi-value, .dot-kpi-delta-change, .dot-kpi-delta-label')) {
      const box = node.getBoundingClientRect()
      htmlText(node, x + box.left - origin.left, y + box.top - origin.top)
    }
    const metricRoot = reading.closest('.dot-kpi-native')
    const trend = metricRoot?.querySelector('.dot-kpi-sparksvg')
    if (trend) {
      const box = trend.getBoundingClientRect()
      chart(trend, x + box.left - origin.left, y + box.top - origin.top)
      for (const node of metricRoot.querySelectorAll(
        '.dot-spark-bound, .dot-spark-tick, .dot-spark-target-label, .dot-kpi-target-text'
      )) {
        const bounds = node.getBoundingClientRect()
        htmlText(node, x + bounds.left - origin.left, y + bounds.top - origin.top)
      }
    }
  }
  function caption(
    value,
    x,
    y,
    maxWidth = width,
    {
      size = 12,
      lineHeight = 18,
      color = style.color,
      weight = 400,
      family = style.fontFamily,
      spacing,
      numeric,
      opacity,
    } = {}
  ) {
    const available = Math.max(1, maxWidth)
    const top = y - size
    for (const line of wrapExportText(value, available, `${weight} ${size}px ${family}`)) {
      const node = text(line, x, y, size, weight, color)
      if (family) node.setAttribute('font-family', family)
      if (spacing) node.setAttribute('letter-spacing', spacing)
      if (numeric) node.setAttribute('font-variant-numeric', numeric)
      if (opacity) node.setAttribute('opacity', opacity)
      // Even one glyph may exceed a very narrow panel; keep it legible and inside the image.
      if (measureText(line, `${weight} ${size}px ${family}`) > available) {
        node.setAttribute('textLength', String(available))
        node.setAttribute('lengthAdjust', 'spacingAndGlyphs')
      }
      y += lineHeight
    }
    regions.captions.push({ x, y: top, width: available, height: y - lineHeight + size * 0.3 - top, text: value })
    return y
  }
  function finish(height) {
    height = Math.max(1, Math.ceil(height))
    const background = resolveBackground(root)
    outer.insertBefore(
      element('rect', { x: 0, y: 0, width: '100%', height: '100%', fill: background }),
      outer.firstChild
    )
    for (const [key, value] of Object.entries({ width, height, viewBox: `0 0 ${width} ${height}` }))
      outer.setAttribute(key, String(value))
    return {
      xml: new XMLSerializer().serializeToString(outer),
      width,
      height,
      background,
      inkWidth: Math.min(width, Math.ceil(inkWidth)),
      regions,
    }
  }
  return { text, header, chart, card, metric, htmlText, caption, finish, font }
}

/**
 * A composition on a ground of its own colour, `width` x `height`: at
 * EXPORT_PAD from the top left by default, or centred both ways by its ink.
 */
export function framed(
  composition,
  { width = composition.width + 2 * EXPORT_PAD, height = composition.height + 2 * EXPORT_PAD, center = false } = {}
) {
  const ink = composition.inkWidth || composition.width
  const x = center ? Math.max(EXPORT_PAD, (width - ink) / 2) : EXPORT_PAD
  const y = center ? Math.max(EXPORT_PAD, (height - composition.height) / 2) : EXPORT_PAD
  const body = composition.xml.replace(/^<svg\b/, `<svg x="${x}" y="${y}"`)
  return {
    width,
    height,
    background: composition.background,
    xml: `<svg xmlns="${NS}" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="${composition.background}"/>${body}</svg>`,
    regions: composition.regions && shiftRegions(composition.regions, x, y),
  }
}

/** `regions` moved by `dx`, `dy`, as a composition is placed inside another. */
export function shiftRegions(regions, dx, dy) {
  const move = box => box && { ...box, x: box.x + dx, y: box.y + dy }
  return {
    title: move(regions.title),
    subtitle: move(regions.subtitle),
    legend: move(regions.legend),
    charts: regions.charts.map(move),
    captions: regions.captions.map(move),
  }
}

// How long a reader's download waits for the faces its image draws in. A
// framed app's host saves only within the click's activation (about five
// seconds), so the wait ends well inside it.
const FONT_WAIT_MS = 3000

/**
 * Resolves whether the PNG was saved (saveFile). Its faces are the image's
 * finish, not its content: when they fail or have not arrived in
 * FONT_WAIT_MS, the PNG is saved without them, in the browser's own sans,
 * rather than not at all.
 */
export async function downloadComposition(composition, name) {
  const plain = framed(composition)
  let timer
  composition = await Promise.race([
    withEmbeddedFonts(plain).catch(() => plain),
    new Promise(resolve => (timer = setTimeout(resolve, FONT_WAIT_MS, plain))),
  ]).finally(() => clearTimeout(timer))
  const blob = await svgXmlToPngBlob(composition.xml, composition)
  return saveFile(blob, `${chartFileStem(name)}.png`)
}

/** A detached SVG carries the faces it draws in (exportFonts.js). */
export async function withEmbeddedFonts(composition) {
  const { embeddedFontCss } = await import('./exportFonts')
  const css = await embeddedFontCss(composition.xml)
  return css
    ? { ...composition, xml: composition.xml.replace(/(<svg\b[^>]*>)/, `$1<style>${css}</style>`) }
    : composition
}

/**
 * Load the export fonts of the family `root` draws in before the click that
 * needs them. A framed app's host saves only within the click's transient
 * activation (about five seconds), and a frame's opaque origin shares no HTTP
 * cache, so a cold load of every face can outlast it on a slow network. A
 * face that fails here is retried by the click, which saves without it if
 * it fails again (downloadComposition).
 */
export function warmExportFonts(root) {
  if (!root) return
  const stack = getComputedStyle(root).fontFamily
  import('./exportFonts').then(({ prefetchFonts }) => prefetchFonts(stack)).catch(() => {})
}
