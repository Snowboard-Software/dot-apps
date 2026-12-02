/** Structural diagnostics contain property paths and feature names, never chart values. */
import { SAVED_HOVER, SAVED_HOVER_FAILURE, SAVED_LABELS, SAVED_LABEL_FAILURE } from './nativeAnswerHover'
import { savedBarColors } from './nativeAnswerShapes'
import { savedColorValues, savedMarkerColors } from './nativeAnswerColorScale'
import { savedMarkerPointStyles } from './nativeAnswerPointStyles'
import { savedMarkerSymbol } from '@/components/charts/savedMarkerShape'
import { savedDateValue, WORKSPACE_SEPARATORS } from './nativeAnswerFormatting'
import { SAVED_FUNNEL_FAILURE } from './nativeAnswerFunnel'
import { decodeY } from './viewTransforms'
export const NATIVE_ANSWER_CONTRACT_VERSION = 1

export const nativeProblem = (code, path, message) => ({ code, path, message })

/** Each prepared trace's saved index, which survives confidence-boundary folding. */
export const SAVED_TRACE_ORIGIN = Symbol('saved trace index')

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
export const extraCoordinateSystem = key =>
  /^(?:xaxis(?:[2-9]|\d{2,})|yaxis(?:[3-9]|\d{2,})|(?:scene|polar|geo|mapbox|map|ternary|smith)\d*)$/.test(key)

export function nativeAxisProblems(axis = {}, path = 'layout.xaxis', ticksSupported = () => true, supported = {}) {
  if (axis == null) return []
  const issues = []
  const reject = (condition, code, field, message) => {
    if (condition) issues.push(nativeProblem(code, `${path}.${field}`, message))
  }
  reject(axis.visible === false && !supported.visibility, 'axis.visibility', 'visible', 'Hidden axes require Plotly.')
  reject(
    axis.showticklabels === false && !supported.visibility,
    'axis.tick_visibility',
    'showticklabels',
    'Hidden tick labels require Plotly.'
  )
  reject(
    axis.type === 'multicategory' || (axis.type === 'log' && !supported.log),
    'axis.scale',
    'type',
    'This axis scale requires Plotly.'
  )
  reject(
    axis.autorange != null && typeof axis.autorange !== 'boolean' && axis.autorange !== 'reversed',
    'axis.autorange',
    'autorange',
    'This autorange mode requires Plotly.'
  )
  let range = axis.range
  const partialRange =
    supported.partialRange &&
    axis.autorange == null &&
    Array.isArray(range) &&
    range.length === 2 &&
    ((range[0] === null && Number.isFinite(range[1])) || (Number.isFinite(range[0]) && range[1] === null))
  if (supported.dateRange && Array.isArray(range)) {
    try {
      range = range.map(value => (typeof value === 'number' ? value : savedDateValue(value)))
    } catch {
      range = null
    }
  }
  reject(
    axis.range?.length &&
      (!supported.range ||
        (!partialRange &&
          axis.autorange !== true &&
          (!Array.isArray(range) ||
            range.length !== 2 ||
            !range.every(Number.isFinite) ||
            (supported.reversedRange ? range[0] === range[1] : range[0] >= range[1])))),
    'axis.fixed_range',
    'range',
    'This explicit axis range requires Plotly.'
  )
  reject(axis.rangebreaks?.length, 'axis.range_breaks', 'rangebreaks', 'Discontinuous axes require Plotly.')
  const aliases = axis.labelalias != null && Object.keys(axis.labelalias).length > 0
  reject(
    !ticksSupported(axis),
    'axis.tick_labels',
    aliases ? 'labelalias' : 'ticktext',
    aliases ? 'Authored axis label replacements require Plotly.' : 'These authored tick labels require Plotly.'
  )
  reject(axis.matches, 'axis.linked', 'matches', 'Linked axis ranges require Plotly.')
  reject(axis.scaleanchor, 'axis.aspect_ratio', 'scaleanchor', 'A fixed axis aspect ratio requires Plotly.')
  reject(
    axis.domain &&
      !(
        Array.isArray(axis.domain) &&
        axis.domain.length === 2 &&
        axis.domain.every(Number.isFinite) &&
        axis.domain[0] >= 0 &&
        axis.domain[1] <= 1 &&
        axis.domain[0] < axis.domain[1]
      ),
    'axis.domain',
    'domain',
    'This axis domain requires Plotly.'
  )
  return issues
}

/** A hover template that is neither a string nor a per-point array that was read. */
export const unreadableHoverTemplate = trace =>
  trace.hovertemplate != null &&
  typeof trace.hovertemplate !== 'string' &&
  !(Array.isArray(trace.hovertemplate) && trace[SAVED_HOVER])

