/** Strict conversions for the chart kit's matrix and hierarchy renderers. */
import { decodeY } from './viewTransforms'
import { figureUnits } from './nativeAnswerUnits'
import { plainPlotlyText, savedDateValue, savedDateFormatter } from './nativeAnswerFormatting'
import { pivotHeatmap } from '@/components/charts/heatmapLayout'
import { colorSlotOrder, treemapData } from '@/components/charts/treemapLayout'
import { savedContinuousColorRuler } from './nativeAnswerColorScale'
import { savedAxisDefaults, savedAxisTicks, savedStraightNames } from './nativeAnswerAxes'
import { savedCellCoordinateReader } from './nativeAnswerCoordinates'
import {
  SAVED_HOVER,
  SAVED_HOVER_ROLES,
  SAVED_HOVER_FAILURE,
  SAVED_LABEL_FAILURE,
  savedHoverContent,
  savedPartFields,
} from './nativeAnswerHover'
import { dealtPalette, savedColorway, savedLiteralColor } from './nativeAnswerShapes'

const SAVED_HEATMAP = Symbol('saved heatmap cell presentation')
const MAX_HEATMAP_CELLS = 5000
const MAX_METADATA_VALUES = 120000

const finite = value => typeof value === 'number' && Number.isFinite(value)
const label = value => (typeof value === 'string' && value !== '') || finite(value)
const title = plainPlotlyText
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const vector = value => (value?.shape && String(value.shape).includes(',') ? null : decodeY(value))
const heatmapVector = value => {
  if (Array.isArray(value)) return value.length <= MAX_HEATMAP_CELLS ? value.slice() : null
  const count =
    value?.shape == null
      ? MAX_HEATMAP_CELLS
      : typeof value.shape === 'string' && /^\d+$/.test(value.shape)
        ? Number(value.shape)
        : NaN
  if (
    !Number.isSafeInteger(count) ||
    count < 1 ||
    count > MAX_HEATMAP_CELLS ||
    typeof value?.bdata !== 'string' ||
    !['f8', 'f4', 'i4', 'i2', 'i1', 'u4', 'u2', 'u1'].includes(value.dtype) ||
    value.bdata.length > Math.ceil((count * Number(value.dtype[1])) / 3) * 4 + 16
  )
    return null
  const values = vector(value)
  return values?.length <= count && (value.shape == null || values.length === count) ? values : null
}
const unique = values => values?.length && values.every(label) && new Set(values.map(String)).size === values.length
const nullishDefaults = (defaults = {}, supplied = {}) => {
  defaults = defaults || {}
  const result = { ...defaults, ...supplied }
  for (const key of Object.keys(defaults)) {
    if (result[key] == null) result[key] = defaults[key]
  }
  return result
}
const heatmapLayout = layout => ({
  ...layout,
  xaxis: savedAxisDefaults(layout?.template?.layout?.xaxis, layout?.xaxis),
  yaxis: savedAxisDefaults(layout?.template?.layout?.yaxis, layout?.yaxis),
})
const themed = (trace, base, kind) => {
  const defaults = base.layout?.template?.data?.[kind]?.[0] || {}
  const effective = kind === 'heatmap' ? nullishDefaults(defaults, trace) : trace
  const colorbar =
    kind === 'heatmap'
      ? nullishDefaults(defaults.colorbar, trace?.colorbar)
      : { ...defaults.colorbar, ...trace?.colorbar }
  if (
    kind === 'heatmap' &&
    defaults.colorbar?.title &&
    trace?.colorbar?.title &&
    typeof defaults.colorbar.title === 'object' &&
    typeof trace.colorbar.title === 'object'
  )
    colorbar.title = nullishDefaults(defaults.colorbar.title, trace.colorbar.title)
  return {
    ...defaults,
    ...effective,
    marker: { ...defaults.marker, ...trace?.marker },
    colorbar,
    tiling: { ...defaults.tiling, ...trace?.tiling },
  }
}

