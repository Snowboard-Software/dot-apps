/**
 * The names under a banded bottom axis, the bars of a bar chart, the points
 * of a categorical line, the steps of a waterfall, laid out by one rule for
 * every shell that draws them. Pure, so the decision can be checked without
 * a DOM.
 */
import { BREAKABLE_SPACE, measureText, fitLabel, endCut } from './textMeasure'
import { lineBox, turnedStep } from './chartTypography'
import { TURN } from './chartMetrics'

// A straight label leaves this much of its band clear, and never takes a
// slot narrower than MIN_SLOT, so short names do not crowd a dense axis.
const AIR = 6
const MIN_SLOT = 30
// Where a label stands below the axis line: a straight one hangs from DROP,
// a turned one from TURNED_DROP, so its first glyph clears the plot.
const DROP = 7
const TURNED_DROP = 10
// A turned label ends ANCHOR px right of its band's centre and runs down to
// the left, never closer than EDGE to the SVG's left edge.
const ANCHOR = 3
const EDGE = 2
// The axis' height, past the longest turned label's run, for its drop and air.
const TURNED_PAD = 16

/**
 * How far left of its anchor a name of `width` px turned 45° reaches: its
 * run, and the em its glyphs stand above the run, turned with it. The top
 * corner of the first glyph is the name's leftmost ink, not the run's start.
 */
export const turnedReach = (width, size) => (width + size) * TURN

/**
 * The box a name of `width` px, turned 45° about its end at `x`, `y` (its
 * anchor on its baseline), fills: from its leftmost ink (`turnedReach`) to
 * its anchor, and from the em its last glyph stands above the baseline down
 * to its first glyph's descender.
 */
export const turnedBox = (x, y, width, size) => ({
  x: x - turnedReach(width, size),
  y: y - size * TURN,
  w: turnedReach(width, size) + (size / 4) * TURN,
  h: (width + size + size / 4) * TURN,
})

/**
 * Where a straight label `width` px wide, centred on `x`, stands: its `x`,
 * its `anchor` and the span `x0`..`x1` it inks, the `first` label starting on
 * `ends.left` rather than reach left of it, the `last` ending on `ends.right`.
 */
export function straightSpan(x, width, ends = {}, { first = false, last = false } = {}) {
  const half = width / 2
  if (first && ends.left != null && x - half < ends.left)
    return { x: ends.left, anchor: 'start', x0: ends.left, x1: ends.left + width }
  if (last && ends.right != null && x + half > ends.right)
    return { x: ends.right, anchor: 'end', x0: ends.right - width, x1: ends.right }
  return { x, anchor: 'middle', x0: x - half, x1: x + half }
}

/**
 * Where each label of a straight row stands, left to right (`straightSpan`).
 * `ends` are the plot's edges where a value axis prints a tick in its bottom
 * corner: a label centred past one reads as one with that tick ('$0' over
 * 'Jan 2026'), so the first label stands on the left edge and the last on
 * the right, wherever that leaves its neighbour `air`. Where it would not, a
 * name stays centred, since every name must be read, while a `ruler`'s label
 * (a calendar's, a coordinate's) is left out (`null`): its rungs are evenly
 * spaced, so the next one reads for it.
 */
export function rowSpans(centers, widths, ends, air, { ruler = false } = {}) {
  const n = centers.length
  const spans = centers.map((x, i) => straightSpan(x, widths[i], ends, { first: i === 0, last: i === n - 1 }))
  const yields = i => (ruler ? null : straightSpan(centers[i], widths[i]))
  if (n > 1 && spans[0].anchor === 'start' && spans[0].x1 + air > spans[1].x0) spans[0] = yields(0)
  const before = spans[n - 2]
  if (before && spans[n - 1].anchor === 'end' && before.x1 + air > spans[n - 1].x0) spans[n - 1] = yields(n - 1)
  return spans
}

