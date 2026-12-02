/** Parse Plotly hover readings as data. Never evaluate markup or expressions. */
import { format as numberFormat, formatLocale, formatSpecifier } from 'd3-format'
import { decodeY } from './viewTransforms'
import { waterfallSteps } from '@/components/charts/waterfallLayout'
import { repeatsShare } from '@/components/charts/format'
import { currencyCode, preciseValueLabel } from './kpiFormat'
import { localeFull } from './localeNumber'
import { READING_LOCALE } from './nativeAnswerFormatting'
import {
  decodePlotlyEntities,
  plotlyNumberFormat,
  localizeNumberText,
  savedDateFormatter,
  savedNumberSeparators,
} from './nativeAnswerFormatting'

export const SAVED_HOVER = Symbol('saved hover readings')
export const SAVED_HOVER_ROLES = Symbol('saved hover field roles')
export const SAVED_HOVER_FAILURE = Symbol('unsupported saved hover')
export const SAVED_HOVER_SOURCE = Symbol('saved hover source field')
export const SAVED_HOVER_DISABLED = Symbol('saved hover disabled')
/** A subplot panel's raw headings, which Express repeats as a hover line. */
export const SAVED_HOVER_HEADINGS = Symbol('saved panel headings')

/** Hover flags select existing readings; they do not change plotted data. */
export function prepareSavedHoverInfo(trace, index) {
  if (!['bar', 'scatter', 'scattergl', 'waterfall'].includes(trace.type || 'scatter')) return trace
  const info = trace.hoverinfo
  if (
    typeof trace.hovertemplate === 'string' &&
    trace.hovertemplate &&
    typeof info === 'string' &&
    /^(?:skip|none|all|(?:x|y|text|name)(?:\+(?:x|y|text|name))*)$/.test(info)
  )
    return { ...trace, hoverinfo: undefined }
  if (info === 'skip' || info === 'none')
    return {
      ...trace,
      hoverinfo: undefined,
      hovertemplate: undefined,
      [SAVED_HOVER_DISABLED]: true,
    }
  if (info == null || info === 'all' || typeof info !== 'string') return trace
  const fields = [...new Set(info.split('+'))]
  if (!fields.length || fields.some(field => !['x', 'y', 'text', 'name'].includes(field))) return trace
  if (trace.hovertemplate) return { ...trace, hoverinfo: undefined }
  const count = pointVector(trace.x)?.length
  if (count == null) return trace
  try {
    const hovertext = fields.includes('text') ? savedDefaultHoverText(trace, count) : trace.hovertext
    const name = trace.name == null ? `trace ${index}` : String(trace.name)
    const template =
      fields
        .map(field => `%{${field === 'text' ? 'hovertext' : field === 'name' ? 'fullData.name' : field}}`)
        .join('<br>') + '<extra></extra>'
    return {
      ...trace,
      name,
      hovertext,
      hovertemplate: template,
      hoverinfo: undefined,
      [SAVED_HOVER_SOURCE]: 'hoverinfo',
    }
  } catch {
    return trace
  }
}
export const SAVED_HOVER_ORIGINAL_TEMPLATE = Symbol('saved original hover template')
export const SAVED_LABELS = Symbol('saved point labels')
export const SAVED_LABEL_POLICY = Symbol('saved point label density')
export const SAVED_LABEL_FAILURE = Symbol('unsupported saved point labels')
export const MAX_SAVED_HOVER_LINES = 32
const MAX_SAVED_HOVER_CHARACTERS = 8192

/** Bound source content, not tooltip geometry. The shared card handles overflow. */
export function savedHoverFits(point, { allowEmpty = false } = {}) {
  const lines = point?.lines
  return (
    Array.isArray(lines) &&
    lines.length <= MAX_SAVED_HOVER_LINES &&
    (lines.length > 0 || allowEmpty) &&
    lines.every(line => typeof line === 'string' && line.length <= 1024) &&
    lines.reduce((sum, line) => sum + line.length, 0) <= MAX_SAVED_HOVER_CHARACTERS
  )
}

const scalar = value => value == null || ['string', 'number', 'boolean'].includes(typeof value)
// A number as plotly.py writes a float in a list ('15673461506.020002').
const PLAIN_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i
const vector = value =>
  (Array.isArray(value) ? value : decodeY(value))?.map(v => (typeof v === 'number' && !Number.isFinite(v) ? null : v))