/** The first trace property these renderers cannot preserve, as [code, field, message]. */
function traceRefusal(trace, cellPresentation = false) {
  if (trace.transforms?.length) return ['trace.transform', 'transforms', 'Authored transforms require Plotly.']
  if (!cellPresentation) {
    if (trace.text?.length) return ['text.template_unsupported', 'text', 'Authored tile text requires Plotly.']
    if (trace.hovertext?.length) return ['tooltip.hover_text', 'hovertext', 'This hover text requires Plotly.']
    if (trace.texttemplate)
      return ['text.template_unsupported', 'texttemplate', 'This tile label template requires Plotly.']
  }
  if (trace.selectedpoints?.length)
    return ['interaction.selection', 'selectedpoints', 'Authored selection state requires Plotly.']
  if (trace.visible === false || trace.visible === 'legendonly')
    return ['trace.visibility', 'visible', 'Authored hidden-series state requires Plotly.']
  if (trace.xaxis && trace.xaxis !== 'x') return ['trace.x_axis', 'xaxis', 'Additional x axes require Plotly.']
  if (trace.yaxis && trace.yaxis !== 'y') return ['trace.y_axis', 'yaxis', 'Additional y axes require Plotly.']
  if (
    trace.domain &&
    !((!trace.domain.x || same(trace.domain.x, [0, 1])) && (!trace.domain.y || same(trace.domain.y, [0, 1])))
  )
    return ['trace.domain', 'domain', 'Multiple trace domains require Plotly.']
  return null
}

function units(colorbar = {}, templates = [], token = 'z') {
  colorbar = colorbar || {}
  const formats = templates.flatMap(template =>
    [...String(template ?? '').matchAll(new RegExp(`%\\{${token}:([^}]+)\\}`, 'g'))].map(m => m[1])
  )
  if (colorbar.tickformat) formats.push(colorbar.tickformat)
  if (colorbar.tickvals?.length || colorbar.ticktext?.length) return null
  if (formats.some(format => !/^[$£€]?(?:,)?(?:\.[0-2])?[fg%]?$/.test(format))) return null
  return figureUnits(colorbar, templates, token)
}

function binaryMatrix(value, custom = false, budget = MAX_METADATA_VALUES) {
  if (typeof value?.shape !== 'string' || !/^\d+,\s*\d+(?:,\s*\d+)?$/.test(value.shape)) return null
  const shape = value.shape.split(',').map(Number)
  const count = shape.reduce((n, size) => n * size, 1)
  if (
    !shape.every(n => Number.isSafeInteger(n) && n > 0) ||
    (shape.length === 3 && (!custom || shape[2] > 64)) ||
    count > budget ||
    typeof value.bdata !== 'string' ||
    !['f8', 'f4', 'i4', 'i2', 'i1', 'u4', 'u2', 'u1'].includes(value.dtype) ||
    value.bdata.length > Math.ceil((count * Number(value.dtype[1])) / 3) * 4 + 16
  )
    return null
  const flat = decodeY(value)
  if (flat?.length !== count) return null
  const fields = shape[2] || 1
  return Array.from({ length: shape[0] }, (_, row) =>
    Array.from({ length: shape[1] }, (_, col) => {
      const index = (row * shape[1] + col) * fields
      return shape.length === 3 ? flat.slice(index, index + fields) : flat[index]
    })
  )
}

function matrix(value) {
  if (!Array.isArray(value)) return binaryMatrix(value, false, MAX_HEATMAP_CELLS)
  if (
    value.length > MAX_HEATMAP_CELLS ||
    !value.every(Array.isArray) ||
    value.some(row => row.length > MAX_HEATMAP_CELLS) ||
    value.reduce((n, row) => n + row.length, 0) > MAX_HEATMAP_CELLS
  )
    return null
  return value.map(row => row.slice())
}

