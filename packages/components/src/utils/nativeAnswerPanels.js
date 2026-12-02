/** Translate regular saved subplots into the existing small-multiples shell. */
import { savedPanelPlan } from '@/components/charts/facetLayout'
import { SAVED_HOVER_HEADINGS, expressField, savedPlainText } from './nativeAnswerHover'
import { savedAnnotations, savedAnnotationText } from './nativeAnswerAnnotations'
import { savedPanelLayout } from './nativeAnswerPanelLayout'
import { savedAxisRef, savedPaperFraction } from './nativeAnswerCoordinates'
import { savedCategoryOrder } from './nativeAnswerCategories'
import { decodeY } from './viewTransforms'
import { savedAutomaticAxisType, savedCoordinateNumber, savedHorizontalCartesian } from './nativeAnswerAxes'
import { dealtPalette, savedColorway, savedLegendShown } from './nativeAnswerShapes'
import { parseTime } from '@/components/charts/scales'

const axisKey = ref => `${ref[0]}axis${ref.slice(1)}`
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const close = (a, b) => Math.abs(a - b) < 1e-6
const PANEL = '__dot_saved_panel__'
// A whole subtitle line uses superscript only as typography. Embedded
// exponents and footnotes remain subject to the shared semantic text guard.
const headingText = text =>
  text
    .split(/<br\s*\/?\s*>/i)
    .map((line, index) => (index ? line.replace(/^\s*<sup>([\s\S]*)<\/sup>\s*$/i, '$1') : line))
    .join('<br>')
const panelVector = value => {
  if (Array.isArray(value)) return value.length <= 10000 ? value : null
  if (
    !value ||
    typeof value.bdata !== 'string' ||
    value.bdata.length > Math.ceil((10000 * 8) / 3) * 4 + 16 ||
    !['f8', 'f4', 'i4', 'i2', 'i1', 'u4', 'u2', 'u1'].includes(value.dtype) ||
    (value.shape != null && (!['string', 'number'].includes(typeof value.shape) || !/^\d+$/.test(String(value.shape))))
  )
    return null
  const decoded = decodeY(value)
  return decoded?.length <= 10000 ? decoded : null
}

// Plotly Express writes a facet's heading, `field=value` ('region=North'),
// as a literal line of the hover template of every trace it draws there.
function hoverRepeats(trace, text) {
  try {
    return (
      typeof trace.hovertemplate === 'string' &&
      trace.hovertemplate.length <= 1024 &&
      savedPlainText(trace.hovertemplate).split('\n').includes(text)
    )
  } catch {
    return false
  }
}

// A column title may identify several vertically stacked frames. Repeat it
// only when each source trace explicitly carries that same literal identity.
function provesPanelHeading(panel, title) {
  const fieldHeading = expressField(title)
  return panel.traces.every(trace => {
    if (trace.name === title || hoverRepeats(trace, title)) return true
    const x = panelVector(trace.x),
      y = panelVector(trace.y),
      data = trace.customdata,
      templates = trace.hovertemplate
    if (
      !x?.length ||
      !y ||
      x.length !== y.length ||
      !Array.isArray(data) ||
      data.length < x.length ||
      data.length > 10000 ||
      data.some(row => !Array.isArray(row) || row.length > 32)
    )
      return false
    const hover = Array.isArray(templates) ? templates.slice(0, x.length) : [templates]
    if (
      (Array.isArray(templates) && (templates.length < x.length || templates.length > 10000)) ||
      hover.some(template => typeof template !== 'string' || template.length > 1024)
    )
      return false
    return data[0].some((value, index) => {
      if (typeof value !== 'string' || !data.slice(0, x.length).every(row => row[index] === value)) return false
      const token = `%{customdata[${index}]}`
      if (value === title) return hover.every(template => template.includes(token))
      // PX column headings use field=value. Prove both the literal value and
      // its named hover field, rather than borrowing any equal-valued column.
      if (value !== fieldHeading?.literal) return false
      try {
        return hover.every(template =>
          savedPlainText(template)
            .split('\n')
            .some(line => line === `${fieldHeading.name}: ${token}` || line === `${fieldHeading.name}=${token}`)
        )
      } catch {
        return false
      }
    })
  })
}

