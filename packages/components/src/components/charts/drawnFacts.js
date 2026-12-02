/**
 * What an exported image prints, read back from its own SVG, for an export
 * request that asks (`drawing: true`): the Jev chart QA judge
 * (app/chart_qa.py) puts these facts beside the picture, because a fact
 * read from the figure can contradict what the kit drew (a figure asking for
 * flat ticks the kit turned, names the kit cut to the same first words, a ".0%"
 * format on values that are already points).
 *
 * The finished composition is laid out once more, out of sight, and each
 * `<text>` is measured where it stands in the image. Nothing here changes the
 * image: the page draws its bytes first and reads the facts after.
 *
 * Every string is text the image prints (or, for a cut name, the full name
 * the kit kept in its `<title>`), every box is in image pixels at scale 1.
 */

const LIMIT = { texts: 4000, pairs: 1500, first: 3, ticks: 12, cut: 6, notes: 8, sample: 6, overlaps: 6, pastEdge: 6 }
// Two boxes collide when they share more than this part of the smaller one,
// and at least OVERLAP_PX in both directions: glyph boxes carry their line's
// ascent and descent, so neighbours stacked a line apart touch without a
// letter of either being covered.
const OVERLAP_SHARE = 0.25
const OVERLAP_PX = 3
const EDGE_PX = 2
const SHED = /^(\d+) labels? had no room on this chart: (.*)\.$/

const squash = value => value.replace(/\s+/g, ' ').trim()

/** The words a `<text>` prints: its own text and its tspans, never its `<title>`. */
function printed(node) {
  let out = ''
  for (const child of node.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) out += child.textContent
    else if (child.nodeType === Node.ELEMENT_NODE && child.localName !== 'title') out += ` ${printed(child)} `
  }
  return squash(out)
}

const fullName = node => {
  const title = [...node.children].find(child => child.localName === 'title')
  return title ? squash(title.textContent) : ''
}

/** The angle a `rotate(...)` on the node turns it by, in degrees (0 when flat). */
function angleOf(node) {
  const match = /rotate\(\s*(-?[\d.]+)(?:[\s,]+(-?[\d.]+)[\s,]+(-?[\d.]+))?\s*\)/.exec(
    node.getAttribute('transform') || ''
  )
  if (!match) return { angle: 0, cx: 0, cy: 0 }
  return { angle: Number(match[1]), cx: Number(match[2] || 0), cy: Number(match[3] || 0) }
}

function shown(node, root) {
  for (let el = node; el && el !== root.parentNode; el = el.parentNode) {
    if (el.nodeType !== Node.ELEMENT_NODE) continue
    const style = getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false
    if (el.getAttribute('visibility') === 'hidden' || el.getAttribute('display') === 'none') return false
  }
  return true
}

const contains = (box, x, y) =>
  box && x >= box.x - 1 && x <= box.x + box.width + 1 && y >= box.y - 1 && y <= box.y + box.height + 1
const round = box => [box.x, box.y, box.width, box.height].map(Math.round)
const median = values => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0
}

/**
 * A text's box in a frame turned by its own rotation, so that two names
 * turned alike compare as they are drawn rather than by the corners their
 * turned boxes stick out (`rotate(a cx cy)` moves a box by R(-a)c - c there).
 */
function turnedBox(item) {
  const { angle, cx, cy } = item.turn
  if (!angle) return item.local
  const r = (-angle * Math.PI) / 180
  const dx = cx * Math.cos(r) - cy * Math.sin(r) - cx
  const dy = cx * Math.sin(r) + cy * Math.cos(r) - cy
  return { x: item.local.x + dx, y: item.local.y + dy, width: item.local.width, height: item.local.height }
}

function collide(a, b) {
  // Turned texts compare in their own frame, which their shared parent keeps
  // alike for both; a turned text never meets a flat one in the kit's layouts.
  if (a.turn.angle !== b.turn.angle || (a.turn.angle && a.node.parentNode !== b.node.parentNode)) return false
  const p = a.turn.angle ? turnedBox(a) : a.box,
    q = b.turn.angle ? turnedBox(b) : b.box
  const w = Math.min(p.x + p.width, q.x + q.width) - Math.max(p.x, q.x)
  const h = Math.min(p.y + p.height, q.y + q.height) - Math.max(p.y, q.y)
  if (w < OVERLAP_PX || h < OVERLAP_PX) return false
  const smaller = Math.min(p.width * p.height, q.width * q.height)
  return smaller > 0 && (w * h) / smaller > OVERLAP_SHARE
}

function roleOf(node, chart) {
  if (!chart) return 'outer'
  if (node.closest('.dot-axis-label')) return 'category'
  if (node.closest('.dot-axis-tick')) return 'tick'
  if (node.closest('.dot-axis-keys, .dot-color-ruler, .dot-heat-legend-label')) return 'legend'
  if (node.closest('.dot-axis-title')) return 'axis-title'
  if (node.closest('.dot-annotations')) return 'note'
  return 'mark'
}