function metadataMatrix(value, custom = false) {
  if (value == null) return []
  if (!Array.isArray(value)) return binaryMatrix(value, custom)
  if (value.length > MAX_METADATA_VALUES) return null
  let count = value.length
  for (const row of value) {
    if (!Array.isArray(row)) continue
    if (row.length > MAX_METADATA_VALUES || (count += row.length) > MAX_METADATA_VALUES) return null
    for (const cell of row) {
      if (!Array.isArray(cell)) continue
      if (!custom || cell.length > 64 || (count += cell.length) > MAX_METADATA_VALUES || cell.some(Array.isArray))
        return null
    }
  }
  return value
}

const dateCoordinate = value => (typeof value === 'string' && /^\d{4}-\d{2}/.test(value) ? savedDateValue(value) : null)
const categorical = (values, axis) => {
  if (axis.type === 'category') return true
  try {
    return (
      !axis.type &&
      values.every(value => typeof value === 'string') &&
      !values.every(value => value !== '' && Number.isFinite(Number(value))) &&
      !values.every(value => finite(dateCoordinate(value)))
    )
  } catch {
    return false
  }
}

function coordinateOrder(values, axis = {}, vertical = false) {
  if (
    !unique(values) ||
    axis.range?.length ||
    axis.rangebreaks?.length ||
    axis.matches ||
    axis.scaleanchor ||
    (axis.domain && !same(axis.domain, [0, 1]))
  )
    return null
  if (axis.type != null && !['category', 'linear', 'date'].includes(axis.type)) return null
  let order = [...values]
  const numeric = values.every(value => value !== '' && Number.isFinite(Number(value)))
  let dateValues
  try {
    dateValues = axis.type === 'category' ? values.map(() => null) : values.map(dateCoordinate)
  } catch {
    return null
  }
  const dates = dateValues.every(finite)
  // Plotly's automatic ruler can be date/linear even when some strings are
  // categorical. Do not turn those mixed coordinates into equal cells.
  if (
    axis.type == null &&
    ((!numeric && values.some(value => value !== '' && Number.isFinite(Number(value)))) ||
      (!dates && dateValues.some(finite)))
  )
    return null
  if (categorical(values, axis)) {
    const mode = axis.categoryorder ?? (axis.categoryarray != null ? 'array' : 'trace')
    if (!['trace', 'array'].includes(mode)) return null
    if (mode === 'array') {
      const sourceRanks = new Map(values.map((value, i) => [String(value), i]))
      if (
        !Array.isArray(axis.categoryarray) ||
        axis.categoryarray.length > MAX_HEATMAP_CELLS ||
        new Set(axis.categoryarray.map(String)).size !== axis.categoryarray.length ||
        axis.categoryarray.some(value => !sourceRanks.has(String(value)))
      )
        return null
      const ranks = new Map(axis.categoryarray.map((value, i) => [String(value), i]))
      order = [...order].sort((a, b) => {
        const rank = value => ranks.get(String(value)) ?? ranks.size + sourceRanks.get(String(value))
        return rank(a) - rank(b)
      })
    }
  } else {
    if (
      (!numeric && !dates) ||
      (axis.tickformat && (!dates || !heatmapDateFormat(axis))) ||
      axis.tickprefix ||
      axis.ticksuffix
    )
      return null
    if ((axis.type === 'linear' && !numeric) || (axis.type === 'date' && !dates)) return null
    const times = new Map(values.map((value, i) => [value, dateValues[i]]))
    const number = value => (dates ? times.get(value) : Number(value))
    order.sort((a, b) => number(a) - number(b))
    const gap = order.length > 1 ? number(order[1]) - number(order[0]) : 1
    if (gap <= 0 || order.some((v, i) => i > 1 && Math.abs((number(v) - number(order[i - 1])) / gap - 1) > 1e-9))
      return null
  }
  if ((axis.autorange === 'reversed') !== vertical) order.reverse()
  return order
}

