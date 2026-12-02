/** Preserve measure units across every compatible saved-figure family. */
import { currencyCode } from './kpiFormat'
import { plotlyFormatSpecifier } from './nativeAnswerFormatting'

/** onUnsupported receives structural sources, never unit values or authored text. */
export function figureUnits(axis = {}, templates = [], token = 'y', onUnsupported = null) {
  axis = axis || {}
  const reject = readings => {
    onUnsupported?.(readings.map(reading => reading.source))
    return null
  }
  const axisReading = field => ({ value: axis[field], source: { axis: field } })
  const templateReading = (value, index) => ({ value, source: { template: index } })
  const valuePattern = `%\\{${token}(?:[:|][^}]*)?\\}`
  const unitPattern = new RegExp(`${valuePattern}\\s*[\\p{L}°]|[\\p{L}°]+\\s*${valuePattern}`, 'u')
  const unsupported = templates
    .map((value, i) => templateReading(value, i))
    .filter(r => unitPattern.test(r.value || ''))
  if (unsupported.length) return reject(unsupported)

  const formats = [
    axisReading('tickformat'),
    ...templates.flatMap((template, i) =>
      [...String(template || '').matchAll(new RegExp(`%\\{${token}:([^}]+)\\}`, 'g'))].map(m =>
        templateReading(m[1], i)
      )
    ),
  ].filter(reading => reading.value && plotlyFormatSpecifier(reading.value))
  const symbols = templates.flatMap((template, i) =>
    [
      ...String(template || '').matchAll(new RegExp(`([$£€¥])\\s*${valuePattern}`, 'g')),
      ...String(template || '').matchAll(new RegExp(`${valuePattern}\\s*([$£€¥])`, 'g')),
    ].map(match => templateReading(match[1], i))
  )
  const prefixes = [
    axisReading('tickprefix'),
    ...symbols,
    ...formats.map(r => ({ ...r, value: r.value.match(/^[$£€¥]/)?.[0] })),
  ].filter(reading => reading.value)
  const prefixValues = [...new Set(prefixes.map(reading => reading.value))]
  if (prefixValues.length > 1) return reject(prefixes)
  const prefix = prefixValues[0] || ''
  const suffix = axis.ticksuffix || ''
  if (suffix && suffix !== '%') return reject([axisReading('ticksuffix')])
  const ratios = formats.filter(reading => /[%p]$/.test(reading.value))
  const percentUnits = [
    ...(suffix === '%' ? [axisReading('ticksuffix')] : []),
    ...templates.flatMap((template, i) =>
      new RegExp(`${valuePattern}\\s*%`).test(template || '') ? [templateReading('%', i)] : []
    ),
  ]
  if ((ratios.length && percentUnits.length) || (prefix && (ratios.length || percentUnits.length)))
    return reject([...prefixes, ...ratios, ...percentUnits])
  if (ratios.length) return { fmt: 'percent-ratio' }
  if (percentUnits.length) return { fmt: 'percent-unit' }
  const currency = prefix ? currencyCode(prefix) : null
  if (prefix && !currency) return reject(prefixes)
  return currency ? { fmt: 'currency', currency } : { fmt: 'number' }
}

/**
 * The decimals a reading's own number format fixes, from a source spelled
 * `%{value:...}` (`savedHoverFields`): `,.0f` and `,d` none, `.2f` and `.1%`
 * that many. null where it fixes none (no format, `,`, `$`), so the card's
 * precise reading stands; false where the card cannot print what Plotly
 * does, SI (`.2s`), any other notation, a sign or a date (`|%b %Y`), so the
 * figure keeps Plotly's reading.
 */
export function figureDecimals(source) {
  const [, separator, format] = /%\{value([:|])([^}]*)\}/.exec(source || '') || []
  if (!separator) return null
  if (separator === '|') return false
  // Plotly prints a reading under a format it cannot parse unformatted.
  const spec = plotlyFormatSpecifier(format)
  if (!spec) return null
  if (spec.sign !== '-' || spec.precision > 20) return false
  if (spec.type === 'd') return 0
  if (['f', '%'].includes(spec.type) && spec.precision != null && !spec.trim) return spec.precision
  return spec.type === '' && spec.precision == null ? null : false
}

/** Exact authored hover and an independent numeric axis can retain literal measure units. */
export function savedCartesianUnits(axis, formats, token, { hasAuthoredReadings = false, axisPath } = {}) {
  let sources = []
  const style = figureUnits(
    axis,
    formats.map(format => format.value),
    token,
    rejected => {
      sources = rejected
    }
  )
  if (style) return { style, literalUnits: false, paths: [] }
  if (hasAuthoredReadings) return { style: { fmt: 'number' }, literalUnits: true, paths: [] }
  return {
    style: null,
    literalUnits: false,
    paths: [
      ...new Set(sources.map(source => (source.axis ? `${axisPath}.${source.axis}` : formats[source.template].path))),
    ],
  }
}