/** Category names per chart, in axis order, with the room the kit gave them. */
function categoryFacts(items) {
  if (!items.length) return null
  const xs = items.map(i => i.box.x + i.box.width / 2),
    ys = items.map(i => i.box.y + i.box.height / 2)
  const spread = values => Math.max(...values) - Math.min(...values)
  const along = items.length < 2 || spread(xs) >= spread(ys) ? 'x' : 'y'
  const ordered = [...items].sort((a, b) =>
    along === 'x' ? a.box.x + a.box.width / 2 - (b.box.x + b.box.width / 2) : a.box.y - b.box.y
  )
  const centres = ordered.map(i => (along === 'x' ? i.box.x + i.box.width / 2 : i.box.y + i.box.height / 2))
  const gaps = centres.slice(1).map((c, i) => c - centres[i])
  const angles = ordered.map(i => i.turn.angle)
  const cut = ordered.filter(i => i.full && i.full !== i.text)
  return {
    axis: along,
    count: ordered.length,
    angle: median(angles),
    wrapped: ordered.filter(i => i.lines > 1).length,
    first: ordered.slice(0, LIMIT.first).map(i => i.text),
    last: ordered.length > 2 * LIMIT.first ? ordered.slice(-LIMIT.first).map(i => i.text) : [],
    cut_count: cut.length,
    cut: cut.slice(0, LIMIT.cut).map(i => ({ printed: i.text, full: i.full })),
    px_per_label: gaps.length ? Math.round(median(gaps)) : null,
    longest_label_px: Math.round(Math.max(...ordered.map(i => i.length))),
  }
}

const meets = (p, q) =>
  Math.min(p.x + p.width, q.x + q.width) - Math.max(p.x, q.x) >= OVERLAP_PX &&
  Math.min(p.y + p.height, q.y + q.height) - Math.max(p.y, q.y) >= OVERLAP_PX

/**
 * Bar value labels printed across bars other than their own. A label past its
 * bar's end crosses no bar of its own; one inside its bar crosses that one. A
 * label wider than its bar, beside a taller neighbour, runs over the
 * neighbour's fill, which the text-on-text overlaps never see.
 */
function acrossBars(chart, labels, origin) {
  const bars = [...chart.querySelectorAll('path.dot-bar')]
    .map(node => node.getBoundingClientRect())
    .filter(r => r.width > 0 && r.height > 0)
    .map(r => ({ x: r.left - origin.left, y: r.top - origin.top, width: r.width, height: r.height }))
  if (!bars.length) return []
  return labels.filter(label => {
    const own = label.node.classList.contains('dot-bar-value--inside') ? 1 : 0
    let hits = 0
    for (const bar of bars) if (meets(label.box, bar) && ++hits > own) return true
    return false
  })
}

function tickFacts(items) {
  // The right axis is its own; the rest is one axis, a column at the left or,
  // on a horizontal chart, a row along the bottom.
  const right = items.filter(item => item.node.closest('.dot-axis--right'))
  const rest = items.filter(item => !item.node.closest('.dot-axis--right'))
  const out = []
  for (const [side, list] of [
    ['left', rest],
    ['right', right],
  ]) {
    if (!list.length) continue
    const xs = list.map(i => i.box.x + i.box.width / 2),
      ys = list.map(i => i.box.y + i.box.height / 2)
    const flat = list.length > 1 && Math.max(...xs) - Math.min(...xs) > Math.max(...ys) - Math.min(...ys)
    const ordered = [...list].sort((a, b) => (flat ? a.box.x - b.box.x : b.box.y - a.box.y))
    out.push({ side: flat ? 'bottom' : side, printed: ordered.slice(0, LIMIT.ticks).map(i => i.text) })
  }
  return out
}

/**
 * The facts an exported image prints. `xml` is the finished composition,
 * `regions` where it placed the title, legend, charts and captions
 * (exportComposition), `empty` the message a chart with nothing to draw shows.
 */
export function drawnFacts(xml, regions, { width, height, empty = '' } = {}) {
  const holder = document.createElement('div')
  holder.style.cssText = 'position:fixed;left:0;top:0;opacity:0;pointer-events:none'
  const svg = document.importNode(new DOMParser().parseFromString(xml, 'image/svg+xml').documentElement, true)
  holder.appendChild(svg)
  document.body.appendChild(holder)
  try {
    return read(svg, regions || {}, width, height, empty)
  } finally {
    holder.remove()
  }
}

