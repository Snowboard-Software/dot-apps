/** Plotly's compatibility shorthands, matching bundled Lib.adjustFormat. */
import { parseTime } from '@/components/charts/scales'
import { localeFitsSeparators, localeSeparators } from './localeNumber'
import { formatSpecifier } from 'd3-format'
import { utcFormat } from 'd3-time-format'

/** Plotly date strings are wall-clock UTC; preserve milliseconds, refuse finer precision. */
export function savedDateValue(value) {
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) throw new Error('Submillisecond date')
    return value
  }
  const iso =
    typeof value === 'string' &&
    /^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2})(\.\d+)?(Z|[+-]\d{2}(?::?\d{2})?)?$/i.exec(value.trim())
  if (!iso) return parseTime(value)
  if (/[1-9]/.test(iso[2]?.slice(4) || '')) throw new Error('Submillisecond date')
  const whole = parseTime(`${iso[1]}Z`)
  return whole == null ? null : whole + Number(iso[2] || 0) * 1000
}

/** Date readings and literal rulers use the same Plotly wall-clock coordinates. */
export function savedDateFormatter(spec) {
  if (typeof spec !== 'string' || /%(?![-_0]?[aAbBcdHIjmMpqQSUwWxXyYZfLsV%])/g.test(spec)) return null
  const render = utcFormat(spec)
  return value => {
    const time = savedDateValue(value)
    if (time == null || !Number.isFinite(time)) throw new Error('Invalid date reading')
    return render(new Date(time))
  }
}

export function plotlyNumberFormat(spec) {
  if (!spec || /^\d[.]\df/.test(spec) || /[.]\d%/.test(spec)) return spec
  if (spec === '0.f') return '~f'
  if (/^\d%/.test(spec)) return '~%'
  if (/^\ds/.test(spec)) return '~s'
  return !/^[~,.0$]/.test(spec) && /[&fps]/.test(spec) ? '~' + spec : spec
}

/** Plotly displays an unformatted value for an invalid D3 format string. */
export function plotlyFormatSpecifier(spec) {
  try {
    return formatSpecifier(plotlyNumberFormat(spec))
  } catch {
    return null
  }
}

/** Apply authored separators to a numeric reading, never to prose or category names. */
export function savedNumberSeparators(value) {
  if (value == null || value === '') return '.,'
  return typeof value === 'string' && value.length >= 1 && value.length <= 2 ? value : null
}

export { localizeNumberText } from './kpiFormat'

/**
 * Set on a saved figure's layout by `withReadingStyle`: the locale its
 * numbers print in (the workspace's), where the figure's own separators do
 * not contradict it. Symbols, so a figure's JSON never carries them.
 */
export const READING_LOCALE = Symbol('reading locale')
/** The figure's `separators` came from the workspace, not its author. */
export const WORKSPACE_SEPARATORS = Symbol('workspace separators')

/**
 * A saved figure read in a workspace's number style, `{ locale, separators }`
 * (`orgStore.numberStyle`). The figure's own separators win, as they always
 * have, and the locale applies only where it writes those same separators.
 * A figure without separators takes the locale's, else the workspace's, so
 * an answer reads the same in the app as on its share link.
 */
export function withReadingStyle(figure, { locale = null, separators = null } = {}) {
  if (!figure || (!locale && !separators)) return figure
  const layout = figure.layout || {}
  const own = layout.separators ?? layout.template?.layout?.separators
  if (own) {
    if (!locale || !localeFitsSeparators(locale, own)) return figure
    return { ...figure, layout: { ...layout, [READING_LOCALE]: locale } }
  }
  return {
    ...figure,
    layout: {
      ...layout,
      separators: locale ? localeSeparators(locale) : separators,
      [WORKSPACE_SEPARATORS]: true,
      ...(locale ? { [READING_LOCALE]: locale } : {}),
    },
  }
}

const plotlyEntities = { mu: 'μ', amp: '&', lt: '<', gt: '>', nbsp: '\u00a0', times: '×', plusmn: '±', deg: '°' }

/** Decode only the inert entities supported by bundled Plotly's SVG text. */
export function decodePlotlyEntities(text) {
  return text.replace(/&(#\d+|#x[\da-fA-F]+|[a-z]+);/g, (entity, code) => {
    if (code[0] !== '#') return Object.hasOwn(plotlyEntities, code) ? plotlyEntities[code] : entity
    const point = code[1] === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
    return point <= 0x10ffff ? String.fromCodePoint(point) : entity
  })
}

/** Plotly's text markup becomes text, never executable HTML, in the native kit. */
export function plainPlotlyText(value) {
  const raw = typeof value === 'string' ? value : typeof value?.text === 'string' ? value.text : ''
  return decodePlotlyEntities(
    raw
      .replace(/<br\s*\/?\s*>/gi, '\n')
      .replace(/<\/?(?:b|strong|i|em|span|sup|sub|a|s|u)\b[^>]*>/gi, '')
      .trim()
  )
}

// Native tooltips rebuild their labels. Keep Plotly when authored prose would
// disappear, even if every interpolated value is otherwise supported.
export function hoverLabelsSupported(template, representedLabels = []) {
  if (template == null) return true
  if (typeof template !== 'string') return false
  const markup = /<\/?(?:br|b|strong|i|em|span|extra|sup|sub)(?=[\s/>])[^>]*>/gi
  const literals = template.replace(/%\{[^}]+\}/g, ' ').replace(markup, ' ')
  // A comparison is a condition, even when its words also occur in a title.
  // Let the richer reading path retain it instead of treating it as a heading.
  if (/[<>≤≥≠]/.test(decodePlotlyEntities(literals))) return false
  const words = value =>
    String(value ?? '')
      .replace(markup, ' ')
      .toLowerCase()
      .match(/[\p{L}\p{N}_]+/gu) || []
  const allowed = new Set(representedLabels.flatMap(words))
  return words(literals).every(word => allowed.has(word))
}
