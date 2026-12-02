/**
 * Compile a saved Plotly figure to the existing native chart vocabulary.
 *
 * The figure remains authoritative: generation, replay, versions and static
 * delivery still use it. Only final trace values are read, never the source
 * dataframe (which may precede an aggregation). Unsupported encodings keep
 * Plotly, and each refusal reports the property that caused it through
 * base.reject. This module deliberately imports no chart components.
 */
import { utcFormat } from 'd3-time-format'
import { color as parseColor } from 'd3-color'
import { decodeY } from './viewTransforms'
import { buildSeries, resolveTop, seriesMagnitude, tooLarge } from '@/components/charts/cartesianLayout'
import { waterfallSteps } from '@/components/charts/waterfallLayout'
import { normSeriesName } from './appSeriesColors'
import { parseTime } from '@/components/charts/scales'
import { formatPeriod, humanizeColumn } from '@/components/charts/format'
import { compileHeatmap, compileTreemap, prepareHeatmapTrace } from './nativeAnswerComplex'
import { figureUnits as units, figureDecimals, savedCartesianUnits } from './nativeAnswerUnits'
import {
  hoverLabelsSupported,
  plainPlotlyText,
  READING_LOCALE,
  savedDateValue,
  withReadingStyle,
} from './nativeAnswerFormatting'
import {
  SAVED_HOVER,
  SAVED_HOVER_FAILURE,
  SAVED_HOVER_SOURCE,
  SAVED_HOVER_DISABLED,
  prepareSavedHoverInfo,
  SAVED_HOVER_ORIGINAL_TEMPLATE,
  SAVED_HOVER_ROLES,
  savedHoverFits,
  SAVED_LABELS,
  SAVED_LABEL_POLICY,
  SAVED_LABEL_FAILURE,
  savedHoverContent,
  savedPlainText,
  savedPointLabels,
  savedDefaultHoverText,
  savedPartFields,
  adaptiveLabelHover,
} from './nativeAnswerHover'
import { compileMetric } from './nativeAnswerMetric'
import { compileMetricPanels } from './nativeAnswerMetricPanels'
import {
  savedAxisDefaults,
  savedAutomaticAxisType,
  savedHorizontalCartesian,
  savedNumericAxis,
  savedLogValueAxis,
  savedLinearCoordinateAxis,
  savedCoordinateNumber,
  savedAxisTicks,
  savedAxisAffixes,
  savedStraightNames,
} from './nativeAnswerAxes'
import {
  savedColorway,
  dealtPalette,
  savedLegendShown,
  savedReferenceShapes,
  savedDash,
  savedLiteralColor,
  savedBarColors,
  savedBarPaint,
  withSavedShapeDefaults,
} from './nativeAnswerShapes'
import { savedAnnotations } from './nativeAnswerAnnotations'
import { restatedBars } from './restatedBarValues'
import { savedCategoryOrder } from './nativeAnswerCategories'
import { prepareMarkerColorScales, savedMarkerColors, savedMarkerColorRuler } from './nativeAnswerColorScale'
import { savedMarkerPointStyles } from './nativeAnswerPointStyles'
import { savedMarkerShape, markerIsOpen } from '@/components/charts/savedMarkerShape'
import { compileSavedPanels } from './nativeAnswerPanels'
import {
  FUNNEL_GAPS,
  SAVED_FUNNEL,
  SAVED_FUNNEL_FAILURE,
  funnelFigure,
  prepareSavedFunnel,
  savedFunnelConnector,
  savedFunnelLayout,
} from './nativeAnswerFunnel'
import {
  NATIVE_ANSWER_CONTRACT_VERSION,
  nativeTraceProblems,
  nativeFigureProblems,
  nativeProblem,
  extraCoordinateSystem,
  unclippedScatter,
  unreadableHoverTemplate,
  SAVED_TRACE_ORIGIN as traceOrigin,
} from './nativeAnswerContract'

