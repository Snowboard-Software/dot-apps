// Legibility fixes every Plotly figure gets before and after it is drawn, in an
// answer and on an app card alike (PlotlyChart applies them). Figures are written
// by a model for one width; these keep their text readable at the width the
// reader actually has.

import { color as parseColor, rgb } from 'd3-color'
import { decodeY } from '@/utils/viewTransforms'
import { restatedBars } from '@/utils/restatedBarValues'
import { contrastRatio } from '@/components/charts/seriesColors'

const AXIS_KEY = /^[xy]axis\d*$/
// Room past the end of a horizontal bar for its value label ("$171,628").
const LABEL_ROOM_RIGHT = 72
// Room above a vertical bar for its value label.
const LABEL_ROOM_TOP = 20
// A bar this small next to the tallest one is a sliver: its label would float on
// the baseline, attached to nothing the reader can see.
const NEAR_ZERO_SHARE = 0.01
// Category labels take at most this share of the chart's width.
const CATEGORY_LABEL_SHARE = 0.3
const CATEGORY_LABEL_MIN_PX = 72
// Two lines of 12px tick text need about this much height per category.
const TWO_LINE_SLOT_PX = 30
// Each labelled category needs this many font-heights of axis, or its label
// runs into the next: a longer axis labels every few categories.
const MIN_SLOT_FONT_HEIGHTS = 1.2
const TICK_GAP_PX = 10

export function axisKey(id) {
  // 'x' -> 'xaxis', 'y2' -> 'yaxis2'
  return `${id[0]}axis${id.slice(1)}`
}

/** Plotly 2.35 leaks a fixed range between unrelated matched-axis groups.
 * Make the implicit autorange explicit only for a wholly automatic group.
 * The patch belongs to the rendered copy, never the saved figure or zoom state. */
export function matchedAxisAutorangePatch(layout = {}) {
  const defaults = layout.template?.layout || {}
  const setting = (key, field) => layout[key]?.[field] ?? (defaults[key] || defaults[`${key[0]}axis`])?.[field]
  const groups = new Map()
  for (const key of Object.keys(layout).filter(key => AXIS_KEY.test(key))) {
    const match = setting(key, 'matches')
    if (typeof match !== 'string' || !/^[xy](?:[2-9]|[1-9]\d+)?$/.test(match) || match[0] !== key[0]) continue
    const other = axisKey(match)
    const left = groups.get(key) || new Set([key])
    const right = groups.get(other) || new Set([other])
    const group = new Set([...left, ...right])
    for (const member of group) groups.set(member, group)
  }
  const patch = {}
  for (const group of new Set(groups.values())) {
    if (group.size < 2 || [...group].some(key => setting(key, 'range') != null || setting(key, 'autorange') != null))
      continue
    for (const key of group) patch[`${key}.autorange`] = true
  }
  return patch
}

function axisIdOf(trace, letter) {
  return trace[`${letter}axis`] || letter
}

// What Plotly reads as a date: 2024-03, 2024-03-15, 2024-03-15 09:30, ... `Date.parse`
// is no test: V8 reads "Store 12", "Week 5" and "1-2" as dates too.
const ISO_DATE = /^\d{4}-\d{1,2}(-\d{1,2}([ T]\d{1,2}:\d{2}(:\d{2}(\.\d+)?)?)?)?(Z|[+-]\d{2}:?\d{2})?$/

/** Values meant as categories: strings, no dates, and not all of them numbers
 *  (bucket names like '0', '1-2', '3-5' mix a number in with the words). */
export function looksCategorical(values) {
  if (!Array.isArray(values) || !values.length) return false
  if (!values.every(v => typeof v === 'string' && !ISO_DATE.test(v.trim()))) return false
  return values.some(v => Number.isNaN(Number(v)))
}

function hasValueLabels(trace) {
  return (trace.text != null || trace.texttemplate != null) && !['inside', 'none'].includes(trace.textposition)
}

/** An ordered category list is a category axis, whatever its values look like:
 *  `['0', '1-2', '3-5']` would otherwise be typed linear and lose two bars.
 *  A list of dates stays a date axis, or its date tickformat stops applying. */
function typeOrderedCategoryAxes(layout) {
  for (const [key, axis] of Object.entries(layout)) {
    if (!AXIS_KEY.test(key) || !axis || axis.type) continue
    const order = axis.categoryarray
    if (axis.categoryorder !== 'array' || !Array.isArray(order) || !order.length) continue
    if (order.every(v => typeof v === 'string' && ISO_DATE.test(v.trim()))) continue
    axis.type = 'category'
  }
}