function pointVector(value) {
  // Bound coordinate allocation before expanding distinct point templates.
  if (Array.isArray(value) && value.length > 10000) return null
  if (typeof value?.bdata === 'string' && value.bdata.length > Math.ceil((10000 * 8) / 3) * 4 + 16) return null
  const values = vector(value)
  return values?.length <= 10000 ? values : null
}
function boundedVector(value, count, { allowMissing = false } = {}) {
  if (!Number.isInteger(count) || count < 0 || count > 120000) return null
  if (Array.isArray(value))
    return value.length <= 120000 && (allowMissing || value.length >= count) ? vector(value).slice(0, count) : null
  if (
    typeof value?.bdata !== 'string' ||
    !['f8', 'f4', 'i4', 'i2', 'i1', 'u4', 'u2', 'u1'].includes(value.dtype) ||
    value.bdata.length > Math.ceil((120000 * Number(value.dtype[1])) / 3) * 4 + 16
  )
    return null
  const data = vector(value)
  return data && data.length <= 120000 && (allowMissing || data.length >= count) ? data.slice(0, count) : null
}
const entities = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  mu: 'μ',
  times: '×',
  plusmn: '±',
  deg: '°',
}
const textStyles = new Set([
  'font-size',
  'font-family',
  'font-weight',
  'font-style',
  'color',
  'letter-spacing',
  'background-color',
  'text-decoration',
])
/** Inline typography is supplied by Dot; retain the complete text as inert data. */
const superscripts = Object.fromEntries(
  Array.from('0123456789+-=()ni').map((char, i) => [char, Array.from('⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿⁱ')[i]])
)
function withoutTextStyling(value) {
  return value.replace(/<span(?:\s+style=(["'])([\s\S]*?)\1)?\s*>|<\/span\s*>/gi, (tag, _, style) => {
    if (style && style.split(';').some(rule => rule.trim() && !textStyles.has(rule.split(':')[0].trim().toLowerCase())))
      return tag
    if (/\bline-through\b/i.test(style || '')) return tag
    return ''
  })
}
function templateTypography(value) {
  // Preserve literal template exponents and footnote indices as Unicode text.
  // Dynamic readings and identity fields keep their existing markup boundary.
  return withoutTextStyling(value).replace(/<sup>([0-9+\-=()ni]{1,8})<\/sup>/g, (_, text) =>
    Array.from(text, char => superscripts[char]).join('')
  )
}
export function savedPlainText(value, { limit = 1024 } = {}) {
  if (typeof value !== 'string' || value.length > limit) throw new Error('Text budget')
  value = withoutTextStyling(value)
    .replace(/<br\s*\/?\s*>/gi, '\n')
    .replace(/<\/?(?:b|strong|i|em)>/gi, '')
  // Plotly SVG text treats unknown tags and comparisons such as '< 5' as
  // literal text. Vue does too. Only recognized semantic markup needs a
  // separate representation; never interpret arbitrary strings as HTML.
  // Styled known tags may hide or strike out a reading. Do not mistake them
  // for unknown literal tags, or strip their meaning with their attributes.
  if (/<\/?(?:a|s|u|sup|sub|span|b|strong|i|em|br)\b/i.test(value)) throw new Error('Semantic markup')
  return value.replace(/&([^;\s]+);/g, (_, entity) => {
    if (Object.hasOwn(entities, entity)) return entities[entity]
    const decimal = /^#(\d+)$/.exec(entity),
      hex = /^#x([0-9a-f]+)$/i.exec(entity)
    const code = decimal ? Number(decimal[1]) : hex ? parseInt(hex[1], 16) : NaN
    if (!Number.isInteger(code) || code < 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff))
      throw new Error('Unknown entity')
    return String.fromCodePoint(code)
  })
}

function reading(trace, token, coordinates) {
  if (token === 'z' && trace.type !== 'heatmap') throw new Error('Unsupported reading')
  if (token === 'fullData.name') {
    if (typeof trace.name !== 'string') throw new Error('Implicit trace name')
    return () => trace.name
  }
  const custom = /^customdata\[(\d+)\]$/.exec(token)
  if (custom) {
    if (!Object.hasOwn(coordinates, 'customdata'))
      coordinates.customdata = customRows(trace.customdata, coordinates.x.length)
    return index => {
      const row = coordinates.customdata?.[index]
      if (row != null && typeof row === 'object' && !Array.isArray(row)) throw new Error('Unsupported custom data row')
      // Plotly's indexed customdata lookup requires an array. A scalar string
      // is not a row whose first character is the requested business field.
      return Array.isArray(row) ? row[Number(custom[1])] : undefined
    }
  }
  if (token === 'customdata') {
    const data = customRows(trace.customdata, coordinates.x.length)
    return index => data?.[index]
  }
  const pointProperty = /^(marker\.(?:color|size)|error_[xy]\.(?:array|arrayminus))$/.exec(token)
  if (pointProperty) {
    const [object, property] = token.split('.')
    const value = trace[object]?.[property]
    if (Array.isArray(value) || value?.bdata) {
      const data = boundedVector(value, coordinates.x.length)
      if (!data) throw new Error('Invalid point property vector')
      return index => data[index]
    }
    return () => value
  }
  if (trace.type === 'waterfall' && ['initial', 'final', 'delta'].includes(token))
    return index => coordinates[token]?.[index]
  if (trace.type === 'funnel' && ['percentInitial', 'percentPrevious', 'percentTotal'].includes(token))
    return index => coordinates[token]?.[index]
  if (!['x', 'y', 'z', 'text', 'hovertext'].includes(token)) throw new Error('Unsupported reading')
  const values = trace[token]
  let data = coordinates[token]
  if (!data && Array.isArray(values)) {
    if (values.length > 120000) throw new Error('Point text budget')
    data = values.slice(0, coordinates.x.length)
  } else if (!data && values?.bdata != null) {
    data = boundedVector(values, coordinates.x.length, { allowMissing: true })
    if (!data) throw new Error('Invalid point text vector')
  }
  return data ? index => data[index] : () => values
}

/**
 * A funnel stage's shares as Plotly reads them: of the first stage, of the
 * stage before and of every stage. A share of an empty stage is not a number.
 */
export function funnelShares(values) {
  const total = values.reduce((sum, value) => sum + value, 0)
  return {
    percentInitial: values.map(value => value / values[0]),
    percentPrevious: values.map((value, i) => (i ? value / values[i - 1] : 1)),
    percentTotal: values.map(value => value / total),
  }
}

function customRows(value, count) {
  if (value == null) return null
  // Plotly reads customdata by point index, even when it contains more rows
  // than the trace. Never realign those rows or infer another aggregation.
  if (Array.isArray(value)) {
    if (value.length > 120000) throw new Error('Custom data budget')
    return value.slice(0, count)
  }
  if (value?.bdata && !value.shape) {
    const data = boundedVector(value, count, { allowMissing: true })
    if (!data) throw new Error('Invalid custom data vector')
    return data
  }
  const shape = typeof value?.shape === 'string' && /^(\d+)(?:,\s*(\d+))?$/.exec(value.shape)
  if (!shape || (shape[2] && (Number(shape[2]) < 1 || Number(shape[2]) > 64)))
    throw new Error('Invalid custom data shape')
  const rows = Number(shape[1]),
    columns = Number(shape[2] || 1)
  const data = boundedVector(value, rows * columns)
  if (!data) throw new Error('Invalid custom data matrix')
  // Typed arrays follow the same point-index lookup as ordinary arrays.
  // Extra rows are unused; absent rows remain absent, never shifted or filled.
  if (!shape[2]) return data.slice(0, count)
  return Array.from({ length: Math.min(rows, count) }, (_, index) => data.slice(index * columns, (index + 1) * columns))
}

/** One column of a trace's custom data, a scalar per point, or null when a point has none. */
export function savedCustomColumn(value, column, count) {
  try {
    const rows = customRows(value, count)
    if (!rows || rows.length !== count) return null
    if (!rows.every(row => (Array.isArray(row) ? column < row.length : column === 0))) return null
    const cells = rows.map(row => (Array.isArray(row) ? row[column] : row))
    return cells.every(cell => cell == null || typeof cell === 'string' || Number.isFinite(cell)) ? cells : null
  } catch {
    return null
  }
}

// Spaces, punctuation and symbols: what may stand between readings without
// naming one, as in `%{label}: %{value} (%{percent})`.
const SEPARATORS = /^[\s\p{P}\p{S}]*/u

/**
 * The fields of a pie or treemap hover template, one per reading. Express
 * writes `category=%{label}<br>revenue=%{value}`, authors write
 * `<b>%{label}</b><br>Revenue: %{value:$,.0f}`. A field is
 * `{ name, token, source }`: the words before its `=` or `:`, '' when it has
 * none; the Plotly token it reads; and the reading with the symbols around it,
 * respelled as `%{value}` so that `figureUnits` reads any field's units alike.
 *
 * The native card prints field names and readings and nothing else, so a word
 * that names no reading, or a comparison, returns null.
 */
export function savedHoverFields(template) {
  if (template == null || template === '') return []
  if (typeof template !== 'string' || template.length > 1024) return null
  const fields = []
  const lines = template
    .replace(/<extra>([\s\S]*?)<\/extra>/gi, '<br>$1')
    .replace(/<\/?(?:b|strong|i|em|span|sup|sub)\b[^>]*>/gi, '')
    .split(/<br\s*\/?\s*>|\n/i)
  for (const line of lines) {
    // Even entries are literal text, odd ones the readings between them.
    const parts = line.split(/(%\{[^}]*\})/)
    const literals = []
    for (let i = 0; i < parts.length; i += 2) {
      const text = decodePlotlyEntities(parts[i])
      if (/%\{|[<>≤≥≠]/.test(text)) return null
      const lead = SEPARATORS.exec(text)[0]
      const rest = text.slice(lead.length)
      // Words must end in the `=` or `:` that names the next reading.
      const named = rest && i + 1 < parts.length ? /^([\s\S]*?)\s*[=:]([\s\p{P}\p{S}]*)$/u.exec(rest) : null
      if (rest && !named) return null
      literals.push({ lead, name: named ? named[1].trim() : '', trail: named ? named[2] : lead })
    }
    for (let i = 1; i < parts.length; i += 2) {
      const [, token, format = ''] = /^%\{([^}:|]+)([:|][^}]*)?\}$/.exec(parts[i]) || []
      if (!token) return null
      const before = literals[(i - 1) / 2],
        after = literals[(i + 1) / 2]
      fields.push({ name: before.name, token, source: `${before.trail}%{value${format}}${after.lead}` })
    }
  }
  return fields
}

