/**
 * A saved Plotly funnel, read as the horizontal bars Plotly draws it with.
 *
 * Plotly centres each stage's bar on a value axis it hides, lists the stages
 * top to bottom, and joins each bar to the next with a connector in half its
 * colour. Its text and hover add each stage's share of the first stage, of
 * the stage before and of every stage. Once the layout has Plotly's funnel
 * defaults (`savedFunnelLayout`) and each trace's text and hover are the
 * templates the bar readings parse (`prepareSavedFunnel`), the bar adapter
 * compiles a funnel as it compiles horizontal bars, and the kit centres them
 * and draws the connectors (`saved-funnel`).
 */
import { decodeY } from './viewTransforms'
import { savedAutomaticAxisType } from './nativeAnswerAxes'
import { SAVED_HOVER_DISABLED, SAVED_HOVER_SOURCE, funnelShares, savedDefaultHoverText } from './nativeAnswerHover'
import { savedDash, savedLiteralColor } from './nativeAnswerShapes'

/** A prepared funnel's connector, `{ connector }`, kept on the bar it becomes. */
export const SAVED_FUNNEL = Symbol('saved funnel')
/** Why a funnel stays in Plotly: `{ code, field, message }`. */
export const SAVED_FUNNEL_FAILURE = Symbol('unsupported saved funnel')