/** Value labels drawn past the bar are kept whole, upright and off slivers. */
function fitBarValueLabels(figure) {
  const layout = figure.layout
  let roomRight = false
  let roomTop = false
  for (const trace of figure.data) {
    const horizontal = trace?.orientation === 'h'
    // Plotly clips the label of a horizontal waterfall's step at the plot edge too.
    if (trace?.type === 'waterfall' && horizontal && hasValueLabels(trace)) {
      trace.cliponaxis = false
      roomRight = true
      continue
    }
    if (trace?.type !== 'bar' || !hasValueLabels(trace)) continue
    trace.cliponaxis = false
    if (horizontal) {
      roomRight = true
    } else {
      // 'auto' turns a label that is wider than its bar sideways inside it.
      if (trace.textposition == null || trace.textposition === 'auto') trace.textposition = 'outside'
      if (trace.textangle == null || trace.textangle === 'auto') trace.textangle = 0
      roomTop = true
    }
    blankNearZeroLabels(trace, decodeY(horizontal ? trace.x : trace.y))
  }
  if (roomRight || roomTop) layout.margin = layout.margin || {}
  if (roomRight) layout.margin.r = Math.max(layout.margin.r ?? 0, LABEL_ROOM_RIGHT)
  if (roomTop) layout.margin.t = Math.max(layout.margin.t ?? 0, LABEL_ROOM_TOP)
}

/**
 * A bar whose note states its value prints it once, in the note,
 * by the rule the native chart and the Kaleido image use. It holds before the
 * chart is drawn, whether or not the two texts would touch; the drawn check
 * (hideRepeatedBarLabels) still catches a note that is anchored elsewhere.
 * `text` also feeds the tooltip (`%{text}`, and the default hover's text
 * line), so a label drawn from it is blanked through a template of its own
 * and the tooltip keeps the value, as the native chart's does.
 */
function printBarValuesOnce(figure) {
  const restatedPerTrace = restatedBars(figure.layout, figure.data)
  for (const [t, trace] of figure.data.entries()) {
    if (trace?.type !== 'bar' || trace.textposition === 'none') continue
    const { text, texttemplate } = trace
    if (!texttemplate && (text == null || text === '')) continue
    const restated = restatedPerTrace[t]
    if (!restated.some(Boolean)) continue
    const label = i => {
      if (texttemplate) return Array.isArray(texttemplate) ? texttemplate[i] : texttemplate
      // Plotly prints a template's missing value as its own source ('%{text}', 'null').
      const value = Array.isArray(text) ? text[i] : text
      return value === 0 || value ? '%{text}' : ''
    }
    trace.texttemplate = restated.map((isRestated, i) => (isRestated ? '' : label(i)))
  }
}

function blankNearZeroLabels(trace, values) {
  if (!Array.isArray(values) || !values.length || Array.isArray(trace.texttemplate)) return
  // A loop, not Math.max(...values): spreading 100k+ points overflows the stack.
  let max = 0
  for (const v of values) max = Math.max(max, Math.abs(Number(v)) || 0)
  if (!(max > 0)) return
  const small = values.map(v => Math.abs(Number(v)) < max * NEAR_ZERO_SHARE)
  if (!small.some(Boolean)) return
  const template = trace.texttemplate ?? '%{text}'
  trace.texttemplate = small.map(isSmall => (isSmall ? '' : template))
}

// The WCAG AA ratio for text at a heatmap cell's size.
const CELL_TEXT_CONTRAST = 4.5
// Plotly blends a colorscale linearly between its stops, and the blend can be
// darker than both of them: each gap between two stops is read at this many steps.
const SCALE_GAP_STEPS = 8

/** Every colour a colorscale written out as stops can paint a cell. Null for a
 *  named scale, one left to the template, or a translucent stop, whose cells only
 *  Plotly knows the colour of. */
function colorscaleFills(scale) {
  if (!Array.isArray(scale) || scale.length < 2) return null
  const stops = scale.map(stop => (Array.isArray(stop) ? parseColor(stop[1])?.rgb() : null))
  if (stops.some(stop => !stop || stop.opacity < 1)) return null
  return stops.slice(1).flatMap((to, i) => {
    const from = stops[i]
    return Array.from({ length: SCALE_GAP_STEPS + 1 }, (_, step) => {
      const t = step / SCALE_GAP_STEPS
      return rgb(from.r + (to.r - from.r) * t, from.g + (to.g - from.g) * t, from.b + (to.b - from.b) * t)
    })
  })
}

/** Plotly picks dark or light text for each heatmap cell from its colour, unless
 *  the figure pins one colour, which it then draws on every cell. A pin that reads
 *  on every colour the scale paints stays; any other leaves dark text on dark cells
 *  (or light on light), so Plotly picks again. All or nothing: a heatmap's text has
 *  one colour. */