/**
 * The texts `labels` (`{ full, text }`) show for more than one name: where a
 * reader can no longer tell those categories apart.
 */
export function alikeTexts(labels) {
  const seen = new Map()
  const alike = new Set()
  for (const { full, text } of labels) {
    if (!seen.has(text)) seen.set(text, full)
    else if (seen.get(text) !== full) alike.add(text)
  }
  return alike
}

// The words of a name, split where a line may break (`BREAKABLE_SPACE`), so
// a no-break space holds the two either side of it on one line.
const wordsOf = text => String(text).trim().split(BREAKABLE_SPACE).filter(Boolean)

/**
 * The lines `text` takes at `width`, broken only between words: `null` when
 * a single word is wider than the line, which a reader would see split.
 */
export function wordLines(text, width, font, measure = measureText) {
  const lines = []
  for (const word of wordsOf(text)) {
    if (measure(word, font) > width) return null
    const next = lines.length ? `${lines.at(-1)} ${word}` : word
    if (lines.length && measure(next, font) <= width) lines[lines.length - 1] = next
    else lines.push(word)
  }
  return lines
}

/**
 * The lines a name takes in a row with room for `most` of them, broken only
 * between words. Its last line takes the rest of the name, cut to `width`
 * (by `cut`) where it runs on, and so does a line that starts with a word
 * wider than `width`: a name is cut, never split inside a word.
 */
export function rowNameLines(text, width, font, most, cut = fitLabel) {
  const words = wordsOf(text)
  const lines = []
  for (const [i, word] of words.entries()) {
    const next = lines.length ? `${lines.at(-1)} ${word}` : word
    if (lines.length && measureText(next, font) <= width) lines[lines.length - 1] = next
    else if (lines.length < most - 1 && measureText(word, font) <= width) lines.push(word)
    else {
      lines.push(cut(words.slice(i).join(' '), width, font))
      break
    }
  }
  return lines
}

/**
 * Lay out the names along a banded bottom axis, in the order a reader takes
 * them in best:
 *
 * 1. **straight**, when every name fits its band;
 * 2. **wrapped** onto two lines, broken between words, when every word does;
 * 3. **turned** 45°, one name per band while turned names keep a line of air.
 *
 * Straight and wrapped names are kept only while they label as many bands as
 * turned ones would, so a dense axis skips bands only once turned names
 * would touch too. A name is cut, its full text kept for a `<title>`, only
 * where even the axis' full height cannot hold it turned, or where the
 * chart's left edge stops it, keeping its end where cutting the end off
 * would leave two names reading alike. An axis the author kept `straight`
 * (Plotly's `tickangle` 0) never turns: its names wrap where every word
 * fits, and otherwise stand straight, skipping bands at a regular step, cut
 * only where one is wider than the chart.
 *
 * `centers` are the bands' pixels along the axis; `step` their pitch; `font`
 * and `size` the label type; `minHeight` the axis with one straight line,
 * `maxHeight` the most it may take from the plot; `width` the SVG's; `ends`
 * the plot's edges where a value axis prints a corner tick (`rowSpans`).
 *
 * Returns the `labels` (`{ xi, full, text, lines?, lineHeight?, x, y, anchor,
 * baseline, rotate }`, `y` measured down from the axis line), the `height`
 * the axis takes, and the `overflow` past each SVG edge: how far a margin
 * must grow for every label to read in full, a turned one up to the axis'
 * height.
 */
