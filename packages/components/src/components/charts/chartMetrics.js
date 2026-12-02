import { TEXT_LEVELS } from '@/config/themePresets'

/**
 * The layout numbers every chart shell shares. A scatter card beside a bar
 * card lines up only while both shells keep the same margins, so each of these
 * lives here once instead of as a literal per shell that drifts.
 */

/** Air between the plot and the chart's right edge. */
export const RIGHT_PAD = 8

/**
 * The frame's hover tools sit in a gutter on the right, never over a label.
 * A shell keeps it only while the tools are inline: a card that hosts them in
 * its toolbar (chat answers, app cards) and an image export give it to the plot.
 */
export const TOOLS_GUTTER = 28

/**
 * The least a plot takes in full screen, where it otherwise fills what the
 * screen leaves it: still a chart on a phone turned sideways. Rows or a ruler
 * that need more keep their own height, and the overlay scrolls.
 */
export const EXPANDED_MIN_HEIGHT = 240

/** The band a note asks for above the plot (`noteBand`), so it never covers a mark. */
export const NOTE_BAND_MIN = 30

/**
 * The tallest a card may grow to show every row or ruler label in full. Past
 * it, a pathological count keeps the measured fallback rather than asking the
 * viewer or the exporter for an unbounded SVG.
 */
export const MAX_NATURAL_HEIGHT = 1500

/**
 * The same bound in a still image, at type `scale`. Its exporter caps the
 * picture at 2400 px and steps a picture that runs past it down a type level
 * at a time (`chart-export.js`). So the rows are drawn whole for it to measure
 * while they could still fit that cap at the finest type, about 1.5 times the
 * cap at presentation type, and a ranking of ninety names keeps every name in a
 * row of its own. Rows no type could fit are thinned, as a card thins them.
 */
const MAX_STILL_PICTURE = 2400
const FINEST_TEXT_SCALE = Math.min(...Object.values(TEXT_LEVELS).map(level => level.scale))
export const stillNaturalMax = scale => Math.floor((MAX_STILL_PICTURE * scale) / FINEST_TEXT_SCALE)

/**
 * A column of names beside the plot (a horizontal chart's categories, a
 * heatmap's rows, a literal ruler's labels): at least `min`, at most `max`,
 * and never more than `share` of a narrow chart. A label reaching past the
 * chart's edge may widen its margin up to the same share. Names that cutting
 * to that column would leave reading alike widen it up to `apart` of the
 * chart, past `max` too, since a name that no longer tells its row from
 * another has stopped being one.
 */
export const LABEL_COLUMN = Object.freeze({ min: 36, max: 240, share: 0.35, apart: 0.5 })

/** The widest `LABEL_COLUMN` a chart `width` wide gives its names. */
export const labelColumnMax = width => Math.min(LABEL_COLUMN.max, Math.floor(width * LABEL_COLUMN.share))

/**
 * Side margins grown until the labels at the plot's edges fit inside the
 * SVG: a line's first category, a turned name on the left, a calendar tick
 * at the first point, a numeric tick at either end. `place(left, right)`
 * lays the axis out between the margins and reports how far its labels
 * reach past each edge (`overflow: { left, right }`); each margin grows by
 * its side's reach, up to `LABEL_COLUMN.share` of `width`, and the axis is
 * laid out again. A label moves less than its margin grew, since the plot
 * narrows under it, so the growth repeats: each pass leaves only the
 * label's share of the last (a lone band, centred, keeps half), and three
 * passes leave at most about an eighth of the first reach. Returns the axis
 * last placed and the margins it was placed between.
 */
export function fitEdgeMargins(place, left, right, width) {
  const maxEdge = Math.floor(width * LABEL_COLUMN.share)
  let axis = place(left, right)
  for (let pass = 0; pass < 3; pass++) {
    const growL = Math.min(Math.ceil(axis.overflow.left), Math.max(0, maxEdge - left))
    const growR = Math.min(Math.ceil(axis.overflow.right), Math.max(0, maxEdge - right))
    if (growL <= 0 && growR <= 0) break
    left += growL
    right += growR
    axis = place(left, right)
  }
  return { axis, left, right }
}

/** The most a bottom axis takes from the plot for turned category names. */
export const X_AXIS_MAX_H = 120

/**
 * cos 45°, rounded up for the glyphs' own slant: how far a label turned 45°
 * runs along the axis per pixel of its length.
 */
export const TURN = 0.72

/** About how far apart, in pixels, two ticks stand along an axis read left to right. */
export const TICK_SPACING = 90

/** Air two tick labels along a horizontal axis keep between them. */
export const TICK_LABEL_GAP = 16

/** A drag shorter than this is a click, not a zoom. */
export const BRUSH_MIN_PX = 6

/**
 * A heatmap row: as tall as its cells are wide, so they stay square, between
 * a floor a reading fits in and a cap that keeps a short grid a table. Rows
 * share `plotBudget` before shrinking towards the floor, so forty products
 * are a dense table rather than a 1,600px card. `key` is the colour key under
 * the grid with the gap above it.
 */
export const HEATMAP = Object.freeze({ cellMin: 18, cellMax: 40, plotBudget: 900, key: 34 })

/** How tall a heatmap's rows are when its cells are `cellW` wide. */
export const heatmapRowHeight = (cellW, rows) =>
  Math.min(HEATMAP.cellMax, Math.max(HEATMAP.cellMin, Math.min(cellW, HEATMAP.plotBudget / rows)))
