/** Saved numeric colors share one bounded ruler with their original observations. */
import { decodeY } from './viewTransforms'
import { continuousColorScale, continuousColorStops } from '@/components/charts/continuousColor'
import { savedNumericAxis } from './nativeAnswerAxes'
import { savedPlainText } from './nativeAnswerHover'

export const SAVED_MARKER_COLORS = Symbol('saved numeric marker colors')
const finite = value => typeof value === 'number' && Number.isFinite(value)
const MAX_VALUES = 10000
const nullishDefaults = (defaults = {}, supplied = {}) => {
  const result = { ...defaults, ...supplied }
  for (const key of Object.keys(defaults || {})) if (result[key] == null) result[key] = defaults[key]
  return result
}
function colorbarDefaults(defaults, supplied) {
  if (supplied != null && (typeof supplied !== 'object' || Array.isArray(supplied))) return supplied
  const result = nullishDefaults(defaults, supplied)
  if (result.title && typeof result.title === 'object' && !Array.isArray(result.title))
    result.title = nullishDefaults(typeof defaults?.title === 'object' ? defaults.title : {}, result.title)
  return result
}

/** Decode only a bounded, one-dimensional, finite numeric color vector. */
export function savedColorValues(value) {
  if (Array.isArray(value))
    return value.length > 0 && value.length <= MAX_VALUES && value.every(finite) ? value.slice() : null
  if (
    !value ||
    typeof value !== 'object' ||
    typeof value.bdata !== 'string' ||
    !['f8', 'f4', 'i4', 'i2', 'i1', 'u4', 'u2', 'u1'].includes(value.dtype)
  )
    return null
  const shape = value.shape
  if (
    shape != null &&
    !(
      (typeof shape === 'number' && Number.isSafeInteger(shape)) ||
      (typeof shape === 'string' && /^\d{1,5}$/.test(shape))
    )
  )
    return null
  const count = shape == null ? MAX_VALUES : Number(shape)
  if (
    count < 1 ||
    count > MAX_VALUES ||
    value.bdata.length > Math.ceil((count * Number(value.dtype[1])) / 3) * 4 + 16 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value.bdata)
  )
    return null
  const values = decodeY(value)
  return values?.length > 0 &&
    values.length <= count &&
    (shape == null || values.length === count) &&
    values.every(finite)
    ? values
    : null
}

/** Resolve a source color ruler without changing its reported values. */
export function savedContinuousColorRuler(trace, base, values, rawTrace, { kind = 'heatmap', defaults } = {}) {
  if (!values.length || values.length > 120000 || !values.every(finite)) return null
  const sourceLayout = base.source?.layout || base.layout || {}
  const template = sourceLayout.template?.layout || {}
  const marker = kind === 'marker'
  let raw = marker ? rawTrace?.marker || {} : rawTrace,
    effective = marker ? trace.marker || {} : trace,
    colorDefaults = defaults || sourceLayout.template?.data?.heatmap?.[0] || {},
    letter = marker ? 'c' : 'z'
  const coloraxis = effective.coloraxis
  if (marker && coloraxis == null)
    effective = { ...effective, colorbar: colorbarDefaults(colorDefaults.colorbar, effective.colorbar) }
  if (coloraxis != null) {
    if (typeof coloraxis !== 'string' || !/^coloraxis(?:[2-9]|\d{2,})?$/.test(coloraxis)) return null
    raw = sourceLayout[coloraxis] ?? {}
    if (typeof raw !== 'object' || Array.isArray(raw)) return null
    // Plotly uses the unnumbered template defaults for every color axis.
    effective = nullishDefaults(template.coloraxis, raw)
    colorDefaults = template.coloraxis || {}
    effective.colorbar = colorbarDefaults(template.coloraxis?.colorbar, raw.colorbar)
    letter = 'c'
  }
  for (const key of [`${letter}auto`, 'autocolorscale', 'reversescale', 'showscale'])
    if (effective[key] != null && typeof effective[key] !== 'boolean') return null
  for (const field of ['min', 'max', 'mid'])
    if (effective[letter + field] != null && !finite(effective[letter + field])) return null
  // The implicit auto flag depends on raw input bounds, not template bounds.
  const auto =
    effective[letter + 'auto'] ??
    !(finite(raw[letter + 'min']) && finite(raw[letter + 'max']) && raw[letter + 'min'] < raw[letter + 'max'])
  let low = Infinity,
    high = -Infinity
  for (const value of values) {
    low = Math.min(low, value)
    high = Math.max(high, value)
  }
  let min = auto ? low : (effective[letter + 'min'] ?? low)
  let max = auto ? high : (effective[letter + 'max'] ?? high)
  if (auto && effective[letter + 'mid'] != null) {
    const mid = effective[letter + 'mid'],
      radius = Math.max(max - mid, mid - min)
    min = mid - radius
    max = mid + radius
  }
  if (min === max) {
    min -= 0.5
    max += 0.5
  }
  if (!finite(min) || !finite(max) || max <= min || !finite(max - min)) return null
  const ramps = base.layout?.colorscale || template.colorscale || {}
  // A supplied template scale determines Plotly's implicit autocolorscale
  // flag, even when the raw trace supplies a valid literal scale. Keep an
  // unrecognized template with Plotly rather than silently choosing raw colors.
  const templateScale = colorDefaults.colorscale
  if (
    effective.autocolorscale == null &&
    templateScale !== undefined &&
    !(Array.isArray(templateScale) && continuousColorStops(templateScale))
  )
    return null
  let scale = effective.colorscale
  if (effective.autocolorscale === true || scale == null) {
    const kind = min * max < 0 ? 'diverging' : min >= 0 ? 'sequential' : 'sequentialminus'
    scale = ramps[kind]
    if (scale == null && kind !== 'sequential') return null
  }
  // Literal stops are drawn as authored, thresholds and a diverging center
  // included, and no scale at all takes the kit's theme ramp. A named scale
  // keeps Plotly: plotly.js reads it from its own small, case-sensitive table
  // (its Blues and YlOrRd start dark), which the browser fallback and the
  // Kaleido image both draw, so a theme ramp would disagree with both. Only a
  // figure written as a raw dict keeps a name; plotly.py saves its stops.
  let stops = Array.isArray(scale) ? continuousColorStops(scale) : null
  if (scale != null && !stops) return null
  if (effective.reversescale) {
    // The theme ramp has no authored direction to reverse.
    if (!stops) return null
    stops = [...stops].reverse().map(([at, color]) => [1 - at, color])
  }
  return {
    min,
    max,
    stops,
    legend: effective.showscale ?? (!marker || coloraxis != null),
    colorbar: effective.colorbar ?? {},
  }
}