const present = value => value != null && value !== false
const hasAuthoredText = value => value != null && value !== '' && (!Array.isArray(value) || value.length > 0)
const finite = value => typeof value === 'number' && Number.isFinite(value)
const numeric = value => value == null || finite(value)
const scalar = value => typeof value === 'string' || finite(value)
const text = value =>
  String(value ?? '')
    .replace(/<br\s*\/?\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .trim()
const titleOf = plainPlotlyText
function seriesName(trace, index, fallback, reject) {
  try {
    return savedPlainText(String(trace.name ?? '')).trim() || fallback
  } catch {
    return reject('text.series_name', `data[${index}].name`, 'This series name needs its original text treatment.')
  }
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const nullTraceDefaults = ['opacity', 'hovertemplate', 'texttemplate', 'text', 'hovertext', 'name']
const nullMarkerDefaults = [
  'color',
  'symbol',
  'size',
  'opacity',
  'sizeref',
  'sizemin',
  'sizemode',
  'angle',
  'standoff',
  'angleref',
]
const vector = value => {
  if (value?.shape && String(value.shape).includes(',')) return null
  return decodeY(value)?.map(v => (typeof v === 'number' && !Number.isFinite(v) ? null : v)) || null
}

// Plotly coerces a stack group's name to a string; scattergl has none.
const stackGroupOf = trace =>
  (trace.type || 'scatter') === 'scatter' &&
  ['string', 'number'].includes(typeof trace.stackgroup) &&
  trace.stackgroup !== ''
    ? String(trace.stackgroup)
    : null

// Plotly treats a literal null error as zero, but a binary NaN as unavailable.
// Asymmetric errors may retain one supplied side; two unavailable sides draw
// no interval. Keep that distinction before the ordinary vector decoder.
function dataErrorBounds(error, values) {
  const read = value => {
    if (!vector(value)) return null
    const decoded = decodeY(value)
    return decoded.every(value => value === null || Number.isNaN(value) || (finite(value) && value >= 0))
      ? decoded.map(value => (value === null ? 0 : value))
      : null
  }
  const plus = read(error.array)
  const minus = (error.symmetric ?? error.arrayminus == null) === false ? read(error.arrayminus) : plus
  if (!plus || !minus || plus.length !== values.length || minus.length !== values.length) return null
  const bounds = values.map((value, i) => {
    if (value == null || (Number.isNaN(plus[i]) && Number.isNaN(minus[i]))) return { Lower: null, Upper: null }
    return { Lower: value - (minus[i] || 0), Upper: value + (plus[i] || 0) }
  })
  return bounds.every(bound => Object.values(bound).every(numeric)) ? bounds : null
}

// Plotly Express often repeats a trace's name in customdata for its heading.
// That is already the native legend/tooltip identity, not an extra measure.
function withoutRedundantHoverData(trace, normalizedCoordinate = null) {
  if (!trace.customdata || trace.type === 'waterfall') return trace
  if (trace.hovertemplate != null && typeof trace.hovertemplate !== 'string') return trace
  if (/%\{customdata(?:[:|}]|\.)/.test(trace.hovertemplate || '')) return trace
  const refs = [...String(trace.hovertemplate || '').matchAll(/%\{customdata\[(\d+)\]([^}]*)\}/g)]
  if (!refs.length) return { ...trace, customdata: undefined }
  // A pie or treemap reads each custom column by its role (savedPartFields).
  if (['pie', 'treemap'].includes(trace.type)) return trace
  const xs = vector(trace.x),
    ys = vector(trace.y)
  const data = trace.customdata
  if (!Array.isArray(data)) return trace
  const replacements = new Map()
  for (const match of refs) {
    const values = data.map(row => (Array.isArray(row) ? row[Number(match[1])] : undefined))
    const token = values.every(v => v === trace.name)
      ? 'fullData.name'
      : xs && same(values, xs)
        ? 'x'
        : ys && same(values, ys)
          ? 'y'
          : null
    if (!token || token === normalizedCoordinate) return trace
    // A formatted numeric-looking name is a reading, not a repeated heading.
    // For example a custom value '1' formatted as .0% means 100%, not name '1'.
    if (token === 'fullData.name' && match[2]) return trace
    // Equal numbers are not necessarily the same reading. An unformatted
    // custom field is raw; a coordinate inherits its axis' units and precision.
    if (['x', 'y'].includes(token) && !match[2]) return trace
    replacements.set(match[0], `%{${token}${match[2]}}`)
  }
  let template = trace.hovertemplate
  for (const [from, to] of replacements) template = template.replaceAll(from, to)
  return {
    ...trace,
    customdata: undefined,
    hovertemplate: template,
    [SAVED_HOVER_ORIGINAL_TEMPLATE]: trace[SAVED_HOVER_ORIGINAL_TEMPLATE] ?? trace.hovertemplate,
  }
}

// The conventional Plotly confidence band is two invisible boundary lines,
// the second filled to the first. Convert only when exactly one plotted line
// is bounded by every supplied interval. Arbitrary polygons remain Plotly.
// The boundaries keep their colorway slots, and a band without a fillcolor
// takes the filled boundary's colour at half alpha, as Plotly does.
function withIntervals(traces, layout) {
  // A stack member fills to the member before it, never to the trace before it.
  const bands = traces.map((t, i) => (t.fill === 'tonexty' && stackGroupOf(t) == null ? i : -1)).filter(i => i >= 0)
  if (!bands.length) return traces
  if (bands.length !== 1 || bands[0] === 0) return null
  const index = bands[0],
    first = traces[index - 1],
    filled = traces[index]
  const axis = (trace, key) => trace[key + 'axis'] || key
  const hiddenHover = trace => trace[SAVED_HOVER_DISABLED] || ['skip', 'none'].includes(trace.hoverinfo)
  const boundarySupported = trace =>
    traceSupported(
      hiddenHover(trace)
        ? { ...trace, hovertemplate: undefined, customdata: undefined, [SAVED_HOVER_FAILURE]: undefined }
        : trace
    )
  if (
    [first, filled].some(
      t =>
        !boundarySupported(t) ||
        (t.hoverinfo != null && !['all', 'skip', 'none'].includes(t.hoverinfo)) ||
        t.visible === false ||
        t.visible === 'legendonly' ||
        t.error_y ||
        (t.connectgaps != null && typeof t.connectgaps !== 'boolean') ||
        (t.line?.shape && t.line.shape !== 'linear') ||
        (t.type && t.type !== 'scatter') ||
        t.line?.width !== 0 ||
        t.mode !== 'lines'
    )
  )
    return null
  if (
    (first.fill != null && first.fill !== 'none') ||
    (first.connectgaps === true) !== (filled.connectgaps === true) ||
    axis(first, 'x') !== axis(filled, 'x') ||
    axis(first, 'y') !== axis(filled, 'y') ||
    (filled.fillcolor != null && !savedLiteralColor(filled.fillcolor))
  )
    return null
  const xs = vector(first.x),
    a = vector(first.y),
    b = vector(filled.y)
  if (
    !xs?.length ||
    xs.length > 10000 ||
    !a ||
    !b ||
    !same(xs, vector(filled.x)) ||
    a.length !== xs.length ||
    b.length !== xs.length ||
    !xs.every(scalar)
  )
    return null
  const key = x => JSON.stringify(x)
  if (new Set(xs.map(key)).size !== xs.length) return null
  let direction = 0
  for (let i = 0; i < xs.length; i++) {
    if (a[i] == null && b[i] == null) continue
    if (!finite(a[i]) || !finite(b[i])) return null
    const sign = Math.sign(b[i] - a[i])
    if (direction && sign && sign !== direction) return null
    if (!direction) direction = sign
  }
  const lows = direction < 0 ? b : a,
    highs = direction < 0 ? a : b
  if (!lows.some(finite)) return null
  const bounds = new Map(xs.map((x, i) => [key(x), { lower: lows[i], upper: highs[i], index: i }]))
  const centers = traces.filter((t, i) => {
    if (
      i === index ||
      i === index - 1 ||
      !['lines', 'lines+markers', 'lines+text', 'lines+markers+text'].includes(t.mode) ||
      t.error_y ||
      axis(t, 'x') !== axis(filled, 'x') ||
      axis(t, 'y') !== axis(filled, 'y')
    )
      return false
    const cx = vector(t.x),
      cy = vector(t.y)
    if (
      !cx ||
      !cy ||
      cx.length !== cy.length ||
      cx.length > 10000 ||
      !cx.every(scalar) ||
      new Set(cx.map(key)).size !== cx.length
    )
      return false
    const values = new Map(cx.map((x, j) => [key(x), cy[j]]))
    return [...bounds].every(
      ([x, bound]) =>
        values.has(x) &&
        (bound.lower == null || (finite(values.get(x)) && bound.lower <= values.get(x) && values.get(x) <= bound.upper))
    )
  })
  if (centers.length !== 1 || traces.some(t => t.error_y)) return null
  const center = centers[0],
    centerX = vector(center.x)
  let names
  try {
    names = [first, filled].map(t => {
      if (t.name == null) return ''
      const name = savedPlainText(t.name).trim()
      if (/%\{|\n/.test(name) || name.length > 90) throw new Error('Unsupported boundary name')
      return name
    })
  } catch {
    return null
  }
  // Boundary readings retain their own named tooltip rows. Join them to the
  // central point by its exact source coordinate, never by array position.
  const content = (trace, fallback) => {
    const parsed = savedHoverContent({ ...trace, hovertemplate: trace.hovertemplate || fallback }, layout)
    if (!parsed) return null
    if (!trace[SAVED_HOVER]) return parsed
    const points = trace[SAVED_HOVER].map(
      (lines, i) =>
        lines && {
          lines,
          roles: trace[SAVED_HOVER_ROLES]?.[i] || lines.map(() => 'reading'),
          coordinateHeadings: lines.map((line, j) =>
            parsed[i]?.lines[j] === line ? parsed[i].coordinateHeadings[j] : null
          ),
        }
    )
    return points.some(point => point && !savedHoverFits(point)) ? null : points
  }
  const extras = [first, filled].map(t => (hiddenHover(t) ? null : content(t, '%{x}<br>%{y}')))
  if ([first, filled].some((t, i) => !hiddenHover(t) && !extras[i])) return null
  let hover = null
  let hoverGroups = null
  if (extras.some(Boolean)) {
    hover = content(center, '%{x}<br>%{y}')
    if (!hover) return null
    hoverGroups = hover.map((point, i) => {
      if (!point) return []
      const headings = point.lines.flatMap((line, j) =>
        point.coordinateHeadings[j] ? [{ line, ...point.coordinateHeadings[j] }] : []
      )
      const bound = bounds.get(key(centerX[i]))
      const groups = []
      for (const [boundary, readings] of extras.entries()) {
        const extra = bound && readings?.[bound.index]
        if (!extra) continue
        const lines = [],
          roles = []
        extra?.lines.forEach((line, j) => {
          const heading = extra.coordinateHeadings[j]
          if (
            heading &&
            headings.some(
              existing =>
                existing.line === line && existing.axis === heading.axis && same(existing.value, heading.value)
            )
          )
            return
          lines.push(line)
          roles.push(extra.roles?.[j] || 'reading')
          if (heading) headings.push({ line, ...heading })
        })
        groups.push({
          key: `boundary-${[first, filled][boundary][traceOrigin]?.index ?? index - 1 + boundary}`,
          name: names[boundary] || (boundary === (direction < 0 ? 1 : 0) ? 'Lower bound' : 'Upper bound'),
          lines,
          roles,
        })
      }
      return groups
    })
  }
  const label = [...new Set([...names].reverse().filter(Boolean))].join(' / ')
  return traces
    .filter((_, i) => i !== index && i !== index - 1)
    .map(t =>
      t !== center
        ? t
        : {
            ...t,
            ...(hover
              ? {
                  [SAVED_HOVER]: hover.map(point => point?.lines ?? null),
                  [SAVED_HOVER_ROLES]: hover.map(point => point?.roles ?? null),
                }
              : {}),
            _nativeBounds: {
              lows: centerX.map(x => bounds.get(key(x))?.lower ?? null),
              highs: centerX.map(x => bounds.get(key(x))?.upper ?? null),
              xOrder: xs,
              connectGaps: first.connectgaps === true,
              color: filled.fillcolor,
              fillSource: { color: colorOf(filled, null), index: filled[traceOrigin]?.index ?? index },
              opacity: filled.opacity ?? 1,
              label,
              hoverGroups,
            },
          }
    )
}

function ticksSupported(axis) {
  return savedAxisTicks(axis) !== null
}

function legacyTicksSupported(axis) {
  if (!axis.ticktext?.length) return true
  if (!Array.isArray(axis.tickvals) || axis.tickvals.length !== axis.ticktext.length) return false
  const clean = value =>
    String(value)
      .toLowerCase()
      .replace(/\b0+(\d)/g, '$1')
      .replace(/[\s,]+/g, '')
  return axis.tickvals.every((value, i) => {
    const expected = clean(axis.ticktext[i])
    if (expected === clean(value)) return true
    const date = parseTime(value)
    return (
      date != null &&
      (['day', 'week', 'month', 'quarter', 'year'].some(grain =>
        [false, true].some(full => clean(formatPeriod(date, grain, { full })) === expected)
      ) ||
        ['%b', '%B', '%b %d', '%d %b', '%B %d', '%d %B', '%Y-%m-%d'].some(
          format => clean(utcFormat(format)(date)) === expected
        ))
    )
  })
}

function categoricalMarkers(traces, layout) {
  return (
    traces.every(t => pointModeSupported(t)) &&
    (!layout.xaxis?.type || layout.xaxis.type === 'category') &&
    (layout.xaxis?.type === 'category' ||
      traces.every(t => vector(t.x)?.every(x => typeof x === 'string' && !Number.isFinite(Number(x)))))
  )
}

function traceSupported(trace) {
  return nativeTraceProblems(trace, '').length === 0
}

// Plotly's default fill: the trace's own colour at half alpha.
function halfAlpha(color) {
  const paint = parseColor(color)
  if (!paint) return null
  paint.opacity = 0.5
  return paint.formatRgb()
}

function colorOf(trace, fallback) {
  const mode = (trace.mode || '').split('+')
  const pointPaint = trace.type === 'bar' || (mode.includes('markers') && !mode.includes('lines'))
  const color = pointPaint ? trace.marker?.color : trace.line?.color || trace.marker?.color
  // Arrays encode another dimension, including numeric colour scales.
  const resolved = pointPaint
    ? (savedMarkerColors(trace)?.colors[0] ?? savedBarColors(trace)?.[0] ?? (color == null ? fallback : color))
    : (trace.line?.color ?? (savedLiteralColor(trace.marker?.color) ? trace.marker.color : fallback))
  if (trace.type === 'bar') return savedBarPaint(resolved, trace.marker?.opacity ?? 1)
  return savedLiteralColor(resolved) ? resolved : null
}

const colorKey = value => parseColor(value)?.formatRgb() || value

/**
 * The series budget of a stacked bar chart that splits a measure by a column
 * with more values than its colorway has colours. Plotly Express marks such a
 * split (`color=`, as a chart declaration draws it) with the column as the
 * legend's title and each value as its own trace's legend group, and paints
 * the values from the colorway, in turn or by name from the chat's colour map.
 * Once two values share a colour the legend can no longer tell them apart, so
 * the kit's own rule applies (`rankSeries`): the largest keep their colours
 * and the rest are summed into one `Other (N)` band, which keeps every value
 * in the stack. A kept value keeps the colour it was saved with, the chat's
 * colour for that name, so it wears one colour in every chart of the chat; one
 * whose colour a larger kept value already wears takes a colorway colour no
 * kept value wears. A figure saved with `layout.meta.dot_all_series` (the user
 * asked to see every value) folds nothing. Every other saved figure keeps
 * every series in its saved colours (`top: 0`): one whose colours still tell
 * its series apart or that chose a colour off its colorway, lines and grouped
 * bars, whose tail the kit would set aside rather than draw, areas and
 * markers, whose saved paint follows each trace's own colour, a chart with a
 * second value axis, which the kit draws as a combo that ranks nothing, a
 * split that hides its hover, whose band would read where its series do not,
 * a stack holding a negative value, whose gains and losses one summed band
 * would net away, and a grid's panel, whose legend the grid draws.
 */
function savedSeriesBudget(traces, layout, base, series, names) {
  const stacked = layout.barnorm || ['stack', 'relative'].includes(layout.barmode)
  if (layout.meta?.dot_all_series === true) return null
  if (!base.attrs.legend || !stacked || !titleOf(layout.legend?.title)) return null
  const negative = trace => vector(trace.orientation === 'h' ? trace.x : trace.y)?.some(value => value < 0)
  const split = trace =>
    trace.type === 'bar' &&
    trace.legendgroup === trace.name &&
    !savedBarColors(trace) &&
    !trace[SAVED_HOVER_DISABLED] &&
    !negative(trace) &&
    (trace.xaxis || 'x') === 'x' &&
    (trace.yaxis || 'y') === 'y'
  if (!traces.every(split)) return null
  const palette = [...new Map(savedColorway(layout).map(color => [colorKey(color), color])).values()]
  const top = resolveTop(null, palette.length)
  const paints = traces.map(trace => colorOf(trace, null))
  const own = paints.map(colorKey)
  const slots = new Set(palette.map(colorKey))
  if (traces.length - top < 2 || new Set(own).size === own.length || !own.every(color => slots.has(color))) return null
  // The series `rankSeries` keeps, in its order: the same series, ranked by the same measure.
  const kept = [...series]
    .sort((a, b) => seriesMagnitude(b) - seriesMagnitude(a))
    .slice(0, top)
    .map(s => names.indexOf(s.name))
  const worn = new Set()
  const first = kept.map(index => {
    if (worn.has(own[index])) return false
    worn.add(own[index])
    return true
  })
  const free = palette.filter(color => !worn.has(colorKey(color)))
  return { top, colors: kept.map((index, i) => (first[i] ? paints[index] : (free.shift() ?? paints[index]))) }
}

function savedLegendStyle(trace, layout) {
  return {
    ...(trace.showlegend === false ? { legend: false } : {}),
    ...(trace.legendgroup && layout.legend?.groupclick !== 'toggleitem' ? { legendGroup: trace.legendgroup } : {}),
  }
}

function cartesianHoverLabels(trace, base) {
  return (
    !!trace[SAVED_HOVER] ||
    hoverLabelsSupported(trace.hovertemplate, [
      trace.name,
      base.x,
      base.valueTitle || base.y,
      titleOf(base.layout.yaxis2?.title),
      titleOf(base.layout.xaxis2?.title),
      titleOf(base.layout.legend?.title),
    ])
  )
}

// Positive points and lines use the shared shell's log value scale. Bars,
// intervals and log-coordinate annotations retain Plotly until their distinct
// baseline/coordinate semantics are supported, rather than linearizing them.
function logPointsSupported(traces, layout, horizontal = false) {
  return (
    !layout.annotations?.length &&
    !layout.shapes?.length &&
    traces.every(
      trace =>
        ['scatter', 'scattergl'].includes(trace.type || 'scatter') &&
        trace.yaxis !== 'y2' &&
        trace.xaxis !== 'x2' &&
        !trace.stackgroup &&
        (!trace.fill || trace.fill === 'none') &&
        !trace.error_x &&
        !trace.error_y &&
        vector(horizontal ? trace.x : trace.y)?.every(
          value => value == null || (typeof value === 'number' && value > 0 && Number.isFinite(value))
        )
    )
  )
}

/**
 * The scatter stacks (`stackgroup`) of a figure, read the way Plotly draws
 * them: each member fills to the member before it, so a group of one is an
 * area filled to zero, and the values pile in trace order with their signs.
 * A missing value, and a position another member has, is a zero (stackgaps
 * 'infer zero'). The native shell stacks every area of a chart, so at most
 * one group may have several members, beside plain lines only.
 */
function savedStacks(traces, base) {
  const groups = new Map()
  traces.forEach((trace, index) => {
    const group = stackGroupOf(trace)
    if (group != null) groups.set(group, [...(groups.get(group) || []), index])
  })
  const members = new Map([...groups.values()].flatMap(indices => indices.map(index => [index, indices])))
  for (const [index, indices] of members) {
    const trace = traces[index]
    if (trace.orientation === 'h')
      return base.reject('area.horizontal', `data[${index}].orientation`, 'A horizontal stack requires Plotly.')
    if (trace.groupnorm)
      return base.reject('area.normalized', `data[${index}].groupnorm`, 'Normalized stacked areas require Plotly.')
    if (trace.stackgaps === 'interpolate')
      return base.reject('area.stack_gaps', `data[${index}].stackgaps`, 'Interpolated stack gaps require Plotly.')
    if (![undefined, null, 'tonexty', ...(indices.length === 1 ? ['tozeroy', 'none'] : [])].includes(trace.fill))
      return base.reject('area.fill', `data[${index}].fill`, 'This stacked area fill requires Plotly.')
  }
  const fill = (trace, index) =>
    members.has(index) ? (trace.fill === 'none' ? 'none' : 'tozeroy') : trace.fill || 'none'
  const piles = [...groups.values()].filter(indices => indices.length > 1)
  if (piles.length > 1)
    return base.reject('area.stack', `data[${piles[1][0]}].stackgroup`, 'Separate stacks in one chart require Plotly.')
  const pile = piles[0] || []
  if (pile.length) {
    if (traces.some(trace => trace.type === 'bar'))
      return base.reject('area.stack', `data[${pile[0]}].stackgroup`, 'Stacked areas beside bars require Plotly.')
    const right = traces.findIndex(trace => trace.yaxis === 'y2')
    if (right >= 0)
      return base.reject('area.stack', `data[${right}].yaxis`, 'A stack beside a right axis requires Plotly.')
    const loose = traces.findIndex((trace, i) => !pile.includes(i) && fill(trace, i) !== 'none')
    if (loose >= 0)
      return base.reject(
        'area.fill',
        `data[${loose}].${members.has(loose) ? 'stackgroup' : 'fill'}`,
        'An area beside a stack requires Plotly.'
      )
  }
  return { members, pile, fill }
}

function cartesian(traces, layout, base) {
  // Display titles may contain the CSV delimiter used by native y roles.
  // Keep the exact title in saved axes and use a readable private column.
  if (base.y.includes(',')) {
    let y = 'Value'
    while (y === base.x) y += ' (value)'
    base = { ...base, y, valueTitle: base.y }
  }
  // A note that restates a bar's value takes the place of the bar's label.
  const restated = restatedBars(layout, traces)
  traces = traces.map((trace, t) =>
    trace.type === 'bar' && trace[SAVED_LABELS] && restated[t].some(Boolean)
      ? { ...trace, [SAVED_LABELS]: trace[SAVED_LABELS].map((label, i) => (restated[t][i] ? '' : label)) }
      : trace
  )
  const bars = traces.filter(t => t.type === 'bar')
  const lines = traces.filter(t => t.type === 'scatter' || t.type === 'scattergl' || !t.type)
  const family = traces.findIndex(t => !bars.includes(t) && !lines.includes(t))
  if (family >= 0)
    return base.reject('trace.family', `data[${family}].type`, 'These trace families cannot share one native chart.')
  const stacks = savedStacks(traces, base)
  if (!stacks) return null
  const horizontal = savedHorizontalCartesian(traces, layout, vector)
  const turned = traces.findIndex(t => t.type === 'bar' && (t.orientation === 'h') !== horizontal)
  if (turned >= 0)
    return base.reject('bar.orientation', `data[${turned}].orientation`, 'Bars with mixed orientations require Plotly.')
  if (horizontal) {
    // A horizontal fill to y=0 is not a fill to the native value-axis zero.
    const area = traces.findIndex((t, i) => t.type !== 'bar' && stacks.fill(t, i) !== 'none')
    if (area >= 0)
      return base.reject(
        'area.horizontal',
        `data[${area}].${stacks.members.has(area) ? 'stackgroup' : 'fill'}`,
        'A horizontal area requires Plotly.'
      )
    // y2 beside horizontal bars is a second category axis; the second value
    // axis of a horizontal chart is x2, over its top.
    const rightCategory = traces.findIndex(t => t.yaxis === 'y2')
    if (rightCategory >= 0)
      return base.reject(
        'trace.y_axis',
        `data[${rightCategory}].yaxis`,
        'A right axis beside horizontal bars requires Plotly.'
      )
  }
  // The second value axis overlays the first: a right one (y2) beside an
  // upright chart, a top one (x2, topValueAxis) over a horizontal chart.
  const second = horizontal
    ? { ref: 'x2', key: 'xaxis2', over: 'x', side: 'top', name: 'top' }
    : { ref: 'y2', key: 'yaxis2', over: 'y', side: 'right', name: 'right' }
  const onSecond = trace => (horizontal ? trace.xaxis : trace.yaxis) === second.ref
  const categoryAxis = horizontal ? layout.yaxis || {} : layout.xaxis || {}
  const valueAxis = horizontal ? layout.xaxis || {} : layout.yaxis || {}
  const coordinateVectors = traces.map(trace => vector(horizontal ? trace.y : trace.x))
  const coordinateValues = coordinateVectors.flatMap(values => values || []).filter(value => value != null)
  const sourceAxisType = savedAutomaticAxisType(
    (coordinateVectors.find(values => values?.length) || []).filter(value => value != null),
    categoryAxis,
    layout
  )
  if (sourceAxisType == null)
    return base.reject(
      'axis.auto_type',
      `layout.${horizontal ? 'yaxis' : 'xaxis'}`,
      'These mixed or abbreviated calendar coordinates require Plotly to retain their source axis type.'
    )
  const numericCoordinates =
    coordinateValues.length > 0 && coordinateValues.every(value => savedCoordinateNumber(value) != null)
  const coordinatePath = `layout.${horizontal ? 'yaxis' : 'xaxis'}`
  const linearSource = categoryAxis.type == null || ['linear', '-'].includes(categoryAxis.type)
  // Plotly cleanNumber also accepts formatted strings. Keep its renderer
  // until the shared reading parser uses the same source coercion.
  if (
    linearSource &&
    (categoryAxis.autotypenumbers ?? layout.autotypenumbers) !== 'strict' &&
    coordinateValues.some(
      value =>
        typeof value === 'string' &&
        savedCoordinateNumber(value) == null &&
        savedCoordinateNumber(value.replace(/^['"%,$#\s']+|[, ]|['"%,$#\s']+$/g, '')) != null
    )
  )
    return base.reject(
      'axis.coordinate_coercion',
      coordinatePath,
      'Formatted numeric coordinates require Plotly to retain their original number conversion.'
    )
  if (
    linearSource &&
    numericCoordinates &&
    categoryAxis.type !== 'linear' &&
    (categoryAxis.autotypenumbers ?? layout.autotypenumbers) === 'strict' &&
    coordinateValues.some(value => typeof value !== 'number')
  )
    return base.reject(
      'axis.auto_type',
      categoryAxis.autotypenumbers != null ? `${coordinatePath}.autotypenumbers` : 'layout.autotypenumbers',
      'Strict mixed or numeric-string coordinates require Plotly to resolve the axis type.'
    )
  if (linearSource && !numericCoordinates && coordinateValues.some(value => savedCoordinateNumber(value) != null))
    return base.reject(
      'axis.auto_type',
      coordinatePath,
      'Mixed numeric and categorical coordinates require Plotly to resolve the axis type.'
    )
  if (categoryAxis.type === 'linear' && !numericCoordinates)
    return base.reject(
      'axis.coordinate_values',
      coordinatePath,
      'This linear coordinate axis contains nonnumeric values.'
    )
  if (categoryAxis.type === 'date' && numericCoordinates)
    return base.reject('axis.date_coordinates', coordinatePath, 'Numeric date coordinates require Plotly.')
  const coordinateAxis =
    linearSource && numericCoordinates
      ? savedLinearCoordinateAxis(categoryAxis, layout.separators, base.reject, coordinatePath)
      : null
  if (linearSource && numericCoordinates && !coordinateAxis) return null
  if (coordinateAxis) {
    const values = coordinateValues.map(savedCoordinateNumber)
    if (!Number.isFinite(Math.max(...values) - Math.min(...values)))
      return base.reject(
        'axis.coordinate_precision',
        coordinatePath,
        'This coordinate span exceeds native numeric precision.'
      )
  }
  const coordinateKey = value =>
    value == null
      ? null
      : String(
          coordinateAxis ? savedCoordinateNumber(value) : sourceAxisType === 'date' ? savedDateValue(value) : value
        )
  if (coordinateAxis)
    for (const [index, trace] of traces.entries()) {
      const token = horizontal ? 'y' : 'x'
      const formatted =
        trace[`${token}hoverformat`] ||
        categoryAxis.hoverformat ||
        categoryAxis.tickformat ||
        categoryAxis.tickprefix ||
        categoryAxis.ticksuffix
      if (!formatted || trace[SAVED_HOVER]) continue
      let template = trace.hovertemplate || '%{x}<br>%{y}'
      if (trace[SAVED_HOVER_SOURCE] && typeof template === 'string') template = `%{${token}}<br>${template}`
      const hover = savedHoverContent({ ...trace, hovertemplate: template }, base.readingLayout || layout)
      if (!hover)
        return base.reject(
          'tooltip.coordinate_format',
          trace[`${token}hoverformat`]
            ? `data[${index}].${token}hoverformat`
            : `${coordinatePath}.${categoryAxis.hoverformat ? 'hoverformat' : 'tickformat'}`,
          'These coordinate readings require Plotly.'
        )
      trace[SAVED_HOVER] = hover.map(point => point?.lines ?? null)
      trace[SAVED_HOVER_ROLES] = hover.map(point => point?.roles ?? null)
    }
  const valuePath = `layout.${horizontal ? 'xaxis' : 'yaxis'}`
  if (
    valueAxis.type &&
    valueAxis.type !== 'linear' &&
    !(valueAxis.type === 'log' && logPointsSupported(traces, layout, horizontal))
  )
    return base.reject('axis.scale', `${valuePath}.type`, 'This value axis scale requires Plotly for these marks.')
  if (valueAxis.rangemode && !['normal', 'tozero'].includes(valueAxis.rangemode))
    return base.reject('axis.rangemode', `${valuePath}.rangemode`, 'This value range mode requires Plotly.')
  // Plotly's rangemode has no effect on category or date coordinates.
  if (
    !coordinateAxis &&
    categoryAxis.rangemode &&
    !['normal', 'tozero', 'nonnegative'].includes(categoryAxis.rangemode)
  )
    return base.reject('axis.rangemode', `${coordinatePath}.rangemode`, 'This coordinate range mode requires Plotly.')
  const formatValues = (value, path) =>
    (Array.isArray(value) ? value : [value]).filter(value => typeof value === 'string').map(value => ({ value, path }))
  const formats = traces.flatMap((trace, index) =>
    onSecond(trace)
      ? []
      : [
          ...formatValues(trace.hovertemplate, `data[${index}].hovertemplate`),
          ...(trace.type === 'bar' && trace.textposition !== 'none'
            ? formatValues(trace.texttemplate, `data[${index}].texttemplate`)
            : []),
        ]
  )
  const hasAuthoredReadings = selected =>
    !layout.barnorm &&
    selected.every(
      trace =>
        trace[SAVED_HOVER] &&
        (typeof trace.name === 'string' ||
          (Array.isArray(trace.hovertemplate) ? trace.hovertemplate : [trace.hovertemplate]).every(
            template => typeof template === 'string' && /<extra>/i.test(template)
          )) &&
        (!(
          trace.type === 'bar' &&
          trace.textposition !== 'none' &&
          (trace.texttemplate || hasAuthoredText(trace.text))
        ) ||
          trace[SAVED_LABELS])
    )
  const leftUnits = savedCartesianUnits(valueAxis, formats, horizontal ? 'x' : 'y', {
    hasAuthoredReadings: hasAuthoredReadings(traces.filter(trace => !onSecond(trace))),
    axisPath: `layout.${horizontal ? 'xaxis' : 'yaxis'}`,
  })
  const fmt = leftUnits.style
  if (!fmt) {
    for (const path of leftUnits.paths)
      base.reject(
        'format.measure_units',
        path,
        'These axis and hover units cannot yet be preserved together by native rendering.'
      )
    return null
  }
  const categoryAffixes = !coordinateAxis ? savedAxisAffixes(categoryAxis, base.reject, coordinatePath) : null
  if (!coordinateAxis && !categoryAffixes) return null
  if (!coordinateAxis && /[%p]$|\$/.test(categoryAxis.tickformat || ''))
    return base.reject(
      'axis.number_format',
      `${coordinatePath}.tickformat`,
      'A percentage or currency category format requires Plotly.'
    )
  const names = traces.map((t, i) =>
    seriesName(t, i, traces.length === 1 ? titleOf(valueAxis.title) || 'Value' : `Series ${i + 1}`, base.reject)
  )
  if (names.some(name => name == null)) return null
  const keys = names.map(normSeriesName)
  const duplicate = keys.findIndex((key, i) => keys.indexOf(key) !== i)
  if (duplicate >= 0)
    return base.reject('series.duplicate_name', `data[${duplicate}].name`, 'Series that share a name require Plotly.')
  const rows = []
  const colors = []
  const lineModes = new Set()
  const fills = new Set()
  const dashed = []
  const styles = []
  let hasIntervals = false
  const labels = []
  // A shared category card keeps each series' extra readings together.
  // Value-axis hover groups different points and needs a different selection.
  const repeatedCoordinates = coordinateVectors.map(
    xs => xs && new Set(xs.filter(x => x != null).map(coordinateKey)).size !== xs.filter(x => x != null).length
  )
  const hasRepeatedBars = traces.some((trace, index) => trace.type === 'bar' && repeatedCoordinates[index])
  const hasSourceObservations =
    repeatedCoordinates.some(Boolean) || coordinateVectors.some(xs => xs?.some(x => x == null))
  if (
    hasRepeatedBars &&
    !Number.isFinite(
      traces
        .flatMap(trace => vector(trace.orientation === 'h' ? trace.x : trace.y))
        .reduce((sum, value) => sum + Math.abs(value || 0), 0)
    )
  )
    return base.reject('encoding.values', 'data', 'These repeated bar totals exceed native numeric precision.')
  const hasSavedHover = hasSourceObservations || traces.some(t => t[SAVED_HOVER])
  const sharedHover = [horizontal ? 'y' : 'x', horizontal ? 'y unified' : 'x unified'].includes(layout.hovermode)
  if (hasSavedHover && layout.hovermode && layout.hovermode !== 'closest' && !sharedHover)
    return base.reject(
      'tooltip.value_axis',
      'layout.hovermode',
      'Hover selection along the value axis requires Plotly.'
    )
  if (layout.barnorm && (hasSavedHover || traces.some(t => t[SAVED_LABELS])))
    return base.reject('tooltip.normalized', 'layout.barnorm', 'Normalized bar hover coordinates require Plotly.')
  const [coordinateToken, valueToken] = horizontal ? ['y', 'x'] : ['x', 'y']
  for (const [index, trace] of traces.entries()) {
    // Plotly deals the colorway by saved trace, so the traces after a folded
    // band keep the slots its two boundaries held.
    const dealt = base.palette[(trace[traceOrigin]?.index ?? index) % base.palette.length]
    const xs = coordinateVectors[index]
    let ys = vector(horizontal ? trace.x : trace.y)
    if (!xs?.length || !ys || xs.length !== ys.length || !ys.every(numeric))
      return base.reject(
        'encoding.values',
        `data[${index}].${xs?.length ? valueToken : coordinateToken}`,
        'Missing, misaligned or nonnumeric readings require Plotly.'
      )
    if (xs.length > 10000 || rows.length + xs.length > 10000)
      return base.reject('encoding.budget', `data[${index}]`, 'This chart exceeds the native point budget.')
    const repeated = repeatedCoordinates[index]
    const sourceObservations = repeated || xs.some(x => x == null)
    const stacking = stacks.members.has(index)
    if (stacking) {
      if (sourceObservations)
        return base.reject(
          'area.stack',
          `data[${index}].${coordinateToken}`,
          'Repeated or missing positions in a stack require Plotly.'
        )
      ys = ys.map(y => y ?? 0)
    }
    if (!xs.every((x, i) => scalar(x) || (trace.type !== 'bar' && x == null && ys[i] == null)))
      return base.reject(
        'encoding.coordinates',
        `data[${index}].${coordinateToken}`,
        'Missing or nonscalar coordinates require Plotly.'
      )
    if (xs.every(x => x == null))
      return base.reject(
        'encoding.empty_trace',
        `data[${index}]`,
        'A legend-only source trace requires Plotly to preserve its original key.'
      )
    if (sourceObservations && (trace.error_y || trace.error_x || trace._nativeBounds || layout.barnorm))
      return base.reject(
        'encoding.repeated_bounds',
        `data[${index}].${coordinateToken}`,
        'Repeated coordinates with uncertainty or normalized values require Plotly to retain every observation.'
      )
    if (!coordinateAxis && categoryAxis.type !== 'category') {
      try {
        if (xs.some(value => parseTime(value) != null && parseTime(value) !== savedDateValue(value)))
          return base.reject(
            'axis.date_precision',
            `data[${index}].${coordinateToken}`,
            'Subsecond data coordinates require Plotly.'
          )
      } catch {
        return base.reject(
          'axis.date_precision',
          `data[${index}].${coordinateToken}`,
          'These date coordinates exceed native precision.'
        )
      }
    }
    if (present(trace.base) && trace.base !== 0)
      return base.reject('bar.base', `data[${index}].base`, 'Offset bar bases require Plotly.')
    if (trace.offset != null) return base.reject('bar.offset', `data[${index}].offset`, 'Shifted bars require Plotly.')
    if (trace.width != null)
      return base.reject('bar.width', `data[${index}].width`, 'Authored bar widths require Plotly.')
    if (trace.hovertext != null && !trace[SAVED_HOVER])
      return base.reject('tooltip.hover_text', `data[${index}].hovertext`, 'This hover text requires Plotly.')
    if (!cartesianHoverLabels(trace, base))
      return base.reject(
        'tooltip.label_text',
        `data[${index}].hovertemplate`,
        'Words in this hover template would be lost in a native tooltip.'
      )
    const visibleText =
      trace.type === 'bar'
        ? trace.textposition !== 'none'
        : typeof trace.mode === 'string' && trace.mode.split('+').includes('text')
    const template = visibleText ? trace.texttemplate || '' : ''
    if (
      template &&
      !trace[SAVED_LABELS] &&
      !new RegExp(`^[$£€]?%\\{${valueToken}(?::[,+.0-9fgs%]*)?\\}%?$`).test(template)
    )
      return base.reject(
        'text.template_unsupported',
        `data[${index}].texttemplate`,
        'This text template requires Plotly.'
      )
    if (
      hasAuthoredText(trace.text) &&
      !template &&
      !same(vector(trace.text), ys) &&
      !trace[SAVED_LABELS] &&
      (!trace[SAVED_HOVER] || visibleText)
    )
      return base.reject(
        'text.template_unsupported',
        `data[${index}].text`,
        'This authored point text requires Plotly.'
      )
    labels.push(!!trace[SAVED_LABELS])
    if (trace.type === 'bar') {
      const pointColors = savedBarColors(trace)
      if (pointColors && pointColors.length !== xs.length)
        return base.reject(
          'marker.color_dimension',
          `data[${index}].marker.color`,
          'Misaligned bar colors require Plotly.'
        )
      styles.push([
        names[index],
        {
          opacity: trace.opacity ?? 1,
          clipText: trace.cliponaxis !== false,
          ...(repeated
            ? {
                observations: xs.map((x, i) => ({
                  x,
                  y: ys[i],
                  index: i,
                  color: pointColors ? savedBarPaint(pointColors[i], trace.marker?.opacity ?? 1) : undefined,
                  label: trace[SAVED_LABELS]?.[i],
                  lines: trace[SAVED_HOVER]?.[i],
                  roles: trace[SAVED_HOVER_ROLES]?.[i],
                })),
              }
            : {}),
          ...(pointColors
            ? { pointColors: xs.map((x, i) => [x, savedBarPaint(pointColors[i], trace.marker?.opacity ?? 1)]) }
            : {}),
          ...(trace[SAVED_FUNNEL] ? { connector: savedFunnelConnector(trace[SAVED_FUNNEL]) } : {}),
        },
      ])
    }
    if (trace.type !== 'bar') {
      const sourceMode = trace.mode || (xs.length < 20 ? 'lines+markers' : 'lines')
      if (
        !['lines', 'markers', 'lines+markers', 'text', 'lines+text', 'markers+text', 'lines+markers+text'].includes(
          sourceMode
        )
      )
        return base.reject('trace.mode', `data[${index}].mode`, 'This trace mode requires Plotly.')
      const mode = sourceMode.replace('+text', '')
      if (trace.connectgaps != null && typeof trace.connectgaps !== 'boolean')
        return base.reject('line.gaps', `data[${index}].connectgaps`, 'Coerced gap joining requires Plotly.')
      if (xs.length < 2 && mode === 'lines')
        return base.reject(
          'line.single_point',
          `data[${index}].${coordinateToken}`,
          'A one-point line requires Plotly.'
        )
      if (mode === 'text' && !trace[SAVED_LABELS])
        return base.reject('text.template_unsupported', `data[${index}].text`, 'Text-only marks need native labels.')
      lineModes.add(mode)
      const shape = trace.line?.shape || 'linear'
      const smoothing = trace.line?.smoothing ?? 1
      if (
        !['linear', 'hv', 'vh', 'hvh', 'vhv', 'spline'].includes(shape) ||
        (shape === 'spline' && (!finite(smoothing) || smoothing < 0 || smoothing > 1.3))
      )
        return base.reject('line.interpolation', `data[${index}].line`, 'This line interpolation requires Plotly.')
      const fill = stacks.fill(trace, index)
      fills.add(fill)
      if (trace.fillgradient?.type)
        return base.reject('area.gradient', `data[${index}].fillgradient`, 'Gradient area fills require Plotly.')
      if (trace.fillpattern?.shape)
        return base.reject('area.pattern', `data[${index}].fillpattern`, 'Patterned area fills require Plotly.')
      if (trace.fillcolor != null && !savedLiteralColor(trace.fillcolor))
        return base.reject('area.fill_color', `data[${index}].fillcolor`, 'This area color requires Plotly.')
      const width = trace.line?.width ?? 2,
        size = trace.marker?.size ?? 6
      const opacity = trace.marker?.opacity ?? 1
      const markerStroke = trace.marker?.line
      const markerSymbol = savedMarkerShape(trace.marker)
      const variableMarkers =
        [trace.marker?.size, trace.marker?.opacity].some(value => Array.isArray(value) || value?.bdata) ||
        !!savedMarkerColors(trace)
      const markerStyles = variableMarkers
        ? savedMarkerPointStyles({ ...trace, opacity: 1 }, xs.length, colorOf(trace, dealt))
        : null
      const dash = savedDash(trace.line?.dash, width)
      if (!finite(width) || width < 0 || width > 20 || dash == null)
        return base.reject('line.style', `data[${index}].line`, 'This line width or dash requires Plotly.')
      if (
        !markerSymbol ||
        (variableMarkers && !markerStyles) ||
        (!variableMarkers &&
          (!finite(size) ||
            size < 0 ||
            size > 24 ||
            !finite(opacity) ||
            opacity < 0 ||
            opacity > 1 ||
            (trace.marker?.color != null && typeof trace.marker.color !== 'string') ||
            (trace.marker?.color != null && !savedLiteralColor(trace.marker.color)) ||
            (markerStroke?.width != null &&
              (!finite(markerStroke.width) ||
                markerStroke.width < 0 ||
                markerStroke.width > 6 ||
                (markerStroke.width > 0 && !markerIsOpen(markerSymbol) && !savedLiteralColor(markerStroke.color))))))
      )
        return base.reject('marker.style', `data[${index}].marker`, 'This marker styling requires Plotly.')
      styles.push([
        names[index],
        {
          width,
          size: markerStyles ? Math.max(...markerStyles.map(style => style.radius)) * 2 : size,
          dash,
          shape,
          smoothing,
          mode,
          opacity: trace.opacity ?? 1,
          markerOpacity: markerStyles ? 1 : opacity,
          markerColor: markerStyles?.[0].color || trace.marker?.color || null,
          ...(markerStyles ? { markerStyles: xs.map((x, i) => [x, markerStyles[i]]) } : {}),
          markerSymbol,
          // Plotly draws an unclipped trace's markers whole at the plot's edge.
          ...(unclippedScatter(trace) ? { clipMarks: false } : {}),
          ...(markerIsOpen(markerSymbol)
            ? {
                markerStroke: {
                  width: markerStroke?.width || 1,
                  color: markerStyles?.[0].color || trace.marker?.color || colorOf(trace, dealt),
                },
              }
            : markerStroke?.width
              ? { markerStroke: { width: markerStroke.width, color: markerStroke.color } }
              : {}),
          fill,
          ...(fill === 'tozeroy'
            ? {
                fillColor: trace.fillcolor || halfAlpha(colorOf(trace, dealt)),
              }
            : {}),
          // A line keeps its source path; Plotly draws a stack member in position order.
          ...(stacking ? {} : { xOrder: xs }),
          ...(sourceObservations
            ? {
                lineObservations: xs.map((x, i) => ({
                  x,
                  y: ys[i],
                  index: i,
                  label: trace[SAVED_LABELS]?.[i],
                  lines: trace[SAVED_HOVER]?.[i],
                  roles: trace[SAVED_HOVER_ROLES]?.[i],
                  markerStyle: markerStyles?.[i],
                })),
              }
            : {}),
          connectGaps: trace.connectgaps === true,
          intervalConnectGaps: trace._nativeBounds?.connectGaps,
          intervalXOrder: trace._nativeBounds?.xOrder,
          intervalColor:
            trace._nativeBounds &&
            (trace._nativeBounds.color ??
              halfAlpha(
                trace._nativeBounds.fillSource.color ??
                  base.palette[trace._nativeBounds.fillSource.index % base.palette.length]
              )),
          intervalOpacity: trace._nativeBounds?.opacity,
        },
      ])
      if (dash) {
        dashed.push(names[index])
      }
    }
    const color = colorOf(trace, dealt)
    if (!color)
      return base.reject(
        'trace.color',
        `data[${index}].${trace.type !== 'bar' && trace.line?.color != null ? 'line' : 'marker'}.color`,
        'This series color requires Plotly.'
      )
    colors.push(color)
    let errors = null
    const error = horizontal ? trace.error_x : trace.error_y
    // Category uncertainty is not numeric value uncertainty. Preserve its
    // original renderer, including a trace that asks for both directions.
    if (horizontal && trace.error_y)
      return base.reject('interval.category', `data[${index}].error_y`, 'Category-axis uncertainty requires Plotly.')
    if (error?.visible !== false && error) {
      if (error.type && error.type !== 'data')
        return base.reject(
          'interval.type',
          `data[${index}].error_${valueToken}.type`,
          'Percent, constant and square-root uncertainty require Plotly.'
        )
      errors = dataErrorBounds(error, ys)
      if (!errors)
        return base.reject(
          'interval.values',
          `data[${index}].error_${valueToken}`,
          'These uncertainty bounds require Plotly.'
        )
      hasIntervals = true
    }
    if (trace._nativeBounds) hasIntervals = true
    xs.forEach((x, i) => {
      // Null/null source vertices break a line, but do not create categories.
      if (x == null) return
      rows.push({
        [base.x]: x,
        [base.y]: ys[i],
        Series: names[index],
        ...(trace._nativeBounds
          ? { Lower: trace._nativeBounds.lows[i], Upper: trace._nativeBounds.highs[i] }
          : errors?.[i]),
      })
    })
  }
  if (hasRepeatedBars && tooLarge(rows.length, 1, { bars: true }))
    return base.reject('encoding.budget', 'data', 'These repeated bars exceed the native observation budget.')
  // A position one member of the stack lacks is a zero there, as Plotly
  // infers it. These rows follow every source row, so they never move a
  // category ahead of where the source first names it.
  const positions = new Map()
  for (const index of stacks.pile)
    for (const x of coordinateVectors[index]) if (!positions.has(coordinateKey(x))) positions.set(coordinateKey(x), x)
  for (const index of stacks.pile) {
    const own = new Set(coordinateVectors[index].map(coordinateKey))
    for (const [key, x] of positions) if (!own.has(key)) rows.push({ [base.x]: x, [base.y]: 0, Series: names[index] })
  }
  if (rows.length > 10000) return base.reject('encoding.budget', 'data', 'This stack exceeds the native point budget.')
  const filled = traces.findIndex((t, i) => t.type !== 'bar' && !['none', 'tozeroy'].includes(stacks.fill(t, i)))
  if (filled >= 0) return base.reject('area.fill', `data[${filled}].fill`, 'This area fill requires Plotly.')
  if (hasIntervals && bars.length && lines.length)
    return base.reject('interval.combination', 'data', 'Uncertainty in a bar and line combination requires Plotly.')
  if (hasIntervals && stacks.pile.length)
    return base.reject('interval.stacked', 'data', 'Uncertainty on stacked areas requires Plotly.')
  if (hasIntervals)
    rows.forEach(row => {
      if (row.Lower === undefined) row.Lower = null
      if (row.Upper === undefined) row.Upper = null
    })
  let order = coordinateAxis
    ? [...new Map(rows.map(row => [coordinateKey(row[base.x]), row[base.x]])).values()].sort(
        (a, b) => Number(a) - Number(b)
      )
    : savedCategoryOrder(rows, base.x, base.y, categoryAxis)
  if (order && sourceAxisType === 'date')
    order = [...new Map(order.map(value => [savedDateValue(value), value])).values()]
  if (!order)
    return base.reject(
      'axis.category_order',
      `layout.${horizontal ? 'yaxis' : 'xaxis'}.${categoryAxis.categoryorder === 'array' || (!categoryAxis.categoryorder && categoryAxis.categoryarray != null) ? 'categoryarray' : 'categoryorder'}`,
      'This category ordering cannot be represented by the bounded native axis.'
    )
  const sourceOrder = [...order]
  const categoryTicks = savedAxisTicks(categoryAxis, base.reject, `layout.${horizontal ? 'yaxis' : 'xaxis'}`)
  if (categoryTicks === null) return null
  const reversedCategories = !coordinateAxis && horizontal && categoryAxis.autorange !== 'reversed'
  if (reversedCategories) order.reverse()
  // The saved axis seeds category order without changing source trace order.
  // Sorting sparse rows first would move a later series beneath an earlier stack.
  if (sourceAxisType === 'date') {
    try {
      if (
        coordinateValues.some(
          value => typeof value !== 'string' || !/^\d{4}-\d{2}(?:-|$)/.test(value) || savedDateValue(value) == null
        )
      )
        return base.reject(
          'axis.date_coordinates',
          coordinatePath,
          'These date coordinates require Plotly to retain their source interpretation.'
        )
    } catch {
      return base.reject('axis.date_coordinates', coordinatePath, 'These date coordinates exceed native precision.')
    }
  }
  const xType = sourceAxisType === 'category' ? 'category' : 'auto'
  const categoryPresentation = coordinateAxis || { categories: order }
  const built = buildSeries(
    rows,
    { x: base.x, ys: [base.y], series: 'Series' },
    { xType, coordinateAxis: categoryPresentation }
  )
  // Date tick affixes and reversed time viewports need their own date scale.
  if (built.timeX && (categoryAffixes?.prefix || categoryAffixes?.suffix))
    return base.reject(
      'axis.tick_labels',
      `${coordinatePath}.${categoryAffixes.prefix ? 'tickprefix' : 'ticksuffix'}`,
      'Date tick affixes require Plotly.'
    )
  if (built.timeX && !horizontal && categoryAxis.autorange === 'reversed')
    return base.reject('axis.autorange', `${coordinatePath}.autorange`, 'A reversed time axis requires Plotly.')
  const categoryAffixText = value => `${categoryAffixes?.prefix || ''}${value}${categoryAffixes?.suffix || ''}`
  let literalTicks
  try {
    literalTicks = categoryTicks?.flatMap(tick => {
      if (coordinateAxis) {
        const value = savedCoordinateNumber(tick.value)
        if (value == null) throw new Error('Numeric tick')
        return [{ ...tick, value }]
      }
      if (built.timeX) {
        const value = savedDateValue(tick.value)
        if (!Number.isFinite(value)) throw new Error('Date tick')
        return [{ ...tick, value }]
      }
      const identity = sourceOrder.findIndex(value => String(value) === String(tick.value))
      const index = identity >= 0 ? identity : savedCoordinateNumber(tick.value)
      if (index == null) return [] // Plotly does not add categories for ticks.
      return [
        {
          value: { categoryIndex: reversedCategories ? sourceOrder.length - 1 - index : index },
          text: tick.text ?? categoryAffixText(String(sourceOrder[Math.round(index)] ?? '')),
        },
      ]
    })
  } catch {
    return base.reject(
      'axis.tick_labels',
      `layout.${horizontal ? 'yaxis' : 'xaxis'}.tickvals`,
      'These tick coordinates require Plotly.'
    )
  }
  let dateRange = null
  if (!coordinateAxis && categoryAxis.range?.length && categoryAxis.autorange !== true) {
    if (built.timeX && !horizontal && categoryAxis.range.length === 2) {
      try {
        const bounds = categoryAxis.range.map(savedDateValue)
        if (
          bounds.every(value => Number.isFinite(value) && Math.abs(value) <= 8640000000000000) &&
          bounds[0] < bounds[1]
        )
          dateRange = bounds
      } catch {
        // Fractional milliseconds and invalid dates retain their source renderer.
      }
    }
    // A complete categorical range preserves half-category insets at both edges.
    // Date bounds use the existing continuous time scale without filtering rows.
    const categorical =
      !built.timeX && (xType === 'category' || !built.xs.every(value => value !== '' && Number.isFinite(Number(value))))
    if (!dateRange && (!categorical || !same(categoryAxis.range, [-0.5, built.xs.length - 0.5])))
      return base.reject(
        'axis.fixed_range',
        `layout.${horizontal ? 'yaxis' : 'xaxis'}.range`,
        'Use increasing date bounds or a full category range; other category viewports retain Plotly.'
      )
  }
  // Axes sort dates/numbers; each saved line retains its own source path.
  // Source omissions are not null observations or manufactured time periods.
  // A folded split draws its kept series and one band, so that is what it is measured by.
  const budget = savedSeriesBudget(traces, layout, base, built.series, names)
  if (tooLarge(built.xs.length, budget ? budget.top + 1 : built.series.length, { bars: bars.length > 0 }))
    return base.reject('encoding.budget', 'data', 'These categories and series exceed the native chart budget.')
  const ordered = order.map(v => (built.timeX ? parseTime(v) : coordinateKey(v)))
  if (built.xs.length !== order.length || (xType === 'category' && !same(built.xs, ordered)))
    return base.reject(
      'axis.category_order',
      coordinatePath,
      'The native axis would merge or reorder these categories.'
    )
  if (
    !coordinateAxis &&
    xType !== 'category' &&
    !built.timeX &&
    built.xs.every(v => v !== '' && Number.isFinite(Number(v))) &&
    built.xs.length > 2
  ) {
    const step = Number(built.xs[1]) - Number(built.xs[0])
    if (built.xs.some((v, i) => i > 1 && Math.abs(v - built.xs[i - 1] - step) > Math.abs(step) * 1e-9))
      return base.reject(
        'axis.coordinate_spacing',
        coordinatePath,
        'Unevenly spaced numeric categories require Plotly.'
      )
  }
  const mode = layout.barmode || 'group'
  const based = traces.findIndex(t => t.type === 'bar' && present(t.base))
  if (['stack', 'relative'].includes(mode) && based >= 0)
    return base.reject('bar.base', `data[${based}].base`, 'Stacked bars with authored bases require Plotly.')
  if (!['group', 'stack', 'relative', 'overlay'].includes(mode))
    return base.reject('bar.mode', 'layout.barmode', 'This bar mode requires Plotly.')
  const offsetGroups = bars.map(trace => trace.offsetgroup || '')
  const explicitGroups = offsetGroups.filter(Boolean)
  if (
    (mode === 'group' && new Set(explicitGroups).size !== explicitGroups.length) ||
    (mode !== 'group' && new Set(offsetGroups).size > 1)
  )
    return base.reject(
      'bar.offset_group',
      `data[${traces.findIndex(t => t.type === 'bar' && t.offsetgroup)}].offsetgroup`,
      'These bar offset groups require Plotly.'
    )
  if (hasIntervals && (['stack', 'relative'].includes(mode) || layout.barnorm))
    return base.reject(
      'interval.stacked',
      layout.barnorm ? 'layout.barnorm' : 'layout.barmode',
      'Uncertainty on stacked or normalized bars requires Plotly.'
    )

  if (
    layout.barnorm &&
    (lines.length ||
      !['stack', 'relative'].includes(mode) ||
      !['percent', 'fraction'].includes(layout.barnorm) ||
      rows.some(r => r[base.y] < 0))
  )
    return base.reject('bar.normalized', 'layout.barnorm', 'This normalized bar combination requires Plotly.')
  const right = traces.filter(onSecond)
  const secondPath = `layout.${second.key}`
  if (right.length) {
    const secondary = layout[second.key] || {}
    if (right.length === traces.length)
      return base.reject('axis.secondary', secondPath, `Every series on the ${second.name} axis requires Plotly.`)
    if (hasIntervals)
      return base.reject('interval.secondary', secondPath, `Uncertainty beside a ${second.name} axis requires Plotly.`)
    if (secondary.overlaying !== second.over)
      return base.reject(
        'axis.secondary',
        `${secondPath}.overlaying`,
        `A ${second.name} axis that does not overlay ${second.over} requires Plotly.`
      )
    if (secondary.side !== second.side)
      return base.reject(
        'axis.secondary',
        `${secondPath}.side`,
        `A second value axis on the ${horizontal ? 'bottom' : 'left'} requires Plotly.`
      )
    // Plotly stands a top axis anchored elsewhere inside the plot, and one
    // over a first axis that is also on top beside it.
    if (horizontal && secondary.anchor != null && secondary.anchor !== 'y')
      return base.reject('axis.secondary', `${secondPath}.anchor`, 'A top axis away from the plot requires Plotly.')
    if (horizontal && layout.xaxis?.side === 'top')
      return base.reject('axis.secondary', 'layout.xaxis.side', 'Two value axes over the plot require Plotly.')
    // Plotly draws the top axis' bars over the first axis' whatever their
    // order, and the kit in trace order: where the two overlap rather than
    // stand side by side, a top bar first in the trace order would be
    // drawn under the bar Plotly draws under it.
    if (horizontal && !(mode === 'group' && explicitGroups.length)) {
      const under = traces.findIndex(
        (t, i) => t.type === 'bar' && onSecond(t) && traces.slice(i + 1).some(u => u.type === 'bar' && !onSecond(u))
      )
      if (under >= 0)
        return base.reject('axis.secondary', `data[${under}].xaxis`, 'Top-axis bars drawn under others require Plotly.')
    }
    if (secondary.type && secondary.type !== 'linear')
      return base.reject('axis.scale', `${secondPath}.type`, `This ${second.name} axis scale requires Plotly.`)
    if (secondary.rangemode && !['normal', 'tozero'].includes(secondary.rangemode))
      return base.reject(
        'axis.rangemode',
        `${secondPath}.rangemode`,
        `This ${second.name} axis range mode requires Plotly.`
      )
  }
  const rightUnitPlan = right.length
    ? savedCartesianUnits(
        layout[second.key],
        traces.flatMap((trace, index) =>
          onSecond(trace) ? formatValues(trace.hovertemplate, `data[${index}].hovertemplate`) : []
        ),
        valueToken,
        { hasAuthoredReadings: hasAuthoredReadings(right), axisPath: secondPath }
      )
    : { style: {} }
  const rightUnits = rightUnitPlan.style
  if (!rightUnits) {
    for (const path of rightUnitPlan.paths)
      base.reject('format.measure_units', path, `These ${second.name}-axis units require complete authored readings.`)
    return null
  }
  const leftAxis = (valueAxis.type === 'log' ? savedLogValueAxis : savedNumericAxis)(
    valueAxis,
    layout.separators,
    base.reject,
    horizontal ? 'layout.xaxis' : 'layout.yaxis',
    { partialRange: !layout.barnorm }
  )
  const rightAxis = right.length
    ? savedNumericAxis(layout[second.key], layout.separators, base.reject, secondPath, {
        partialRange: !layout.barnorm,
      })
    : null
  if (!leftAxis || (right.length && !rightAxis)) return null
  const attrs = {
    ...base.attrs,
    ...fmt,
    x: base.x,
    y: base.y,
    series: 'Series',
    'saved-series-sources': Object.fromEntries(
      traces.map((trace, index) => [names[index], trace[traceOrigin]?.index ?? index])
    ),
    'x-type': xType,
    colors: built.series.map(s => colors[names.indexOf(s.name)]),
    ...budget,
    'show-values': labels.some(Boolean) ? 'auto' : false,
    ...(traces.some(t => t[SAVED_LABELS])
      ? {
          'saved-label-policy': Object.fromEntries(traces.map((t, i) => [names[i], t[SAVED_LABEL_POLICY] || 'strict'])),
          'saved-labels': Object.fromEntries(
            traces.map((t, i) => {
              const xs = vector(horizontal ? t.y : t.x)
              return [
                names[i],
                (t[SAVED_LABELS] || []).map((label, j) => [
                  built.timeX ? String(savedDateValue(xs[j])) : coordinateKey(xs[j]),
                  label,
                ]),
              ]
            })
          ),
        }
      : {}),
    type: (bars.length && lines.length) || right.length ? 'combo' : bars.length ? 'bar' : 'line',
    orientation: horizontal ? 'h' : 'v',
    ...(bars.some(t => t[SAVED_FUNNEL]) ? { 'saved-funnel': true } : {}),
    mode: layout.barnorm ? 'stacked-100' : ['stack', 'relative'].includes(mode) ? 'stacked' : 'grouped',
    // A bar stack and a scatter stack both pile each value with its sign.
    ...(mode === 'stack' || stacks.pile.length ? { 'saved-stack-mode': 'signed' } : {}),
    ...(mode === 'overlay' && (bars.length > 1 || hasRepeatedBars) ? { 'saved-bar-mode': 'overlay' } : {}),
    // Plotly lays bars out per subplot: bars on the first value axis and on
    // the second each fill the category and overlap, unless offset groups
    // set them side by side.
    ...(mode === 'group' && !explicitGroups.length && bars.some(onSecond) && bars.some(t => !onSecond(t))
      ? { 'saved-bar-lanes': 'axis' }
      : {}),
    markers: lineModes.has('lines+markers') || lineModes.has('markers'),
    step: false,
    area: fills.has('tozeroy'),
    ...(stacks.pile.length ? { stacked: true } : {}),
    'dash-series': dashed,
    'saved-series-styles': Object.fromEntries(
      styles.map(([name, style]) => [
        name,
        {
          ...style,
          ...(traces[names.indexOf(name)][SAVED_HOVER_DISABLED] ? { hover: false } : {}),
          ...savedLegendStyle(traces[names.indexOf(name)], layout),
          // Its colours encode a value, which a dark card must not relight.
          ...(savedMarkerColors(traces[names.indexOf(name)]) ? { colorScale: true } : {}),
          ...(style.observations
            ? {
                observations: style.observations.map(observation => ({
                  ...observation,
                  x: built.timeX ? parseTime(observation.x) : coordinateKey(observation.x),
                })),
              }
            : {}),
          ...(style.xOrder
            ? { xOrder: style.xOrder.map(x => (x == null ? null : built.timeX ? parseTime(x) : coordinateKey(x))) }
            : {}),
          ...(style.lineObservations
            ? {
                lineObservations: style.lineObservations.map(point => ({
                  ...point,
                  x: point.x == null ? null : built.timeX ? parseTime(point.x) : coordinateKey(point.x),
                })),
              }
            : {}),
          ...(style.markerStyles
            ? {
                markerStyles: style.markerStyles.map(([x, pointStyle]) => [
                  built.timeX ? parseTime(x) : coordinateKey(x),
                  pointStyle,
                ]),
              }
            : {}),
          ...(style.intervalXOrder
            ? { intervalXOrder: style.intervalXOrder.map(x => (built.timeX ? parseTime(x) : coordinateKey(x))) }
            : {}),
          ...(style.pointColors
            ? {
                pointColors: style.pointColors.map(([x, color]) => [
                  built.timeX ? parseTime(x) : coordinateKey(x),
                  color,
                ]),
              }
            : {}),
        },
      ])
    ),
    'last-value': false,
    'y-zero': valueAxis.type !== 'log' && valueAxis.rangemode === 'tozero',
    'points-only': lineModes.size === 1 && lineModes.has('markers'),
    'saved-axes': {
      left: { ...leftAxis, literalUnits: leftUnits.literalUnits },
      right: rightAxis && {
        ...rightAxis,
        zero: layout[second.key]?.rangemode === 'tozero',
        literalUnits: rightUnitPlan.literalUnits,
      },
      category: {
        ...categoryPresentation,
        ...(!coordinateAxis && !built.timeX && !horizontal && categoryAxis.autorange === 'reversed'
          ? { reversed: true }
          : {}),
        ...(categoryAffixes?.prefix || categoryAffixes?.suffix ? { affixes: categoryAffixes } : {}),
        ...(literalTicks ? { ticks: literalTicks } : {}),
        ...(dateRange ? { range: dateRange } : {}),
        // Column labels may turn to keep a clear link to the bar above,
        // even when the saved figure sets tickangle: 0.
        ...(!horizontal && bars.length ? {} : savedStraightNames(categoryAxis)),
        fullRange: !coordinateAxis && !dateRange && !!categoryAxis.range?.length && categoryAxis.autorange !== true,
        visible: categoryAxis.visible !== false,
        tickLabels: categoryAxis.showticklabels !== false,
        title: titleOf(categoryAxis.title),
      },
    },
    ...(hasSavedHover
      ? {
          'saved-hover-shared': sharedHover,
          'saved-hover': traces.flatMap((t, i) => {
            const xs = vector(horizontal ? t.y : t.x)
            return (t[SAVED_HOVER] || (hasSourceObservations ? Array(xs.length).fill(null) : [])).map((lines, j) => ({
              series: names[i],
              x: xs[j],
              lines,
              roles: t[SAVED_HOVER_ROLES]?.[j],
              ...(t._nativeBounds?.hoverGroups?.[j]?.length ? { groups: t._nativeBounds.hoverGroups[j] } : {}),
            }))
          }),
          'tooltip-total': false,
        }
      : {}),
    ...(hasIntervals
      ? {
          interval: traces.some(t => t._nativeBounds) ? 'band' : 'error',
          lower: 'Lower',
          upper: 'Upper',
          'interval-label': traces.find(t => t._nativeBounds)?._nativeBounds.label,
        }
      : {}),
    ...((bars.length && lines.length) || right.length
      ? {
          bars: names.filter((_, i) => traces[i].type === 'bar'),
          lines: names.filter((_, i) => traces[i].type !== 'bar'),
          stacked: ['stack', 'relative'].includes(mode),
          right: names.filter((_, i) => onSecond(traces[i])),
          'right-fmt': rightUnits.fmt,
          'right-currency': rightUnits.currency,
          'right-label': titleOf(layout[second.key]?.title),
        }
      : {}),
  }
  return {
    attrs,
    dataset: { rows, columns: [base.x, base.y, 'Series', ...(hasIntervals ? ['Lower', 'Upper'] : [])] },
  }
}

const pointModeSupported = trace =>
  trace.mode === 'markers' ||
  (trace.mode === 'markers+text' && trace[SAVED_LABEL_POLICY] === 'adaptive' && !!trace[SAVED_HOVER])

function scatter(traces, layout, base) {
  // Numeric scatter shares saved axis descriptors with Cartesian charts.
  // Each source observation remains a separate point, including duplicate x/y.
  for (const key of ['xaxis', 'yaxis']) {
    const axis = layout[key] || {}
    if (axis.type && axis.type !== 'linear')
      return base.reject('axis.scale', `layout.${key}.type`, 'This scatter axis scale requires Plotly.')
    if (axis.rangemode && !['normal', 'tozero'].includes(axis.rangemode))
      return base.reject('axis.rangemode', `layout.${key}.rangemode`, 'This scatter range mode requires Plotly.')
  }
  const right = traces.findIndex(trace => trace.yaxis && trace.yaxis !== 'y')
  if (right >= 0)
    return base.reject('trace.y_axis', `data[${right}].yaxis`, 'A right axis on a scatter requires Plotly.')
  const rows = []
  const pointReadings = []
  const pointStyles = []
  const colors = []
  let bubbles = false
  const names = new Set()
  for (const [index, trace] of traces.entries()) {
    if (trace.error_y)
      return base.reject('interval.points', `data[${index}].error_y`, 'Uncertainty on scatter points requires Plotly.')
    const xs = vector(trace.x)
    const ys = vector(trace.y)
    if (!xs || !ys || xs.length !== ys.length || !xs.every(numeric) || !ys.every(numeric))
      return base.reject(
        'encoding.values',
        `data[${index}].${xs?.every(numeric) ? 'y' : 'x'}`,
        'Missing, misaligned or nonnumeric readings require Plotly.'
      )
    const sizes = Array.isArray(trace.marker?.size) || trace.marker?.size?.bdata ? vector(trace.marker.size) : null
    if (sizes && (sizes.length !== xs.length || !sizes.every(v => finite(v) && v >= 0)))
      return base.reject('marker.size', `data[${index}].marker.size`, 'These bubble sizes require Plotly.')
    const labelField = trace.hovertext ? 'hovertext' : 'text'
    let labels = labelField === 'text' && trace[SAVED_LABEL_POLICY] === 'adaptive' ? null : trace[labelField]
    if (labels && (!Array.isArray(labels) || labels.length !== xs.length || !labels.every(v => scalar(v) && v !== '')))
      return base.reject('text.point_label', `data[${index}].${labelField}`, 'These point identities require Plotly.')
    if (labels) {
      try {
        labels = labels.map(label => savedPlainText(String(label ?? '')).trim())
      } catch {
        return base.reject(
          'text.point_label',
          `data[${index}].${labelField}`,
          'This point identity needs its original text treatment.'
        )
      }
    }
    const name = seriesName(trace, index, `Series ${index + 1}`, base.reject)
    if (name == null) return null
    const readings =
      trace[SAVED_HOVER] ||
      (trace.hovertemplate
        ? savedHoverContent(trace, base.readingLayout || layout)?.map(point => point?.lines ?? null)
        : null)
    if (trace.hovertemplate && !readings)
      return base.reject(
        'tooltip.template_unsupported',
        `data[${index}].hovertemplate`,
        'This hover template requires Plotly.'
      )
    if (names.has(name))
      return base.reject('series.duplicate_name', `data[${index}].name`, 'Series that share a name require Plotly.')
    names.add(name)
    const color = colorOf(trace, base.palette[index % base.palette.length])
    if (!color) return base.reject('trace.color', `data[${index}].marker.color`, 'This series color requires Plotly.')
    const styles = savedMarkerPointStyles(trace, xs.length, color)
    if (!styles) return base.reject('marker.style', `data[${index}].marker`, 'This marker styling requires Plotly.')
    pointStyles.push(...styles)
    colors.push(color)
    bubbles = bubbles || !!sizes
    xs.forEach((x, i) => {
      pointReadings.push(trace[SAVED_HOVER_DISABLED] ? false : (readings?.[i] ?? null))
      rows.push({
        [base.x]: x,
        [base.y]: ys[i],
        Series: name,
        Label: labels ? labels[i] : name,
        Size: sizes?.[i] ?? 1,
      })
    })
  }
  const unsized = bubbles ? traces.findIndex(t => !Array.isArray(t.marker?.size) && !t.marker?.size?.bdata) : -1
  if (unsized >= 0)
    return base.reject('marker.size', `data[${unsized}].marker.size`, 'Bubbles need sizes on every series.')
  if (rows.length > 10000) return base.reject('encoding.budget', 'data', 'This chart exceeds the native point budget.')
  let fmt = units(
    layout.yaxis,
    traces.map(t => t.hovertemplate)
  )
  let xFmt = units(
    layout.xaxis,
    traces.map(t => t.hovertemplate),
    'x'
  )
  if (!fmt || !xFmt || (fmt.currency && xFmt.currency && fmt.currency !== xFmt.currency)) {
    // Separate saved rulers and complete hover readings already carry each
    // axis' literal units. A single shared currency prop would add a false unit.
    if (!pointReadings.every(readings => readings === false || Array.isArray(readings)))
      return base.reject(
        'format.measure_units',
        fmt ? 'layout.xaxis' : 'layout.yaxis',
        'Different axis units need complete hover readings.'
      )
    fmt = { fmt: 'number' }
    xFmt = { fmt: 'number' }
  }
  const xAxis = savedLinearCoordinateAxis(layout.xaxis, layout.separators, base.reject, 'layout.xaxis', {
    partialRange: true,
  })
  const yAxis = savedLinearCoordinateAxis(layout.yaxis, layout.separators, base.reject, 'layout.yaxis', {
    partialRange: true,
  })
  if (!xAxis || !yAxis) return null
  return {
    attrs: {
      ...base.attrs,
      ...fmt,
      type: bubbles ? 'bubble' : 'scatter',
      orientation: 'v',
      x: base.x,
      y: base.y,
      series: 'Series',
      label: 'Label',
      ...(bubbles ? { size: 'Size' } : {}),
      colors,
      'x-fmt': xFmt.fmt,
      currency: fmt.currency || xFmt.currency,
      density: 'points',
      'saved-axes': { category: xAxis, left: yAxis },
      'saved-point-styles': pointStyles,
      'saved-series-sources': Object.fromEntries([...names].map((name, index) => [name, index])),
      'saved-series-styles': Object.fromEntries(
        traces.map((trace, index) => [[...names][index], savedLegendStyle(trace, layout)])
      ),
      ...(pointReadings.some(value => value != null) ? { 'saved-point-readings': pointReadings } : {}),
    },
    dataset: { rows, columns: [base.x, base.y, 'Series', 'Label', 'Size'] },
  }
}

/**
 * The parts a slice label template prints, as textinfo names them ('label',
 * 'percent', 'label+percent', 'none'), or null for one that reads anything
 * else or puts words between its readings:
 * `%{label}<br>%{percent}`, `<b>%{label}</b>: %{percent:.1%}`.
 */
function sliceTemplateParts(template) {
  if (typeof template !== 'string') return null
  const readings = [...template.matchAll(/%\{([^}]*)\}/g)].map(match => match[1])
  const between = template.replace(/%\{[^}]*\}|<br\s*\/?>|<\/?(?:b|strong)>/gi, '')
  if (!/^[\s\p{P}]*$/u.test(between) || readings.some(r => r !== 'label' && !/^percent(?::\.\d+%)?$/.test(r)))
    return null
  // The ring prints each part once.
  if (new Set(readings.map(r => r.split(':')[0])).size !== readings.length) return null
  const parts = ['label', 'percent'].filter(part => readings.some(r => r.startsWith(part)))
  return parts.join('+') || 'none'
}

