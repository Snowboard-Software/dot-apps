/** Saved annotations become the existing note primitive or readable captions. */
import { savedCategoryReader, savedLiteralColor } from './nativeAnswerShapes'
import { savedPlainText } from './nativeAnswerHover'
import {
  savedAxisRef,
  savedPaperFraction,
  savedCellCoordinateReader,
  savedHeatmapCoordinateReaders,
} from './nativeAnswerCoordinates'

const finite = value => typeof value === 'number' && Number.isFinite(value)
const fields = new Set([
  'text',
  'x',
  'y',
  'xref',
  'yref',
  'showarrow',
  'visible',
  'font',
  'align',
  'xanchor',
  'yanchor',
  'xshift',
  'yshift',
  'ax',
  'ay',
  'axref',
  'ayref',
  'arrowhead',
  'arrowsize',
  'arrowwidth',
  'arrowcolor',
  'standoff',
  'bgcolor',
  'bordercolor',
  'borderwidth',
  'borderpad',
  'opacity',
  'textangle',
])

/** Shared semantic boundary for point notes, captions, and subplot headings. */
export function savedAnnotationText(note, fail) {
  if (!note || typeof note !== 'object' || Array.isArray(note)) return fail()
  for (const field of ['visible', 'showarrow'])
    if (note[field] != null && typeof note[field] !== 'boolean') return fail(`.${field}`)
  if (note.font != null && (typeof note.font !== 'object' || Array.isArray(note.font))) return fail('.font')
  if (note.visible === false || note.opacity === 0) return ''
  if (Object.keys(note).some(key => !fields.has(key))) return fail()
  if (typeof note.text !== 'string') return fail('.text')
  let text
  try {
    text = savedPlainText(note.text).trim()
  } catch {
    return fail('.text')
  }
  if (text.length > 1024 || /%\{/.test(text)) return fail('.text')
  for (const [field, supported] of [
    ['textangle', value => value == null || (finite(value) && value >= -180 && value <= 180)],
    ['opacity', value => value == null || (finite(value) && value >= 0 && value <= 1)],
    ['xanchor', value => value == null || ['auto', 'left', 'center', 'right'].includes(value)],
    ['yanchor', value => value == null || ['auto', 'top', 'middle', 'bottom'].includes(value)],
    [
      'xref',
      value => value == null || (typeof value === 'string' && /^(paper|x([2-9]|[1-9][0-9]+)?( domain)?)$/.test(value)),
    ],
    [
      'yref',
      value => value == null || (typeof value === 'string' && /^(paper|y([2-9]|[1-9][0-9]+)?( domain)?)$/.test(value)),
    ],
    ['axref', value => value == null || value === 'pixel'],
    ['ayref', value => value == null || value === 'pixel'],
  ])
    if (!supported(note[field])) return fail(`.${field}`)
  return text
}

/** Annotated heatmaps already have a native cell-label surface. */
function savedCellAnnotations(layout, chart, notes) {
  const cells = chart.attrs['saved-cell-readings']
  if (!Array.isArray(cells) || !Array.isArray(notes) || notes.length > 120000) return null
  const xs = [...new Set(cells.map(cell => cell.x))],
    ys = [...new Set(cells.map(cell => cell.y))]
  const readX = savedCellCoordinateReader(xs, layout.xaxis),
    readY = savedCellCoordinateReader(ys, layout.yaxis)
  if (!readX || !readY) return null
  const indexed = new Map(cells.map((cell, index) => [JSON.stringify([cell.x, cell.y]), index]))
  const labels = new Map()
  for (const [index, note] of notes.entries()) {
    const text = savedAnnotationText(note, () => null)
    if (text == null) return null
    if (!text) continue
    if (
      note.showarrow !== false ||
      (note.xref ?? 'x') !== 'x' ||
      (note.yref ?? 'y') !== 'y' ||
      (note.xshift ?? 0) !== 0 ||
      (note.yshift ?? 0) !== 0 ||
      (note.textangle ?? 0) !== 0 ||
      !['auto', 'center'].includes(note.xanchor ?? 'auto') ||
      !['auto', 'middle'].includes(note.yanchor ?? 'auto')
    )
      return null
    const x = readX(note.x),
      y = readY(note.y)
    const cell = x != null && y != null ? indexed.get(JSON.stringify([x, y])) : null
    if (cell == null || labels.has(cell) || (cells[cell].label && cells[cell].label !== text)) return null
    labels.set(cell, { label: text, labelPath: `layout.annotations[${index}].text` })
  }
  return { children: [], captions: [], cellReadings: cells.map((cell, index) => ({ ...cell, ...labels.get(index) })) }
}

export function savedAnnotations(layout, chart, reject) {
  const notes = layout.annotations || []
  const result = { children: [], captions: [] }
  if (
    chart.attrs.type === 'heatmap' &&
    Array.isArray(notes) &&
    notes.length &&
    !layout.template?.layout?.annotations?.length &&
    !layout.template?.layout?.annotationdefaults
  ) {
    const cells = savedCellAnnotations(layout, chart, notes)
    if (cells) return cells
  }
  if (!Array.isArray(notes) || notes.length > 32)
    return reject('annotation.budget', 'layout.annotations', 'Use at most 32 native notes or retain Plotly.')
  if (layout.template?.layout?.annotations?.length || (notes.length && layout.template?.layout?.annotationdefaults))
    return reject(
      'annotation.template',
      'layout.template.layout.annotations',
      'Annotation template items require Plotly.'
    )
  if (!notes.length) return result
  const grid = savedHeatmapCoordinateReaders(layout, chart)
  const cartesian = ['bar', 'line', 'combo', 'scatter', 'bubble', 'waterfall'].includes(chart.attrs.type)
  const horizontal = chart.attrs.orientation === 'h'
  const category = cartesian ? savedCategoryReader(layout, chart, { allowTimeExtent: true }) : null
  const categoryPoint = value => {
    const exact = category.read(value)
    if (exact != null) return { value: exact }
    const fractional = category.read(value, { fractional: true })
    return fractional && typeof fractional === 'object' ? { value, categoryIndex: fractional.categoryIndex } : null
  }
  const seenNotes = new Set()
  for (const [index, note] of notes.entries()) {
    const path = `layout.annotations[${index}]`
    const fail = (field = '', message = 'This annotation needs its original Plotly placement.') =>
      reject('annotation.unsupported', path + field, message)
    const text = savedAnnotationText(note, fail)
    if (text == null) return null
    if (!text) continue
    // Repeated helper traces often emit the same status at the same position.
    // One identical note carries all its meaning without overlapping itself.
    const signature = JSON.stringify(note)
    if (seenNotes.has(signature)) continue
    seenNotes.add(signature)
    const xref = note.xref ?? 'x',
      yref = note.yref ?? 'y'
    const xSpace = savedAxisRef(xref, 'x'),
      ySpace = savedAxisRef(yref, 'y')
    const arrow = note.showarrow !== false
    // Outside-plot prose is context, not a data coordinate. Reflow it in the
    // card caption instead of preserving fragile paper offsets on mobile.
    if (
      xref === 'paper' &&
      yref === 'paper' &&
      !arrow &&
      finite(note.x) &&
      finite(note.y) &&
      (note.y >= 1 || note.y <= 0)
    ) {
      const seriesNames = Object.keys(chart.attrs['saved-series-sources'] || {})
      if (chart.attrs.legend === false && seriesNames.length > 1 && seriesNames.includes(text))
        return fail('.text', 'A manual series label needs its original visual association.')
      result.captions.push(text)
      continue
    }
    // A scalar card has one unambiguous reading. Keep its interior paper
    // context with that card instead of recreating a positioned text canvas.
    if (
      chart.attrs.type === 'metric' &&
      !arrow &&
      xref === 'paper' &&
      yref === 'paper' &&
      finite(note.x) &&
      finite(note.y) &&
      note.x >= 0 &&
      note.x <= 1 &&
      note.y >= 0 &&
      note.y <= 1
    ) {
      result.captions.push(text)
      continue
    }
    // A dated grid event belongs to its whole column, not an invented row.
    // Keep the original column and full words in the existing note band.
    if (
      grid &&
      xref === 'x' &&
      ['paper', 'y domain'].includes(yref) &&
      finite(note.y) &&
      note.y >= 1 &&
      note.y <= 1.25
    ) {
      const x = grid.x(note.x)
      if (x == null) return fail('.x')
      const domain = layout.yaxis?.domain
      if (yref === 'paper' && domain && (domain[0] !== 0 || domain[1] !== 1)) return fail('.yref')
      const color = note.font?.color
      if (color != null && !savedLiteralColor(color)) return fail('.font.color')
      result.children.push({
        tag: 'note',
        attrs: {
          x,
          text,
          'saved-note': { path, color, gridPeriod: true, ...(note.opacity != null ? { opacity: note.opacity } : {}) },
        },
      })
      continue
    }
    if (!cartesian || layout.barnorm) return fail()
    if (!xSpace || !['paper', 'x'].includes(xSpace.ref)) return fail('.xref')
    // y2 is a right value axis beside an upright plot; a horizontal plot's
    // second value axis is x2, which no note reads yet.
    if (
      !ySpace ||
      !['paper', 'y', ...(!horizontal && chart.attrs['saved-axes']?.right ? ['y2'] : [])].includes(ySpace.ref)
    )
      return fail('.yref')
    const categoryRef = horizontal ? yref : xref
    const valueRef = horizontal ? xref : yref
    const categorySpace = horizontal ? ySpace : xSpace
    const valueSpace = horizontal ? xSpace : ySpace
    const period = categorySpace.kind === 'data' && valueSpace.kind !== 'data'
    // A paper/domain coordinate still identifies a position. Keep interior
    // context there, rather than turning a quadrant label into a caption.
    if (!arrow && !period && (xSpace.kind !== 'data' || ySpace.kind !== 'data')) {
      const sourceDomains = {}
      const coordinate = (value, space, axis) => {
        if (space.kind !== 'data') {
          const domain = space.kind === 'paper' ? layout[axis + 'axis']?.domain : undefined
          const fraction = savedPaperFraction(value, domain)
          const mixedPaperEdge =
            axis === 'x' && space.kind === 'paper' && ySpace.kind !== 'paper' && value >= 0 && value <= 1
          if (fraction == null || fraction < 0 || fraction > (axis === 'y' || mixedPaperEdge ? 1.25 : 1)) return null
          if (domain && (domain[0] !== 0 || domain[1] !== 1)) sourceDomains[axis + 'Domain'] = domain
          return value
        }
        return (axis === 'x') !== horizontal ? category.read(value) : finite(value) ? value : null
      }
      const x = coordinate(note.x, xSpace, 'x'),
        y = coordinate(note.y, ySpace, 'y')
      if (x == null || y == null) return fail()
      for (const field of ['xshift', 'yshift'])
        if (note[field] != null && (!finite(note[field]) || Math.abs(note[field]) > 1000)) return fail('.' + field)
      const color = note.font?.color
      if (color != null && !savedLiteralColor(color)) return fail('.font.color')
      result.children.push({
        tag: 'note',
        attrs: {
          x,
          y,
          text,
          'saved-note': {
            path,
            color,
            ...(category.linear ? { numericCoordinate: true } : {}),
            ...(category.time ? { timeCoordinate: true } : {}),
            ...(note.opacity != null ? { opacity: note.opacity } : {}),
            position: {
              xref,
              yref,
              xanchor: note.xanchor ?? 'auto',
              yanchor: note.yanchor ?? 'auto',
              xshift: note.xshift ?? 0,
              yshift: note.yshift ?? 0,
              ...sourceDomains,
            },
          },
        },
      })
      continue
    }
    if (categoryRef !== (horizontal ? 'y' : 'x') || category.numeric) return fail(horizontal ? '.yref' : '.xref')
    const x = categoryPoint(horizontal ? note.y : note.x)
    if (x == null) return fail(horizontal ? '.y' : '.x')
    const y = horizontal ? note.x : note.y
    if (period) {
      // A category plus a paper fraction names a period, not a measure.
      // Keep its exact category and words in the native period-note strip;
      // font rotation and paper offsets do not need a second layout system.
      // Paper height, pixel offsets and arrowheads do not identify a measured
      // value. The event lane keeps the exact period and complete words.
      if (!finite(y) || Math.abs(y) > 4) return fail()
    } else if (
      ![horizontal ? 'x' : 'y', ...(!horizontal && chart.attrs['saved-axes']?.right ? ['y2'] : [])].includes(
        valueRef
      ) ||
      !finite(y)
    )
      return fail(horizontal ? '.x' : '.y')
    const color = note.font?.color
    if (color != null && !savedLiteralColor(color)) return fail('.font.color')
    result.children.push({
      tag: 'note',
      attrs: {
        x: x.value,
        ...(period ? {} : { y }),
        text,
        ...(valueRef === 'y2' ? { axis: 'right' } : {}),
        'saved-note': {
          path,
          color,
          ...(x.categoryIndex != null ? { categoryIndex: x.categoryIndex } : {}),
          ...(category.linear ? { numericCoordinate: true } : {}),
          ...(category.time ? { timeCoordinate: true } : {}),
          ...(note.opacity != null ? { opacity: note.opacity } : {}),
        },
      },
    })
  }
  return result
}