export function nativeTraceProblems(trace, path = 'data[0]', { horizontalUncertainty = false, topAxis = false } = {}) {
  if (!trace || typeof trace !== 'object') return [nativeProblem('input.trace', path, 'A trace must be an object.')]
  const issues = []
  const pointStyleCandidate = ['scatter', 'scattergl'].includes(trace.type || 'scatter')
  const pointStylesSupported =
    pointStyleCandidate &&
    !!savedMarkerPointStyles(
      trace,
      (Array.isArray(trace.x) ? trace.x.length : savedColorValues(trace.x)?.length) || 0,
      '#000000'
    )
  const reject = (condition, code, field, message) => {
    if (condition) issues.push(nativeProblem(code, `${path}.${field}`, message))
  }
  const funnel = trace[SAVED_FUNNEL_FAILURE]
  if (funnel) reject(true, funnel.code, funnel.field, funnel.message)
  const template = trace.hovertemplate
  reject(
    trace[SAVED_LABEL_FAILURE],
    'text.template_unsupported',
    trace[SAVED_LABEL_FAILURE] || 'texttemplate',
    'These point labels have unsupported readings, formatting or multiline text.'
  )
  reject(
    trace.texttemplate != null &&
      typeof trace.texttemplate !== 'string' &&
      !(Array.isArray(trace.texttemplate) && trace[SAVED_LABELS]),
    'trace.text_template_type',
    'texttemplate',
    'These point templates could not be preserved by native rendering.'
  )
  reject(
    trace[SAVED_HOVER_FAILURE],
    'tooltip.template_unsupported',
    trace[SAVED_HOVER_FAILURE] || 'hovertemplate',
    'This hover template has unsupported readings, formatting, markup or exceeds the native reading budget.'
  )
  reject(
    unreadableHoverTemplate(trace),
    'tooltip.template_type',
    'hovertemplate',
    'These hover templates could not be preserved by native rendering.'
  )
  const tokens = [...(typeof template === 'string' ? template : '').matchAll(/%\{([^}:|]+)(?:[:|][^}]*)?\}/g)].map(
    m => m[1]
  )
  // A pie or treemap adapter reads its hover fields and custom columns itself
  // (savedPartFields) and names the one it cannot show.
  const readsOwnHover = ['pie', 'treemap'].includes(trace.type)
  reject(
    !readsOwnHover &&
      !trace[SAVED_HOVER] &&
      !trace[SAVED_HOVER_FAILURE] &&
      tokens.some(token => !['x', 'y', 'z', 'label', 'value', 'percent', 'fullData.name'].includes(token)),
    'tooltip.token',
    'hovertemplate',
    'This hover template contains readings not yet mapped to native tooltips.'
  )
  reject(
    !readsOwnHover && trace.customdata && !trace[SAVED_HOVER],
    'tooltip.custom_data',
    'customdata',
    'These per-point readings require Plotly.'
  )
  reject(trace.transforms?.length, 'trace.transform', 'transforms', 'Authored transforms require Plotly.')
  for (const key of ['error_x', 'error_y']) {
    const error = trace[key]
    reject(
      error && Object.hasOwn(error, 'visible') && typeof error.visible !== 'boolean',
      'interval.visibility',
      `${key}.visible`,
      'Coerced uncertainty visibility requires Plotly.'
    )
    reject(
      error && Object.hasOwn(error, 'type') && !['data', 'percent', 'constant', 'sqrt'].includes(error.type),
      'interval.type',
      `${key}.type`,
      'Coerced uncertainty types require Plotly.'
    )
    reject(
      error && Object.hasOwn(error, 'symmetric') && typeof error.symmetric !== 'boolean',
      'interval.symmetry',
      `${key}.symmetric`,
      'Coerced uncertainty symmetry requires Plotly.'
    )
    reject(
      error && (error.traceref != null || error.tracerefminus != null),
      'interval.trace_reference',
      `${key}.${error?.traceref != null ? 'traceref' : 'tracerefminus'}`,
      'Uncertainty from another trace requires Plotly.'
    )
  }
  reject(
    trace.error_x && !horizontalUncertainty,
    'interval.horizontal',
    'error_x',
    'Horizontal uncertainty bars require Plotly.'
  )
  reject(
    trace.opacity != null &&
      (!Number.isFinite(trace.opacity) ||
        trace.opacity <= 0 ||
        trace.opacity > 1 ||
        (trace.opacity !== 1 && !['bar', 'scatter', 'scattergl'].includes(trace.type || 'scatter'))),
    'trace.opacity',
    'opacity',
    'This trace opacity requires Plotly.'
  )
  reject(
    trace.marker?.size === 0 || trace.marker?.opacity === 0,
    'marker.hidden',
    trace.marker?.size === 0 ? 'marker.size' : 'marker.opacity',
    'Hidden marks require Plotly.'
  )
  reject(
    trace.marker?.sizemin && !pointStylesSupported,
    'marker.size_minimum',
    'marker.sizemin',
    'A minimum bubble size requires Plotly.'
  )
  reject(
    (Array.isArray(trace.marker?.color) || trace.marker?.color?.bdata) &&
      !savedBarColors(trace) &&
      !savedMarkerColors(trace),
    'marker.color_dimension',
    'marker.color',
    'Per-point color encodings require Plotly.'
  )
  reject(
    trace.xperiod || trace.yperiod,
    'trace.period',
    trace.xperiod ? 'xperiod' : 'yperiod',
    'Period-aligned coordinates require Plotly.'
  )
  reject(
    trace.selectedpoints?.length || trace.selected || trace.unselected,
    'interaction.selection',
    'selectedpoints',
    'Authored selection state requires Plotly.'
  )
  reject(trace.marker?.pattern?.shape, 'marker.pattern', 'marker.pattern', 'Pattern encodings require Plotly.')
  reject(
    trace.marker?.symbol != null && !savedMarkerSymbol(trace.marker.symbol),
    'marker.symbol',
    'marker.symbol',
    'This marker symbol requires Plotly.'
  )
  const displacedMarker =
    ['angle', 'standoff'].find(field => trace.marker?.[field] != null && trace.marker[field] !== 0) ||
    (trace.marker?.angleref != null && trace.marker.angleref !== 'up' ? 'angleref' : null)
  reject(
    displacedMarker,
    'marker.orientation',
    `marker.${displacedMarker}`,
    'Rotated or displaced markers require Plotly.'
  )
  reject(
    (Array.isArray(trace.marker?.opacity) || trace.marker?.opacity?.bdata) && !pointStylesSupported,
    'marker.opacity_dimension',
    'marker.opacity',
    'Per-point opacity encodings require Plotly.'
  )
  reject(
    trace.xaxis && trace.xaxis !== 'x' && !(topAxis && trace.xaxis === 'x2'),
    'trace.x_axis',
    'xaxis',
    'Additional x axes require Plotly.'
  )
  reject(
    trace.yaxis && !['y', 'y2'].includes(trace.yaxis),
    'trace.y_axis',
    'yaxis',
    'Additional y axes require Plotly.'
  )
  reject(
    trace.domain &&
      !((!trace.domain.x || same(trace.domain.x, [0, 1])) && (!trace.domain.y || same(trace.domain.y, [0, 1]))),
    'trace.domain',
    'domain',
    'Multiple trace domains require Plotly.'
  )
  return issues
}