function pie(trace, base) {
  const refuse = (code, field, message) => base.reject(code, `data[0].${field}`, message)
  const labels = vector(trace.labels)
  const values = vector(trace.values)
  if (!labels?.length || !labels.every(v => scalar(v) && v !== ''))
    return refuse('pie.labels', 'labels', 'Missing or blank slice labels require Plotly.')
  if (!values || labels.length !== values.length || !values.every(v => finite(v) && v >= 0))
    return refuse('pie.values', 'values', 'Missing, negative or misaligned slice values require Plotly.')
  if (new Set(labels.map(String)).size !== labels.length)
    return refuse('pie.duplicate_label', 'labels', 'Repeated slice labels, which Plotly sums, require Plotly.')
  if (trace.pull) return refuse('pie.pull', 'pull', 'Pulled-out slices require Plotly.')
  // Plotly reads `rotation` as degrees clockwise, 'auto' and any value that
  // is not a number as 0.
  const rotation = (((savedCoordinateNumber(trace.rotation) ?? 0) % 360) + 360) % 360
  if (trace.text?.length) return refuse('text.template_unsupported', 'text', 'Authored slice text requires Plotly.')
  if (trace.hovertext != null) return refuse('tooltip.hover_text', 'hovertext', 'This hover text requires Plotly.')
  // The ring prints shares; a slice's label is the legend's to carry. A
  // text template, which Plotly prints in place of textinfo, may read the
  // same two parts, with nothing but spacing and punctuation between them.
  const textinfo = trace.texttemplate ? sliceTemplateParts(trace.texttemplate) : trace.textinfo || 'percent'
  if (trace.texttemplate && (!textinfo || (textinfo.includes('label') && !base.attrs.legend)))
    return refuse('text.template_unsupported', 'texttemplate', 'This slice label template requires Plotly.')
  if (
    !['none', 'percent', 'label', 'label+percent', 'percent+label'].includes(textinfo) ||
    (textinfo.includes('label') && !base.attrs.legend)
  )
    return refuse('text.info', 'textinfo', 'These slice label parts require Plotly.')
  const hover = savedPartFields(trace, { labels, values, roles: ['label', 'value', 'percent'] })
  if (hover.problem) return refuse(...hover.problem)
  const decimals = typeof trace.texttemplate === 'string' && /%\{percent:\.(\d+)%\}/.exec(trace.texttemplate)?.[1]
  const shareDecimals = decimals ? Number(decimals) : null
  const colors = trace.marker?.colors
  if (
    colors &&
    (!Array.isArray(colors) || colors.length !== labels.length || !colors.every(c => typeof c === 'string'))
  )
    return refuse('pie.colors', 'marker.colors', 'These slice colors require Plotly.')
  const { names, sources, extras } = hover
  // The template's own field names name the dataset columns and the hover
  // rows: the label, the value, the share and each extra reading.
  const x = names.label || 'Category',
    y = names.value || 'Value'
  if (extras.some(extra => !extra.name || extra.name.includes(',')))
    return refuse('tooltip.custom_data', 'customdata', 'An unnamed custom reading requires Plotly.')
  const shown = [x, y, names.percent || 'Share', ...extras.map(extra => extra.name)].map(name =>
    humanizeColumn(name).toLowerCase()
  )
  if (new Set(shown).size !== shown.length)
    return refuse('tooltip.duplicate_label', 'hovertemplate', 'Two hover readings under one name require Plotly.')
  const fmt = units({}, sources.value || [], 'value')
  // Each extra reads in its own units and at the decimals its own format fixes.
  const extraUnits = extras.map(extra => units({}, [extra.source], 'value'))
  const extraDecimals = extras.map(extra => figureDecimals(extra.source))
  const currencies = new Set([fmt, ...extraUnits].map(style => style?.currency).filter(Boolean))
  if (!fmt || extraUnits.includes(null) || extraDecimals.includes(false) || currencies.size > 1)
    return refuse('format.measure_units', 'hovertemplate', 'These slice value units require Plotly.')
  const fixed = extras.flatMap((extra, i) => (extraDecimals[i] == null ? [] : [[extra.name, extraDecimals[i]]]))
  const order = labels.map((_, i) => i)
  if (trace.sort !== false) order.sort((a, b) => values[b] - values[a])
  const { palette, attrs: grown } = dealtPalette(
    savedColorway(base.layout, 'pie'),
    base.layout.extendpiecolors === false ? 0 : labels.length
  )
  // Plotly deals its colours in drawing order, to the slices without their own.
  let dealt = 0
  return {
    attrs: {
      ...base.attrs,
      ...fmt,
      // An extra reading's currency is the only one the card can print it in.
      ...(currencies.size ? { currency: [...currencies][0] } : {}),
      type: 'pie',
      x,
      y,
      ...(names.percent ? { 'share-label': names.percent } : {}),
      ...(extras.length
        ? {
            'tooltip-extra': extras
              .map((extra, i) => (extraUnits[i].fmt === 'number' ? extra.name : `${extra.name}:${extraUnits[i].fmt}`))
              .join(','),
          }
        : {}),
      ...(fixed.length ? { 'saved-extra-decimals': Object.fromEntries(fixed) } : {}),
      donut: !!trace.hole,
      ...(trace.hole > 0 ? { 'saved-hole': trace.hole } : {}),
      'show-values': ['none', 'label'].includes(textinfo) ? false : 'auto',
      // A template's `%{percent:.1%}` prints every share at its decimals.
      ...(shareDecimals != null ? { 'saved-share-decimals': shareDecimals } : {}),
      sort: 'none',
      // Plotly runs a pie counterclockwise unless it is told otherwise, and
      // coerces any other value to that default.
      'saved-direction': trace.direction === 'clockwise' ? 'clockwise' : 'counterclockwise',
      ...(rotation ? { 'saved-rotation': rotation } : {}),
      colors: order.map(i => colors?.[i] || palette[dealt++ % palette.length]),
      ...grown,
    },
    dataset: {
      rows: order.map(i => ({
        [x]: labels[i],
        [y]: values[i],
        ...Object.fromEntries(extras.map(extra => [extra.name, extra.cells[i]])),
      })),
      columns: [x, y, ...extras.map(extra => extra.name)],
    },
  }
}

