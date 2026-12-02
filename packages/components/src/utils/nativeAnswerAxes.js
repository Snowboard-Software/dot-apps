import { formatLocale, formatSpecifier } from 'd3-format'
import { formatTick } from '@/components/charts/format'
import { currencyCode, preciseValueLabel } from './kpiFormat'
import {
  decodePlotlyEntities,
  plainPlotlyText,
  plotlyNumberFormat,
  plotlyFormatSpecifier,
  localizeNumberText,
  savedNumberSeparators,
  savedDateValue,
} from './nativeAnswerFormatting'
import { savedPlainText } from './nativeAnswerHover'
import { decodeY } from './viewTransforms'

/** Explicit ticks are an authored ruler, independent of mark and hover values. */
export function savedAxisTicks(axis = {}, reject = () => null, path = 'layout.xaxis') {
  const fail = (field, message) => reject('axis.tick_labels', `${path}.${field}`, message)
  if (axis.labelalias != null && Object.keys(axis.labelalias).length)
    return fail('labelalias', 'Authored axis label replacements require Plotly.')
  if (axis.tickmode != null && !['auto', 'linear', 'array', 'sync'].includes(axis.tickmode))
    return fail('tickmode', 'This tick mode requires Plotly.')
  if (axis.tickmode === 'sync') return fail('tickmode', 'Synchronized tick positions require Plotly.')
  if (axis.tickmode === 'auto' || axis.tickmode === 'linear') return undefined
  if (axis.tickvals == null) return undefined
  const vector = value => {
    if (Array.isArray(value)) return value.length <= 256 ? value : null
    if (
      !['f8', 'f4', 'i4', 'i2', 'i1', 'u4', 'u2', 'u1'].includes(value?.dtype) ||
      typeof value.bdata !== 'string' ||
      value.bdata.length > Math.ceil((256 * Number(value.dtype[1])) / 3) * 4 + 16 ||
      (value.shape != null &&
        (!['string', 'number'].includes(typeof value.shape) || !/^\d+$/.test(String(value.shape))))
    )
      return null
    const values = decodeY(value)
    return values?.length <= 256 ? values : null
  }
  const values = vector(axis.tickvals)
  if (!values) return fail('tickvals', 'These tick positions exceed the bounded native ruler.')
  const texts = axis.ticktext == null ? [] : vector(axis.ticktext)
  if (!texts) return fail('ticktext', 'These tick labels exceed the bounded native ruler.')
  let characters = 0
  try {
    return values.map((value, index) => {
      if (!(typeof value === 'number' && Number.isFinite(value)) && !(typeof value === 'string' && value.length <= 256))
        throw new Error('Tick coordinate')
      let text = null
      if (index < texts.length) {
        if (texts[index] != null && !['string', 'number', 'boolean'].includes(typeof texts[index]))
          throw new Error('Tick text')
        text = savedPlainText(String(texts[index]), { limit: 384 })
        characters += text.length
        if (/[\n\r]/.test(text) || characters > 16384) throw new Error('Tick text budget')
      }
      return { value, text }
    })
  } catch {
    return fail('ticktext', 'These literal tick readings require their original text or coordinate treatment.')
  }
}

/**
 * An authored `tickangle` of 0 is the author keeping the axis' names
 * straight: they wrap or thin, never turn. Column charts keep their own
 * fitting rule instead, so diagonal labels relate to the bar above.
 * Any other angle leaves the kit's rule to turn names only where they need
 * it, since a name turned when it fits straight is only harder to read.
 */
export const savedStraightNames = axis => (axis?.tickangle === 0 ? { straight: true } : {})

