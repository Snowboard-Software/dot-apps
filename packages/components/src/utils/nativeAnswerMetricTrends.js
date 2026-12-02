/** Recognize only unambiguous headline/trend pairs; keep other subplot grammars in Plotly. */
import { decodeY } from './viewTransforms'
import { savedDateValue, hoverLabelsSupported } from './nativeAnswerFormatting'
import { savedHoverContent, savedPlainText } from './nativeAnswerHover'
import { metricNumberReading } from './nativeAnswerMetric'
import { dealtPalette, savedColorway } from './nativeAnswerShapes'

const bounds = value =>
  Array.isArray(value) &&
  value.length === 2 &&
  value.every(Number.isFinite) &&
  value[0] >= 0 &&
  value[0] < value[1] &&
  value[1] <= 1
const vector = value => {
  if (Array.isArray(value)) return value.length <= 10000 ? value : null
  if (
    !value ||
    typeof value.bdata !== 'string' ||
    value.bdata.length > 110000 ||
    !['f8', 'f4', 'i4', 'i2', 'i1', 'u4', 'u2', 'u1'].includes(value.dtype)
  )
    return null
  const values = decodeY(value)
  return values?.length <= 10000 ? values : null
}
const axisKey = ref => `${ref[0]}axis${ref.slice(1)}`
const near = (a, b) => Math.abs(a - b) < 1e-8
const hiddenAxis = axis =>
  axis &&
  bounds(axis.domain) &&
  axis.showticklabels === false &&
  !axis.title?.text &&
  !(typeof axis.title === 'string' && axis.title) &&
  !['range', 'matches', 'scaleanchor', 'rangebreaks', 'overlaying', 'categoryarray', 'tickvals'].some(
    key => axis[key] != null
  ) &&
  !['log', 'category', 'multicategory'].includes(axis.type) &&
  axis.autorange !== 'reversed' &&
  (!axis.rangemode || axis.rangemode === 'normal')

export function metricTrendPairs({ layout, normalized }, panels, compile) {
  if (layout.grid || layout.annotations?.length) return null
  const lines = normalized.map((trace, index) => ({ trace, index })).filter(({ trace }) => trace.type !== 'indicator')
  if (lines.length !== panels.length) return null
  const { palette, attrs: grown } = dealtPalette(savedColorway(layout), normalized.length)
  const paired = new Map()
  const axes = new Set()
  for (const { trace, index } of lines) {
    const xref = trace.xaxis || 'x',
      yref = trace.yaxis || 'y'
    if (!/^x\d*$/.test(xref) || !/^y\d*$/.test(yref)) return null
    const xaxis = layout[axisKey(xref)],
      yaxis = layout[axisKey(yref)]
    if (
      !hiddenAxis(xaxis) ||
      !hiddenAxis(yaxis) ||
      (xaxis.anchor && xaxis.anchor !== yref) ||
      (yaxis.anchor && yaxis.anchor !== xref)
    )
      return null
    if (
      !['scatter', 'scattergl'].includes(trace.type) ||
      trace.mode !== 'lines' ||
      trace.visible === false ||
      trace.visible === 'legendonly' ||
      trace.showlegend !== false ||
      (trace.fill && trace.fill !== 'none') ||
      (trace.line?.shape && trace.line.shape !== 'linear') ||
      (trace.line?.dash && trace.line.dash !== 'solid') ||
      trace.line?.width === 0 ||
      (trace.opacity != null && trace.opacity !== 1) ||
      [
        'error_x',
        'error_y',
        'stackgroup',
        'groupnorm',
        'transforms',
        'customdata',
        'text',
        'hovertext',
        'texttemplate',
        'selectedpoints',
      ].some(key => trace[key] != null)
    )
      return null
    const owners = panels.filter(
      panel =>
        xaxis.domain[0] >= panel.x[0] - 1e-8 &&
        xaxis.domain[1] <= panel.x[1] + 1e-8 &&
        near((xaxis.domain[0] + xaxis.domain[1]) / 2, (panel.x[0] + panel.x[1]) / 2) &&
        yaxis.domain[1] <= panel.y[0] + 1e-8
    )
    if (owners.length !== 1 || paired.has(owners[0].index)) return null
    const owner = owners[0],
      x = vector(trace.x),
      y = vector(trace.y)
    if (
      !x ||
      !y ||
      x.length < 2 ||
      x.length !== y.length ||
      !y.every(Number.isFinite) ||
      !near(y.at(-1), owner.trace.value)
    )
      return null
    const dates = x.map(value => (typeof value === 'string' ? savedDateValue(value) : null))
    if (dates.some((value, i) => !Number.isFinite(value) || (i && value <= dates[i - 1]))) return null
    // Compile the ordinary line too, so unsupported inherited encodings never slip through the pairing rule.
    const childLayout = {
      ...layout,
      xaxis: { ...xaxis, anchor: 'y', domain: [0, 1] },
      yaxis: { ...yaxis, anchor: 'x', domain: [0, 1] },
    }
    for (const key of Object.keys(childLayout)) if (/^[xy]axis\d+$/.test(key)) delete childLayout[key]
    delete childLayout.title
    const line = compile({
      data: [
        {
          ...trace,
          xaxis: 'x',
          yaxis: 'y',
          line: { ...trace.line, color: trace.line?.color ?? trace.marker?.color ?? palette[index % palette.length] },
        },
      ],
      layout: childLayout,
    })
    if (line.renderer !== 'native' || line.chart.attrs.type !== 'line' || line.chart.children?.length) return null
    let readings = null
    const name = savedPlainText(
      typeof owner.trace.title === 'string' ? owner.trace.title : owner.trace.title?.text || ''
    )
    if (trace.hovertemplate) {
      if (
        typeof trace.hovertemplate !== 'string' ||
        !hoverLabelsSupported(trace.hovertemplate, [name, trace.name || ''])
      )
        return null
      const tokens = [...trace.hovertemplate.matchAll(/%\{([^}:|]+)(?:[:|][^}]*)?\}/g)]
      if (tokens.length !== 2 || tokens[0][1] !== 'x' || tokens[1][1] !== 'y') return null
      readings = savedHoverContent(
        { ...trace, hovertemplate: `${tokens[0][0]}<br>${tokens[1][0]}<extra></extra>` },
        layout
      )
      if (!readings?.every(reading => reading?.lines.length === 2)) return null
    }
    const points = x.map((order, i) => ({
      order,
      timestamp: dates[i],
      y: y[i],
      prev: null,
      formatted: readings?.[i].lines[1] ?? metricNumberReading(y[i], owner.trace.number || {}, layout),
      ...(readings ? { period: readings[i].lines[0] } : /[T ]\d{2}:\d{2}:/.test(order) ? { period: order } : {}),
    }))
    if (points.some(point => point.formatted == null)) return null
    paired.set(owner.index, {
      index,
      attrs: grown,
      series: {
        points,
        n: points.length,
        hasCompare: false,
        linear: true,
        connectGaps: true,
        color: line.chart.attrs.colors?.[0],
      },
    })
    axes.add(axisKey(xref))
    axes.add(axisKey(yref))
  }
  // No additional authored domains may get silently discarded.
  if (Object.entries(layout).some(([key, axis]) => /^[xy]axis\d*$/.test(key) && axis?.domain && !axes.has(key)))
    return null
  return paired
}
