/** Strict source geometry for the existing reference primitives. */
import { parseTime } from '@/components/charts/scales'
import { savedDateValue } from './nativeAnswerFormatting'
import { savedCoordinateNumber } from './nativeAnswerAxes'
import { color as parseColor } from 'd3-color'
import { extendPalette, resolvePalette } from '@/components/charts/seriesColors'
import { savedAxisRef, savedCoordinatePosition, savedHeatmapCoordinateReaders } from './nativeAnswerCoordinates'
import { savedMarkerColors } from './nativeAnswerColorScale'

const finite = value => typeof value === 'number' && Number.isFinite(value)
const fields = new Set([
  'type',
  'visible',
  'xref',
  'yref',
  'x0',
  'x1',
  'y0',
  'y1',
  'line',
  'fillcolor',
  'opacity',
  'layer',
  'xsizemode',
  'ysizemode',
  'x0shift',
  'x1shift',
  'y0shift',
  'y1shift',
  'showlegend',
  'editable',
  'name',
])
export const savedLiteralColor = value => {
  if (typeof value !== 'string' || value.length > 120) return false
  if (/^#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i.test(value)) return true
  // CSS named colors are literal paint, not another data dimension. The shared
  // parser recognizes the standard names without admitting CSS expressions.
  if (/^[a-z]+$/i.test(value)) return parseColor(value) != null
  const match = /^(rgb|rgba|hsl|hsla)\(([^)]+)\)$/i.exec(value)
  if (!match) return false
  const functionName = match[1].toLowerCase()
  const parts = match[2].split(',').map(part => part.trim())
  const syntax =
    parts.length === (functionName.endsWith('a') ? 4 : 3) &&
    parts.every(part => /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)%?$/.test(part) && Number.isFinite(parseFloat(part))) &&
    (functionName.startsWith('hsl')
      ? !parts[0].endsWith('%') && parts.slice(1, 3).every(part => part.endsWith('%'))
      : new Set(parts.slice(0, 3).map(part => part.endsWith('%'))).size === 1)
  if (!syntax) return false
  if (parts.length === 4 && (parts[3].endsWith('%') || parseFloat(parts[3]) < 0 || parseFloat(parts[3]) > 1))
    return false
  return parts.slice(0, 3).every((part, index) => {
    const limit = functionName.startsWith('hsl') ? (index === 0 ? 360 : 100) : part.endsWith('%') ? 100 : 255
    const value = parseFloat(part)
    return value >= 0 && value <= limit
  })
}

// d3-color reads rgb() channels only as whole numbers, and no number that ends
// in a point, though CSS and Plotly take both: plotly.colors samples a colour
// scale as `rgb(68.08602, 1.24287, 84.000825)`. Plotly paints those channels
// rounded, so they are read rounded.
function literalColor(value) {
  const match = /^(rgba?|hsla?)\(([^)]+)\)$/i.exec(value)
  if (!match) return parseColor(value)
  const rgb = /^rgb/i.test(match[1])
  const parts = match[2].split(',').map((part, index) => {
    const number = parseFloat(part)
    if (part.trim().endsWith('%')) return `${number}%`
    return rgb && index < 3 ? Math.round(number) : number
  })
  return parseColor(`${match[1]}(${parts.join(',')})`)
}

/**
 * The colours Plotly deals out in turn: a pie's slices and a treemap's tiles
 * from their own family list (`piecolorway`, `treemapcolorway`) before the
 * figure's colorway, and the layout's list before the template's at each step.
 * Like Plotly, a list holding anything but literal colours is ignored. Plotly
 * Express writes its sequences as rgb(), which `extendPalette` cannot grow
 * from, so other opaque colours are respelled as hex.
 */
export function savedColorway(layout, family = '') {
  const template = layout.template?.layout || {}
  const list = [...(family ? [`${family}colorway`] : []), 'colorway']
    .flatMap(key => [layout[key], template[key]])
    .find(colors => Array.isArray(colors) && colors.length && colors.every(savedLiteralColor))
  return resolvePalette(
    list?.map(value => {
      if (/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(value)) return value
      const color = literalColor(value)
      return color.opacity === 1 ? color.formatHex() : color.formatRgb()
    })
  )
}

/**
 * The colours a figure deals its traces in turn: its colorway, grown past its
 * own slots for `count` of them (`extendPalette`) where Plotly would repeat
 * one. `attrs` records the growth (`saved-palette`): once dealt, the extras
 * are literals, and a dark card grows them again from the lifted colorway
 * rather than lifting each on its own, which merges them (`useCardPaint`).
 */