function waterfall(trace, base) {
  const refuse = (code, field, message) => base.reject(code, `data[0].${field}`, message)
  const xs = vector(trace.x),
    ys = vector(trace.y)
  if (trace.orientation === 'h')
    return refuse('waterfall.orientation', 'orientation', 'A horizontal waterfall requires Plotly.')
  if (trace.base) return refuse('bar.base', 'base', 'An offset waterfall base requires Plotly.')
  if (!xs?.length || !xs.every(scalar))
    return refuse('encoding.coordinates', 'x', 'Missing or nonscalar waterfall steps require Plotly.')
  if (xs.length > 60) return refuse('encoding.budget', 'x', 'This waterfall exceeds the native step budget.')
  if (!ys || xs.length !== ys.length || !ys.every(finite))
    return refuse('encoding.values', 'y', 'Missing, misaligned or nonnumeric readings require Plotly.')
  if (new Set(xs.map(String)).size !== xs.length)
    return refuse('encoding.duplicate_category', 'x', 'Repeated waterfall steps require Plotly.')
  const roles = trace.measure ?? xs.map(() => 'relative')
  if (
    !Array.isArray(roles) ||
    roles.length !== xs.length ||
    roles.some(role => !['relative', 'absolute', 'total'].includes(role))
  )
    return refuse('waterfall.measure', 'measure', 'These waterfall step roles require Plotly.')
  if ((trace.text?.length || trace.texttemplate) && trace.textposition !== 'none' && !trace[SAVED_LABELS])
    return refuse(
      'text.template_unsupported',
      trace.texttemplate ? 'texttemplate' : 'text',
      'These waterfall labels require Plotly.'
    )
  if (trace.hovertext != null && !trace[SAVED_HOVER])
    return refuse('tooltip.hover_text', 'hovertext', 'This hover text requires Plotly.')
  const xaxis = base.layout.xaxis || {},
    yaxis = base.layout.yaxis || {}
  if (xaxis.type !== 'category' && xs.some(value => savedCoordinateNumber(value) != null || parseTime(value) != null))
    return base.reject(
      'axis.auto_type',
      'layout.xaxis',
      'Numeric or dated waterfall coordinates require Plotly to preserve their spacing.'
    )
  const axisProblem = [
    [xaxis.type && xaxis.type !== 'category', 'axis.scale', 'layout.xaxis.type'],
    [xaxis.autorange === 'reversed', 'axis.autorange', 'layout.xaxis.autorange'],
    [yaxis.type && yaxis.type !== 'linear', 'axis.scale', 'layout.yaxis.type'],
    [yaxis.rangemode && !['normal', 'tozero'].includes(yaxis.rangemode), 'axis.rangemode', 'layout.yaxis.rangemode'],
    [
      xaxis.rangemode && !['normal', 'tozero', 'nonnegative'].includes(xaxis.rangemode),
      'axis.rangemode',
      'layout.xaxis.rangemode',
    ],
    [xaxis.categoryorder && xaxis.categoryorder !== 'trace', 'axis.category_order', 'layout.xaxis.categoryorder'],
    [xaxis.categoryarray?.length, 'axis.category_order', 'layout.xaxis.categoryarray'],
    [xaxis.tickprefix, 'axis.tick_labels', 'layout.xaxis.tickprefix'],
    [xaxis.ticksuffix, 'axis.tick_labels', 'layout.xaxis.ticksuffix'],
    [xaxis.tickformat, 'axis.number_format', 'layout.xaxis.tickformat'],
    [xaxis.tickvals != null, 'axis.tick_labels', 'layout.xaxis.tickvals'],
  ].find(([problem]) => problem)
  if (axisProblem) return base.reject(axisProblem[1], axisProblem[2], 'This waterfall axis setting requires Plotly.')
  const format = savedCartesianUnits(
    yaxis,
    trace[SAVED_HOVER] ? [] : [{ value: trace.hovertemplate, path: 'data[0].hovertemplate' }],
    'y',
    {
      hasAuthoredReadings: !!trace[SAVED_HOVER],
      axisPath: 'layout.yaxis',
    }
  )
  const fmt = format.style
  if (!fmt) {
    for (const path of format.paths)
      base.reject('format.measure_units', path, 'These waterfall readings require their original unit treatment.')
    return null
  }
  const left = savedLinearCoordinateAxis(yaxis, base.layout.separators, base.reject, 'layout.yaxis')
  if (!left) return null
  const rows = xs.map((x, i) => ({
    Category: x,
    Value: ys[i],
    Role: { relative: 'delta', absolute: 'total', total: 'subtotal' }[roles[i]],
  }))
  const steps = waterfallSteps(rows, { x: 'Category', y: 'Value', role: 'Role' }).steps
  if (steps.some(step => !finite(step.start) || !finite(step.end)))
    return refuse('encoding.values', 'y', 'These waterfall totals exceed native numeric precision.')
  return {
    attrs: {
      ...base.attrs,
      ...fmt,
      // A saved waterfall keeps the key and the fitting step values it has
      // always drawn: the base's `legend` and `show-values` answer for a
      // figure's traces, not for the kit's Increase/Decrease/Total key.
      legend: 'auto',
      'show-values': 'auto',
      type: 'waterfall',
      x: 'Category',
      'x-type': 'category',
      y: 'Value',
      role: 'Role',
      'saved-axes': {
        category: {
          categories: xs,
          visible: xaxis.visible !== false,
          tickLabels: xaxis.showticklabels !== false,
          title: titleOf(xaxis.title),
          ...savedStraightNames(xaxis),
        },
        left,
      },
      ...(trace[SAVED_LABELS]
        ? {
            'saved-labels': { Value: trace[SAVED_LABELS].map((label, index) => [index, label]) },
            'saved-label-policy': { Value: trace[SAVED_LABEL_POLICY] || 'strict' },
          }
        : {}),
      ...(trace[SAVED_HOVER] || trace[SAVED_HOVER_DISABLED]
        ? {
            'saved-point-readings': xs.map((_, i) => (trace[SAVED_HOVER_DISABLED] ? false : trace[SAVED_HOVER][i])),
          }
        : {}),
    },
    dataset: { rows, columns: ['Category', 'Value', 'Role'] },
  }
}