/**
 * A pie's or treemap's hover fields by role: `names` and units `sources` for
 * each role in `roles` that the template reads, and `extras`, the custom
 * columns it reads beside them. Express copies each hovered column into custom
 * data even when it is the label or the value, so a column equal to the labels,
 * the values or each slice's share takes that role and its name. A role keeps
 * the first name it is given, and one token read under two names is refused:
 * the native card prints one row per role.
 * Returns `{ problem: [code, field, message] }` for the first field it cannot show.
 */
export function savedPartFields(trace, { labels, values, roles }) {
  const fields = savedHoverFields(trace.hovertemplate)
  if (!fields)
    return {
      problem: [
        'tooltip.label_text',
        'hovertemplate',
        'Words in this hover template would be lost in a native tooltip.',
      ],
    }
  const names = {},
    sources = {},
    extras = []
  const take = (role, field) => {
    if (names[role] && field.name && field.name !== names[role]) return false
    names[role] = names[role] || field.name
    sources[role] = [...(sources[role] || []), field.source]
    return true
  }
  const unmapped = {
    problem: [
      'tooltip.token',
      'hovertemplate',
      'This hover template contains readings not yet mapped to native tooltips.',
    ],
  }
  for (const field of fields) {
    const custom = /^customdata\[(\d+)\](?:\[(\d+)\])?$/.exec(field.token)
    // Plotly prints a custom reading of a trace without custom data as its raw token.
    if (custom && trace.customdata == null) return unmapped
    if (!custom) {
      if (!roles.includes(field.token)) return unmapped
      if (!take(field.token, field))
        return { problem: ['tooltip.duplicate_label', 'hovertemplate', 'One reading under two names requires Plotly.'] }
      continue
    }
    // Express indexes custom data by column, `%{customdata[1]}`. Plotly hands
    // a slice the rows it sums, so its own spelling is `%{customdata[0][1]}`.
    const column = custom[2] == null ? Number(custom[1]) : custom[1] === '0' ? Number(custom[2]) : -1
    const cells = column >= 0 ? savedCustomColumn(trace.customdata, column, labels.length) : null
    if (!cells) return { problem: ['tooltip.custom_data', 'customdata', 'These per-point readings require Plotly.'] }
    const repeats = {
      label: () => cells.every((cell, i) => cell != null && String(cell) === String(labels[i])),
      value: () => cells.every((cell, i) => cell === values[i]),
      percent: () => repeatsShare(cells, values),
    }
    const role = roles.find(name => repeats[name]?.())
    if (!role || !take(role, field)) extras.push({ name: field.name, cells, source: field.source })
  }
  return { names, sources, extras }
}

