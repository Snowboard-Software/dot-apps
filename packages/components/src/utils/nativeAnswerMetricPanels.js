/** Compose disjoint metric domains with the existing responsive panel shell. */
import { savedPlainText } from './nativeAnswerHover'
import { MAX_FACETS } from '@/components/charts/facetLayout'
import { savedAnnotationText } from './nativeAnswerAnnotations'
import { savedPaperFraction } from './nativeAnswerCoordinates'
import { metricTrendPairs } from './nativeAnswerMetricTrends'

const finite = value => typeof value === 'number' && Number.isFinite(value)
const bounds = value =>
  Array.isArray(value) &&
  value.length === 2 &&
  value.every(finite) &&
  value[0] >= 0 &&
  value[0] < value[1] &&
  value[1] <= 1
const same = (a, b) => Math.abs(a - b) < 1e-8

/** Plotly's ordinary grid gives indicator row/column references exact domains. */
function metricGridDomains(grid) {
  if (grid == null) return {}
  if (
    typeof grid !== 'object' ||
    Array.isArray(grid) ||
    Object.keys(grid).some(key => !['rows', 'columns', 'pattern', 'roworder', 'xgap', 'ygap', 'domain'].includes(key))
  )
    return null
  const rows = grid.rows ?? 1,
    columns = grid.columns ?? 1,
    pattern = grid.pattern ?? 'coupled',
    roworder = grid.roworder ?? 'top to bottom'
  if (
    ![rows, columns].every(value => Number.isInteger(value) && value >= 1 && value <= MAX_FACETS) ||
    !['coupled', 'independent'].includes(pattern) ||
    !['top to bottom', 'bottom to top'].includes(roworder) ||
    (grid.domain != null &&
      (typeof grid.domain !== 'object' ||
        Array.isArray(grid.domain) ||
        Object.keys(grid.domain).some(key => !['x', 'y'].includes(key))))
  )
    return null
  const domains = {}
  for (const [axis, length, defaultGap] of [
    ['x', columns, pattern === 'independent' ? 0.2 : 0.1],
    ['y', rows, pattern === 'independent' ? 0.3 : 0.1],
  ]) {
    const gap = grid[axis + 'gap'] ?? defaultGap,
      domain = grid.domain?.[axis] ?? [0, 1]
    if (!finite(gap) || gap < 0 || gap >= 1 || !bounds(domain)) return null
    const step = (domain[1] - domain[0]) / (length - gap)
    domains[axis] = Array.from({ length }, (_, index) => {
      const start = domain[0] + index * step
      return [start, start + step * (1 - gap)]
    })
  }
  if (roworder === 'top to bottom') domains.y.reverse()
  return domains
}