/** Plotly retries null axis defaults, but array ordering requires a raw array. */
export function savedAxisDefaults(defaults = {}, supplied = {}) {
  defaults = defaults || {}
  supplied = supplied || {}
  const axis = { ...defaults, ...supplied }
  for (const key of Object.keys(defaults)) if (supplied[key] == null) axis[key] = defaults[key]
  // Plotly chooses the implicit tick mode from the raw tickvals before null
  // coercion retries template defaults. An explicit array mode still inherits.
  if (supplied.tickvals === null && supplied.tickmode == null && defaults.tickmode == null)
    axis.tickmode = (supplied.dtick !== undefined ? supplied.dtick : defaults.dtick) ? 'linear' : 'auto'
  const array = supplied.categoryarray
  const rawArray =
    (Array.isArray(array) && array.length > 0) ||
    (array != null &&
      typeof array === 'object' &&
      !Array.isArray(array) &&
      Object.hasOwn(array, 'dtype') &&
      typeof array.dtype === 'string' &&
      Object.hasOwn(array, 'bdata') &&
      (typeof array.bdata === 'string' || array.bdata instanceof ArrayBuffer) &&
      (array.shape === undefined ||
        (Object.hasOwn(array, 'shape') && ['string', 'number'].includes(typeof array.shape))))
  const orderDefault = rawArray ? 'array' : axis.categoryarray != null ? 'trace' : undefined
  axis.categoryorder = supplied.categoryorder ?? defaults.categoryorder ?? orderDefault
  // A template's categoryarray cannot activate array ordering on its own.
  // Set that resolved mode explicitly so child compilers cannot revive it.
  // Leave an entirely unspecified order free to inherit from a matched axis.
  if (axis.categoryorder === 'array' && !rawArray && (array == null || (Array.isArray(array) && !array.length)))
    axis.categoryorder = 'trace'
  // Malformed non-null arrays keep the requested mode for the bounded typed
  // category validator, rather than bypassing its conservative fallback.
  return axis
}

/** Literal tick affixes keep the same meaning on numeric and categorical rulers. */
export function savedAxisAffixes(axis = {}, reject = () => null, path = 'layout.xaxis') {
  const affix = field => {
    const value = axis[field] ?? ''
    return typeof value === 'string' &&
      value.length <= 80 &&
      !/[<>]/.test(value) &&
      !Array.from(value).some(c => c.charCodeAt(0) < 32)
      ? decodePlotlyEntities(value)
      : null
  }
  const prefix = affix('tickprefix')
  const suffix = affix('ticksuffix')
  if (prefix == null || suffix == null)
    return reject(
      'axis.affix',
      `${path}.${prefix == null ? 'tickprefix' : 'ticksuffix'}`,
      'These authored axis affixes exceed the native text contract.'
    )
  for (const [field, value] of [
    ['showtickprefix', prefix],
    ['showticksuffix', suffix],
  ]) {
    if (value && axis[field] != null && axis[field] !== 'all')
      return reject('axis.affix_visibility', `${path}.${field}`, 'Conditional tick affixes require Plotly.')
  }
  return { prefix, suffix }
}

/** Numeric axes have explicit units and precision. Never infer their scale from values. */
export function savedNumericAxis(
  axis = {},
  separators = '.,',
  reject = () => null,
  path = 'layout.yaxis',
  { partialRange: allowPartialRange = false } = {}
) {
  const ticks = savedAxisTicks(axis, reject, path)
  if (ticks === null) return null
  if (ticks?.some(tick => savedCoordinateNumber(tick.value) == null))
    return reject('axis.tick_labels', `${path}.tickvals`, 'These numeric tick positions require Plotly.')
  const affixes = savedAxisAffixes(axis, reject, path)
  if (!affixes) return null
  const { prefix, suffix } = affixes
  if (axis.autorange != null && typeof axis.autorange !== 'boolean' && axis.autorange !== 'reversed')
    return reject('axis.autorange', `${path}.autorange`, 'This autorange mode requires Plotly.')
  const format = axis.tickformat || null
  try {
    if (format != null) {
      if (typeof format !== 'string' || format.length > 36) throw new Error()
      const spec = plotlyFormatSpecifier(format)
      if (spec && (spec.width > 24 || spec.precision > 12)) throw new Error()
      let raw
      try {
        raw = formatSpecifier(format)
      } catch {
        // Invalid syntax has no padding allocation in Plotly's raw fallback.
      }
      if (raw && (raw.width > 24 || raw.precision > 12)) throw new Error()
    }
  } catch {
    return reject('axis.number_format', `${path}.tickformat`, 'This numeric tick format requires Plotly.')
  }
  const numberSeparators = savedNumberSeparators(separators)
  if (numberSeparators == null)
    return reject('format.separators', 'layout.separators', 'These numeric separators require Plotly.')
  // With no explicit autorange mode, one null endpoint asks Plotly to
  // autorange only that side. Other consumers must opt in to resolving it.
  const partialRange =
    allowPartialRange &&
    axis.autorange == null &&
    Array.isArray(axis.range) &&
    axis.range.length === 2 &&
    ((axis.range[0] === null && Number.isFinite(axis.range[1])) ||
      (Number.isFinite(axis.range[0]) && axis.range[1] === null))
      ? [...axis.range]
      : null
  if (
    axis.range != null &&
    !partialRange &&
    axis.autorange !== true &&
    axis.autorange !== 'reversed' &&
    (!Array.isArray(axis.range) ||
      axis.range.length !== 2 ||
      !axis.range.every(Number.isFinite) ||
      axis.range[0] === axis.range[1] ||
      !Number.isFinite(axis.range[1] - axis.range[0]))
  )
    return reject('axis.fixed_range', `${path}.range`, 'Use two distinct finite numeric bounds or retain Plotly.')
  const range = partialRange || axis.autorange === true || axis.autorange === 'reversed' ? null : axis.range || null
  return {
    ...(ticks ? { ticks: ticks.map(tick => ({ ...tick, value: Number(tick.value) })) } : {}),
    range: range && [...range].sort((a, b) => a - b),
    ...(partialRange ? { partialRange } : {}),
    ...(axis.autorange === 'reversed' || (range && range[0] > range[1]) ? { reversed: true } : {}),
    visible: axis.visible !== false,
    tickLabels: axis.showticklabels !== false,
    grid: axis.showgrid !== false,
    zeroLine: axis.zeroline !== false,
    title: plainPlotlyText(axis.title),
    number: { format, prefix, suffix, separators: numberSeparators },
  }
}