// The native donut's hole already reads the total, so one centred note
// stating it, in the slices' own currency, is not drawn twice.
function totalDonutCenter(trace, annotations, attrs) {
  if (trace?.type !== 'pie' || !trace.hole || annotations.length !== 1) return false
  const note = annotations[0]
  if (note.xref !== 'paper' || note.yref !== 'paper' || note.x !== 0.5 || note.y !== 0.5 || note.showarrow !== false)
    return false
  const label = text(note.text)
  const number = label.replace(/total|revenue/gi, '').replace(/[$£€¥,\s]/g, '')
  const values = vector(trace.values)
  const currency = { $: 'USD', '£': 'GBP', '€': 'EUR', '¥': 'JPY' }[label.match(/[$£€¥]/)?.[0]]
  if (currency && (attrs.fmt !== 'currency' || attrs.currency !== currency)) return false
  return (
    /^[0-9]+(?:\.[0-9]+)?$/.test(number) &&
    values?.every(finite) &&
    Math.abs(Number(number) - values.reduce((a, b) => a + b, 0)) < 0.005
  )
}

function savedLayout(figure) {
  const rawLayout = figure.layout || {}
  const template = rawLayout.template || {}
  const layout = { ...template.layout, ...rawLayout }
  // Standard templates carry defaults for unused polar, geo and 3D plots.
  // Supported traces use x/y; an explicit extra layout or trace reference
  // still retains Plotly through the normal coordinate-system guards.
  for (const key of Object.keys(template.layout || {}))
    if (extraCoordinateSystem(key) && !Object.hasOwn(rawLayout, key)) delete layout[key]
  for (const axis of ['xaxis', 'yaxis', 'yaxis2']) {
    layout[axis] = savedAxisDefaults(template.layout?.[axis], rawLayout[axis])
  }
  // Standard templates provide annotation style defaults, not extra notes.
  // Resolve them before validating each effective annotation. Named template
  // items still use Plotly's array matching and retain its original renderer.
  const defaults = template.layout?.annotationdefaults
  if (
    defaults &&
    typeof defaults === 'object' &&
    !Array.isArray(defaults) &&
    Array.isArray(layout.annotations) &&
    layout.annotations.length <= 32
  ) {
    layout.annotations = layout.annotations.map(note => {
      if (!note || typeof note !== 'object' || Array.isArray(note)) return note
      // Plotly retries template defaults for null fields. Invalid non-null
      // values remain for the typed annotation guards to reject.
      const supplied = Object.fromEntries(Object.entries(note).filter(([, value]) => value != null))
      const font = supplied.font
      return {
        ...defaults,
        ...supplied,
        ...(font && (typeof font !== 'object' || Array.isArray(font))
          ? { font }
          : defaults.font || font
            ? {
                font: {
                  ...defaults.font,
                  ...Object.fromEntries(Object.entries(font || {}).filter(([, value]) => value != null)),
                },
              }
            : {}),
      }
    })
    const resolvedTemplate = { ...template.layout }
    delete resolvedTemplate.annotationdefaults
    layout.template = { ...template, layout: resolvedTemplate }
  }
  return withSavedShapeDefaults(layout)
}