function coordinateFormatter(trace, token, layout) {
  // Heatmap colorbar tick formatting belongs to its key, while Plotly's z
  // reading has its own hover format. Auxiliary fields never inherit either.
  if (token === 'z')
    return trace.zhoverformat ? formatter(':', trace.zhoverformat, layout) : formatter(null, null, layout)
  if (!['x', 'y'].includes(token)) return formatter(null, null, layout)
  const axis = layout[`${token}axis${trace[`${token}axis`]?.slice(1) || ''}`] || {}
  // These depend on tick positions or literal aliases and cannot be inferred
  // from a single reading without Plotly's complete axis calculation.
  if (axis.labelalias || axis.tickformatstops?.length) throw new Error('Contextual axis format')
  const tickvals = axis.tickvals == null ? [] : pointVector(axis.tickvals)
  const ticktext = axis.ticktext == null ? [] : pointVector(axis.ticktext)
  if (!tickvals || !ticktext || tickvals.length > 256 || ticktext.length > 256) throw new Error('Tick reading budget')
  const ticks = new Map()
  // Plotly searches authored ticks from the start; repeated coordinates keep
  // the first literal alias rather than replacing it with the last label.
  tickvals.forEach((value, index) => {
    const key = String(value)
    if (!ticks.has(key)) ticks.set(key, ticktext[index])
  })
  const spec = trace[`${token}hoverformat`] || axis.hoverformat || axis.tickformat
  const render =
    spec && axis.type !== 'category'
      ? formatter(axis.type === 'date' ? '|' : ':', spec, layout)
      : formatter(null, null, layout)
  const prefix = axis.showtickprefix === 'none' ? '' : axis.tickprefix || ''
  const suffix = axis.showticksuffix === 'none' ? '' : axis.ticksuffix || ''
  // In a locale an unformatted reading is the kit's precise one, written the
  // locale's way and in the axis' currency where an affix names one
  // (`184.100.000 €`), never Plotly's raw `€184100000`.
  const locale = !spec && !['date', 'category'].includes(axis.type) && layout[READING_LOCALE]
  const currency = locale && !(prefix && suffix) && currencyCode(prefix || suffix)
  const read = locale
    ? value =>
        typeof value === 'number'
          ? currency
            ? preciseValueLabel(value, { fmt: 'currency', currency, locale })
            : `${prefix}${localeFull(value, { locale, decimals: 20 })}${suffix}`
          : `${prefix}${render(value)}${suffix}`
    : value => `${prefix}${render(value)}${suffix}`
  return value => ticks.get(String(value)) ?? read(value)
}

function formatter(separator, spec, layout = {}) {
  if (!separator)
    return value =>
      typeof value === 'number' ? localizeNumberText(String(value), layout.separators) : String(value ?? '')
  if (separator === ':') {
    // Bound width and precision before constructing a D3 formatter. Plotly
    // accepts more formats; unsupported ones retain its original renderer.
    if (spec.length > 64) throw new Error('Unsupported number format')
    let parsed
    try {
      parsed = formatSpecifier(plotlyNumberFormat(spec))
    } catch {
      // Plotly's short-format adjustment predates full D3 width/alignment.
      // Parse valid full forms directly before discarding their padding.
      try {
        parsed = formatSpecifier(spec)
      } catch {
        // Plotly's invalid-format fallback preserves the raw reading. Do not
        // guess a currency, percentage scale or arithmetic from malformed syntax.
        return value => String(value ?? '')
      }
      if (parsed.precision == null && /[fsp]$/.test(spec)) parsed.trim = true
    }
    if (!['', 'd', 'e', 'f', 'g', 'p', 'r', 's', '%', 'n'].includes(parsed.type) || parsed.precision > 20)
      throw new Error('Unsupported number format')
    // Fixed-width padding belongs to Plotly's text layout. Native cards align
    // values themselves, while preserving scale, units, sign and precision.
    parsed.width = undefined
    parsed.fill = ' '
    parsed.align = '>'
    parsed.zero = false
    const normalized = parsed.toString()
    const separators = savedNumberSeparators(layout.separators)
    if (separators == null) throw new Error('Unsupported separators')
    const render =
      separators === '.,'
        ? numberFormat(normalized)
        : formatLocale({
            decimal: separators.charAt(0),
            thousands: separators.charAt(1),
            grouping: [3],
            currency: ['$', ''],
          }).format(normalized)
    return value => {
      if (value == null) return ''
      // Plotly serializes numeric point text as strings. A numeric format
      // gives those strings an unambiguous numeric meaning, unlike free text.
      const numeric = typeof value === 'string' && PLAIN_NUMBER.test(value.trim()) ? Number(value) : value
      if (typeof numeric !== 'number' || !Number.isFinite(numeric)) throw new Error('Non-numeric formatted reading')
      return render(numeric)
    }
  }
  const render = savedDateFormatter(spec)
  if (!render) throw new Error('Unsupported date format')
  return render
}