// Only Express's own hover line makes a `field=value` heading a facet value,
// titled by its value: a heading such as 'n=120' or 'R²=0.81' is a reading,
// and keeps its words.
function facetValue(panel, text) {
  const value = expressField(text)?.literal
  return value != null && panel.traces.every(trace => hoverRepeats(trace, text)) ? value : text
}

// Plotly resolves each axis type before deciding whether a match is valid.
function panelAxisType(ref, axis, traces, layout) {
  const trace = traces.find(trace => (trace[`${ref[0]}axis`] || ref[0]) === ref && panelVector(trace[ref[0]])?.length)
  return savedAutomaticAxisType(trace ? panelVector(trace[ref[0]]) : [], axis, layout)
}

export function compileSavedPanels({ layout, normalized }, compile) {
  if (!normalized.every(t => t && ['bar', 'scatter', 'scattergl'].includes(t.type || 'scatter'))) return null
  if (
    layout.template?.layout?.annotations?.length ||
    (layout.annotations?.length && layout.template?.layout?.annotationdefaults) ||
    layout.template?.layout?.shapes?.length ||
    (layout.shapes?.length && layout.template?.layout?.shapedefaults)
  )
    return null
  const geometry = savedPanelLayout(layout, normalized, (ref, axis) => panelAxisType(ref, axis, normalized, layout))
  if (!geometry) return null
  const { panels, axes, groups, columns: gridColumns, rows: gridRows } = geometry
  const horizontal = savedHorizontalCartesian(normalized, layout, panelVector)
  const categoryRef = panel => (horizontal ? panel.y : panel.x)
  const categoryGroup = panel => (horizontal ? panel.yGroup : panel.xGroup)
  const pooledCategories = new Map()
  for (const group of groups.keys()) {
    const members = panels.filter(panel => categoryGroup(panel) === group)
    if (members.length < 2) continue
    const sources = new Set(members.flatMap(panel => panel.traces))
    const rows = []
    for (const trace of normalized) {
      if (!sources.has(trace)) continue
      const coordinates = panelVector(horizontal ? trace.y : trace.x),
        values = panelVector(horizontal ? trace.x : trace.y)
      if (!coordinates || !values || coordinates.length !== values.length) return null
      rows.push(...coordinates.map((coordinate, i) => ({ coordinate, reading: values[i] })))
    }
    const axis = axes.get(group)
    if (
      axis.type !== 'category' &&
      (axis.type === 'date' ||
        rows.every(row => parseTime(row.coordinate) != null) ||
        rows.every(row => savedCoordinateNumber(row.coordinate) != null))
    )
      continue
    const order = savedCategoryOrder(rows, 'coordinate', 'reading', axis)
    if (!order || order.length > 10000) return null
    pooledCategories.set(group, order)
  }
  const captions = []
  const ownsAxis = (panel, ref, axis) => {
    if (ref.kind === 'paper') return true
    const owner = axis === 'x' ? panel.x : [panel.y, panel.right].find(value => value === ref.ref)
    if (owner === ref.ref) return true
    const group = axis === 'x' ? panel.xGroup : panel.yGroup,
      domain = axis === 'x' ? panel.xDomain : panel.yDomain
    return groups.get(group)?.includes(ref.ref) && same(axes.get(ref.ref)?.domain || [0, 1], domain)
  }
  let captionAttrs
  try {
    captionAttrs = {
      legend: savedLegendShown(layout, normalized),
      'saved-series-sources': Object.fromEntries(
        normalized
          .filter(trace => typeof trace.name === 'string')
          .map((trace, i) => [savedPlainText(trace.name).trim(), i])
      ),
    }
  } catch {
    return null
  }
  if (layout.annotations && (!Array.isArray(layout.annotations) || layout.annotations.length > 32)) return null
  for (const [index, note] of (layout.annotations || []).entries()) {
    const heading =
      note?.xref === 'paper' &&
      note?.yref === 'paper' &&
      note.showarrow === false &&
      note.xanchor === 'center' &&
      note.yanchor === 'bottom' &&
      panels.some(p => close(note.x, (p.xDomain[0] + p.xDomain[1]) / 2) && close(note.y, p.yDomain[1]))
    const text = savedAnnotationText(
      heading && typeof note.text === 'string' ? { ...note, text: headingText(note.text) } : note,
      () => null
    )
    if (text == null) return null
    if (!text) continue
    if (note?.xref === 'paper' && note?.yref === 'paper' && note.showarrow === false) {
      const names = Object.keys(captionAttrs['saved-series-sources'])
      const panel = panels.find(p => close(note.x, (p.xDomain[0] + p.xDomain[1]) / 2) && close(note.y, p.yDomain[1]))
      // A sole series is identified by its panel heading. With several series,
      // a colored name can be a manual legend and needs its original paint.
      const plainHeading = panel && note.xanchor === 'center' && note.yanchor === 'bottom' && note.font?.color == null
      if (
        captionAttrs.legend === false &&
        names.length > 1 &&
        names.includes(text) &&
        (!panel || (panel.traces.length > 1 && !plainHeading))
      )
        return null
      if (panel && !panel.headingTitle) {
        panel.headingTitle = text
        panel.headingIndex = index
        continue
      }
      // Plotly Express puts a row heading at the right edge of that whole row.
      // Repeat its exact context above each owning panel so it survives a
      // narrow layout that stacks the columns. Never assign a between-row note.
      if (note.textangle === 90 && note.xanchor === 'left' && (note.yanchor == null || note.yanchor === 'middle')) {
        const row = panels.filter(p => close(note.y, (p.yDomain[0] + p.yDomain[1]) / 2))
        if (
          row.length &&
          row.every(panel => same(panel.yDomain, row[0].yDomain)) &&
          close(note.x, Math.max(...row.map(panel => panel.xDomain[1])))
        ) {
          for (const owner of row) {
            owner.rowTitles = [...(owner.rowTitles || []), text]
            owner.rowHeadingIndexes = [...(owner.rowHeadingIndexes || []), index]
          }
          continue
        }
      }
      const owners = panels.filter(p => {
        const x = savedPaperFraction(note.x, p.xDomain),
          y = savedPaperFraction(note.y, p.yDomain)
        return x != null && y != null && x >= 0 && x <= 1 && y >= 0 && y <= 1
      })
      if (owners.length === 1 && (note.textangle == null || note.textangle === 0)) {
        owners[0].annotations.push({ ...note })
        owners[0].annotationIndexes.push(index)
        continue
      }
      const mapped = savedAnnotations({ annotations: [note] }, { attrs: captionAttrs }, () => null)
      if (!mapped) return null
      captions.push(...mapped.captions)
      continue
    }
    const xref = savedAxisRef(note.xref, 'x'),
      yref = savedAxisRef(note.yref, 'y')
    if (!xref || !yref) return null
    const directOwners = panels.filter(
      p => (xref.kind === 'paper' || p.x === xref.ref) && (yref.kind === 'paper' || [p.y, p.right].includes(yref.ref))
    )
    const owners = directOwners.length
      ? directOwners
      : panels.filter(p => ownsAxis(p, xref, 'x') && ownsAxis(p, yref, 'y'))
    if (owners.length !== 1) return null
    const panel = owners[0]
    const childRef = (ref, axis) =>
      ref.kind === 'paper'
        ? 'paper'
        : `${axis}${axis === 'y' && ref.ref === panel.right ? '2' : ''}${ref.kind === 'domain' ? ' domain' : ''}`
    panel.annotations.push({ ...note, xref: childRef(xref, 'x'), yref: childRef(yref, 'y') })
    panel.annotationIndexes.push(index)
  }
  const headingOwners = panels.filter(panel => panel.headingTitle && panel.headingIndex != null)
  for (const panel of panels.filter(panel => !panel.headingTitle)) {
    const owners = headingOwners.filter(
      owner =>
        owner.headingTitle && owner.headingIndex != null && owner.row < panel.row && same(owner.xDomain, panel.xDomain)
    )
    if (owners.length !== 1) continue
    const owner = owners[0]
    if (!provesPanelHeading(owner, owner.headingTitle) || !provesPanelHeading(panel, owner.headingTitle)) continue
    panel.headingTitle = owner.headingTitle
    panel.headingIndex = owner.headingIndex
  }
  // The headings stay raw above (provesPanelHeading reads them as Plotly
  // wrote them); a panel is titled by its facet values.
  for (const panel of panels) {
    const headings = [panel.headingTitle, ...(panel.rowTitles || [])].filter(Boolean)
    if (headings.length) panel.title = headings.map(text => facetValue(panel, text)).join(' · ')
  }
  if (layout.shapes != null && (!Array.isArray(layout.shapes) || layout.shapes.length > 32)) return null
  for (const [index, shape] of (layout.shapes ?? []).entries()) {
    const xref = savedAxisRef(shape?.xref, 'x'),
      yref = savedAxisRef(shape?.yref, 'y')
    if (!xref || !yref) return null
    const paper = xref.kind === 'paper' || yref.kind === 'paper'
    if (xref.kind === 'paper' && yref.kind === 'paper') return null
    const owners = panels.filter(
      p =>
        (xref.kind === 'paper' ? same(p.xDomain, [0, 1]) : ownsAxis(p, xref, 'x')) &&
        (yref.kind === 'paper' ? same(p.yDomain, [0, 1]) : ownsAxis(p, yref, 'y'))
    )
    const panel = paper ? owners.length === 1 && owners[0] : owners[0]
    if (!panel) return null
    panel.shapes.push({
      ...shape,
      xref: xref.kind === 'paper' ? 'paper' : xref.kind === 'domain' ? 'x domain' : 'x',
      yref:
        yref.kind === 'paper'
          ? 'paper'
          : `${yref.ref === panel.right ? 'y2' : 'y'}${yref.kind === 'domain' ? ' domain' : ''}`,
    })
    panel.shapeIndexes.push(index)
  }
  const commonLayout = Object.fromEntries(Object.entries(layout).filter(([key]) => !/^[xy]axis\d*$/.test(key)))
  delete commonLayout.template
  delete commonLayout.annotations
  delete commonLayout.shapes
  delete commonLayout.title
  const { palette, attrs: grown } = dealtPalette(savedColorway(layout), normalized.length)
  const compiled = []
  for (const panel of panels) {
    const childAxis = ref => {
      const axis = { ...axes.get(ref), domain: [0, 1] }
      if (ref === categoryRef(panel) && pooledCategories.has(categoryGroup(panel))) {
        axis.categoryorder = 'array'
        axis.categoryarray = pooledCategories.get(categoryGroup(panel))
      }
      delete axis.matches
      delete axis.anchor
      delete axis.overlaying
      return axis
    }
    const source = {
      data: panel.traces.map(t => {
        const index = normalized.indexOf(t),
          color = palette[index % palette.length]
        return {
          ...t,
          xaxis: 'x',
          yaxis: (t.yaxis || 'y') === panel.right ? 'y2' : 'y',
          marker: { ...t.marker, color: t.marker?.color ?? t.line?.color ?? color },
          line: { ...t.line, color: t.line?.color ?? t.marker?.color ?? color },
          [SAVED_HOVER_HEADINGS]: [panel.headingTitle, ...(panel.rowTitles || [])].filter(Boolean),
        }
      }),
      layout: {
        ...commonLayout,
        // The facet shell retains source legend entries and their targets.
        showlegend: false,
        xaxis: childAxis(panel.x),
        yaxis: childAxis(panel.y),
        ...(panel.right ? { yaxis2: { ...childAxis(panel.right), overlaying: 'y', side: 'right' } } : {}),
        annotations: panel.annotations,
        shapes: panel.shapes,
      },
    }
    const decision = compile(source)
    if (
      decision.renderer !== 'native' ||
      !['bar', 'line', 'combo', 'scatter', 'bubble'].includes(decision.chart.attrs.type)
    )
      return null
    const chart = decision.chart
    // The grid dealt this panel every colour it draws, so the grid's record of
    // what it grew is the one a dark card paints them by.
    delete chart.attrs['saved-palette']
    // Child plots fill their frame. Paper coordinates still refer to the
    // original figure, so retain its domain rather than treating them as local.
    for (const child of chart.children || []) {
      const position = child.attrs?.['saved-note']?.position
      if (!position) continue
      for (const axis of ['x', 'y']) {
        if (position[axis + 'ref'] !== 'paper') continue
        const domain = panel[axis + 'Domain'],
          fraction = savedPaperFraction(child.attrs[axis], domain)
        const mixedPaperEdge = axis === 'x' && position.yref !== 'paper' && child.attrs.x >= 0 && child.attrs.x <= 1
        if (fraction == null || fraction < 0 || fraction > (axis === 'y' || mixedPaperEdge ? 1.25 : 1)) return null
        if (!same(domain, [0, 1])) position[axis + 'Domain'] = domain
      }
    }
    const horizontal = chart.attrs.orientation === 'h'
    chart.attrs['saved-source-map'] = {
      xaxis: axisKey(panel.x),
      yaxis: axisKey(panel.y),
      ...(panel.right ? { yaxis2: axisKey(panel.right) } : {}),
      annotations: panel.annotationIndexes,
      traces: panel.traces.map(t => normalized.indexOf(t)),
      ...(panel.headingIndex != null ? { heading: panel.headingIndex } : {}),
      ...(panel.rowHeadingIndexes?.length ? { rowHeadings: panel.rowHeadingIndexes } : {}),
      ...(panel.shapeIndexes.length ? { shapes: panel.shapeIndexes } : {}),
    }
    if (chart.dataset.columns.some(c => c.name === PANEL)) return null
    const plan = savedPanelPlan(chart)
    if (plan.refusal || !plan.series.length) return null
    const legendEntries = []
    for (const [index, series] of plan.series.entries()) {
      const trace = panel.traces[chart.attrs['saved-series-sources']?.[series.name]]
      if (
        !trace ||
        (trace.legendgroup != null && typeof trace.legendgroup !== 'string') ||
        (trace.showlegend != null && typeof trace.showlegend !== 'boolean')
      )
        return null
      const numericPoint = ['scatter', 'bubble'].includes(chart.attrs.type)
      const pointStyle = numericPoint
        ? chart.attrs['saved-point-styles']?.[
            chart.dataset.rows.findIndex(row => String(row[chart.attrs.series]) === series.name)
          ]
        : null
      // Plotly calls an unnamed trace 'trace N'. A panel's lone one is the
      // series its heading names; elsewhere the kit's own name stands.
      const unnamed = !String(trace.name ?? '').trim()
      legendEntries.push({
        series: series.key,
        name: unnamed && plan.series.length === 1 && panel.title ? panel.title : series.name,
        unnamed,
        source: normalized.indexOf(trace),
        group: trace.legendgroup || null,
        visible: trace.showlegend !== false,
        color: chart.attrs.colors[index],
        shape:
          trace.type === 'bar' || numericPoint || (trace.mode?.includes('markers') && !trace.mode.includes('lines'))
            ? 'square'
            : 'line',
        dash: chart.attrs['saved-series-styles']?.[series.name]?.dash,
        ...(numericPoint
          ? { marker: pointStyle?.symbol || 'circle', markerColor: pointStyle?.color || chart.attrs.colors[index] }
          : chart.attrs['saved-series-styles']?.[series.name]?.mode?.includes('markers')
            ? {
                marker: chart.attrs['saved-series-styles'][series.name].markerSymbol || 'circle',
                markerColor: chart.attrs['saved-series-styles'][series.name].markerColor || chart.attrs.colors[index],
              }
            : {}),
        ...((numericPoint ? pointStyle : chart.attrs['saved-series-styles']?.[series.name])?.colorScale
          ? { colorScale: true }
          : {}),
      })
    }
    compiled.push({
      ...panel,
      traces: undefined,
      annotations: undefined,
      shapes: undefined,
      chart,
      categoryGroup: horizontal ? panel.yGroup : panel.xGroup,
      valueGroup: horizontal ? panel.xGroup : panel.yGroup,
      rightValueGroup: panel.rightGroup,
      plan,
      legendEntries,
    })
  }
  if (compiled.some(panel => panel.chart.attrs.orientation !== compiled[0].chart.attrs.orientation)) return null
  // Matched axes share their categories (here) and their value range
  // (FacetChart), and nothing else, as Plotly's `matches` does: each keeps
  // its own tick format, so a format set on the first axis alone
  // (`yaxis_tickformat` on a facet grid) reads on that panel alone.
  for (const group of groups.keys()) {
    const members = compiled.filter(panel => panel.categoryGroup === group)
    if (members.length > 1) {
      const first = members[0]
      const numeric = first.chart.attrs['saved-axes']?.category?.coordinate?.kind === 'linear'
      if (
        members.some(
          p =>
            p.plan.timeX !== first.plan.timeX ||
            (p.chart.attrs['saved-axes']?.category?.coordinate?.kind === 'linear') !== numeric
        )
      )
        return null
      let xs
      if (first.plan.timeX || numeric) {
        xs = [
          ...new Set(members.flatMap(p => p.plan.xs || p.chart.dataset.rows.map(row => row[p.chart.attrs.x]))),
        ].sort((a, b) => Number(a) - Number(b))
      } else {
        // Plotly shares category slots across matched axes in original trace
        // order. Pool coordinates, never observations or zero-filled rows.
        xs = first.plan.xs
        if (members.some(p => !same(p.plan.xs, xs))) return null
      }
      if (xs.length > 10000) return null
      for (const member of members) member.categoryPlan = { xs, timeX: first.plan.timeX, xGrain: first.plan.xGrain }
    }
  }
  const slots = compiled.flatMap((panel, index) =>
    panel.legendEntries.map(entry => ({ ...entry, panel: index, title: panel.title }))
  )
  const hasLegend = savedLegendShown(layout, normalized)
  if (hasLegend) {
    if (layout.legend?.itemclick != null && layout.legend.itemclick !== 'toggle') return null
    if (layout.legend?.groupclick != null && !['toggleitem', 'togglegroup'].includes(layout.legend.groupclick))
      return null
  }
  const toggleOf = entry =>
    JSON.stringify(
      entry.group && layout.legend?.groupclick !== 'toggleitem' ? ['group', entry.group] : ['trace', entry.source]
    )
  const savedLegend = slots
    .filter(entry => entry.visible)
    .map(entry => ({
      key: JSON.stringify(['trace', entry.source]),
      name: entry.name,
      title: entry.title && entry.title !== entry.name ? `${entry.title}: ${entry.name}` : undefined,
      color: entry.color,
      shape: entry.shape,
      dash: entry.dash,
      ...(entry.marker ? { marker: entry.marker, markerColor: entry.markerColor } : {}),
      ...(entry.colorScale ? { colorScale: true } : {}),
      toggle: toggleOf(entry),
      targets: slots
        .filter(target => toggleOf(target) === toggleOf(entry))
        .map(target => ({ panel: target.panel, series: target.series })),
    }))
  let title, subtitle
  try {
    const rawTitle = typeof layout.title === 'string' ? layout.title : layout.title?.text || ''
    const titleText = headingText(rawTitle)
    const [heading, ...description] = savedPlainText(titleText).split('\n')
    title = heading
    subtitle = description.filter(Boolean).join(' · ')
  } catch {
    return null
  }
  const rows = compiled.flatMap((panel, index) =>
    panel.chart.dataset.rows.map(row => ({ ...row, [PANEL]: String(index) }))
  )
  if (rows.length > 20000) return null
  const columns = [...new Set(rows.flatMap(row => Object.keys(row)))].map(name => ({ name }))
  const baseAttrs = { ...compiled[0].chart.attrs }
  delete baseAttrs['saved-source-map']
  return {
    title,
    subtitle: [subtitle, ...captions].filter(Boolean).join(' · '),
    children: [],
    dataset: { rows, columns },
    attrs: {
      ...baseAttrs,
      title,
      facet: PANEL,
      'facet-columns': gridColumns,
      'facet-rows': gridRows,
      // Panels that each hold one series under its own name, or one the
      // source never named, are their own legend, unless the source asked for
      // one in so many words.
      legend:
        hasLegend &&
        (layout.showlegend === true ||
          !compiled.every(
            ({ legendEntries: [entry, ...rest], title }) =>
              entry && !rest.length && (entry.unnamed || entry.name === title)
          )),
      'export-subtitle': subtitle,
      'export-captions': captions,
      ...grown,
      'saved-legend': savedLegend,
      'saved-panels': compiled.map(
        ({ chart, title, row, column, xGroup, yGroup, categoryGroup, categoryPlan, valueGroup, rightValueGroup }) => ({
          chart,
          title,
          row,
          column,
          xGroup,
          yGroup,
          categoryGroup,
          ...(categoryPlan ? { categoryPlan } : {}),
          valueGroup,
          ...(rightValueGroup ? { rightValueGroup } : {}),
        })
      ),
    },
  }
}