/**
 * A scatter Plotly leaves unclipped: it reads `cliponaxis` only on a trace
 * that draws markers or text (its default mode draws markers below 20
 * points, outside a stack), and then draws a mark whose point lies on a
 * range's end whole past the plot's edge and hides one whose point lies
 * outside the ranges. Its lines and fills stay inside, and scattergl has no
 * such option.
 */
export function unclippedScatter(trace) {
  if ((trace.type || 'scatter') !== 'scatter' || trace.cliponaxis !== false) return false
  const xs = decodeY(trace.x),
    ys = decodeY(trace.y)
  const count = xs && ys ? Math.min(xs.length, ys.length) : (xs || ys || []).length
  const mode = trace.mode ?? (trace.stackgroup == null && count < 20 ? 'lines+markers' : 'lines')
  return typeof mode === 'string' && /markers|text/.test(mode)
}

/**
 * Whether a horizontal chart's second x axis is a value axis drawn over the
 * top of its plot: `xaxis2` overlays `x` and some trace reads it, the way a
 * right axis stands beside an upright chart. cartesian() decides the rest.
 */
export const topValueAxis = (layout, traces, horizontal) =>
  horizontal && layout.xaxis2?.overlaying === 'x' && traces.some(trace => trace?.xaxis === 'x2')

/**
 * The structural admission rules. compileSavedFigure runs them once, before any
 * family adapter, and admits nothing they report; a fallback reports all of them.
 * `traces` are the figure's traces after confidence boundaries fold into their
 * interval: null when the boundaries cannot fold, undefined when they never ran.
 * Whichever list a rule reads, its data[i] names the saved trace, because the
 * folded list drops the boundaries and so renumbers what follows them.
 * `points` says the figure is a numeric point chart (the native scatter).
 */