function nativeFigureParts(figure, layout) {
  const numericScatter =
    figure.data.every(
      trace => trace?.mode === 'markers' && (!trace.type || ['scatter', 'scattergl'].includes(trace.type))
    ) && !categoricalMarkers(figure.data, layout)
  const template = figure.layout?.template || {}
  const counts = {}
  const inheritedTraces = figure.data.map((trace, index) => {
    if (!trace || typeof trace !== 'object') return trace
    const type = trace.type || 'scatter'
    const defaults = template.data?.[type] || []
    const slot = counts[type] || 0
    counts[type] = slot + 1
    const defaultSlot = defaults.length ? slot % defaults.length : null
    const inherited = defaults[defaultSlot] || {}
    const merged = { ...inherited, ...trace, [traceOrigin]: { index, defaultSlot, type } }
    // Plotly retries template defaults for null readings and identity fields.
    // Explicit empty strings and other non-null overrides remain authored.
    for (const key of type === 'heatmap' ? Object.keys(inherited) : nullTraceDefaults)
      if (trace[key] == null && inherited[key] != null) merged[key] = inherited[key]
    return merged
  })
  // Readings need the source axis type before applying implicit formats. Keep
  // that resolution separate from geometric domains and matched-axis layout.
  const readingLayout = { ...layout },
    readingAxes = new Set()
  for (const trace of inheritedTraces) {
    if (!['bar', 'waterfall', 'funnel', 'scatter', 'scattergl'].includes(trace?.[traceOrigin]?.type)) continue
    for (const token of ['x', 'y']) {
      const ref = trace[token + 'axis'] ?? token
      if (typeof ref !== 'string' || !new RegExp(`^${token}(?:[2-9]|[1-9][0-9]+)?$`).test(ref)) continue
      const key = `${token}axis${ref.slice(1)}`
      if (readingAxes.has(key)) continue
      const value = trace[token]
      if (value == null || (Array.isArray(value) && !value.length) || value?.bdata === '') continue
      readingAxes.add(key)
      const axis = savedAxisDefaults(
        layout.template?.layout?.[key] || layout.template?.layout?.[token + 'axis'],
        layout[key]
      )
      if (axis.type != null && axis.type !== '-') {
        readingLayout[key] = axis
        continue
      }
      const bounded = Array.isArray(value)
        ? value.length <= 10000
        : typeof value?.bdata === 'string' &&
          value.bdata.length <= Math.ceil((10000 * 8) / 3) * 4 + 16 &&
          (value.shape == null ||
            (['string', 'number'].includes(typeof value.shape) && /^\d+$/.test(String(value.shape))))
      const coordinates = bounded ? vector(value) : null
      if (!coordinates) continue
      const type = savedAutomaticAxisType(coordinates, axis, layout)
      if (type) readingLayout[key] = { ...axis, type }
    }
  }
  const resolvedTraces = inheritedTraces.map((prepared, index) => {
    if (!prepared || typeof prepared !== 'object') return prepared
    const { type, defaultSlot } = prepared[traceOrigin],
      trace = figure.data[index],
      inherited = template.data?.[type]?.[defaultSlot] || {}
    const merged =
      type === 'funnel' ? prepareSavedFunnel(prepared, layout, inherited) : prepareSavedHoverInfo(prepared, index)
    if (merged[SAVED_FUNNEL_FAILURE]) return merged
    const hasNameReading = value =>
      typeof value === 'string' && value.length <= 1024 && /%\{fullData\.name\}/.test(value)
    if (
      merged.name == null &&
      [merged.hovertemplate, merged.texttemplate].some(value =>
        Array.isArray(value) ? value.length <= 10000 && value.some(hasNameReading) : hasNameReading(value)
      )
    )
      merged.name = `trace ${index}`
    if (['scatter', 'scattergl'].includes(type) && typeof merged.mode === 'string') {
      const modes = merged.mode.split('+')
      if (modes.every(mode => ['lines', 'markers', 'text'].includes(mode)) && new Set(modes).size === modes.length)
        merged.mode = ['lines', 'markers', 'text'].filter(mode => modes.includes(mode)).join('+')
    }
    if (['scatter', 'scattergl'].includes(type) && !merged.stackgroup) delete merged.orientation
    for (const key of ['line', 'marker']) merged[key] = { ...inherited[key], ...trace[key] }
    for (const key of nullMarkerDefaults)
      if (merged.marker[key] == null && inherited.marker?.[key] != null) merged.marker[key] = inherited.marker[key]
    if (['bar', 'waterfall', 'funnel', 'scatter', 'scattergl'].includes(type)) {
      const measure = vector(merged.orientation === 'h' ? merged.x : merged.y)
      if (
        !numericScatter &&
        !merged[SAVED_HOVER_DISABLED] &&
        (merged.hovertemplate == null || merged.hovertemplate === '') &&
        measure?.length <= 10000 &&
        (hasAuthoredText(merged.text) || hasAuthoredText(merged.hovertext))
      ) {
        merged[SAVED_HOVER_SOURCE] = hasAuthoredText(merged.hovertext) ? 'hovertext' : 'text'
        try {
          merged.hovertext = savedDefaultHoverText(merged, measure.length)
          merged.hovertemplate = `%{${merged.orientation === 'h' ? 'x' : 'y'}}<br>%{hovertext}<extra></extra>`
        } catch {
          merged[SAVED_HOVER_FAILURE] = merged[SAVED_HOVER_SOURCE]
        }
      }
      const visibleText = ['bar', 'waterfall', 'funnel'].includes(type)
        ? merged.textposition !== 'none'
        : typeof merged.mode === 'string' && merged.mode.split('+').includes('text')
      if (visibleText && (merged.texttemplate || hasAuthoredText(merged.text))) {
        const result = savedPointLabels(merged, readingLayout)
        if (result.labels) merged[SAVED_LABELS] = result.labels
        else merged[SAVED_LABEL_FAILURE] = result.field
      }
    }
    if (merged[SAVED_HOVER_DISABLED]) merged.hovertext = undefined
    if (inherited.marker?.line || trace.marker?.line) {
      merged.marker.line = { ...inherited.marker?.line, ...trace.marker?.line }
      for (const key of ['width', 'color'])
        if (merged.marker.line[key] == null && inherited.marker?.line?.[key] != null)
          merged.marker.line[key] = inherited.marker.line[key]
    }
    for (const key of ['error_x', 'error_y']) {
      if (!inherited[key] && !trace[key]) continue
      const error = { ...inherited[key], ...trace[key] }
      // Plotly's visible default comes from the trace's error data, not a
      // template's color/width defaults. Explicit visibility still applies.
      const authored = trace[key]
      const hasData = authored?.array !== undefined || authored?.value !== undefined || authored?.type === 'sqrt'
      const coercedVisibility = Object.hasOwn(error, 'visible') && typeof error.visible !== 'boolean'
      if (!coercedVisibility && (error.visible === false || (error.visible == null && !hasData))) delete merged[key]
      else {
        if (!Object.hasOwn(error, 'type')) error.type = Object.hasOwn(authored || {}, 'array') ? 'data' : 'percent'
        if (!Object.hasOwn(error, 'symmetric'))
          error.symmetric = !Object.hasOwn(authored || {}, error.type === 'data' ? 'arrayminus' : 'valueminus')
        merged[key] = error
      }
    }
    if (type === 'indicator') {
      for (const key of ['number', 'delta']) merged[key] = { ...inherited[key], ...trace[key] }
      merged.number.font = { ...inherited.number?.font, ...trace.number?.font }
      for (const direction of ['increasing', 'decreasing'])
        merged.delta[direction] = { ...inherited.delta?.[direction], ...trace.delta?.[direction] }
      if (typeof inherited.title === 'object' && typeof trace.title === 'object')
        merged.title = { ...inherited.title, ...trace.title }
    }
    if (
      merged.hovertemplate != null &&
      typeof merged.hovertemplate !== 'string' &&
      !(Array.isArray(merged.hovertemplate) && ['bar', 'waterfall', 'funnel', 'scatter', 'scattergl'].includes(type))
    )
      return merged
    const normalized =
      type === 'heatmap'
        ? prepareHeatmapTrace(merged, layout)
        : withoutRedundantHoverData(merged, layout.barnorm ? (trace.orientation === 'h' ? 'x' : 'y') : null)
    // The legend's title names the column a colour, symbol or dash encodes,
    // as Express's `region=North` line does beside the series' own name.
    // A second x axis names a reading only as a top value axis (overlaying
    // x); in a grid it is another panel's axis, and the panel's own pass
    // reads its title.
    const represented = [
      normalized.name,
      titleOf(layout.xaxis.title),
      titleOf(layout.yaxis.title),
      titleOf(layout.yaxis2.title),
      titleOf(layout.xaxis2?.overlaying === 'x' ? layout.xaxis2.title : null),
      titleOf(layout.legend?.title),
    ]
    // Only coordinates and an unformatted series identity are represented by
    // ordinary native hover. Every other source token needs its own reading.
    const extraHoverReading =
      typeof normalized.hovertemplate === 'string' &&
      [...normalized.hovertemplate.matchAll(/%\{([^}|:]+)([^}]*)\}/g)].some(
        ([, field, format]) => field !== 'x' && field !== 'y' && (field !== 'fullData.name' || Boolean(format))
      )
    let richHover =
      type === 'waterfall' ||
      normalized[SAVED_HOVER_SOURCE] === 'hoverinfo' ||
      Array.isArray(normalized.hovertemplate) ||
      normalized.customdata ||
      (layout.separators && layout.separators !== '.,') ||
      extraHoverReading ||
      !hoverLabelsSupported(normalized.hovertemplate, represented)
    if (['bar', 'waterfall', 'funnel', 'scatter', 'scattergl'].includes(type) && normalized.hovertemplate) {
      if (!Array.isArray(normalized.hovertemplate)) {
        const token = normalized.orientation === 'h' ? 'x' : 'y'
        const axis = layout[`${token}axis${normalized[`${token}axis`]?.slice(1) || ''}`]
        const measureUnits = units(axis, [normalized.hovertemplate], token)
        // Explicit coordinate formats do not inherit the axis' scale or affixes.
        // Preserve a raw reading beside a ratio/currency axis rather than rescaling it.
        const explicit = new RegExp(`%\\{${token}[:|]`).test(normalized.hovertemplate)
        const hoverUnits = explicit ? units({}, [normalized.hovertemplate], token) : measureUnits
        if (!measureUnits || (hoverUnits && !same(measureUnits, hoverUnits))) richHover = true
        // A coordinate alias may still carry a unit in its authored field,
        // for example "Change (pp): ...". A plain numeric formatter cannot
        // retain that context merely because its words occur in an axis title.
        if (normalized[SAVED_HOVER_ORIGINAL_TEMPLATE] && measureUnits?.fmt === 'number') {
          const measurePattern = new RegExp(`%\\{${token}(?:[:|][^}]*)?\\}`)
          const fields = plainPlotlyText(normalized.hovertemplate.replace(/<extra>[\s\S]*?<\/extra>/gi, '')).split('\n')
          const countLabel = titleOf(axis.title)
            .replace(/[\s:;]/g, '')
            .toLowerCase()
          if (
            fields.some(field => {
              const context = field.replace(/%\{[^}]*\}/g, '')
              const representedCount =
                countLabel.includes('#') && context.replace(/[\s:;]/g, '').toLowerCase() === countLabel
              return measurePattern.test(field) && /[\p{L}°]/u.test(context) && !representedCount
            })
          )
            richHover = true
        }
      }
      const hover = savedHoverContent(normalized, readingLayout)
      if (!hover) normalized[SAVED_HOVER_FAILURE] = normalized[SAVED_HOVER_SOURCE] || 'hovertemplate'
      else if (richHover) {
        normalized[SAVED_HOVER] = hover.map(point => point?.lines ?? null)
        normalized[SAVED_HOVER_ROLES] = hover.map(point => point?.roles ?? null)
      }
    }
    if (normalized[SAVED_LABELS] && !normalized[SAVED_HOVER_FAILURE] && !normalized[SAVED_HOVER_DISABLED]) {
      const hover = adaptiveLabelHover(normalized, readingLayout, normalized[SAVED_LABELS])
      if (hover) {
        normalized[SAVED_LABEL_POLICY] = 'adaptive'
        normalized[SAVED_HOVER] = hover.map(point => point?.lines ?? null)
        normalized[SAVED_HOVER_ROLES] = hover.map(point => point?.roles ?? null)
      }
    }
    // Its readings settled, a funnel is horizontal bars to the adapter.
    return type === 'funnel' ? { ...normalized, type: 'bar' } : normalized
  })
  const normalized = prepareMarkerColorScales(resolvedTraces, figure, layout)
  // A funnel the kit cannot draw still lies on bar axes: its own reason, not
  // its hidden value axis, is why it stays in Plotly.
  const cartesianAxes = normalized.every(t => !t.type || ['bar', 'funnel', 'scatter', 'scattergl'].includes(t.type))
  const waterfallAxes =
    normalized.length === 1 && normalized[0].type === 'waterfall' && normalized[0].orientation !== 'h'
  const heatmapAxes = normalized.length === 1 && normalized[0].type === 'heatmap'
  const horizontal = savedHorizontalCartesian(normalized, layout, vector)
  const numericScatterAxes =
    cartesianAxes && normalized.every(pointModeSupported) && !categoricalMarkers(normalized, layout) && !horizontal
  return {
    source: figure,
    layout,
    readingLayout,
    normalized,
    cartesianAxes,
    waterfallAxes,
    heatmapAxes,
    axisOptions: cartesianAxes
      ? {
          // Value ranges compile into numeric axis descriptors. Category
          // ranges are checked against the complete source categories above.
          xaxis: {
            visibility: true,
            range: true,
            reversedRange: true,
            dateRange: !horizontal,
            log: horizontal && logPointsSupported(normalized, layout, true),
            partialRange: numericScatterAxes || (horizontal && layout.xaxis?.type !== 'log'),
          },
          yaxis: {
            visibility: true,
            range: true,
            reversedRange: true,
            log: !horizontal && !numericScatterAxes && logPointsSupported(normalized, layout),
            partialRange: !horizontal && layout.yaxis?.type !== 'log',
          },
          yaxis2: { visibility: !horizontal, range: !horizontal, reversedRange: true, partialRange: !horizontal },
          // A horizontal chart's top axis (topValueAxis), as yaxis2 is an
          // upright chart's right one.
          xaxis2: { visibility: horizontal, range: horizontal, reversedRange: true, partialRange: horizontal },
        }
      : waterfallAxes
        ? { xaxis: { visibility: true }, yaxis: { visibility: true, range: true, reversedRange: true } }
        : heatmapAxes
          ? { xaxis: { visibility: true }, yaxis: { visibility: true } }
          : {},
    diagnostics: [],
  }
}