export function dealtPalette(colorway, count) {
  const palette = extendPalette(colorway, count)
  return {
    palette,
    attrs: palette.length > colorway.length ? { 'saved-palette': { colors: colorway, count: palette.length } } : {},
  }
}

/**
 * Whether Plotly draws a legend: never without an entry, as
 * `layout.showlegend` says when it says, and otherwise once it would hold two
 * entries. A pie, or a trace that asks for its entry (`showlegend: true`),
 * counts twice, so either shows a legend on its own, while a lone bar or line
 * does not.
 */
export function savedLegendShown(layout, traces) {
  const entries = traces.reduce(
    (count, trace) =>
      count + (trace.showlegend === false ? 0 : trace.showlegend === true || trace.type === 'pie' ? 2 : 1),
    0
  )
  if (!entries) return false
  return typeof layout.showlegend === 'boolean' ? layout.showlegend : entries > 1
}

/** Fold scalar bar opacity into the literal paint used by marks and hover. */
export function savedBarPaint(color, opacity = 1) {
  if (!savedLiteralColor(color) || !finite(opacity) || opacity <= 0 || opacity > 1) return null
  if (opacity === 1) return color
  const parsed = parseColor(color)
  if (!parsed) return null
  parsed.opacity *= opacity
  return parsed.formatRgb()
}

/** Literal paint stays attached to its observation; numeric scales are separate. */
export function savedBarColors(trace) {
  const prepared = savedMarkerColors(trace)
  if (trace?.type === 'bar' && prepared) return prepared.colors
  const colors = trace?.marker?.color
  return trace?.type === 'bar' &&
    Array.isArray(colors) &&
    colors.length > 0 &&
    colors.length <= 10000 &&
    colors.every(savedLiteralColor)
    ? colors
    : null
}

/** Plotly's named dash lengths scale with max(stroke width, 3). */
export function savedDash(dash = 'solid', width = 2) {
  if (typeof dash !== 'string') return null
  const unit = Math.max(width, 3)
  const named = {
    solid: [],
    dot: [1, 1],
    dash: [3, 3],
    longdash: [5, 5],
    dashdot: [3, 1, 1, 1],
    longdashdot: [5, 2, 1, 2],
  }
  return Object.hasOwn(named, dash) ? named[dash].map(value => value * unit).join(' ') : null
}

/** Resolve a Plotly category serial or date against the original axis order. */
export function savedCategoryReader(layout, chart, { allowTimeExtent = false } = {}) {
  const horizontal = chart.attrs.orientation === 'h'
  const categories = chart.attrs['saved-axes']?.category?.categories || [
    ...new Set(chart.dataset.rows.map(row => row[chart.attrs.x])),
  ]
  const linear = chart.attrs['saved-axes']?.category?.coordinate?.kind === 'linear'
  const time = !linear && chart.attrs['x-type'] !== 'category' && categories.every(value => parseTime(value) != null)
  const categoryAxis = (horizontal ? layout.yaxis : layout.xaxis) || {}
  const originals = horizontal && categoryAxis.autorange !== 'reversed' ? [...categories].reverse() : categories
  const members = new Set(originals.map(String))
  const times = time ? categories.map(parseTime) : []
  const authoredRange = chart.attrs['saved-axes']?.category?.range
  const timeRange = time
    ? Array.isArray(authoredRange) && authoredRange.length === 2 && authoredRange.every(finite)
      ? authoredRange
      : [Math.min(...times), Math.max(...times)]
    : null
  const numeric =
    !linear && !time && categoryAxis.type !== 'category' && originals.every(value => Number.isFinite(Number(value)))
  return {
    numeric,
    linear,
    time,
    read(value, { fractional = false } = {}) {
      if (linear) return savedCoordinateNumber(value)
      if (time) {
        try {
          const timestamp = savedDateValue(value)
          return finite(timestamp) &&
            ((allowTimeExtent && !authoredRange) || (timestamp >= timeRange[0] && timestamp <= timeRange[1]))
            ? timestamp
            : null
        } catch {
          return null
        }
      }
      if (typeof value === 'string' && members.has(value)) return value
      if (fractional && finite(value) && value >= -0.5 && value <= originals.length - 0.5) {
        return {
          categoryIndex: horizontal && categoryAxis.autorange !== 'reversed' ? originals.length - 1 - value : value,
        }
      }
      return Number.isInteger(value) && value >= 0 && value < originals.length ? String(originals[value]) : null
    },
  }
}