/** Saved linear coordinates use numeric positions without rewriting source rows. */
export function savedCoordinateNumber(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || value.trim() === '')) return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

export function savedLinearCoordinateAxis(
  axis = {},
  separators = '.,',
  reject = () => null,
  path = 'layout.xaxis',
  options = {}
) {
  if (axis.autorange != null && typeof axis.autorange !== 'boolean' && axis.autorange !== 'reversed')
    return reject('axis.autorange', `${path}.autorange`, 'This coordinate autorange mode requires Plotly.')
  if (axis.rangemode != null && !['normal', 'tozero'].includes(axis.rangemode))
    return reject('axis.rangemode', `${path}.rangemode`, 'This coordinate range mode requires Plotly.')
  const descriptor = savedNumericAxis(axis, separators, reject, path, options)
  if (!descriptor) return null
  const hover =
    axis.hoverformat != null
      ? savedNumericAxis(
          { ...axis, autorange: true, range: null, tickformat: axis.hoverformat },
          separators,
          (code, field, message) => reject(code, field.replace(/\.tickformat$/, '.hoverformat'), message),
          path
        )
      : descriptor
  if (!hover) return null
  return (
    descriptor && {
      ...descriptor,
      reading: hover.number,
      coordinate: { kind: 'linear', reversed: !!descriptor.reversed, zero: axis.rangemode === 'tozero' },
    }
  )
}

/** Plotly log ranges are exponents; explicit tick values are original values. */
export function savedLogValueAxis(axis, separators, reject, path) {
  const range = axis.range?.map(value => 10 ** value)
  if (range && range.some(value => !Number.isFinite(value) || value <= 0))
    return reject('axis.log_range', `${path}.range`, 'These logarithmic bounds cannot be represented safely.')
  const descriptor = savedNumericAxis({ ...axis, type: 'linear', range }, separators, reject, path)
  if (!descriptor) return null
  if (descriptor.ticks?.some(tick => tick.value <= 0))
    return reject('axis.log_ticks', `${path}.tickvals`, 'Logarithmic tick readings must be positive.')
  return { ...descriptor, scale: 'log' }
}

/** Render a compiled numeric descriptor with the same Plotly format adjustment. */
export function savedNumberLabel(value, descriptor, fallback) {
  if (!descriptor) return fallback()
  const { format, prefix = '', suffix = '', separators = '.,' } = descriptor
  const reading =
    format != null && !plotlyFormatSpecifier(format)
      ? String(value).replace(/-/g, '−')
      : format == null
        ? localizeNumberText(fallback(), separators)
        : formatLocale({
            decimal: separators.charAt(0),
            thousands: separators.charAt(1),
            grouping: [3],
            currency: ['$', ''],
          }).format(plotlyNumberFormat(format))(value)
  return prefix + reading + suffix
}