export function compileMetricPanels({ layout, normalized }, compile) {
  const indicators = normalized.filter(trace => trace.type === 'indicator')
  const hasTrends = indicators.length !== normalized.length
  if (indicators.length < (hasTrends ? 1 : 2) || indicators.length > MAX_FACETS) return null
  if (
    layout.shapes?.length ||
    layout.images?.length ||
    layout.updatemenus?.length ||
    layout.sliders?.length ||
    layout.hiddenlabels?.length
  )
    return null
  const grid = layout.grid
  const gridDomains = metricGridDomains(grid)
  if (!gridDomains) return null
  const panels = indicators.map(trace => {
    const index = normalized.indexOf(trace)
    const domain = trace.domain || {},
      column = domain.column ?? 0,
      row = domain.row ?? 0,
      x = domain.x ?? gridDomains.x?.[column] ?? [0, 1],
      y = domain.y ?? gridDomains.y?.[row] ?? [0, 1]
    if (
      Object.keys(domain).some(key => !['x', 'y', ...(grid ? ['row', 'column'] : [])].includes(key)) ||
      ![column, row].every(value => Number.isInteger(value) && value >= 0) ||
      (grid && (column >= gridDomains.x.length || row >= gridDomains.y.length)) ||
      !bounds(x) ||
      !bounds(y)
    )
      return null
    return { trace, index, x, y, notes: [] }
  })
  if (panels.some(panel => !panel)) return null
  const trends = hasTrends ? metricTrendPairs({ layout, normalized }, panels, compile) : null
  if (hasTrends && !trends) return null
  for (let index = 0; index < panels.length; index++) {
    const a = panels[index]
    if (
      panels
        .slice(index + 1)
        .some(
          b =>
            Math.min(a.x[1], b.x[1]) > Math.max(a.x[0], b.x[0]) + 1e-8 &&
            Math.min(a.y[1], b.y[1]) > Math.max(a.y[0], b.y[0]) + 1e-8
        )
    )
      return null
  }
  const columns = [...new Set(panels.map(panel => JSON.stringify(panel.x)))].map(JSON.parse).sort((a, b) => a[0] - b[0])
  const rows = [...new Set(panels.map(panel => JSON.stringify(panel.y)))].map(JSON.parse).sort((a, b) => b[0] - a[0])
  if (
    columns.length > 4 ||
    rows.length > MAX_FACETS ||
    columns.some((range, index) => index && range[0] < columns[index - 1][1] - 1e-8) ||
    rows.some((range, index) => index && range[1] > rows[index - 1][0] + 1e-8)
  )
    return null
  let title
  try {
    title = savedPlainText(typeof layout.title === 'string' ? layout.title : layout.title?.text || '')
  } catch {
    return null
  }
  const [heading, ...description] = title.split('\n')
  const subtitle = description.filter(Boolean).join(' · ')
  const captions = []
  if (layout.annotations != null && (!Array.isArray(layout.annotations) || layout.annotations.length > 32)) return null
  for (const [index, note] of (layout.annotations || []).entries()) {
    const text = savedAnnotationText(note, () => null)
    if (text == null) return null
    if (!text) continue
    if (
      note.showarrow !== false ||
      note.xref !== 'paper' ||
      note.yref !== 'paper' ||
      !finite(note.x) ||
      !finite(note.y)
    )
      return null
    const owners = panels.filter(panel => {
      const x = savedPaperFraction(note.x, panel.x),
        y = savedPaperFraction(note.y, panel.y)
      return x >= 0 && x <= 1 && y >= 0 && y <= 1
    })
    if (owners.length === 1) owners[0].notes.push({ text, index })
    else if (note.y >= 1 || note.y <= 0) captions.push(text)
    else return null
  }
  const compiled = []
  for (const panel of panels) {
    const trace = { ...panel.trace }
    delete trace.domain
    const childLayout = { ...layout }
    delete childLayout.title
    delete childLayout.annotations
    delete childLayout.grid
    if (hasTrends) {
      for (const key of Object.keys(childLayout)) if (/^[xy]axis\d*$/.test(key)) delete childLayout[key]
      if (childLayout.template?.layout)
        childLayout.template = {
          ...childLayout.template,
          layout: Object.fromEntries(
            Object.entries(childLayout.template.layout).filter(([key]) => !/^[xy]axis\d*$/.test(key))
          ),
        }
    }
    // The effective trace already carries inherited number/delta fields.
    const child = compile({ data: [trace], layout: childLayout })
    if (child.renderer !== 'native' || child.chart.attrs.type !== 'metric') return null
    const row = rows.findIndex(range => range.every((value, i) => same(value, panel.y[i])))
    const column = columns.findIndex(range => range.every((value, i) => same(value, panel.x[i])))
    child.chart.subtitle = panel.notes.map(note => note.text).join('\n')
    child.chart.attrs['export-captions'] = panel.notes.map(note => note.text)
    const trend = trends?.get(panel.index)
    if (trend) Object.assign(child.chart.attrs, { 'metric-trend': trend.series, ...trend.attrs })
    child.chart.attrs['saved-source-map'] = {
      traces: trend ? [panel.index, trend.index] : [panel.index],
      ...(panel.notes.length ? { annotations: panel.notes.map(note => note.index) } : {}),
    }
    compiled.push({
      chart: child.chart,
      title: child.chart.title || '',
      row,
      column,
      xGroup: `metric-x-${column}`,
      yGroup: `metric-y-${row}`,
    })
  }
  const field = '__dot_saved_panel__'
  const data = compiled.flatMap((panel, index) =>
    panel.chart.dataset.rows.map(row => ({ ...row, [field]: String(index) }))
  )
  return {
    title: heading,
    subtitle: [subtitle, ...captions].filter(Boolean).join(' · '),
    children: [],
    dataset: { rows: data, columns: [...new Set(data.flatMap(Object.keys))].map(name => ({ name })) },
    attrs: {
      type: 'metric',
      title: heading,
      facet: field,
      height: Math.max(200, rows.length * 200),
      'facet-columns': columns.length,
      'facet-rows': rows.length,
      legend: false,
      'saved-panels': compiled,
      'export-subtitle': subtitle,
      'export-captions': captions,
    },
  }
}