export function planCategoryLabels(
  texts,
  centers,
  { step, font, size, minHeight, maxHeight, width, ends = {}, straight = false }
) {
  const pitch = Math.max(Number.EPSILON, Math.abs(step))
  const widths = texts.map(text => measureText(text, font))
  const widest = Math.max(0, ...widths)
  const thinFor = slot => Math.max(1, Math.ceil(slot / pitch))
  // Turned names lie in strips 45° apart, so the air between two of them is
  // the band's step read through that angle, and what has to fit in it is a
  // line of the label's own type (`turnedStep`).
  const turnedThin = thinFor(turnedStep(size))
  const straightThin = thinFor(Math.max(MIN_SLOT, widest + AIR))
  const lineHeight = lineBox(size)

  let mode = 'turned'
  let thin = turnedThin
  let wrapped = null
  if (straightThin <= turnedThin) {
    mode = 'straight'
    thin = straightThin
  } else if (minHeight + lineHeight <= maxHeight) {
    // On a straight axis a line never takes more than the chart, so the
    // search ends at the first step that offers it all.
    const last = straight ? Math.min(straightThin - 1, thinFor(width - 2 * EDGE + AIR)) : turnedThin
    for (let k = thinFor(MIN_SLOT); k <= last; k++) {
      const lines = texts.map(text => wordLines(text, Math.min(k * pitch - AIR, width - 2 * EDGE), font))
      if (lines.every(l => l && l.length <= 2)) {
        mode = 'wrapped'
        thin = k
        wrapped = lines
        break
      }
    }
  }
  if (straight && mode === 'turned') {
    mode = 'straight'
    thin = straightThin
  }

  const height =
    mode === 'turned'
      ? Math.min(maxHeight, Math.ceil(widest * TURN) + TURNED_PAD)
      : minHeight + (mode === 'wrapped' ? lineHeight : 0)
  const turnedCap = (height - TURNED_DROP) / TURN
  const shown = []
  for (let xi = 0; xi < texts.length; xi += thin) shown.push(xi)
  const labels = []
  let x0 = Infinity
  let x1 = -Infinity
  if (mode === 'turned') {
    for (const xi of shown) {
      // The label's run is measured from the one anchor it is drawn at, for
      // its cap and for how far it reaches: a margin that grows to that reach
      // is then exactly what the label needs to read in full.
      const anchor = centers[xi] + ANCHOR
      x0 = Math.min(x0, anchor - turnedReach(Math.min(widths[xi], turnedCap), size))
      x1 = Math.max(x1, anchor)
      labels.push({
        xi,
        full: texts[xi],
        room: Math.min(turnedCap, (anchor - EDGE) / TURN - size),
        x: anchor,
        y: TURNED_DROP,
        anchor: 'end',
        rotate: true,
      })
    }
    // Names cut short that would read alike keep their ends (`endCut`).
    const cuts = labels.map(label => fitLabel(label.full, label.room, font))
    const alike = alikeTexts(labels.map((label, i) => ({ full: label.full, text: cuts[i] })))
    for (const [i, label] of labels.entries()) {
      label.text = alike.has(cuts[i]) ? endCut(label.full, label.room, font) : cuts[i]
      delete label.room
    }
  } else {
    const linesOf = xi => (wrapped?.[xi]?.length > 1 ? wrapped[xi] : null)
    // A straight name wider than the chart is cut to it, as a turned one is
    // to the axis' height.
    const textOf = xi => fitLabel(texts[xi], width - 2 * EDGE, font)
    const spans = rowSpans(
      shown.map(xi => centers[xi]),
      shown.map(xi =>
        linesOf(xi) ? Math.max(...linesOf(xi).map(line => measureText(line, font))) : measureText(textOf(xi), font)
      ),
      ends,
      AIR
    )
    for (const [i, xi] of shown.entries()) {
      const lines = linesOf(xi)
      x0 = Math.min(x0, spans[i].x0)
      x1 = Math.max(x1, spans[i].x1)
      labels.push({
        xi,
        full: texts[xi],
        text: lines ? texts[xi] : textOf(xi),
        ...(lines ? { lines, lineHeight } : {}),
        x: spans[i].x,
        y: DROP,
        anchor: spans[i].anchor,
        baseline: 'hanging',
        rotate: false,
      })
    }
  }
  return {
    labels,
    height,
    overflow: { left: Math.max(0, EDGE - x0), right: Math.max(0, x1 - (width - EDGE)) },
  }
}