/**
 * One line of Plotly Express's hover grammar, `<name>=<reading>`: a column it
 * reads as a token (`month=%{x}`, `sales=%{y:,.0f}`, `orders=%{customdata[0]}`)
 * or a colour, symbol or facet column whose value the trace fixes
 * (`region=North`), which is also how Express titles a facet. `{ name, token,
 * format }` or `{ name, literal }`; null for any other line, which stays as
 * authored.
 */
export function expressField(line) {
  const field = /^([^=\n]{1,80})=([^=\n]{1,256})$/.exec(line)
  if (!field || /%\{/.test(field[1])) return null
  const token = /^%\{([^}:|]+)([:|][^}]*)?\}$/.exec(field[2])
  if (token) return { name: field[1], token: token[1], format: token[2] || '' }
  return /%\{/.test(field[2]) ? null : { name: field[1], literal: field[2] }
}

function savedHoverPoint(trace, layout, rawTemplate, originalTemplate, coordinates, { allowEmpty, normalizeMissing }) {
  if (typeof rawTemplate !== 'string' || !rawTemplate || rawTemplate.length > 1024) return null
  const template = templateTypography(rawTemplate)
  // Plotly resolves metadata in trace names and coerces non-string names.
  // Keep its renderer when that identity is not an exact authored string.
  if (trace.name != null && (typeof trace.name !== 'string' || /%\{/.test(trace.name))) return null
  // Inline emphasis can be restyled by the native card. Links, images,
  // authored CSS and other semantic HTML need the Plotly renderer.
  if (/<\/?(?:a|s|u|sup|sub|span)\b/i.test(template)) return null
  const sourceOf = value =>
    value
      .replace(/<extra>([\s\S]*?)<\/extra>/gi, (_, content) =>
        content && !/^(?:\s*<\/[a-z][\w-]*>\s*)+$/i.test(content) ? `<br>${content}` : ''
      )
      .replace(/<br\s*\/?\s*>/gi, '\n')
      .replace(/<\/?(?:b|strong|i|em)>/gi, '')
  const source = sourceOf(template)
  // A normalized customdata alias is still an auxiliary source reading.
  // Only an authored coordinate token can identify a shared heading.
  if (typeof originalTemplate !== 'string' || originalTemplate.length > 1024) return null
  const headingSources = sourceOf(templateTypography(originalTemplate)).split('\n')
  const parts = []
  const token = /%\{([^}:|]+)(?:([:|])([^}]*))?\}/g
  let end = 0
  try {
    // A literal bold first line can supply the series heading. Dynamic
    // fields remain readings even when their current value equals the name.
    const firstLine = templateTypography(originalTemplate).split(/<br\s*\/?\s*>|<extra>|\r?\n/i, 1)[0]
    const literalHeading = /^\s*<(b|strong)>([^<>]*)<\/\1>\s*$/i.exec(firstLine)
    const headingText = literalHeading && savedPlainText(literalHeading[2]).trim()
    const literalSeriesHeading =
      headingText && !/%\{/.test(headingText) && trace.name != null && headingText === savedPlainText(trace.name).trim()
    const reads = coordinates.reads
    for (const match of source.matchAll(token)) {
      parts.push(source.slice(end, match.index))
      if (!reads.has(match[1])) reads.set(match[1], reading(trace, match[1], coordinates))
      parts.push({
        read: reads.get(match[1]),
        render: match[2] ? formatter(match[2], match[3], layout) : coordinateFormatter(trace, match[1], layout),
        optional:
          /^(?:customdata(?:\[\d+\])?|text|hovertext)$/.test(match[1]) ||
          (trace.type === 'heatmap' && match[1] === 'z'),
      })
      end = match.index + match[0].length
    }
    parts.push(source.slice(end))
    if (parts.some(part => typeof part === 'string' && /%\{|<\/?extra/i.test(part))) return null
    const sourceLines = source.split('\n')
    const category = horizontalBars(trace) ? 'y' : 'x'
    const measure = category === 'x' ? 'y' : 'x'
    // Express fixes a trace's colour and symbol columns in its name
    // ('North, SMB') and its facet columns in the panel's heading.
    const seriesParts = typeof trace.name === 'string' ? trace.name.split(', ') : []
    const headings = trace[SAVED_HOVER_HEADINGS] || []
    const categoryToken = new RegExp(`^%\\{${category}\\}$`)
    const coordinateHeading = new RegExp(`^%\\{${category}(?:[:|][^}]*)?\\}$`)
    // Plotly prints a coordinate token by its trace's or axis's format, tick
    // text and affixes; a line that reads one the author shaped keeps it.
    const authoredFormat = key => {
      const axis = layout[`${key}axis${trace[`${key}axis`]?.slice(1) || ''}`] || {}
      return Boolean(
        trace[`${key}hoverformat`] ||
        axis.hoverformat ||
        axis.tickformat ||
        axis.ticktext?.length ||
        axis.tickprefix ||
        axis.ticksuffix
      )
    }
    const categoryHasFormat = authoredFormat(category)
    // The kit reads a value with '.' and ',' only; under other separators, or
    // a format the author set, the measure keeps the reading Plotly prints.
    const measureKeepsText = authoredFormat(measure) || (layout.separators != null && layout.separators !== '.,')
    return index => {
      let multilineReading = false
      const value = parts
        .map(part => {
          if (typeof part === 'string') return part
          const raw = part.read(index)
          // An absent optional reading is not zero and is not a reason to
          // expose a broken Plotly token. Keep its label and say what is missing.
          // Invalid encodings and unknown expressions still retain Plotly.
          if (normalizeMissing && part.optional && raw == null) return 'Not supplied'
          if (!scalar(raw) || raw === undefined) throw new Error('Missing hover reading')
          const rendered = part.render(raw)
          if (String(rendered).includes('\n')) multilineReading = true
          return rendered
        })
        .join('')
      const rawLines = savedPlainText(value, { limit: MAX_SAVED_HOVER_CHARACTERS }).split('\n')
      const roles = []
      const lines = []
      const coordinateHeadings = []
      rawLines.forEach((line, i) => {
        if (!line) return
        const field = !multilineReading && sourceLines.length === rawLines.length ? sourceLines[i].trim() : ''
        const heading = !multilineReading && headingSources.length === rawLines.length ? headingSources[i].trim() : ''
        const express = expressField(field)
        // The card prints the category in its title and the series as its
        // row's name and value, so Express's line for each moves there; its
        // other fields, and any later line for the measure, read as a name
        // and a value of their own.
        roles.push(
          !categoryHasFormat && (categoryToken.test(field) || (express?.token === category && !express.format))
            ? 'category'
            : heading === '%{fullData.name}' ||
                (i === 0 && literalSeriesHeading && field === literalHeading[2].trim()) ||
                (express?.literal != null && (seriesParts.includes(express.literal) || headings.includes(field)))
              ? 'series'
              : express?.token === measure && !roles.some(role => role.startsWith('value'))
                ? express.format || measureKeepsText
                  ? 'value-text'
                  : 'value'
                : express
                  ? 'field'
                  : 'reading'
        )
        lines.push(line)
        coordinateHeadings.push(
          coordinateHeading.test(heading) ? { axis: category, value: coordinates[category][index] } : null
        )
      })
      if (!/<extra>/i.test(template) && trace.name != null && String(trace.name) !== '') {
        const names = savedPlainText(String(trace.name)).split('\n').filter(Boolean)
        lines.push(...names)
        roles.push(...names.map(() => 'series'))
        coordinateHeadings.push(...names.map(() => null))
      }
      if (!savedHoverFits({ lines, roles }, { allowEmpty })) throw new Error('Hover budget')
      return { lines, roles, coordinateHeadings }
    }
  } catch {
    return null
  }
}

/** Expand each source point with its own template, sharing bounded parsed templates. */
export function savedHoverContent(
  trace,
  layout = {},
  { allowEmpty = false, normalizeMissing = true, includeMissing = false } = {}
) {
  try {
    const coordinates = { x: pointVector(trace.x), y: pointVector(trace.y), reads: new Map() }
    const { x: xs, y: ys } = coordinates
    if (!xs || !ys || xs.length !== ys.length || xs.length > 10000) return null
    if (trace.type === 'waterfall') {
      const horizontal = trace.orientation === 'h'
      const values = horizontal ? xs : ys
      const roles = trace.measure ?? values.map(() => 'relative')
      if (
        !Array.isArray(roles) ||
        roles.length !== values.length ||
        !values.every(Number.isFinite) ||
        roles.some(role => !['relative', 'absolute', 'total'].includes(role)) ||
        trace.base
      )
        return null
      const rows = values.map((value, index) => ({
        category: index,
        value,
        role: { relative: 'delta', absolute: 'total', total: 'subtotal' }[roles[index]],
      }))
      const { steps } = waterfallSteps(rows, { x: 'category', y: 'value', role: 'role' })
      if (steps.some(step => !Number.isFinite(step.start) || !Number.isFinite(step.end))) return null
      coordinates[horizontal ? 'x' : 'y'] = steps.map(step => step.end)
      coordinates.initial = steps.map(step => step.start)
      coordinates.final = steps.map(step => step.end)
      coordinates.delta = steps.map(step => step.end - step.start)
    }
    if (trace.type === 'funnel') Object.assign(coordinates, funnelShares(xs))
    const measures = trace.type === 'heatmap' ? pointVector(trace.z) : horizontalMeasure(trace, layout) ? xs : ys
    if (!measures || measures.length !== xs.length) return null
    const templates = trace.hovertemplate
    if (!Array.isArray(templates) && (typeof templates !== 'string' || !templates || templates.length > 1024))
      return null
    // Plotly does not inherit missing array entries from its template. Missing
    // hover entries can even fail during rendering, so retain Plotly for them.
    if (Array.isArray(templates) && (templates.length !== xs.length || templates.length > 10000)) return null
    const originals = trace[SAVED_HOVER_ORIGINAL_TEMPLATE] ?? templates
    if (Array.isArray(originals) && originals.length !== xs.length) return null
    const cache = new Map()
    return xs.map((_, index) => {
      const template = Array.isArray(templates) ? templates[index] : templates
      const original = Array.isArray(originals) ? originals[index] : originals
      if (typeof template !== 'string' || !template || typeof original !== 'string')
        throw new Error('Invalid point template')
      let byOriginal = cache.get(template)
      if (!byOriginal) cache.set(template, (byOriginal = new Map()))
      let render = byOriginal.get(original)
      if (!render) {
        render = savedHoverPoint(trace, layout, template, original, coordinates, { allowEmpty, normalizeMissing })
        if (!render) throw new Error('Unsupported point template')
        byOriginal.set(original, render)
      }
      return measures[index] == null && trace.type !== 'heatmap' && !includeMissing ? null : render(index)
    })
  } catch {
    return null
  }
}

export function savedHoverReadings(trace, layout = {}, options = {}) {
  return savedHoverContent(trace, layout, options)?.map(point => point?.lines ?? null) ?? null
}

/** Plotly's default hover prefers each supplied hovertext, then point text. */
export function savedDefaultHoverText(trace, count) {
  const values = field => {
    const value = trace[field]
    if (Array.isArray(value)) {
      if (value.length > 120000) throw new Error('Point text budget')
      return value.slice(0, count)
    }
    if (value?.bdata != null) {
      const decoded = boundedVector(value, count, { allowMissing: true })
      if (!decoded) throw new Error('Invalid point text vector')
      return decoded
    }
    return Array.from({ length: count }, () => value)
  }
  const hover = values('hovertext'),
    text = values('text')
  const supplied = value => !!value || value === 0
  return Array.from({ length: count }, (_, i) => (supplied(hover[i]) ? hover[i] : supplied(text[i]) ? text[i] : ''))
}

/** Expand point text with the same bounded, inert Plotly formatter as hover. */
export function savedPointLabels(trace, layout = {}) {
  const template = trace.texttemplate || '%{text}'
  const failure = { field: trace.texttemplate ? 'texttemplate' : 'text' }
  const templates = Array.isArray(template) ? template : [template]
  if (
    templates.length > 10000 ||
    templates.some(
      value => value != null && (typeof value !== 'string' || value.length > 1024 || /<\/?extra\b/i.test(value))
    )
  )
    return failure
  // Missing and empty point label templates suppress that label in Plotly.
  // They do not inherit a scalar template or fall back to point text.
  const count = Array.isArray(template) ? pointVector(trace.x)?.length : null
  if (Array.isArray(template) && count == null) return failure
  const hovertemplate = Array.isArray(template)
    ? Array.from({ length: count }, (_, index) => `${template[index] ?? ''}<extra></extra>`)
    : `${template}<extra></extra>`
  const readings = savedHoverReadings(
    { ...trace, hovertemplate, [SAVED_HOVER_ORIGINAL_TEMPLATE]: hovertemplate },
    layout,
    { allowEmpty: true, normalizeMissing: false }
  )
  if (!readings) return failure
  // A funnel's stage label keeps its parts, its value and shares, one a
  // line, for the kit to print on one line or on theirs; any other label
  // must be a line already.
  const funnel = trace.type === 'funnel'
  if (!funnel && readings.some(lines => lines && lines.length > 1)) return failure
  const positions = Array.isArray(trace.textposition) ? trace.textposition : null
  const barLike = ['bar', 'waterfall', 'funnel'].includes(trace.type)
  const allowed = barLike
    ? ['none', 'auto', 'inside', 'outside']
    : [
        'top left',
        'top center',
        'top right',
        'middle left',
        'middle center',
        'middle right',
        'bottom left',
        'bottom center',
        'bottom right',
      ]
  if (
    (positions && positions.length !== readings.length) ||
    (positions || [trace.textposition ?? (barLike ? 'auto' : 'middle center')]).some(value => !allowed.includes(value))
  )
    return { field: 'textposition' }
  return {
    labels: readings.map((lines, i) =>
      positions?.[i] === 'none' ? '' : (funnel ? lines?.join('\n') : lines?.[0]) || ''
    ),
  }
}

/** Only repeated measure labels may thin. Keep their exact reading in the existing hover. */
const LABEL_CURRENCIES = new Set([
  '',
  '$',
  '€',
  '£',
  '¥',
  '₹',
  'USD',
  'EUR',
  'GBP',
  'JPY',
  'CHF',
  'CAD',
  'AUD',
  'NZD',
  'SEK',
  'NOK',
  'DKK',
  'INR',
  'BRL',
])
const LABEL_UNITS = new Set([
  '',
  '%',
  '‰',
  'kg',
  'g',
  'mg',
  't',
  'lb',
  'oz',
  'ms',
  's',
  'sec',
  'min',
  'h',
  'hr',
  'd',
  'day',
  'days',
  'users',
  'orders',
  'tickets',
  'units',
  'accounts',
  'customers',
  'bytes',
  'KB',
  'MB',
  'GB',
  'TB',
  'kWh',
  'MWh',
  'kW',
  'MW',
  'W',
  '°C',
  '°F',
  'km',
  'm',
  'cm',
  'mm',
])
// Horizontal bars, a funnel's among them, lie along x with their categories down y.
const horizontalBars = trace => ['bar', 'funnel'].includes(trace.type) && trace.orientation === 'h'
function horizontalMeasure(trace, layout) {
  return horizontalBars(trace) || (layout.yaxis?.type === 'category' && ['linear', 'log'].includes(layout.xaxis?.type))
}
export function adaptiveLabelHover(trace, layout, labels) {
  if (!labels?.some(Boolean)) return null
  const horizontal = horizontalMeasure(trace, layout)
  const measure = horizontal ? 'x' : 'y'
  const numericPoints =
    ['scatter', 'scattergl'].includes(trace.type || 'scatter') &&
    ['x', 'y'].every(key =>
      vector(trace[key])?.every(value => value == null || (typeof value === 'number' && Number.isFinite(value)))
    )
  const measures = numericPoints ? ['x', 'y'] : [measure]
  const template = trace.texttemplate || '%{text}'
  if (typeof template !== 'string' || template.length > 1024) return null
  const tokens = [...template.matchAll(/%\{([^}:|]+)(?:[:|][^}]*)?\}/g)]
  if (tokens.length !== 1) return null
  // A numeric token inside a warning or status is still an explanation.
  // Only known unit/currency affixes are incidental measure presentation.
  try {
    const prefix = savedPlainText(template.slice(0, tokens[0].index)).trim()
    const suffix = savedPlainText(template.slice(tokens[0].index + tokens[0][0].length)).trim()
    if (!LABEL_CURRENCIES.has(prefix) || !(LABEL_UNITS.has(suffix) || LABEL_CURRENCIES.has(suffix))) return null
  } catch {
    return null
  }
  if (!measures.includes(tokens[0][1])) {
    if (tokens[0][1] !== 'text') return null
    const values =
        trace.type === 'waterfall'
          ? [waterfallShown(trace, vector(trace[measure]))]
          : measures.map(key => vector(trace[key])),
      text = values[0] && boundedVector(trace.text, values[0].length)
    if (
      !text ||
      values.some(column => !column || column.length !== text.length) ||
      text.some(
        (label, i) =>
          label != null &&
          label !== '' &&
          // A null mark has no printed label in Plotly either. Its status
          // stays in exact hover without making numeric labels mandatory.
          !values.every(column => column[i] == null) &&
          !values.some(column => literalMeasureLabel(column[i], label, layout.separators))
      )
    )
      return null
  }
  let hoverTrace = trace
  if (!trace.hovertemplate) {
    try {
      hoverTrace = {
        ...trace,
        hovertext: savedDefaultHoverText(trace, labels.length),
        hovertemplate: '%{x}<br>%{y}<br>%{hovertext}<extra></extra>',
      }
    } catch {
      return null
    }
  }
  // Category hover can explain an absent bar without inventing a zero mark.
  // Keep point-label rendering unchanged: a null mark has no printed label.
  const hover = savedHoverContent(hoverTrace, layout, { includeMissing: trace.type === 'bar' })
  if (!hover) return null
  const readings = hover.map((point, i) => {
    if (!point || !labels[i] || point.lines.some((line, j) => line === labels[i] && point.roles[j] === 'reading'))
      return point
    return {
      lines: [...point.lines, labels[i]],
      roles: [...point.roles, 'reading'],
      coordinateHeadings: [...point.coordinateHeadings, null],
    }
  })
  return readings.some(point => point && !savedHoverFits(point)) ? null : readings
}