const MODES = ['stack', 'group', 'overlay']
const SHARES = {
  'percent initial': 'percentInitial',
  'percent previous': 'percentPrevious',
  'percent total': 'percentTotal',
}
const HOVER_FLAGS = new Set(['x', 'y', 'text', 'name', ...Object.keys(SHARES)])
/** Plotly's spacing between a funnel's stages and between its groups, which the kit draws. */
export const FUNNEL_GAPS = Object.freeze({ funnelgap: 0.2, funnelgroupgap: 0 })
const SHARE_TOKEN = /%\{(percentInitial|percentPrevious|percentTotal)\b/g
const written = value => typeof value === 'string' && value !== ''

/** Every trace a funnel: the figures Plotly lays out as a funnel. */
export const funnelFigure = data => data.length > 0 && data.every(trace => trace?.type === 'funnel')

/**
 * Plotly's layout for a figure of funnels: its funnel mode is the bar mode,
 * the value axis is hidden and the stages read top to bottom, unless the
 * author set either. Bar spacing and normalization are not a funnel's.
 */
export function savedFunnelLayout(layout, traces) {
  const { yaxis } = layout
  const ranged = Array.isArray(yaxis.range) && yaxis.range.length === 2 && yaxis.range.every(value => value != null)
  const mode = MODES.includes(layout.funnelmode) ? layout.funnelmode : 'stack'
  return {
    ...layout,
    // One funnel is one bar a stage, however its stages would pile.
    barmode: traces.length > 1 ? mode : 'group',
    barnorm: undefined,
    xaxis: { ...layout.xaxis, visible: layout.xaxis.visible ?? false },
    yaxis: yaxis.autorange != null || ranged ? yaxis : { ...yaxis, autorange: 'reversed' },
  }
}

// Plotly prints an unformatted share as a percent: whole in a stage's label,
// to a tenth in its hover. A label's value and label name its coordinates.
const formatShares = (template, format) =>
  template.replace(/%\{(percentInitial|percentPrevious|percentTotal)\}/g, `%{$1:${format}}`)
const labelTemplate = template =>
  formatShares(template, '.0%')
    .replace(/%\{value([:|}])/g, '%{x$1')
    .replace(/%\{label([:|}])/g, '%{y$1')
const eachTemplate = (template, rewrite) =>
  Array.isArray(template) ? template.map(item => (typeof item === 'string' ? rewrite(item) : item)) : rewrite(template)

// The parts `textinfo` names, in the order Plotly prints them, without the
// shares a stage cannot read.
function textinfoTemplate(textinfo, unread) {
  const flags = textinfo.split('+')
  const shares = Object.keys(SHARES).filter(flag => flags.includes(flag))
  return [
    flags.includes('label') && '%{y}',
    flags.includes('text') && '%{text}',
    flags.includes('value') && '%{x:,}',
    ...shares
      .filter(flag => !unread.has(flag))
      .map(flag => `%{${SHARES[flag]}:.0%}${shares.length > 1 ? ` of ${flag.slice(8)}` : ''}`),
  ]
    .filter(Boolean)
    .join('<br>')
}

// Plotly's default hover, every flag `hoverinfo` names: the stage, its value,
// its text and its shares. The value line is a measure field, which the card
// prints as the row's value.
function hoverinfoTemplate(flags, unread) {
  return (
    [
      flags.includes('y') && '%{y}',
      flags.includes('x') && 'value=%{x}',
      flags.includes('text') && '%{hovertext}',
      ...Object.keys(SHARES)
        .filter(flag => flags.includes(flag) && !unread.has(flag))
        .map(flag => `%{${SHARES[flag]}:.1~%} of ${flag.slice(8)}`),
    ]
      .filter(Boolean)
      .join('<br>') + '<extra></extra>'
  )
}

function savedConnector(connector = {}) {
  if (connector.visible === false) return { connector: null }
  const { fillcolor, line = {} } = connector
  const width = line.width ?? 0
  if (
    (fillcolor != null && !savedLiteralColor(fillcolor)) ||
    !Number.isFinite(width) ||
    width < 0 ||
    width > 20 ||
    (width > 0 &&
      ((line.color != null && !savedLiteralColor(line.color)) || savedDash(line.dash ?? 'solid', width) == null))
  )
    return null
  return {
    connector: {
      fillcolor,
      line: width > 0 ? { color: line.color ?? '#444', width, dash: savedDash(line.dash ?? 'solid', width) } : null,
    },
  }
}

/**
 * A funnel trace, its template defaults merged, as the bar readings take it:
 * stages and values checked, `textinfo` and `hoverinfo` written as the
 * templates they print, and its connector kept under SAVED_FUNNEL. A funnel
 * the kit cannot draw keeps its type and says why (SAVED_FUNNEL_FAILURE).
 * `inherited` is the template's trace, whose marker outline and connector the
 * trace keeps where it does not set its own.
 */
export function prepareSavedFunnel(trace, layout, inherited = {}) {
  const fail = (code, field, message) => ({ ...trace, [SAVED_FUNNEL_FAILURE]: { code, field, message } })
  const orientation = trace.orientation ?? (trace.y != null && trace.x == null ? 'v' : 'h')
  if (orientation !== 'h') return fail('funnel.orientation', 'orientation', 'A vertical funnel requires Plotly.')
  if ((trace.xaxis ?? 'x') !== 'x') return fail('trace.x_axis', 'xaxis', 'A funnel on another axis requires Plotly.')
  if ((trace.yaxis ?? 'y') !== 'y') return fail('trace.y_axis', 'yaxis', 'A funnel on another axis requires Plotly.')
  const stages = decodeY(trace.y),
    values = decodeY(trace.x)
  if (!stages?.length || !values || stages.length !== values.length || stages.length > 10000)
    return fail('encoding.coordinates', 'y', 'Missing or misaligned funnel stages require Plotly.')
  if (!values.every(value => Number.isFinite(value) && value >= 0))
    return fail('encoding.values', 'x', 'Missing or negative funnel values require Plotly.')
  if (!stages.every(written) || savedAutomaticAxisType(stages, layout.yaxis, layout) !== 'category')
    return fail('funnel.stages', 'y', 'Numeric, dated or missing funnel stages require Plotly.')
  if (new Set(stages).size !== stages.length)
    return fail('encoding.duplicate_category', 'y', 'Repeated funnel stages require Plotly.')
  // The template's connector, and its line, under the trace's own fields.
  const own = trace.connector,
    base = inherited.connector
  const funnel = savedConnector(own && base ? { ...base, ...own, line: { ...base.line, ...own.line } } : (own ?? base))
  if (!funnel) return fail('funnel.connector', 'connector', 'This funnel connector requires Plotly.')
  // The kit fills a stage and draws no outline, as Plotly's funnel does by default.
  const outline = trace.marker?.line?.width ?? inherited.marker?.line?.width
  const widths = outline == null ? [] : typeof outline === 'object' ? decodeY(outline) : [outline]
  if (!widths?.every(width => width === 0))
    return fail('funnel.outline', 'marker.line.width', 'An outlined funnel stage requires Plotly.')

  // A share of an empty stage divides by zero, which Plotly prints as
  // 'NaN%'. The text and hover Plotly writes leave that share out on the
  // stage; a template the author wrote that prints it keeps Plotly.
  const shares = funnelShares(values)
  const unread = values.map(
    (_, i) => new Set(Object.keys(SHARES).filter(flag => !Number.isFinite(shares[SHARES[flag]][i])))
  )
  const readsEmpty = template =>
    values.some((_, i) => {
      const own = Array.isArray(template) ? template[i] : template
      return (
        typeof own === 'string' && [...own.matchAll(SHARE_TOKEN)].some(([, key]) => !Number.isFinite(shares[key][i]))
      )
    })
  // One template for every stage, or one a stage where a share is left out.
  const perStage = write => {
    const templates = unread.map(write)
    return templates.every(template => template === templates[0]) ? templates[0] : templates
  }
  const emptyShare = () => fail('funnel.shares', 'x', 'A share of an empty funnel stage requires Plotly.')

  const prepared = { ...trace, orientation: 'h', textinfo: undefined, [SAVED_FUNNEL]: funnel }
  if (written(trace.texttemplate) || Array.isArray(trace.texttemplate)) {
    if (trace.textposition !== 'none' && readsEmpty(trace.texttemplate)) return emptyShare()
    prepared.texttemplate = eachTemplate(trace.texttemplate, labelTemplate)
  } else if (trace.textposition !== 'none') {
    const textinfo = trace.textinfo ?? (Array.isArray(trace.text) ? 'text+value' : 'value')
    if (textinfo === 'none') prepared.textposition = 'none'
    else prepared.texttemplate = perStage(skip => textinfoTemplate(textinfo, skip))
  }

  // Plotly reads `hoverinfo` only for a funnel without a hover template, so
  // an authored template hovers even where hoverinfo says none.
  prepared.hoverinfo = undefined
  if (written(trace.hovertemplate) || Array.isArray(trace.hovertemplate)) {
    if (readsEmpty(trace.hovertemplate)) return emptyShare()
    prepared.hovertemplate = eachTemplate(trace.hovertemplate, template => formatShares(template, '.1~%'))
    return prepared
  }
  const info = trace.hoverinfo ?? 'all'
  if (info === 'skip' || info === 'none')
    return { ...prepared, hovertemplate: undefined, hovertext: undefined, [SAVED_HOVER_DISABLED]: true }
  const flags = info === 'all' ? [...HOVER_FLAGS] : String(info).split('+')
  if (!flags.every(flag => HOVER_FLAGS.has(flag)))
    return fail('tooltip.visibility', 'hoverinfo', 'These funnel hover parts require Plotly.')
  const authored = [trace.hovertext, trace.text].some(value => Array.isArray(value) || written(value))
  return {
    ...prepared,
    hovertemplate: perStage(skip => hoverinfoTemplate(authored ? flags : flags.filter(flag => flag !== 'text'), skip)),
    ...(authored && flags.includes('text') ? { hovertext: savedDefaultHoverText(trace, values.length) } : {}),
    ...(trace.hoverinfo != null ? { [SAVED_HOVER_SOURCE]: 'hoverinfo' } : {}),
  }
}

/**
 * The connector the kit draws under a funnel's bars: the connector's own
 * colour, or null for the kit's, a tint of the stage it leaves (BarMarks).
 * Its lines, when it has them, are the two sides joining each stage to the
 * next.
 */
export function savedFunnelConnector({ connector }) {
  if (!connector) return null
  return { fill: connector.fillcolor ?? null, line: connector.line }
}