function read(root, regions, width, height, empty) {
  const origin = root.getBoundingClientRect()
  const charts = [...root.querySelectorAll('svg[data-chart-svg], svg.dot-kpi-sparksvg')]
  const texts = []
  for (const node of [...root.querySelectorAll('text')].slice(0, LIMIT.texts)) {
    if (!shown(node, root)) continue
    const text = printed(node)
    if (!text) continue
    const rect = node.getBoundingClientRect()
    let local = null
    try {
      const box = node.getBBox()
      const inner = node.ownerSVGElement?.getBoundingClientRect() || origin
      local = {
        x: box.x + inner.left - origin.left,
        y: box.y + inner.top - origin.top,
        width: box.width,
        height: box.height,
      }
    } catch {
      local = null
    }
    let length = rect.width
    try {
      length = node.getComputedTextLength()
    } catch {
      // A text the browser cannot measure keeps its box width.
    }
    const chart = charts.find(svg => svg.contains(node)) || null
    const box = { x: rect.left - origin.left, y: rect.top - origin.top, width: rect.width, height: rect.height }
    texts.push({
      node,
      text,
      full: fullName(node),
      lines: node.querySelectorAll('tspan').length || 1,
      box,
      local: local || box,
      length,
      turn: angleOf(node),
      chart,
      role: roleOf(node, chart),
    })
  }
  const facts = { renderer: 'native', image: [width, height], plot_boxes: [], category_labels: [], value_ticks: [] }
  const across = []
  for (const chart of charts) {
    const own = texts.filter(t => t.chart === chart)
    const rect = chart.getBoundingClientRect()
    const chartBox = { x: rect.left - origin.left, y: rect.top - origin.top, width: rect.width, height: rect.height }
    // The plot is where the grid and the marks are; a chart without them
    // (a pie, a treemap) is its whole box.
    const parts = [...chart.querySelectorAll('.dot-axis-grid, .dot-plot')]
      .map(node => node.getBoundingClientRect())
      .filter(r => r.width > 0 && r.height > 0)
    if (parts.length) {
      const left = Math.min(...parts.map(r => r.left)),
        top = Math.min(...parts.map(r => r.top))
      const right = Math.max(...parts.map(r => r.right)),
        bottom = Math.max(...parts.map(r => r.bottom))
      facts.plot_boxes.push(
        round({ x: left - origin.left, y: top - origin.top, width: right - left, height: bottom - top })
      )
    } else facts.plot_boxes.push(round(chartBox))
    const categories = categoryFacts(own.filter(t => t.role === 'category'))
    if (categories) facts.category_labels.push(categories)
    facts.value_ticks.push(...tickFacts(own.filter(t => t.role === 'tick')))
    const values = own.filter(t => t.node.classList.contains('dot-bar-value'))
    across.push(...acrossBars(chart, values, origin))
  }
  const titles = texts.filter(t => t.role === 'axis-title')
  facts.axis_titles = titles.slice(0, LIMIT.notes).map(t => ({ printed: t.text, full: t.full || t.text }))
  const marks = texts.filter(t => t.role === 'mark')
  facts.value_labels = { count: marks.length, sample: marks.slice(0, LIMIT.sample).map(t => t.text) }
  if (across.length)
    Object.assign(facts.value_labels, {
      across_other_bars: across.length,
      across_examples: across.slice(0, LIMIT.sample).map(t => t.text),
    })
  facts.notes = texts
    .filter(t => t.role === 'note')
    .slice(0, LIMIT.notes)
    .map(t => t.text)
  const outer = texts.filter(t => t.role === 'outer')
  const centre = t => [t.box.x + t.box.width / 2, t.box.y + t.box.height / 2]
  const inside = box => outer.filter(t => contains(box, ...centre(t)))
  if (regions.title) facts.title = inside(regions.title).map(t => t.text)
  if (regions.subtitle) facts.subtitle = inside(regions.subtitle).map(t => t.text)
  const legendTexts = [...(regions.legend ? inside(regions.legend) : []), ...texts.filter(t => t.role === 'legend')]
  if (legendTexts.length)
    facts.legend = {
      box: regions.legend ? round(regions.legend) : null,
      entries: legendTexts.map(t => t.text).slice(0, 24),
    }
  facts.captions = (regions.captions || []).map(c => squash(c.text || '')).filter(Boolean)
  for (const caption of facts.captions) {
    const shed = SHED.exec(caption)
    if (shed) facts.left_out = { count: Number(shed[1]), labels: shed[2].split('; ').slice(0, 12) }
  }
  if (empty) facts.empty_message = squash(empty)
  const visible = texts.filter(t => t.box.width > 0 && t.box.height > 0)
  const overlaps = []
  let overlapCount = 0
  // Pairs are counted up to a few thousand texts; past that a chart is a
  // table of numbers and the count says nothing a reader could act on.
  if (visible.length <= LIMIT.pairs)
    for (let i = 0; i < visible.length; i++)
      for (let j = i + 1; j < visible.length; j++)
        if (collide(visible[i], visible[j])) {
          overlapCount++
          if (overlaps.length < LIMIT.overlaps) overlaps.push({ a: visible[i].text, b: visible[j].text })
        }
  facts.overlaps = overlaps
  facts.overlap_count = overlapCount
  facts.past_edge = visible
    .filter(
      t =>
        t.box.x < -EDGE_PX ||
        t.box.y < -EDGE_PX ||
        t.box.x + t.box.width > width + EDGE_PX ||
        t.box.y + t.box.height > height + EDGE_PX
    )
    .slice(0, LIMIT.pastEdge)
    .map(t => t.text)
  return facts
}