/** Resolve style defaults before validating references or assigning subplot owners. */
export function withSavedShapeDefaults(layout) {
  const template = layout.template || {}
  const defaults = template.layout?.shapedefaults
  const record = value => value && typeof value === 'object' && !Array.isArray(value)
  if (!record(defaults) || !Array.isArray(layout.shapes) || layout.shapes.length > 32) return layout
  const suppliedValues = value => Object.fromEntries(Object.entries(value).filter(([, field]) => field != null))
  const shapes = layout.shapes.map(shape => {
    if (!record(shape)) return shape
    const supplied = suppliedValues(shape)
    const resolved = { ...defaults, ...supplied }
    if (record(resolved.line))
      resolved.line = {
        ...(record(defaults.line) ? defaults.line : {}),
        ...suppliedValues(supplied.line || {}),
      }
    return resolved
  })
  const resolvedTemplate = { ...template.layout }
  delete resolvedTemplate.shapedefaults
  return { ...layout, shapes, template: { ...template, layout: resolvedTemplate } }
}

export function savedReferenceShapes(layout, chart, reject) {
  const shapes = layout.shapes ?? []
  if (!Array.isArray(shapes) || shapes.length > 32)
    return reject('layout.shapes', 'layout.shapes', 'These shapes exceed the native reference budget.')
  for (const field of ['shapes', 'shapedefaults']) {
    if (layout.template?.layout?.[field] && (field === 'shapes' ? layout.template.layout.shapes.length : shapes.length))
      return reject('shape.template', `layout.template.layout.${field}`, 'Shape template defaults require Plotly.')
  }
  if (!shapes.length) return []
  if (
    !['bar', 'line', 'combo', 'scatter', 'bubble', 'waterfall', 'heatmap'].includes(chart.attrs.type) ||
    layout.barnorm
  )
    return reject('layout.shapes', 'layout.shapes', 'This chart and reference combination requires Plotly.')
  const horizontal = chart.attrs.orientation === 'h'
  const grid = savedHeatmapCoordinateReaders(layout, chart)
  if (chart.attrs.type === 'heatmap' && !grid) return null
  const { numeric: numericCategory, read: category } = grid || savedCategoryReader(layout, chart)
  const out = []
  for (const [index, shape] of shapes.entries()) {
    const path = `layout.shapes[${index}]`
    const fail = (field = '', message = 'This authored reference geometry requires Plotly.') =>
      reject('shape.unsupported', path + field, message)
    if (!shape || typeof shape !== 'object' || Array.isArray(shape)) return fail()
    if (shape.visible != null && typeof shape.visible !== 'boolean') return fail('.visible')
    if (shape.visible === false) continue
    if (Object.keys(shape).some(key => !fields.has(key))) return fail()
    if (shape.name != null && (typeof shape.name !== 'string' || shape.name.length > 1024)) return fail('.name')
    for (const field of ['showlegend', 'editable'])
      if (shape[field] != null && shape[field] !== false) return fail('.' + field)
    const type = shape.type ?? 'rect'
    if (!['line', 'rect'].includes(type)) return fail('.type')
    const layer = shape.layer ?? 'above'
    if (!['above', 'between', 'below'].includes(layer)) return fail('.layer')
    if (['waterfall', 'heatmap'].includes(chart.attrs.type) && layer !== 'above') return fail('.layer')
    for (const axis of ['x', 'y']) {
      const mode = axis + 'sizemode'
      if (shape[mode] != null && shape[mode] !== 'scaled') return fail('.' + mode)
      for (const end of [0, 1]) {
        const shift = axis + end + 'shift'
        if (shape[shift] != null && shape[shift] !== 0) return fail('.' + shift)
      }
    }
    const xref = shape.xref ?? 'x',
      yref = shape.yref ?? 'y'
    const xSpace = savedAxisRef(xref, 'x'),
      ySpace = savedAxisRef(yref, 'y')
    if (!xSpace || !['paper', 'x'].includes(xSpace.ref)) return fail('.xref')
    if (
      !ySpace ||
      !['paper', 'y', 'y2'].includes(ySpace.ref) ||
      (ySpace.ref === 'y2' && (horizontal || !chart.attrs['saved-axes']?.right))
    )
      return fail('.yref')
    // Domain fractions belong to this plot. Global paper fractions cannot be
    // treated as local fractions when the source axis occupies only part of it.
    for (const [axis, space] of [
      ['x', xSpace],
      ['y', ySpace],
    ]) {
      const domain = layout[axis + 'axis']?.domain
      if (space.kind === 'paper' && domain && (domain[0] !== 0 || domain[1] !== 1))
        return reject(
          'shape.domain',
          `layout.${axis}axis.domain`,
          'This global paper reference needs its source domain.'
        )
    }
    if (numericCategory && (horizontal ? ySpace.kind === 'data' : xSpace.kind === 'data')) return fail('.xref')
    const coordinate = (value, space, axis) =>
      space.kind !== 'data'
        ? finite(value) && value >= 0 && value <= 1
          ? value
          : null
        : grid
          ? grid[axis](value)
          : (axis === 'x') !== horizontal
            ? category(value, { fractional: true })
            : finite(value)
              ? value
              : null
    const x0 = coordinate(shape.x0, xSpace, 'x'),
      x1 = coordinate(shape.x1, xSpace, 'x')
    const y0 = coordinate(shape.y0, ySpace, 'y'),
      y1 = coordinate(shape.y1, ySpace, 'y')
    if ([x0, x1, y0, y1].some(value => value == null)) return fail()
    const line = shape.line ?? {},
      width = line.width ?? 2
    if (
      !line ||
      typeof line !== 'object' ||
      Array.isArray(line) ||
      Object.keys(line).some(key => !['color', 'width', 'dash'].includes(key))
    )
      return fail('.line')
    if (!finite(width) || width < 0 || width > 20) return fail('.line.width')
    const stroke = line.color ?? '#000',
      fill = shape.fillcolor ?? 'rgba(0,0,0,0)'
    if (!savedLiteralColor(stroke)) return fail('.line.color')
    if (!savedLiteralColor(fill)) return fail('.fillcolor')
    const dash = savedDash(line.dash, width),
      opacity = shape.opacity ?? 1
    if (dash == null) return fail('.line.dash')
    if (!finite(opacity) || opacity < 0 || opacity > 1) return fail('.opacity')
    out.push({
      tag: type === 'line' ? 'ref-line' : 'ref-band',
      attrs: {
        'saved-shape': {
          type,
          layer,
          horizontal,
          ...(grid ? { cellCoordinates: true } : {}),
          xref,
          yref,
          x0,
          x1,
          y0,
          y1,
          stroke,
          width,
          fill,
          dash,
          opacity,
          ...(shape.name != null ? { name: shape.name } : {}),
          ...(chart.attrs['saved-axes']?.category?.coordinate?.kind === 'linear' ? { numericCoordinate: true } : {}),
        },
      },
    })
  }
  return out
}