// The scales a label may print its measure in, as models write them in
// Python: f'${v / 1e9:.2f}B'. d3's own 'G' is a giga too.
const LABEL_SCALES = { '': 1, k: 1e3, K: 1e3, M: 1e6, mn: 1e6, B: 1e9, G: 1e9, bn: 1e9, T: 1e12 }

// What each step of a waterfall shows: a relative step its change, an
// absolute one its value, a total the balance it closes on, since Plotly
// ignores a total's own y.
function waterfallShown(trace, values) {
  const roles = trace.measure ?? values?.map(() => 'relative')
  if (!values || !Array.isArray(roles) || roles.length !== values.length) return null
  const rows = values.map((value, index) => ({
    category: index,
    value,
    role: { relative: 'delta', absolute: 'total', total: 'subtotal' }[roles[index]],
  }))
  return waterfallSteps(rows, { x: 'category', y: 'value', role: 'role' }).steps.map(step => step.value)
}

/** Only ordinary formatted copies of the measure may move into exact hover.
 * A copy prints the value, or the value in thousands, millions, billions or
 * trillions, at its own precision, with a known currency or unit around it;
 * the sign may stand on either side of the currency ('$-10.95B', '-$10.95B').
 * A status, warning or another measure stays a required visible label.
 */
function literalMeasureLabel(value, label, separators) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return false
  // A waterfall total's balance is summed here, left to right, and its label
  // in pandas, pairwise: the same sum can differ in its last bits. A label
  // that says something else differs by far more than 1e-12 of itself.
  const same = number =>
    Number.isFinite(number) && Math.abs(number - value) <= 1e-12 * Math.max(Math.abs(number), Math.abs(value))
  if (typeof label === 'number') return same(label)
  if (typeof label !== 'string') return false
  if (PLAIN_NUMBER.test(label.trim()) && same(Number(label))) return true
  const match = /^([+−-]?)([^\d.,+−-]*?)([+−-]?)(\d[\d.,]*|[.,]\d+)(.*)$/.exec(label.trim())
  if (!match || (match[1] && match[3]) || !LABEL_CURRENCIES.has(match[2].trim())) return false
  const locale = savedNumberSeparators(separators)
  if (!locale) return false
  const target = `${match[1] || match[3]}${match[4]}`.replace(/−/g, '-')
  const rest = match[5].trim()
  // 'MB' is a unit and 'M' then 'B' is not, so each reading of the rest is tried.
  const readings = Object.entries(LABEL_SCALES).flatMap(([scale, factor]) => {
    if (!rest.startsWith(scale)) return []
    const suffix = rest.slice(scale.length).trim()
    return LABEL_UNITS.has(suffix) || LABEL_CURRENCIES.has(suffix) ? [{ suffix, scaled: value / factor }] : []
  })
  for (const { suffix, scaled } of readings)
    for (let precision = 0; precision <= 12; precision++) {
      for (const kind of suffix === '%' ? ['f', '%'] : ['f']) {
        for (const grouping of ['', ',']) {
          const text = localizeNumberText(numberFormat(`${grouping}.${precision}${kind}`)(scaled), locale)
            .replace(/%$/, '')
            .replace(/−/g, '-')
          if (target === text || (scaled >= 0 && target === '+' + text)) return true
        }
      }
    }
  return false
}