function letHeatmapTextContrast(figure) {
  for (const trace of figure.data) {
    if (trace?.type !== 'heatmap' || (trace.text == null && trace.texttemplate == null)) continue
    const pin = trace.textfont?.color
    if (typeof pin !== 'string') continue
    // A trace on a shared colour axis is painted by the axis's scale, not its own.
    const scale = trace.coloraxis ? figure.layout[trace.coloraxis]?.colorscale : trace.colorscale
    const fills = colorscaleFills(scale)
    // Translucent text takes on each cell's colour: no one ratio holds for it, so
    // its contrast is null and fails the bar.
    if (fills?.every(fill => contrastRatio(pin, fill) >= CELL_TEXT_CONTRAST)) continue
    delete trace.textfont.color
  }
}

const SLICE_TRACES = new Set(['pie', 'funnelarea'])
// `%{customdata[k]` that no further index follows: field k of the point's row.
const ROW_FIELD = /%\{customdata\[(\d+)\](?!\[)/g
const READS_CUSTOMDATA = /%\{customdata\b/
const HOVER_EXTRA = /<extra>[\s\S]*?<\/extra>/i
const LINE_BREAK = /<br\s*\/?>/i

/** Whether Plotly sums two points into one slice: it groups them by label read as
 *  a string, an empty label standing for the point's index. */
function slicesMerge(trace) {
  const labels = decodeY(trace.labels)
  if (!labels) return false
  const keys = labels.map((label, i) => String(label === undefined || label === '' ? i : label))
  return new Set(keys).size < keys.length
}

/** Rows of fields: nested lists, or a typed array whose shape has two dimensions. */
function hasRows(customdata) {
  if (Array.isArray(customdata)) return Array.isArray(customdata[0]) || ArrayBuffer.isView(customdata[0])
  return String(customdata?.shape ?? '').split(',').length > 1
}

/** A hovertemplate without the lines that read customdata, keeping its <extra> box. */
function withoutCustomdataLines(template) {
  const extra = HOVER_EXTRA.exec(template)?.[0] ?? ''
  const main = template.replace(HOVER_EXTRA, '')
  const kept = main.split(LINE_BREAK).filter(line => !READS_CUSTOMDATA.test(line))
  return kept.join('<br>') + (READS_CUSTOMDATA.test(extra) ? '<extra></extra>' : extra)
}

/** A slice's hover gets the customdata of every point it sums, a list of rows,
 *  not the one row: `%{customdata[1]}` reads a second point that is not there and
 *  prints as typed, `%{customdata[0]}` the whole row. Plotly.py writes
 *  its hover_data that way all the same. A slice of one point reads field k at
 *  `%{customdata[0][k]}`; one summing several has no one reading, so the lines that
 *  read one go. Slice text gets the row itself, so its template is left alone. */
function readSliceCustomdata(figure) {
  for (const trace of figure.data) {
    if (!SLICE_TRACES.has(trace?.type) || trace.customdata == null || trace.hovertemplate == null) continue
    const merged = slicesMerge(trace)
    if (!merged && !hasRows(trace.customdata)) continue
    const fix = template => {
      if (typeof template !== 'string') return template
      return merged ? withoutCustomdataLines(template) : template.replace(ROW_FIELD, '%{customdata[0][$1]')
    }
    trace.hovertemplate = Array.isArray(trace.hovertemplate) ? trace.hovertemplate.map(fix) : fix(trace.hovertemplate)
  }
}

/** A subplot that is not at the outer edge has its axis title in the gap between
 *  subplots, drawn over its neighbour. The subplot title already names it. */
function dropInnerAxisTitles(layout) {
  for (const [key, axis] of Object.entries(layout)) {
    if (!AXIS_KEY.test(key) || !axis?.title || axis.overlaying) continue
    const anchor = axis.anchor
    if (!anchor || anchor === 'free') continue
    const neighbour = layout[axisKey(anchor)]
    const start = Array.isArray(neighbour?.domain) ? Number(neighbour.domain[0]) : 0
    const outerSide = key[0] === 'y' ? 'right' : 'top'
    if (start > 0.01 && axis.side !== outerSide) axis.title = ''
  }
}

/** A horizontal colorbar draws its title beside the bar, inside the bar's own
 *  length. Once the bar is shorter than its title (`len: 0.3` on a narrow card),
 *  Plotly throws "Something went wrong with axis scaling" and the chart stays
 *  blank. Above the bar the title costs no length, so it fits at any width. */
function titleColorbarsFromTop(figure) {
  const coloraxes = Object.entries(figure.layout || {}).filter(([key]) => /^coloraxis\d*$/.test(key))
  const colorbars = [
    ...(figure.data || []).flatMap(trace => [trace?.colorbar, trace?.marker?.colorbar]),
    ...coloraxes.map(([, axis]) => axis?.colorbar),
  ]
  for (const colorbar of colorbars) {
    if (colorbar?.orientation !== 'h' || !colorbar.title) continue
    const title = typeof colorbar.title === 'string' ? { text: colorbar.title } : colorbar.title
    const side = title.side ?? colorbar.titleside
    if (side && side !== 'right') continue
    delete colorbar.titleside
    colorbar.title = { ...title, side: 'top' }
  }
}

// A magnitude typed after the tick numbers, and what it claims they were divided by.
const MAGNITUDE_SUFFIX = /^\s*(k|m|mm|b|bn)\s*$/i
// An axis title saying its values are already in a unit ("Revenue ($K)", "TEUR", "k€", "Tsd",
// "revenue_k", "amount_000", "$000s"). Kept identical to _UNIT_IN_TITLE_RE in app/viz.py.
const UNIT_IN_TITLE = new RegExp(
  [
    'thousand|million|billion|tausend|\\b(?:tsd|mio|mrd)\\b',
    '|\\(\\s*\\W?\\s*(?:k|m|mm|b|bn)\\s*\\W?\\s*\\)|\\bin\\s+[€$£]?(?:k|m|mm|b|bn)\\b(?![-&])',
    '|\\b[kmt](?:eur|usd|gbp|chf|sek|nok|dkk)\\b|\\b[kmt][€$£]|[€$£]\\s?(?:k|m|mm|b|bn)\\b',
    "|_(?:k|m|mm|b|bn|000)(?![a-z0-9])|\\b1,?000s\\b|(?<![\\d,.])'?000s?\\b",
  ].join(''),
  'i'
)
const MAGNITUDE_DIVISOR = { k: 1e3, m: 1e6, mm: 1e6, b: 1e9, bn: 1e9 }

function largestMagnitudeOn(key, data) {
  const letter = key[0]
  const id = `${letter}${key.slice(5)}`
  let largest = null
  for (const trace of data) {
    if (!trace || axisIdOf(trace, letter) !== id) continue
    for (const value of decodeY(trace[letter]) || []) {
      if (typeof value === 'number' && Number.isFinite(value)) largest = Math.max(largest ?? 0, Math.abs(value))
    }
  }
  return largest
}

// A normalised stack draws each position's shares: up to 1, or up to 100 as a percent.
const NORMALISED_EXTENT = { fraction: 1, percent: 100 }

/** The largest value an axis draws. A stacked bar or area draws each position's total, which can
 *  reach a thousand when no segment does; a normalised one draws shares whatever its values are. */
export function largestDrawnOn(key, data, layout) {
  const letter = key[0]
  const across = letter === 'x' ? 'y' : 'x'
  const id = `${letter}${key.slice(5)}`
  const stacksBars = ['stack', 'relative'].includes(layout.barmode)
  // Plotly reads a stack group's normalisation from the first trace that sets one.
  const groupnorm = {}
  for (const t of data) {
    if (t?.stackgroup && t.groupnorm && !(t.stackgroup in groupnorm)) groupnorm[t.stackgroup] = t.groupnorm
  }
  let largest = null
  const totals = new Map()
  for (const trace of data) {
    if (!trace || axisIdOf(trace, letter) !== id) continue
    const norm = trace.stackgroup ? groupnorm[trace.stackgroup] : trace.type === 'bar' ? layout.barnorm : null
    // Shares sit on the value axis: x for a horizontal bar or area, y otherwise.
    if (NORMALISED_EXTENT[norm] && (trace.orientation === 'h' ? 'x' : 'y') === letter) {
      largest = Math.max(largest ?? 0, NORMALISED_EXTENT[norm])
      continue
    }
    const stack = trace.stackgroup ? `area ${trace.stackgroup}` : stacksBars && trace.type === 'bar' ? 'bar' : null
    const positions = decodeY(trace[across]) || []
    ;(decodeY(trace[letter]) || []).forEach((value, i) => {
      if (typeof value !== 'number' || !Number.isFinite(value)) return
      largest = Math.max(largest ?? 0, Math.abs(value))
      if (!stack) return
      // Negative segments stack below zero apart from the positive ones (a diverging bar).
      const slot = `${stack}|${axisIdOf(trace, across)}|${positions[i] ?? i}|${value < 0}`
      totals.set(slot, (totals.get(slot) ?? 0) + value)
    })
  }
  for (const total of totals.values()) largest = Math.max(largest, Math.abs(total))
  return largest
}

/** A literal "K" tick suffix is only true when the values were divided by a
 *  thousand. Next to an SI format the unit is doubled ("$70kK"); on undivided
 *  values every tick is a thousandfold wrong ("$150,000K"). Plotly abbreviates
 *  those itself ("$150k"). Mirrors axis_tick_suffix_patches in app/viz.py, for
 *  figures stored before the server applied it. */
function makeMagnitudeSuffixesTrue(figure) {
  for (const [key, axis] of Object.entries(figure.layout)) {
    if (!AXIS_KEY.test(key) || typeof axis?.ticksuffix !== 'string') continue
    const magnitude = MAGNITUDE_SUFFIX.exec(axis.ticksuffix)
    if (!magnitude) continue
    const format = typeof axis.tickformat === 'string' ? axis.tickformat : ''
    if (format.trimEnd().endsWith('s')) {
      delete axis.ticksuffix
      continue
    }
    if (axis.ticktext != null) continue
    const title = typeof axis.title === 'string' ? axis.title : axis.title?.text
    if (typeof title === 'string' && UNIT_IN_TITLE.test(title)) continue // the data is in that unit
    const largest = largestMagnitudeOn(key, figure.data)
    // Ten whole units: "1,500K" can honestly mean $1.5M; past 10,000K the axis would be in M.
    if (largest == null || largest < 10 * MAGNITUDE_DIVISOR[magnitude[1].toLowerCase()]) continue
    delete axis.ticksuffix
    delete axis.tickformat
    axis.exponentformat = 'B'
    if (format.includes('$') && !axis.tickprefix) axis.tickprefix = '$'
  }
}

// Plotly shrinks heatmap cell text until it fits its cell, unless the figure
// pins a size, when it spills into the next cell instead. Pinned text is shrunk
// here the same way, all of a heatmap's text to one size. Below this size it is
// a smudge, not a number: the cell's colour and its hover say it better.
const MIN_HEATMAP_TEXT_PX = 8
const HEATMAP_TEXT_PAD_PX = 8
export function hideUnreadableHeatmapText(root) {
  for (const layer of root?.querySelectorAll('.heatmaplayer g.hm') || []) {
    const labels = [...layer.querySelectorAll('text')]
    if (!labels.length) continue
    for (const label of labels) label.style.display = ''
    // Cell width: the step between neighbouring columns of text.
    const xs = [...new Set(labels.map(label => Number(label.getAttribute('x'))))].sort((a, b) => a - b)
    const cell = xs.length > 1 ? Math.min(...xs.slice(1).map((x, i) => x - xs[i])) : Infinity
    let scale = 1
    let smallest = Infinity
    for (const label of labels) {
      const width = label.getBBox?.().width || 0
      if (width > 0) scale = Math.min(scale, (cell - HEATMAP_TEXT_PAD_PX) / width)
      smallest = Math.min(smallest, parseFloat(label.style.fontSize) || 12)
    }
    const size = smallest * scale
    for (const label of labels) {
      if (size < MIN_HEATMAP_TEXT_PX) label.style.display = 'none'
      else if (scale < 1) label.style.fontSize = `${size}px`
    }
  }
}

/** Width-independent fixes, safe to apply on every render of the same figure. */
export function prepareFigure(figure) {
  if (!figure?.layout || !Array.isArray(figure.data)) return figure
  typeOrderedCategoryAxes(figure.layout)
  fitBarValueLabels(figure)
  printBarValuesOnce(figure)
  letHeatmapTextContrast(figure)
  readSliceCustomdata(figure)
  dropInnerAxisTitles(figure.layout)
  titleColorbarsFromTop(figure)
  makeMagnitudeSuffixesTrue(figure)
  return figure
}

let measureCtx = null
// Every resize of every chart re-measures the same labels: remember them.
const measured = new Map()
const MEASURED_MAX = 5000
/** Rendered width of `text` in px at the given font. */
export function measureText(text, size = 12, family = "Inter, 'Inter Fallback', sans-serif") {
  if (measureCtx === null && typeof document !== 'undefined') {
    measureCtx = document.createElement('canvas').getContext?.('2d') || false
  }
  if (!measureCtx) return String(text).length * size * 0.6
  const key = `${size}|${family}|${text}`
  let width = measured.get(key)
  if (width === undefined) {
    measureCtx.font = `${size}px ${family}`
    width = measureCtx.measureText(String(text)).width
    if (measured.size >= MEASURED_MAX) measured.clear()
    measured.set(key, width)
  }
  return width
}

/** Fit a label into `cap` px: whole, else on two lines, else cut with an ellipsis. */
export function fitLabel(label, cap, measure, allowTwoLines) {
  if (measure(label) <= cap) return label
  if (allowTwoLines) {
    const words = label.split(' ')
    for (let i = words.length - 1; i > 0; i--) {
      const first = words.slice(0, i).join(' ')
      if (measure(first) > cap) continue
      const second = words.slice(i).join(' ')
      return `${first}<br>${measure(second) <= cap ? second : ellipsize(second, cap, measure)}`
    }
  }
  return ellipsize(label, cap, measure)
}

function ellipsize(text, cap, measure) {
  // The longest prefix that fits with its ellipsis, found in log(n) measurements.
  let lo = 1
  let hi = text.length - 1
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (measure(`${text.slice(0, mid)}…`) <= cap) lo = mid
    else hi = mid - 1
  }
  return `${text.slice(0, lo).trimEnd()}…`
}

function valuesOn(key, data) {
  const letter = key[0]
  const id = `${letter}${key.slice(5)}`
  const seen = new Set()
  for (const trace of data) {
    if (axisIdOf(trace, letter) !== id || !Array.isArray(trace[letter])) continue
    for (const value of trace[letter]) seen.add(value)
  }
  return [...seen]
}

/** The y axes the figure draws on: those it lays out and those its traces name. */
function yAxisKeys(figure) {
  const keys = new Set(Object.keys(figure.layout || {}).filter(key => key.startsWith('yaxis') && AXIS_KEY.test(key)))
  for (const trace of figure.data || []) keys.add(axisKey(axisIdOf(trace, 'y')))
  return [...keys]
}

/**
 * A relayout patch capping the category labels beside a horizontal chart, which
 * otherwise squeeze the plot to a sliver of the card. The full label stays in
 * the hover. `figure` is the figure as written (fits never go into it); `fitted`
 * names the axes an earlier patch wrote, so a patch can take its labels back.
 * `height` estimates the plot's height before a draw; once drawn, `drawn` holds
 * each axis's own `{type, length}`. A figure from plotly.py rarely says its
 * string axis is a category axis, so Plotly's verdict wins.
 */
export function categoryLabelPatch(figure, width, height, measure, fitted = new Set(), drawn = {}) {
  const patch = {}
  const layout = figure?.layout || {}
  const data = figure?.data || []
  const cap = Math.max(CATEGORY_LABEL_MIN_PX, Math.round(width * CATEGORY_LABEL_SHARE))
  const unfit = key => {
    if (!fitted.has(key)) return
    patch[`${key}.tickmode`] = null
    patch[`${key}.tickvals`] = null
    patch[`${key}.ticktext`] = null
  }
  for (const key of yAxisKeys(figure)) {
    const axis = layout[key] || {}
    if (axis.ticktext || axis.tickmode === 'array') continue
    const values = valuesOn(key, data)
    const type = drawn[key]?.type || axis.type || (looksCategorical(values) ? 'category' : null)
    if (type !== 'category') continue
    const ordered = axis.categoryorder === 'array' && Array.isArray(axis.categoryarray)
    // Only these orders draw the categories in a sequence known here; a sorted axis
    // ('total ascending', 'category descending') is thinned by Plotly itself.
    const knownOrder = ordered || [undefined, 'trace'].includes(axis.categoryorder)
    const categories = ordered ? axis.categoryarray : values
    const font = axis.tickfont || {}
    const size = typeof font.size === 'number' ? font.size : 12
    if (!categories.length) continue
    // More categories than rows of text: label every `step`-th, as Plotly would,
    // since a label fixed on every one stacks them on top of each other.
    const length = drawn[key]?.length || height
    const step = Math.max(1, Math.ceil((categories.length * size * MIN_SLOT_FONT_HEIGHTS) / length))
    if (step > 1 && !knownOrder) {
      unfit(key)
      continue
    }
    const shown = categories.filter((_, i) => i % step === 0)
    const measureLabel = text => measure(text, size, font.family || layout.font?.family)
    const twoLines = (length / categories.length) * step >= TWO_LINE_SLOT_PX
    const labels = shown.map(c => (typeof c === 'string' ? fitLabel(c, cap, measureLabel, twoLines) : c))
    if (step > 1 || labels.some((label, i) => label !== shown[i])) {
      patch[`${key}.tickmode`] = 'array'
      patch[`${key}.tickvals`] = shown
      patch[`${key}.ticktext`] = labels
    } else {
      unfit(key)
    }
  }
  return patch
}

/** Write a relayout patch ('yaxis.ticktext': [...], null deletes) into a layout. */
export function applyLayoutPatch(layout, patch) {
  for (const [path, value] of Object.entries(patch)) {
    const [key, attr] = path.split('.')
    layout[key] = layout[key] || {}
    if (value === null) delete layout[key][attr]
    else layout[key][attr] = value
  }
  return layout
}

function tickLabelWidth(text, font, measure) {
  const lines = String(text ?? '')
    .split(/<br\s*\/?>/i)
    .map(line => line.replace(/<[^>]*>/g, ''))
  return Math.max(0, ...lines.map(line => measure(line, font?.size || 12, font?.family)))
}

/**
 * A relayout patch thinning the ticks of each horizontal axis so its labels
 * never run into each other ("$0 $50k$100k$150k"), and giving the ticks back
 * when the chart widens. Category names are thinned only on an axis the figure
 * keeps straight (`tickangle` 0): elsewhere Plotly turns names that collide,
 * but straight ones it prints side by side, every one, however narrow the
 * chart. Reads the drawn axes; `original` holds each axis's own `nticks` from
 * the figure (0 or undefined: Plotly's choice).
 */
export function tickDensityPatch(fullLayout, measure, original = {}) {
  const patch = {}
  for (const [key, ax] of Object.entries(fullLayout || {})) {
    if (!key.startsWith('xaxis') || !AXIS_KEY.test(key) || !ax || ax.visible === false) continue
    if (!ax.showticklabels || ax.tickmode === 'array') continue
    const straightNames = ax.type === 'category' && ax.tickangle === 0
    if (!straightNames && !['linear', 'log', 'date'].includes(ax.type)) continue
    const vals = (ax._vals || []).filter(v => v.text)
    const length = ax._length
    if (!length || vals.length < 2 || typeof ax.l2p !== 'function') continue
    const widest = Math.max(...vals.map(v => tickLabelWidth(v.text, ax.tickfont, measure)))
    const need = widest + TICK_GAP_PX
    // Plotly rounds the spacing of `nticks` ticks up to a round step, so at most
    // this many keep every label clear of its neighbour.
    const fits = Math.max(2, Math.floor(length / need))
    const own = original[key] || 0
    const target = own ? Math.min(own, fits) : fits
    const positions = vals.map(v => ax.l2p(v.x)).sort((a, b) => a - b)
    const tightest = Math.min(...positions.slice(1).map((p, i) => p - positions[i]))
    const current = ax._input?.nticks || 0
    if (tightest < need) {
      if (current === 0 || target < current) patch[`${key}.nticks`] = target
    } else if (current && current !== own && target > current) {
      // Wider now: give back ticks, up to the figure's own density.
      patch[`${key}.nticks`] = own && target >= own ? own : target
    }
  }
  return patch
}

/**
 * A relayout patch keeping every few of the ticks a figure lists itself
 * (`tickvals`, with their `ticktext`) on a horizontal axis it keeps straight
 * (`tickangle` 0). Plotly prints each listed tick where it was asked to, so
 * on a narrow chart the names run into each other; a regular step keeps them
 * apart, and the whole list comes back once the chart has room. Reads the
 * drawn axes; `layout` is the figure's own, which fits never go into.
 */
export function tickListPatch(fullLayout, layout, measure) {
  const patch = {}
  for (const [key, ax] of Object.entries(fullLayout || {})) {
    if (!key.startsWith('xaxis') || !AXIS_KEY.test(key) || !ax || ax.visible === false) continue
    const own = layout?.[key]
    if (!ax.showticklabels || ax.tickmode !== 'array' || ax.tickangle !== 0 || !Array.isArray(own?.tickvals)) continue
    if (!ax._length || typeof ax.l2p !== 'function') continue
    // Placed as Plotly places them; a value it cannot place it never draws.
    const toLinear = ax.type === 'category' ? ax.d2l_noadd : ax.d2l
    // Without names of its own, a tick reads as Plotly writes its value.
    const named = Array.isArray(own.ticktext)
    const drawnText = named ? null : new Map((ax._vals || []).map(v => [v.x, v.text]))
    const ticks = own.tickvals
      .map((value, i) => {
        const x = toLinear(value)
        return { i, px: ax.l2p(x), text: named ? own.ticktext[i] : (drawnText.get(x) ?? value) }
      })
      .filter(tick => Number.isFinite(tick.px))
      .sort((a, b) => a.px - b.px)
    const shown = ticks.filter(tick => tick.px >= 0 && tick.px <= ax._length)
    if (shown.length < 2) continue
    const widest = Math.max(...shown.map(tick => tickLabelWidth(tick.text, ax.tickfont, measure)))
    // Two ticks listed at one place print as one label.
    const gaps = shown.slice(1).map((tick, n) => tick.px - shown[n].px)
    const tightest = Math.min(...gaps.filter(gap => gap > 0))
    const step = Number.isFinite(tightest) ? Math.ceil((widest + TICK_GAP_PX) / tightest) : 1
    const kept = step > 1 ? ticks.filter((_, n) => n % step === 0) : null
    // Nothing to give back to an axis drawn with its whole list.
    if (!kept && ax.tickvals?.length === own.tickvals.length) continue
    const pick = list => (kept ? kept.map(tick => list[tick.i]) : list)
    patch[`${key}.tickvals`] = pick(own.tickvals)
    if (named) patch[`${key}.ticktext`] = pick(own.ticktext)
  }
  return patch
}

/** Subplot titles: paper annotations sitting on the top edge of the plots. */
export function hasSubplotTitles(layout) {
  return (layout?.annotations || []).some(a => a.yref === 'paper' && a.y >= 0.98 && a.yanchor === 'bottom')
}

// A legend moved under the title keeps this much air above it and below it;
// subplot titles along the top of the plot need a line of their own below it.
const TITLE_LEGEND_GAP_PX = 6
const LEGEND_PLOT_GAP_PX = 4
const SUBPLOT_TITLE_ROOM_PX = 22

/**
 * A relayout patch keeping a legend drawn above the plot (`y` past 1, anchored
 * at its bottom) off the title. Such a legend grows up from the plot into the
 * band the title sits in: once it wraps to a second row it is drawn over the
 * title and subtitle. Then the plot moves down until the legend clears them, and
 * gets the room back once the legend fits where the figure put it. `figure` is the
 * figure as written (fits never go into it); `drawn` holds the drawn chart's
 * `height`, bottom margin, `legendHeight` and `titleBottom`, in px, none of
 * which move with the top margin, and the `legendAnchor` and `legendY` Plotly
 * gave the legend before any fit, for a figure that leaves them unset; `fitted`
 * says an earlier patch moved the plot.
 */
export function topLegendPatch(figure, drawn, fitted = false) {
  const layout = figure?.layout || {}
  const legend = layout.legend || {}
  const top = layout.margin?.t ?? 0
  const unfit = fitted ? { 'margin.t': top, 'legend.y': legend.y ?? null } : {}
  const { height, bottom, legendHeight, titleBottom } = drawn
  const y = legend.y ?? drawn.legendY
  const anchor = legend.yanchor ?? drawn.legendAnchor
  const above = y >= 1 && anchor === 'bottom' && (legend.yref ?? 'paper') === 'paper'
  // A title in paper coordinates moves with the plot: there is no band to clear.
  if (!above || !legendHeight || layout.title?.yref === 'paper') return unfit
  const subplotTitles = hasSubplotTitles(layout)
  // The figure puts its bottom (y - 1) plot heights above the plot: clear of the
  // title there, and of any subplot titles, it stays.
  const ownBelow = (y - 1) * (height - top - bottom)
  const clear = top - ownBelow - legendHeight >= titleBottom && ownBelow >= (subplotTitles ? SUBPLOT_TITLE_ROOM_PX : 0)
  if (clear) return unfit
  const below = subplotTitles ? SUBPLOT_TITLE_ROOM_PX : LEGEND_PLOT_GAP_PX
  const t = Math.max(top, Math.ceil(titleBottom + TITLE_LEGEND_GAP_PX + legendHeight + below))
  const plotHeight = height - t - bottom
  if (plotHeight <= 0) return unfit
  return { 'margin.t': t, 'legend.y': 1 + below / plotHeight }
}

/**
 * Dot's template hides a bar's value label that cannot fit at a legible size.
 * When that hides some of a series' labels, hide the rest too: a lone label on
 * the one narrow-valued bar reads as a stray, not as data. Runs after each draw.
 */
export function hidePartialBarLabels(root) {
  for (const series of root?.querySelectorAll('g.trace.bars') || []) {
    const labels = [...series.querySelectorAll('text.bartext')]
    for (const label of labels) {
      if (label.dataset.dotHidden) {
        label.style.display = ''
        delete label.dataset.dotHidden
      }
    }
    const hidden = labels.filter(label => /scale\(0\)/.test(label.getAttribute('transform') || ''))
    if (!hidden.length || hidden.length === labels.length) continue
    for (const label of labels) {
      label.style.display = 'none'
      label.dataset.dotHidden = '1'
    }
  }
}

function overlaps(a, b) {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
}

/** Finds `label` as a whole word: "5" is not in "15 deals" or "5.7M". */
function wholeWord(label) {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?<![\\w.,])${escaped}(?!\\w|[.,]\\d)`)
}

/** The text Plotly drew, a line per `<br>`: each line is its own tspan, and
 *  textContent runs them together ("$2.4M<br>18 deals" reads "$2.4M18 deals"). */
function drawnText(el) {
  const lines = [...el.querySelectorAll('tspan.line')].map(line => line.textContent)
  return (lines.length ? lines.join('\n') : el.textContent || '').trim()
}

/**
 * A bar's value label that an annotation drawn over it repeats ("$2.4M" under
 * "$2.4M · 18 deals", or over two lines) prints the value over itself: hide the
 * label, the annotation says it. Visibility, not display, so it never undoes
 * hidePartialBarLabels. Runs after each draw.
 */
export function hideRepeatedBarLabels(root) {
  const notes = [...(root?.querySelectorAll('.infolayer g.annotation') || [])].map(note => ({
    text: drawnText(note),
    box: note.getBoundingClientRect(),
  }))
  const labels = [...(root?.querySelectorAll('g.trace.bars text.bartext') || [])]
  // Every box is read before any label changes, so the chart lays out once.
  const repeated = labels.map(label => {
    const text = drawnText(label)
    if (!text || !notes.length) return false
    const word = wholeWord(text)
    return notes.some(note => word.test(note.text) && overlaps(note.box, label.getBoundingClientRect()))
  })
  labels.forEach((label, i) => (label.style.visibility = repeated[i] ? 'hidden' : ''))
}