function compileSavedFigure(parts) {
  const { layout, normalized } = parts
  const metric = normalized.length === 1 && normalized[0].type === 'indicator'
  // Folding confidence boundaries into their interval would hide an unreadable
  // boundary template from the gate, so such a figure keeps every trace.
  const traces = normalized.some(unreadableHoverTemplate) ? undefined : withIntervals(normalized, parts.readingLayout)
  parts.traces = traces
  const horizontal = savedHorizontalCartesian(traces || normalized, layout, vector)
  // A chart of points on numeric axes, which the native scatter draws.
  const points =
    (traces || normalized).every(
      t => pointModeSupported(t) && (!t.type || ['scatter', 'scattergl'].includes(t.type))
    ) &&
    !categoricalMarkers(traces || normalized, layout) &&
    !horizontal
  const problems = nativeFigureProblems(parts, {
    metric,
    horizontal,
    points,
    ticksSupported:
      parts.cartesianAxes || parts.waterfallAxes || parts.heatmapAxes ? ticksSupported : legacyTicksSupported,
  })
  if (problems.length) {
    parts.diagnostics.push(...problems)
    return null
  }
  const rawTitle = titleOf(layout.title)
  const [title, ...rest] = rawTitle.split('\n')
  // Dealt by saved trace: a folded band's boundaries still hold their slots.
  const { palette, attrs: grown } = dealtPalette(savedColorway(layout), normalized.length)
  const base = {
    source: parts.source,
    reject(code, path, message) {
      // Adapters index the folded traces; a diagnostic names the saved trace.
      const saved = path.replace(/^data\[(\d+)\]/, (_, i) => `data[${traces[i]?.[traceOrigin]?.index ?? i}]`)
      parts.diagnostics.push(nativeProblem(code, saved, message))
      return null
    },
    attrs: {
      title,
      top: 0,
      legend: savedLegendShown(layout, traces),
      'show-values': false,
      height: 320,
      ...grown,
      ...(layout[READING_LOCALE] ? { 'saved-locale': layout[READING_LOCALE] } : {}),
    },
    palette,
    layout,
    readingLayout: parts.readingLayout,
    x: titleOf((horizontal ? layout.yaxis : layout.xaxis)?.title) || 'Category',
    y: titleOf((horizontal ? layout.xaxis : layout.yaxis)?.title) || 'Value',
  }
  if (!metric) {
    // Axis titles become native dataset columns beside the private Series,
    // Label, Size and interval columns, so they must stay distinct.
    const [categoryAxis, valueAxis] = horizontal ? ['yaxis', 'xaxis'] : ['xaxis', 'yaxis']
    if (base.x === base.y)
      return base.reject(
        'axis.duplicate_title',
        `layout.${titleOf(layout[categoryAxis]?.title) ? categoryAxis : valueAxis}.title`,
        'Identical axis titles require Plotly.'
      )
    const reserved = [
      [categoryAxis, base.x],
      [valueAxis, base.y],
    ].find(([, name]) => ['Series', 'Label', 'Size', 'Lower', 'Upper'].includes(name))
    if (reserved)
      return base.reject(
        'axis.reserved_title',
        `layout.${reserved[0]}.title`,
        'An axis titled Series, Label, Size, Lower or Upper requires Plotly.'
      )
  }
  let result = null
  if (metric) result = compileMetric(traces[0], base)
  else if (traces.length === 1 && traces[0].type === 'pie') result = pie(traces[0], base)
  else if (traces.length === 1 && traces[0].type === 'waterfall') result = waterfall(traces[0], base)
  else if (traces.length === 1 && traces[0].type === 'heatmap') result = compileHeatmap(traces[0], base)
  else if (traces.length === 1 && traces[0].type === 'treemap') result = compileTreemap(traces[0], base)
  else if (points) result = scatter(traces, layout, base)
  else result = cartesian(traces, layout, base)
  if (!result) return null
  const colorRuler = savedMarkerColorRuler(traces, layout, base.reject)
  if (colorRuler === null) return null
  if (colorRuler) result.attrs['saved-color-ruler'] = colorRuler
  const references = savedReferenceShapes(layout, result, base.reject)
  if (!references) return null
  const annotations = totalDonutCenter(traces[0], layout.annotations || [], result.attrs)
    ? { children: [], captions: [] }
    : savedAnnotations(layout, result, base.reject)
  if (!annotations) return null
  if (annotations.cellReadings) result.attrs['saved-cell-readings'] = annotations.cellReadings
  // The title's own subtitle and the notes the figure keeps outside its plot
  // (footnotes) reach an export apart; the card reads them as one line. An
  // interval's label is not among them: the band's own caption under the
  // plot is its key, in the card and in the image.
  const subtitle = [...rest, title && result.metricTitle !== title ? result.metricTitle : '']
    .filter(Boolean)
    .join(' · ')
  return {
    ...result,
    attrs: { ...result.attrs, 'export-subtitle': subtitle, 'export-captions': annotations.captions },
    dataset: {
      ...result.dataset,
      columns: result.dataset.columns.map(column => (typeof column === 'string' ? { name: column } : column)),
    },
    title: title || result.metricTitle,
    subtitle: [subtitle, ...annotations.captions].filter(Boolean).join(' · '),
    children: [...references, ...annotations.children],
  }
}