export function nativeFigureProblems(
  { layout, normalized, traces, axisOptions = {}, cartesianAxes = false },
  { metric = false, horizontal = false, points = false, ticksSupported } = {}
) {
  const issues = []
  const report = (code, path, message) => issues.push(nativeProblem(code, path, message))
  const topAxis = cartesianAxes && topValueAxis(layout, normalized, horizontal)
  const valueAxes = ['xaxis', 'yaxis', 'yaxis2', ...(topAxis ? ['xaxis2'] : [])]
  if (
    (points || horizontal) &&
    cartesianAxes &&
    valueAxes.some(key => layout[key]?.range && layout[key]?.autorange !== true)
  ) {
    // A Cartesian chart draws an unclipped scatter's marks as Plotly does,
    // whole at the plot's edge and hidden past it (LineMarks), and the
    // native placement system owns bar labels outside the domain; the
    // native scatter clips its marks as one layer. LineMarks keeps room for
    // a scatter's values above a vertical plot only, so on a horizontal
    // chart the value of a point on the range's end, which Plotly prints
    // whole past the edge, would be dropped.
    const unclipped = normalized.findIndex(
      trace => unclippedScatter(trace) && (points || String(trace.mode ?? '').includes('text'))
    )
    if (unclipped >= 0)
      report('trace.clipping', `data[${unclipped}].cliponaxis`, 'Unclipped marks with a fixed range require Plotly.')
  }
  if (
    !metric &&
    !cartesianAxes &&
    !normalized.every(trace => trace.type === 'heatmap' && trace[SAVED_HOVER]) &&
    layout.separators &&
    layout.separators !== '.,' &&
    // A workspace's separators are only a default: a chart that cannot print
    // them natively reads as it did before the workspace named any.
    !layout[WORKSPACE_SEPARATORS]
  )
    report('format.separators', 'layout.separators', 'These numeric separators require Plotly.')
  if (!metric) {
    for (const axis of valueAxes)
      issues.push(...nativeAxisProblems(layout[axis], `layout.${axis}`, ticksSupported, axisOptions[axis]))
    // Range presets and the range slider act on a live chart, and the kit
    // draws neither yet. An image is drawn without them on any x axis
    // (chart-export.js), so every x axis is checked here.
    for (const key of Object.keys(layout).filter(key => /^xaxis\d*$/.test(key))) {
      const { rangeselector, rangeslider } = layout[key] || {}
      if (rangeselector?.buttons?.length && rangeselector.visible !== false)
        report('axis.range_controls', `layout.${key}.rangeselector`, 'Range presets require Plotly.')
      if (rangeslider && rangeslider.visible !== false)
        report('axis.range_controls', `layout.${key}.rangeslider`, 'A range slider requires Plotly.')
    }
  }
  for (const field of ['hiddenlabels', 'updatemenus', 'sliders', 'images'])
    if (layout[field]?.length) report(`layout.${field}`, `layout.${field}`, `Authored ${field} require Plotly.`)
  if (layout.grid) report('layout.subplots', 'layout.grid', 'Subplot layouts require Plotly.')
  if (layout.hovermode === false) report('tooltip.hidden', 'layout.hovermode', 'Suppressed hover requires Plotly.')
  if (layout.barnorm === 'fraction')
    report('bar.fraction', 'layout.barnorm', 'Fraction-normalized bars require Plotly.')
  for (const key of Object.keys(layout))
    if (extraCoordinateSystem(key) && !(topAxis && key === 'xaxis2'))
      report('layout.coordinate_system', `layout.${key}`, 'This coordinate system requires Plotly.')
  if (layout.showlegend !== false) {
    const { itemclick, groupclick } = layout.legend || {}
    if (itemclick != null && itemclick !== 'toggle')
      report('interaction.legend', 'layout.legend.itemclick', 'This legend click behavior requires Plotly.')
    if (groupclick != null && !['toggleitem', 'togglegroup'].includes(groupclick))
      report('interaction.legend', 'layout.legend.groupclick', 'This legend group click behavior requires Plotly.')
  }
  for (const [i, trace] of (traces || normalized).entries()) {
    const at = `data[${trace?.[SAVED_TRACE_ORIGIN]?.index ?? i}]`
    // Horizontal charts read error_x as value uncertainty; cartesian() names
    // any category-axis error_y beside it.
    issues.push(...nativeTraceProblems(trace, at, { horizontalUncertainty: horizontal, topAxis }))
    if (trace?.visible === false || trace?.visible === 'legendonly')
      report('trace.visibility', `${at}.visible`, 'Authored hidden-series state requires Plotly.')
    if (trace?.hoverinfo != null && trace.hoverinfo !== 'all' && traces)
      report('tooltip.visibility', `${at}.hoverinfo`, 'Partial or suppressed hover requires Plotly.')
    if (trace?.showlegend != null && typeof trace.showlegend !== 'boolean')
      report('legend.membership', `${at}.showlegend`, 'Coerced legend membership requires Plotly.')
    if (trace?.legendgroup != null && typeof trace.legendgroup !== 'string')
      report('legend.membership', `${at}.legendgroup`, 'Coerced legend grouping requires Plotly.')
  }
  if (traces === null)
    report('interval.structure', 'data', 'These boundary traces cannot be represented as reported native bounds.')
  return issues
}