export function savedShapeExtent(shape) {
  if (!shape || shape.cellCoordinates) return null
  const axis = shape.horizontal ? 'x' : 'y'
  const result = {}
  if (savedAxisRef(shape[axis + 'ref'], axis)?.kind === 'data') {
    const values = [shape[axis + '0'], shape[axis + '1']]
    result[shape.yref === 'y2' ? 'yRight' : 'y'] = [Math.min(...values), Math.max(...values)]
  }
  const coordinate = shape.horizontal ? 'y' : 'x'
  if (shape.numericCoordinate && savedAxisRef(shape[coordinate + 'ref'], coordinate)?.kind === 'data')
    result.x = [shape[coordinate + '0'], shape[coordinate + '1']]
  return Object.keys(result).length ? result : null
}

export function savedShapeGeometry(shape, scales) {
  if (!shape || !scales) return null
  const { plot } = scales
  const at = (value, axis, ref) => savedCoordinatePosition(value, axis, ref, scales)
  const x0 = at(shape.x0, 'x', shape.xref),
    x1 = at(shape.x1, 'x', shape.xref)
  const y0 = at(shape.y0, 'y', shape.yref),
    y1 = at(shape.y1, 'y', shape.yref)
  if (![x0, x1, y0, y1].every(finite)) return null
  return {
    line: { x1: x0, x2: x1, y1: y0, y2: y1 },
    rect: { x: Math.min(x0, x1), y: Math.min(y0, y1), width: Math.abs(x1 - x0), height: Math.abs(y1 - y0) },
    clip: {
      x: savedAxisRef(shape.xref, 'x')?.kind !== 'data' ? -1000000 : plot.x,
      y: savedAxisRef(shape.yref, 'y')?.kind !== 'data' ? -1000000 : plot.y,
      width: savedAxisRef(shape.xref, 'x')?.kind !== 'data' ? 2000000 : plot.w,
      height: savedAxisRef(shape.yref, 'y')?.kind !== 'data' ? 2000000 : plot.h,
    },
  }
}