/** A prepared plan survives recursive saved-panel compilation unchanged. */
export const savedMarkerColors = trace => trace?.[SAVED_MARKER_COLORS] || null

/** Pool a shared source color axis before any trace is split into a panel. */
export function prepareMarkerColorScales(traces, source, layout) {
  const slots = {},
    prepared = traces.map((trace, index) => {
      const type = trace.type || 'scatter',
        template = source.layout?.template?.data?.[type] || []
      const slot = slots[type] || 0
      slots[type] = slot + 1
      if (savedMarkerColors(trace)) return { trace, index, active: true, plan: savedMarkerColors(trace) }
      if (!['bar', 'scatter', 'scattergl'].includes(type)) return { trace, index, active: false }
      const defaults = template.length ? template[slot % template.length]?.marker || {} : {}
      const marker = { ...trace.marker }
      for (const key of [
        'color',
        'coloraxis',
        'colorscale',
        'cauto',
        'cmin',
        'cmax',
        'cmid',
        'autocolorscale',
        'reversescale',
        'showscale',
      ])
        if (marker[key] == null && defaults[key] != null) marker[key] = defaults[key]
      let values = savedColorValues(marker.color)
      if (!values) return { trace, index, active: false }
      const mode = trace.mode ?? (values.length < 20 ? 'lines+markers' : 'lines')
      const active = type === 'bar' || (typeof mode === 'string' && mode.split('+').includes('markers'))
      if (!active) return { trace, index, active: false }
      if (values && [trace.x, trace.y].some(value => decodeY(value)?.length !== values.length)) values = null
      return { trace: values ? { ...trace, marker } : trace, index, defaults, values, active: true }
    })
  return prepared.map(entry => {
    if (entry.plan || !entry.values) return entry.trace
    const { trace, index, values, defaults } = entry,
      axis = trace.marker.coloraxis
    if (axis != null && (typeof axis !== 'string' || !/^coloraxis(?:[2-9]|\d{2,})?$/.test(axis))) return trace
    const members = axis == null ? [entry] : prepared.filter(e => e.active && e.trace.marker?.coloraxis === axis)
    if (members.some(e => !e.values && !e.plan)) return trace
    const pooled = members.flatMap(e => e.plan?.values || e.values)
    const ruler = savedContinuousColorRuler(trace, { source, layout }, pooled, source.data[index], {
      kind: 'marker',
      defaults,
    })
    // The default ramp retains Plotly until the existing theme can supply a
    // point paint and key together. Literal source stops are already exact.
    const scale = ruler?.stops && continuousColorScale(ruler)
    if (!scale) return trace
    const colors = values.map(scale)
    return { ...trace, [SAVED_MARKER_COLORS]: { values, colors, ruler, rulerKey: axis || `trace:${index}` } }
  })
}

/** One visible numeric key is shared; independent visible keys retain Plotly. */
export function savedMarkerColorRuler(traces, layout, reject = () => null) {
  const keys = new Map()
  traces.forEach((trace, index) => {
    const plan = savedMarkerColors(trace)
    if (plan?.ruler.legend && !keys.has(plan.rulerKey)) keys.set(plan.rulerKey, { plan, index })
  })
  if (!keys.size) return undefined
  const [{ plan, index }] = keys.values()
  const path = plan.rulerKey.startsWith('coloraxis')
    ? `layout.${plan.rulerKey}.colorbar`
    : `data[${index}].marker.colorbar`
  if (keys.size !== 1)
    return reject('marker.color_scale', path, 'Independent visible numeric color keys require Plotly.')
  const colorbar = plan.ruler.colorbar
  if (!colorbar || typeof colorbar !== 'object' || Array.isArray(colorbar))
    return reject('marker.color_scale', path, 'This numeric color key requires Plotly.')
  if (colorbar.labelalias || colorbar.tickformatstops?.length)
    return reject('marker.color_scale', path, 'Context-dependent color key labels require Plotly.')
  if (colorbar.showticklabels != null && typeof colorbar.showticklabels !== 'boolean')
    return reject('marker.color_scale', `${path}.showticklabels`, 'This color key label visibility requires Plotly.')
  const axis = savedNumericAxis(colorbar, layout.separators, reject, path)
  if (!axis) return null
  let title
  try {
    const supplied = typeof colorbar.title === 'object' ? colorbar.title?.text : colorbar.title
    title = supplied == null ? '' : savedPlainText(supplied, { limit: 256 }).trim()
  } catch {
    return reject('marker.color_scale', `${path}.title`, 'This color key title requires Plotly.')
  }
  return {
    min: plan.ruler.min,
    max: plan.ruler.max,
    stops: plan.ruler.stops,
    legend: true,
    title,
    number: axis.number,
    ...(!axis.tickLabels ? { ticks: [] } : axis.ticks ? { ticks: axis.ticks } : {}),
    path,
  }
}