/** A matrix ruler keeps cell identities separate from authored display words. */
function heatmapDateFormat(axis) {
  return typeof axis.tickformat === 'string' && axis.tickformat.length <= 128 && !/[<>]/.test(axis.tickformat)
    ? savedDateFormatter(axis.tickformat.replace(/[\r\n]+/g, ' '))
    : null
}
function heatmapAxis(axis, coordinates) {
  if (['visible', 'showticklabels'].some(field => axis[field] != null && typeof axis[field] !== 'boolean')) return null
  if (axis.labelalias != null || axis.tickformatstops?.length) return null
  const ticks = savedAxisTicks(axis)
  if (ticks === null) return null
  const read = savedCellCoordinateReader(coordinates, axis)
  if (!read) return null
  const dateFormat =
    axis.type !== 'category' && axis.tickformat && coordinates.every(value => finite(dateCoordinate(value)))
      ? heatmapDateFormat(axis)
      : null
  const sourceTicks = ticks ?? (dateFormat ? coordinates.map(value => ({ value, text: null })) : undefined)
  let mapped
  try {
    mapped = sourceTicks?.map(tick => ({
      value: read(tick.value),
      text: tick.text ?? (dateFormat ? dateFormat(tick.value) : null),
    }))
  } catch {
    return null
  }
  if (
    mapped?.some(tick => tick.value == null) ||
    (mapped && new Set(mapped.map(tick => tick.value)).size !== mapped.length)
  )
    return null
  // An exhaustive date ruler is the same set of readings as the automatic
  // grid ruler. Fit it responsively; sparse or literal labels keep their
  // authored positions. All full readings remain available on the cells.
  const automaticDates =
    ticks === undefined || (mapped?.length === coordinates.length && ticks.every(tick => tick.text == null))
  return {
    visible: axis.visible !== false,
    tickLabels: axis.showticklabels !== false,
    // The chart heads its row names with it; a matrix with none names nothing.
    title: title(axis.title),
    ...savedStraightNames(axis),
    ...(dateFormat
      ? {
          tickSource: ticks?.some(tick => tick.text != null) ? 'axis' : 'tickformat',
          ...(automaticDates ? { tickPolicy: 'adaptive' } : {}),
        }
      : {}),
    ...(mapped ? { ticks: mapped.map(tick => ({ ...tick, text: tick.text ?? tick.value })) } : {}),
  }
}

