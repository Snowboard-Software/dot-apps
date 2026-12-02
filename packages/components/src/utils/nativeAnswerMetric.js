import { format, formatLocale, formatSpecifier } from 'd3-format'
import { decodePlotlyEntities, plainPlotlyText, plotlyNumberFormat } from './nativeAnswerFormatting'
import { kpiDeltaReading } from './kpiFormat'

const finite = value => typeof value === 'number' && Number.isFinite(value)
const plain = value => typeof value === 'string' && !/[<>]/.test(value) && value.length <= 120
const colorSupported = value =>
  value == null || (typeof value === 'string' && value.length <= 120 && !/[<>;]/.test(value))
// Without an authored format a reading keeps six significant digits, which d3
// writes as 1.284e+6 once it rounds to a million (999,999.5 does). Plotly's
// indicator reads those as 1.284M and 2.5B, so the native reading takes its
// SI form there.
const automaticFormat = value => (Math.abs(value) >= 999999.5 && Math.abs(value) < 1e15 ? ',.4~s' : ',.6~g')
function formatted(value, options, { field, reject, render, defaultFormat }) {
  const spec = options.valueformat ?? defaultFormat
  const prefix = options.prefix ?? ''
  const suffix = options.suffix ?? ''
  for (const [key, text] of [
    ['prefix', prefix],
    ['suffix', suffix],
  ])
    if (!plain(text)) return reject(`${field}.${key}`, 'This metric affix requires Plotly.')
  // An unspecified precision uses the native readable default. Authored formats
  // remain exact; the unrounded numeric value is always retained in the dataset
  // and metric accessibility reading.
  if (spec != null && typeof spec !== 'string')
    return reject(`${field}.valueformat`, 'A metric number format must be a string.')
  try {
    const adjusted = spec ? plotlyNumberFormat(spec) : automaticFormat(value)
    // Plotly's trim shorthand can invalidate an otherwise valid signed D3
    // format (for example +,.0f -> ~+,.0f). Its numberFormat then prints the
    // unformatted value. Preserve that actual reading, including its sign.
    let parsed, reading
    try {
      parsed = formatSpecifier(adjusted)
      reading = () => render(adjusted)(value)
    } catch {
      parsed = formatSpecifier(spec)
      reading = () => String(value)
    }
    if ((parsed.width || 0) > 64 || (parsed.precision || 0) > 20)
      return reject(`${field}.valueformat`, 'This metric format exceeds the native reading budget.')
    // Indicator readings go through Plotly's axis formatter, which also
    // normalizes the minus signs in scientific exponents. Its automatic
    // reading names billions B; an authored `s` format keeps d3's G.
    const number = reading().replace(/-/g, '−')
    const output =
      decodePlotlyEntities(prefix) + (spec ? number : number.replace(/G$/, 'B')) + decodePlotlyEntities(suffix)
    return output.length <= 160 ? output : reject(field, 'This metric reading exceeds the native reading budget.')
  } catch {
    return reject(`${field}.valueformat`, 'This metric number format requires Plotly.')
  }
}

function metricRenderer(separators) {
  if (
    separators != null &&
    (typeof separators !== 'string' || separators.length !== 2 || separators[0] === separators[1])
  )
    return null
  return separators
    ? formatLocale({ decimal: separators[0], thousands: separators[1], grouping: [3], currency: ['$', ''] }).format
    : format
}

/** The saved metric and its trend retain the same authored numeric format. */
export function metricNumberReading(value, options = {}, layout = {}) {
  const render = metricRenderer(layout.separators)
  return render ? formatted(value, options, { field: 'number', reject: () => null, render }) : null
}

function compileComparison(trace, reject, render) {
  const spec = trace.delta || {}
  if (spec.relative != null && typeof spec.relative !== 'boolean')
    return reject('delta.relative', 'This comparison mode requires Plotly.')
  const reference = spec.reference ?? trace.value
  if (!finite(reference) || (spec.relative && reference === 0))
    return reject('delta.reference', 'This metric comparison requires Plotly.')
  if (spec.position && !['top', 'bottom'].includes(spec.position))
    return reject('delta.position', 'This comparison placement requires Plotly.')
  const absoluteChange = trace.value - reference
  const change = spec.relative ? absoluteChange / reference : absoluteChange
  if (!finite(change)) return reject('delta.reference', 'This metric comparison is not finite.')
  const reading =
    change === 0
      ? ''
      : formatted(change, spec, { field: 'delta', reject, render, defaultFormat: spec.relative ? '2%' : '' })
  if (reading == null) return null
  const symbolDirection = change >= 0 ? 'increasing' : 'decreasing'
  const symbol = spec[symbolDirection]?.symbol
  if (symbol != null && !plain(symbol))
    return reject(`delta.${symbolDirection}.symbol`, 'This comparison symbol requires Plotly.')
  // Plotly colors the absolute change, even when a negative reference reverses
  // the relative change's sign and glyph.
  const increasing = absoluteChange >= 0
  const colorDirection = increasing ? 'increasing' : 'decreasing'
  const color = spec[colorDirection]?.color || null
  if (!colorSupported(color)) return reject(`delta.${colorDirection}.color`, 'This comparison color requires Plotly.')
  return {
    delta: kpiDeltaReading(change, change === 0 ? '-' : reading, {
      color,
      symbol: change !== 0 && symbol != null ? decodePlotlyEntities(symbol) : undefined,
      above: spec.position === 'top',
    }),
    values: { Reference: reference, Change: change },
  }
}

/** One final indicator reading, also used within the shared metric panel shell. */
export function compileMetric(trace, base) {
  const reject = (field, message) => base.reject('metric.encoding', `data[0].${field}`, message)
  const render = metricRenderer(base.layout.separators)
  if (!render) return base.reject('format.separators', 'layout.separators', 'These numeric separators require Plotly.')
  const mode = trace.mode || 'number'
  if (!['number', 'number+delta'].includes(mode)) return reject('mode', 'This indicator mode requires Plotly.')
  if (!finite(trace.value)) return reject('value', 'A native metric needs a finite numeric reading.')
  const number = trace.number || {}
  const display = formatted(trace.value, number, { field: 'number', reject, render })
  if (display == null) return null
  if (!colorSupported(number.font?.color)) return reject('number.font.color', 'This metric color requires Plotly.')
  const comparison = mode === 'number+delta' ? compileComparison(trace, reject, render) : null
  if (mode === 'number+delta' && !comparison) return null
  const row = { Value: trace.value, ...comparison?.values }
  const label = plainPlotlyText(trace.title)
  return {
    attrs: {
      ...base.attrs,
      type: 'metric',
      height: 160,
      y: 'Value',
      'metric-reading': display,
      'metric-delta': comparison?.delta ?? null,
      'metric-color': number.font?.color,
      title: base.attrs.title || label,
    },
    metricTitle: label,
    dataset: {
      rows: [row],
      columns: Object.keys(row),
    },
  }
}