// Resolve a diagnostic against the original trace or its inherited defaults.
// Its data[i] already names the saved trace, whichever list the rule read.
function diagnosticSourcePath(figure, parts, path) {
  const trace = /^data\[(\d+)\]/.exec(path)
  if (trace) {
    const origin = parts.normalized[Number(trace[1])]?.[traceOrigin]
    if (!origin) return path
    const suffix = path.slice(trace[0].length)
    const keys = suffix.split('.').filter(Boolean)
    const property = value => keys.reduce((current, key) => current?.[key], value)
    const own = property(figure.data[origin.index])
    const inherited = property(figure.layout?.template?.data?.[origin.type]?.[origin.defaultSlot])
    const inheritedMarker =
      keys[0] === 'marker' &&
      ((keys.length === 2 && nullMarkerDefaults.includes(keys[1])) ||
        (keys.length === 3 && keys[1] === 'line' && ['width', 'color'].includes(keys[2])))
    const prefix =
      (own === undefined ||
        ((origin.type === 'heatmap' || nullTraceDefaults.includes(keys[0]) || inheritedMarker) && own === null)) &&
      inherited != null
        ? `layout.template.data.${origin.type}[${origin.defaultSlot}]`
        : `data[${origin.index}]`
    return prefix + suffix
  }
  const axis = /^layout\.([xy]axis\d*)\.(\w+)/.exec(path)
  if (
    axis &&
    (figure.layout?.[axis[1]]?.[axis[2]] === undefined ||
      (figure.layout?.[axis[1]]?.[axis[2]] === null && figure.layout?.template?.layout?.[axis[1]]?.[axis[2]] != null))
  )
    return path.replace('layout.', 'layout.template.layout.')
  const field = /^layout\.(\w+)$/.exec(path)
  if (field && figure.layout?.[field[1]] === undefined && figure.layout?.template?.layout?.[field[1]] != null)
    return path.replace('layout.', 'layout.template.layout.')
  const item = /^layout\.(annotations|shapes)\[(\d+)\]\.(.+)$/.exec(path)
  if (item) {
    const defaults = item[1] === 'annotations' ? 'annotationdefaults' : 'shapedefaults'
    const keys = item[3].split('.')
    const property = value => keys.reduce((current, key) => current?.[key], value)
    if (
      property(figure.layout?.[item[1]]?.[Number(item[2])]) == null &&
      property(figure.layout?.template?.layout?.[defaults]) !== undefined
    )
      return `layout.template.layout.${defaults}.${item[3]}`
  }
  const container = /^layout\.(shapes|annotations)(?:\[|\.)/.exec(path)
  if (
    container &&
    figure.layout?.[container[1]] === undefined &&
    figure.layout?.template?.layout?.[container[1]] != null
  )
    return path.replace('layout.', 'layout.template.layout.')
  return path
}

/** A JSON-serializable decision shared by viewers, exports and authoring feedback. */
export function compileNativeAnswerChart(figure, readingStyle = null) {
  figure = withReadingStyle(figure, readingStyle || {})
  const contractVersion = NATIVE_ANSWER_CONTRACT_VERSION
  const fallback = diagnostics => ({
    contractVersion,
    renderer: 'plotly',
    chart: null,
    diagnostics: diagnostics.map(problem => ({ ...problem, sourcePath: problem.sourcePath || problem.path })),
  })
  try {
    if (!figure || !Array.isArray(figure.data) || !figure.data.length)
      return fallback([nativeProblem('input.figure', 'data', 'A figure needs a nonempty Plotly trace array.')])
    const record = value => value && typeof value === 'object' && !Array.isArray(value)
    if (figure.layout != null && !record(figure.layout))
      return fallback([nativeProblem('input.layout', 'layout', 'A layout must be an object.')])
    if (figure.layout?.template != null && !record(figure.layout.template))
      return fallback([nativeProblem('input.template', 'layout.template', 'A saved template must be an object.')])
    const invalid = figure.data.findIndex(trace => !trace || typeof trace !== 'object' || Array.isArray(trace))
    if (invalid >= 0) return fallback([nativeProblem('input.trace', `data[${invalid}]`, 'A trace must be an object.')])
    const supportedTypes = new Set([
      'bar',
      'scatter',
      'scattergl',
      'pie',
      'waterfall',
      'funnel',
      'heatmap',
      'treemap',
      'indicator',
    ])
    // A funnel draws natively beside nothing but funnels.
    const funnels = funnelFigure(figure.data)
    const unsupportedType = figure.data.findIndex(
      trace => !supportedTypes.has(trace.type || 'scatter') || (trace.type === 'funnel' && !funnels)
    )
    if (unsupportedType >= 0)
      return fallback([
        nativeProblem(
          'trace.family',
          `data[${unsupportedType}].type`,
          'This trace family requires Plotly. The original figure is retained.'
        ),
      ])
    if (figure.frames?.length)
      return fallback([nativeProblem('interaction.animation', 'frames', 'Animation frames require Plotly.')])
    const rawLayout = figure.layout || {},
      templateLayout = rawLayout.template?.layout || {}
    for (const key of new Set([...Object.keys(templateLayout), ...Object.keys(rawLayout)])) {
      if (key !== 'title' && !/^[xy]axis\d*$/.test(key)) continue
      const inherited = key === 'title' ? !Object.hasOwn(rawLayout, key) : !Object.hasOwn(rawLayout[key] || {}, 'title')
      const owner = inherited ? templateLayout : rawLayout
      const title = key === 'title' ? owner[key] : owner[key]?.title
      const rawTitle = typeof title === 'string' ? title : title?.text
      const path = `layout.${key}${key === 'title' ? '' : '.title'}${typeof title === 'string' ? '' : '.text'}`
      const sourcePath = inherited ? path.replace('layout.', 'layout.template.layout.') : path
      if (typeof rawTitle === 'string' && rawTitle.length > 1024)
        return fallback([
          { ...nativeProblem('text.budget', path, 'This title exceeds the native text budget.'), sourcePath },
        ])
      if (/%\{/.test(rawTitle || '')) {
        return fallback([
          { ...nativeProblem('text.metadata', path, 'A dynamic metadata title requires Plotly.'), sourcePath },
        ])
      }
    }
    const layout = funnels ? savedFunnelLayout(savedLayout(figure), figure.data) : savedLayout(figure)
    // The kit spaces a funnel's stages and groups as Plotly's defaults do.
    const funnelGap = funnels && Object.entries(FUNNEL_GAPS).find(([key, gap]) => (layout[key] ?? gap) !== gap)
    if (funnelGap)
      return fallback([
        nativeProblem('funnel.gap', `layout.${funnelGap[0]}`, 'Authored funnel spacing requires Plotly.'),
      ])
    const parts = nativeFigureParts(figure, layout)
    const chart =
      compileMetricPanels(parts, compileNativeAnswerChart) ||
      compileSavedPanels(parts, compileNativeAnswerChart) ||
      compileSavedFigure(parts)
    if (chart) return { contractVersion, renderer: 'native', chart, diagnostics: [] }
    const diagnostics = parts.diagnostics.length
      ? parts.diagnostics
      : [
          nativeProblem(
            'encoding.unsupported',
            'figure',
            'This combination of trace encodings is outside the native contract. The original Plotly figure is retained.'
          ),
        ]
    return fallback(
      diagnostics.map(problem => ({ ...problem, sourcePath: diagnosticSourcePath(figure, parts, problem.path) }))
    )
  } catch {
    return fallback([
      nativeProblem(
        'compiler.failure',
        'figure',
        'Native conversion failed. The original Plotly figure is retained; this is not an authoring error.'
      ),
    ])
  }
}

/** Compatibility entry point for existing consumers. Unsupported inputs never throw. */
export function nativeAnswerChart(figure) {
  return compileNativeAnswerChart(figure).chart
}