/** Flatten only data. Plotly transposes z separately from its cell metadata. */
export function prepareHeatmapTrace(trace, layout = {}) {
  if (trace?.type !== 'heatmap' || trace[SAVED_HEATMAP]) return trace
  layout = heatmapLayout(layout)
  const prepared = { ...trace }
  for (const field of ['hovertemplate', 'texttemplate']) {
    if (trace[field] != null && (typeof trace[field] !== 'string' || trace[field].length > 1024)) {
      prepared[field === 'texttemplate' ? SAVED_LABEL_FAILURE : SAVED_HOVER_FAILURE] = field
      return prepared
    }
  }
  const xs = heatmapVector(trace.x),
    ys = heatmapVector(trace.y)
  let cells = matrix(trace.z)
  if (
    !xs ||
    !ys ||
    !unique(xs) ||
    !unique(ys) ||
    xs.length * ys.length > MAX_HEATMAP_CELLS ||
    !cells?.length ||
    !cells.every(row => row.length === cells[0].length)
  )
    return prepared
  if (trace.transpose != null && typeof trace.transpose !== 'boolean') return prepared
  if (trace.transpose) cells = cells[0].map((_, i) => cells.map(row => row[i]))
  if (cells.length !== ys.length || cells.some(row => row.length !== xs.length)) return prepared
  if (cells.some(row => row.some(v => v != null && !finite(v) && !Number.isNaN(v)))) return prepared
  cells = cells.map(row => row.map(v => (v == null || Number.isNaN(v) ? null : v)))
  const flat = { ...trace, x: [], y: [], z: [] }
  const defaultText = []
  let field = 'hovertemplate'
  try {
    const matrices = {}
    for (const key of ['text', 'hovertext', 'customdata']) {
      field = key
      // Unreferenced customdata is not displayed by Plotly's default hover.
      if (key === 'customdata' && !/%\{customdata/.test(`${trace.hovertemplate || ''}${trace.texttemplate || ''}`))
        continue
      matrices[key] = metadataMatrix(trace[key], key === 'customdata')
      if (!matrices[key]) throw new Error('Invalid cell metadata')
      flat[key] = []
    }
    for (let row = 0; row < ys.length; row++)
      for (let col = 0; col < xs.length; col++) {
        flat.x.push(xs[col])
        flat.y.push(ys[row])
        flat.z.push(cells[row][col])
        // Axis ordering only moves a cell. Its labels and auxiliary readings
        // stay with the source coordinates, even when Plotly's calc-index
        // lookup would accidentally show another cell's metadata.
        for (const key of Object.keys(matrices)) {
          const sourceRow = matrices[key][row]
          flat[key].push(Array.isArray(sourceRow) ? sourceRow[col] : undefined)
        }
        const hoverRow = matrices.hovertext?.[row],
          textRow = matrices.text?.[row]
        defaultText.push(Array.isArray(hoverRow) ? hoverRow[col] : Array.isArray(textRow) ? textRow[col] : undefined)
      }
    field = 'hovertemplate'
    if (trace.hovertemplate == null || trace.hovertemplate === '') {
      flat.hovertemplate = '%{y}<br>%{x}<br>%{z}'
      if (defaultText.some(value => value != null && value !== '' && value !== false)) {
        flat.hovertext = defaultText
        flat.hovertemplate += '<br>%{hovertext}'
      }
    }
    const hover = savedHoverContent(flat, layout)
    if (!hover) throw new Error('Unsupported cell hover')
    let labels = null
    if (trace.texttemplate != null && trace.texttemplate !== '') {
      field = 'texttemplate'
      if (
        typeof trace.texttemplate !== 'string' ||
        /<\/?extra\b/.test(trace.texttemplate) ||
        [...trace.texttemplate.matchAll(/%\{([^}:|]+)/g)].some(match => !['x', 'y', 'z', 'text'].includes(match[1]))
      )
        throw new Error('Unsupported cell labels')
      const text = (flat.text || []).map(value => (value === false || value == null ? '' : value))
      const content = savedHoverContent(
        { ...flat, text, hovertemplate: `${trace.texttemplate}<extra></extra>` },
        layout,
        { allowEmpty: true, normalizeMissing: false }
      )
      if (!content || content.some(point => point?.lines.length > 1)) throw new Error('Unsupported cell labels')
      labels = content.map(point => point?.lines[0] || '')
    }
    prepared[SAVED_HEATMAP] = { xs, ys, cells, hover, labels }
    prepared[SAVED_HOVER] = hover.map(point => point?.lines ?? null)
    prepared[SAVED_HOVER_ROLES] = hover.map(point => point?.roles ?? null)
  } catch {
    if (field === 'texttemplate') prepared[SAVED_LABEL_FAILURE] = field
    else prepared[SAVED_HOVER_FAILURE] = field
  }
  return prepared
}

export function compileHeatmap(trace, base) {
  const refuse = (code, field, message) => base.reject(code, `data[0].${field}`, message)
  const rawTrace = base.source?.data?.[0] || trace
  const layout = heatmapLayout(base.layout)
  trace = prepareHeatmapTrace(themed(trace, base, 'heatmap'), layout)
  const presentation = trace[SAVED_HEATMAP]
  if (trace?.type !== 'heatmap') return null
  // The gate has already reported unreadable cell templates, so a missing
  // presentation means a matrix outside the native shape or cell budget.
  if (!presentation)
    return refuse(
      'heatmap.matrix',
      !unique(heatmapVector(trace.x)) ? 'x' : !unique(heatmapVector(trace.y)) ? 'y' : 'z',
      'These cells are outside the native matrix shape or budget.'
    )
  const refusal = traceRefusal(trace, true)
  if (refusal) return refuse(...refusal)
  for (const field of ['connectgaps', 'zsmooth'])
    if (trace[field]) return refuse('heatmap.interpolation', field, 'Interpolated heatmap cells require Plotly.')
  for (const field of ['xperiod', 'yperiod'])
    if (trace[field]) return refuse('trace.period', field, 'Period-aligned coordinates require Plotly.')
  for (const field of ['xtype', 'ytype'])
    if (trace[field] === 'scaled')
      return refuse('heatmap.coordinates', field, 'Scaled cell coordinates require Plotly.')
  const { xs, ys, cells, hover, labels } = presentation
  if (trace.hoverongaps === false && cells.some(row => row.some(value => value == null)))
    return base.reject(
      'heatmap.gap_hover',
      'data[0].hoverongaps',
      'Suppressed hover on missing heatmap cells requires Plotly.'
    )
  const values = cells.flat().filter(v => v != null)
  if (!values.length) return refuse('encoding.empty_trace', 'z', 'A heatmap without readings requires Plotly.')
  const ruler = savedContinuousColorRuler(trace, base, values, rawTrace)
  if (!ruler)
    return refuse(
      'heatmap.color_scale',
      trace.coloraxis ? 'coloraxis' : 'colorscale',
      'This color scale requires Plotly.'
    )
  const fmt = units(ruler.colorbar, [trace.hovertemplate]) || units(ruler.colorbar)
  if (!fmt)
    return base.reject(
      'format.measure_units',
      trace.coloraxis ? `layout.${trace.coloraxis}.colorbar` : 'data[0].colorbar',
      'This color key format requires Plotly.'
    )
  const xOrder = coordinateOrder(xs, layout.xaxis),
    yOrder = coordinateOrder(ys, layout.yaxis, true)
  if (!xOrder || !yOrder)
    return base.reject(
      'axis.cell_order',
      `layout.${xOrder ? 'yaxis' : 'xaxis'}`,
      'These cells cannot be ordered on equal native rows and columns.'
    )
  const xAxis = heatmapAxis(layout.xaxis, xs),
    yAxis = heatmapAxis(layout.yaxis, ys)
  if (!xAxis || !yAxis)
    return base.reject(
      'axis.tick_labels',
      `layout.${xAxis ? 'yaxis' : 'xaxis'}`,
      'These matrix axis labels require Plotly.'
    )
  const x = base.x || 'Column',
    y = base.y || 'Row'
  if (x === y) return base.reject('axis.duplicate_title', 'layout.xaxis.title', 'Identical axis titles require Plotly.')
  let value = title(ruler.colorbar?.title) || 'Value'
  while ([x, y].includes(value)) value += ' (value)'
  const rows = yOrder.flatMap(row =>
    xOrder.map(column => ({
      [x]: String(column),
      [y]: String(row),
      [value]: cells[ys.indexOf(row)][xs.indexOf(column)],
    }))
  )
  const pivot = pivotHeatmap(rows, { x, y, value })
  const pivotX = same(pivot.xs, xOrder.map(String))
  if (!pivotX || !same(pivot.ys, yOrder.map(String)))
    return base.reject(
      'axis.cell_order',
      `layout.${pivotX ? 'yaxis' : 'xaxis'}`,
      'The native matrix would order these cells differently.'
    )
  return {
    attrs: {
      ...base.attrs,
      ...fmt,
      type: 'heatmap',
      x,
      y,
      value,
      'color-scale': 'sequential',
      'saved-axes': { category: xAxis, left: yAxis },
      'saved-color-ruler': {
        min: ruler.min,
        max: ruler.max,
        stops: ruler.stops,
        legend: ruler.legend,
        title: title(ruler.colorbar?.title),
      },
      // Plotly prints every cell label in one authored colour. Whether it reads
      // on a cell depends on the fill the theme draws, so the chart decides.
      ...(labels && savedLiteralColor(trace.textfont?.color) ? { 'saved-label-color': trace.textfont.color } : {}),
      'saved-cell-readings': ys.flatMap((row, yi) =>
        xs.map((column, xi) => {
          const index = yi * xs.length + xi
          return {
            x: String(column),
            y: String(row),
            lines: hover[index]?.lines ?? null,
            roles: hover[index]?.roles ?? null,
            ...(labels ? { label: labels[index] } : {}),
          }
        })
      ),
    },
    dataset: { rows, columns: [x, y, value].map(name => ({ name })) },
  }
}

export function compileTreemap(trace, base) {
  const valueTemplate = trace?.texttemplate || ''
  if (
    trace?.texttemplate &&
    /^%\{label\}[$£€]?%\{value(?::[,+.0-9fgs]*)?\}$/.test(trace.texttemplate.replace(/<[^>]*>|\s/g, ''))
  ) {
    trace = { ...trace, texttemplate: undefined }
  }
  trace = themed(trace, base, 'treemap')
  if (trace?.type !== 'treemap') return null
  const refuse = (code, field, message) => base.reject(code, `data[0].${field}`, message)
  const refusal = traceRefusal(trace)
  if (refusal) return refuse(...refusal)
  if (trace.branchvalues !== 'total')
    return refuse('treemap.branch_values', 'branchvalues', 'Tiles whose parents add their own value require Plotly.')
  if (trace.level || (trace.maxdepth != null && trace.maxdepth !== -1))
    return refuse(
      'treemap.view',
      trace.level ? 'level' : 'maxdepth',
      'A zoomed or depth-limited treemap requires Plotly.'
    )
  if (trace.sort === false) return refuse('treemap.order', 'sort', 'Unsorted tiles require Plotly.')
  if ((trace.tiling?.packing && trace.tiling.packing !== 'squarify') || trace.tiling?.flip)
    return refuse('treemap.tiling', 'tiling', 'This tile layout requires Plotly.')
  const marker = trace.marker || {}
  const paint = [
    marker.colors != null && (!Array.isArray(marker.colors) || marker.colors.length) && 'colors',
    marker.coloraxis && 'coloraxis',
    marker.colorscale && 'colorscale',
    ...['cmin', 'cmax', 'cmid'].map(field => marker[field] != null && field),
  ].find(Boolean)
  if (paint) return refuse('treemap.colors', `marker.${paint}`, 'Authored tile colors require Plotly.')
  if (trace.textinfo != null && trace.textinfo !== 'label+value')
    return refuse('text.info', 'textinfo', 'These tile label parts require Plotly.')
  const hierarchy = field => refuse('treemap.hierarchy', field, 'This tile hierarchy requires Plotly.')
  const labels = vector(trace.labels),
    parents = vector(trace.parents),
    values = vector(trace.values)
  const ids = trace.ids == null ? labels : vector(trace.ids)
  if (!unique(ids) || ids.length > 5000) return hierarchy(trace.ids == null ? 'labels' : 'ids')
  if (
    !labels ||
    labels.length !== ids.length ||
    !labels.every(v => typeof v === 'string' && v !== '' && !/<[^>]+>/.test(v))
  )
    return hierarchy('labels')
  if (!parents || parents.length !== ids.length || !parents.every(p => typeof p === 'string'))
    return hierarchy('parents')
  if (!values || values.length !== ids.length || !values.every(v => finite(v) && v > 0))
    return refuse('treemap.values', 'values', 'Missing, zero or negative tile values require Plotly.')
  const index = new Map(ids.map((id, i) => [String(id), i])),
    children = ids.map(() => [])
  for (const [i, parent] of parents.entries()) {
    if (parent === '') continue
    const owner = index.get(parent)
    if (owner == null || owner === i) return hierarchy('parents')
    children[owner].push(i)
  }
  const paths = [],
    leaves = []
  for (const [i, value] of values.entries()) {
    const seen = new Set(),
      path = []
    let current = i
    while (current != null) {
      if (seen.has(current) || seen.size >= 32) return hierarchy('parents')
      seen.add(current)
      path.unshift(labels[current])
      current = parents[current] === '' ? null : index.get(parents[current])
    }
    paths.push(path)
    if (children[i].length) {
      const sum = children[i].reduce((total, child) => total + values[child], 0)
      if (!finite(sum) || Math.abs(sum - value) > Number.EPSILON * Math.max(sum, value) * ids.length)
        return refuse('treemap.values', 'values', 'Branch values that differ from their tiles require Plotly.')
    } else leaves.push(i)
  }
  // The native path columns cannot express ragged leaves or two distinct IDs
  // that name the same path, without fabricating levels or merging areas.
  if (new Set(paths.map(path => JSON.stringify(path))).size !== paths.length) return hierarchy('labels')
  if (new Set(leaves.map(i => paths[i].length)).size !== 1) return hierarchy('parents')
  if (!finite(leaves.reduce((sum, i) => sum + values[i], 0)))
    return refuse('treemap.values', 'values', 'These tile totals exceed native numeric precision.')
  // A tile's tooltip reads its path, which carries its parent and id, and its value.
  const hover = savedPartFields(trace, { labels, values, roles: ['label', 'value', 'parent', 'id'] })
  if (hover.problem) return refuse(...hover.problem)
  if (hover.extras.length) return refuse('tooltip.custom_data', 'customdata', 'These per-tile readings require Plotly.')
  const fmt = units({}, [...(hover.sources.value || []), valueTemplate], 'value')
  if (!fmt) return refuse('format.measure_units', 'hovertemplate', 'These tile value units require Plotly.')
  // Plotly leaves a lone root uncoloured and colours each of its children, so
  // the native top level, the one the chart colours, starts below that root.
  const skip = parents.filter(parent => parent === '').length === 1 && paths[leaves[0]].length > 1 ? 1 : 0
  const path = paths[leaves[0]].slice(skip).map((_, i) => `Level ${i + 1}`)
  let y = hover.names.value || 'Value'
  while (path.includes(y)) y += ' (value)'
  const rows = leaves.map(i => ({
    ...Object.fromEntries(path.map((column, depth) => [column, paths[i][depth + skip]])),
    [y]: values[i],
  }))
  // Plotly deals its colorway to the top-level tiles largest first, ties in
  // trace order, and the chart hands its colours to the groups in its own slot
  // order. So each group's colour is listed where the chart will look for it,
  // in the order of the groups the chart itself builds from these rows: their
  // keys can sort apart from their names ('Home' and 'Home Goods').
  const tops = labels
    .map((_, i) => i)
    .filter(i => paths[i].length === skip + 1)
    .sort((a, b) => values[b] - values[a])
  const { palette, attrs: grown } = dealtPalette(
    savedColorway(base.layout, 'treemap'),
    base.layout.extendtreemapcolors === false ? 0 : tops.length
  )
  const dealt = new Map(tops.map((i, n) => [labels[i], palette[n % palette.length]]))
  return {
    attrs: {
      ...base.attrs,
      ...fmt,
      type: 'treemap',
      path,
      y,
      colors: colorSlotOrder(treemapData(rows, { path, y }).root.children).map(group => dealt.get(group.label)),
      ...grown,
    },
    dataset: { rows, columns: [...path, y].map(name => ({ name })) },
  }
}