/**
 * The kit's own reading of a saved axis' value, `read(value, opts)`. An axis
 * that fixed a format prints it (`savedNumberLabel`). One that did not takes
 * the kit's reading between its affixes, in the figure's separators; in a
 * locale (`opts.locale`) an affix that only names a currency becomes the
 * reading's currency, placed where the locale writes it: `50 Mio. €`,
 * `€ 50 mln.`, not `€50 Mio.`.
 */
function savedKitReading(value, descriptor, read, opts) {
  if (!descriptor || descriptor.format != null) return savedNumberLabel(value, descriptor, () => read(value, opts))
  const { prefix = '', suffix = '', separators } = descriptor
  const currency = opts.locale && !(prefix && suffix) && currencyCode(prefix || suffix)
  if (currency) return read(value, { ...opts, fmt: 'currency', currency })
  return prefix + read(value, { ...opts, separators }) + suffix
}

/** A value axis' tick, `formatTick(value, opts)` on a kit axis. */
export const savedTickLabel = (value, descriptor, opts = {}) => savedKitReading(value, descriptor, formatTick, opts)

/** A value's precise reading on a saved axis, as its tooltip prints it: `preciseValueLabel` on a kit axis. */
export const savedPreciseLabel = (value, descriptor, opts = {}) =>
  savedKitReading(value, descriptor, preciseValueLabel, opts)

/** Bounded source autotyping, shared by single axes and matched panels.
 * The direct chart kit also accepts quarter/year period shorthand. Saved
 * Plotly strings retain their original categorical interpretation instead.
 * Uncertain mixed inputs return null, rather than inheriting another axis.
 */
export function savedAutomaticAxisType(coordinates, axis = {}, layout = {}) {
  if (axis.type != null && axis.type !== '-') return axis.type
  const values = coordinates.filter(
    value => value != null && value !== '' && (typeof value !== 'number' || Number.isFinite(value))
  )
  if (!values.length) return 'linear'
  if (values.every(value => savedCoordinateNumber(value) != null)) {
    if ((axis.autotypenumbers ?? layout.autotypenumbers) !== 'strict') return 'linear'
    if (values.every(value => typeof value === 'number')) return 'linear'
    return values.every(value => typeof value === 'string') ? 'category' : null
  }
  try {
    const dates = values.map(
      value => typeof value === 'string' && /^\d{4}-\d{2}(?:-|$)/.test(value) && savedDateValue(value) != null
    )
    if (dates.every(Boolean)) return 'date'
    // Plotly also accepts short years and unpadded calendar strings. Until
    // their coordinates are represented exactly, do not recast them as labels.
    if (
      dates.some(Boolean) ||
      values.some(value => typeof value === 'string' && /^\s*(?:-?\d{4}|\d{2})-(?:0?[1-9]|1[0-2])(?:-|$)/.test(value))
    )
      return null
  } catch {
    return null
  }
  if (
    values.every(value => typeof value === 'string' || typeof value === 'boolean') &&
    !values.some(
      value =>
        typeof value === 'string' &&
        savedCoordinateNumber(value.replace(/^['"%,$#\s']+|[, ]|['"%,$#\s']+$/g, '')) != null
    )
  )
    return 'category'
  return null
}

/** Select the existing horizontal Cartesian shell without changing source coordinates.
 * A horizontal bar fixes the orientation. Point-only figures need a proven
 * categorical y axis and numeric x axis; ambiguous/date axes keep their path.
 */
export function savedHorizontalCartesian(traces, layout, vector) {
  if (!traces.length) return false
  const bars = traces.filter(trace => trace.type === 'bar')
  if (bars.length) return bars.every(trace => trace.orientation === 'h')
  return traces.every(trace => {
    if (!['scatter', 'scattergl'].includes(trace.type || 'scatter') || trace.stackgroup) return false
    const axisType = letter => {
      const ref = trace[`${letter}axis`] || letter
      const owner = traces.find(
        candidate => (candidate[`${letter}axis`] || letter) === ref && vector(candidate[letter])?.length
      )
      return savedAutomaticAxisType(
        owner ? vector(owner[letter]) : [],
        layout[`${letter}axis${ref.slice(1)}`] || {},
        layout
      )
    }
    return ['linear', 'log'].includes(axisType('x')) && axisType('y') === 'category'
  })
}
