/**
 * App markup to the chart kit: which component draws a `<chart>` card, and the
 * typed props its attributes become.
 *
 * One place decides, because two would drift. The rule is `nativeChartKind`
 * (`chartProps.js`), which answers what the backend's `native_chart_kind`
 * (app/app_parser.py) answers for the card `kind` it compiles; this reads the
 * node, so a card built before that gate existed, its artifact still holding a
 * Plotly figure, draws natively all the same, the way `<chart type="heatmap">`
 * always has.
 *
 * Which attributes each kind reads is the parser's `NATIVE_CHART_ATTRS`, and
 * tests/fixtures/native_chart_contract.json holds the props below to it both
 * ways: an attribute the build accepts reaches a prop, and a prop is fed only
 * by an attribute the build does not advise against.
 */
import WaterfallChart from './WaterfallChart.vue'
import TreemapChart from './TreemapChart.vue'
import BarChart from './BarChart.vue'
import LineChart from './LineChart.vue'
import ComboChart from './ComboChart.vue'
import PieChart from './PieChart.vue'
import HeatmapChart from './HeatmapChart.vue'
import ScatterChart from './ScatterChart.vue'
import MetricChart from './MetricChart.vue'
import ChartNote from './ChartNote.vue'
import ChartHighlight from './ChartHighlight.vue'
import RefLine from './RefLine.vue'
import RefBand from './RefBand.vue'
import ChartDelta from './ChartDelta.vue'
import ChartTrend from './ChartTrend.vue'
import ChartMarkers from './ChartMarkers.vue'
import { falsy, NATIVE_CHART_TYPES, nativeChartKind } from './chartProps'

// The gate is defined in `chartProps` (a module with no component imports, so
// `appSeriesColors` can ask without pulling the components into a cycle) and
// re-exported here, where callers expect to find it.
export { nativeChartKind }

const NATIVE_CHART_COMPONENTS = {
  bar: BarChart,
  waterfall: WaterfallChart,
  treemap: TreemapChart,
  line: LineChart,
  combo: ComboChart,
  pie: PieChart,
  heatmap: HeatmapChart,
  scatter: ScatterChart,
}

const ANNOTATION_COMPONENTS = {
  note: ChartNote,
  'ref-line': RefLine,
  'ref-band': RefBand,
  highlight: ChartHighlight,
  delta: ChartDelta,
  trend: ChartTrend,
  markers: ChartMarkers,
}

// A missing attribute leaves the component's own default in place; `undefined`
// is what Vue reads as "not passed".
const text = v => (v == null || v === '' ? undefined : String(v))
const number = v => {
  const n = Number(v)
  return v == null || v === '' || !Number.isFinite(n) ? undefined : n
}
// A plain Boolean prop: a bare attribute is true, `"false"` is false.
const flag = v => (v == null ? undefined : !falsy(v))
// A `[Boolean, String]` prop (`show-values`, `legend`, `markers`, `last-value`,
// `step`, `donut`): `'auto'` is its own answer, so the string is passed through,
// and a bare attribute, which parses to `''`, IS one of the answers (`truthy`
// reads it as true, as the parser's own `VALID_CHART_TRISTATE` says). Collapsing
// it to `undefined` would hand the component its default instead: `legend` would
// stay `auto` where the author wrote `legend`.
const tri = v => (v == null ? undefined : v)
// A value-carrying attribute (a CSV, a count): `''` says nothing, and `top=""`
// read as `Number('') === 0` would mean "keep every category".
const raw = v => (v == null || v === '' ? undefined : v)
// The hover card's own attributes, one surface for every chart type
// (`tooltipSpec.js`). A pie takes `tooltip-extra` alone, its card names one
// slice, so it orders, caps and totals nothing, and a heatmap none of them;
// the parser refuses the rest there rather than dropping them in silence.
const tooltip = attrs => ({
  savedHover: raw(attrs['saved-hover']),
  tooltipExtra: raw(attrs['tooltip-extra']),
  tooltipSort: text(attrs['tooltip-sort']),
  tooltipMax: raw(attrs['tooltip-max']),
  tooltipTotal: tri(attrs['tooltip-total']),
})

/**
 * `{ kind, component, props }` for a native `<chart>` node, or null. `rows` and
 * `columns` come from the card's dataset; everything else is the markup, typed
 * for the component that receives it.
 */
export function nativeChart(attrs = {}, { rows = [], columns = null } = {}) {
  // Saved Plotly indicators use the same KPI reading as app tiles. This
  // description is compiler output, not another app-markup chart type.
  if (attrs.type === 'metric' && typeof attrs['metric-reading'] === 'string' && Number.isFinite(rows[0]?.Value))
    return {
      kind: 'metric',
      component: MetricChart,
      props: {
        reading: attrs['metric-reading'],
        trend: attrs['metric-trend'],
        delta: attrs['metric-delta'],
        color: attrs['metric-color'],
        value: rows[0].Value,
        reference: rows[0].Reference,
        name: attrs.title,
        controls: tri(attrs.controls),
      },
    }
  const kind = nativeChartKind(attrs)
  if (!kind) return null
  if (kind === 'waterfall')
    return {
      kind,
      component: NATIVE_CHART_COMPONENTS[kind],
      props: {
        rows,
        x: text(attrs.x),
        y: text(attrs.y),
        role: text(attrs.role),
        radius: number(attrs.radius),
        name: text(attrs.title),
        fmt: text(attrs.fmt),
        currency: text(attrs.currency),
        height: number(attrs.height),
        controls: tri(attrs.controls),
        colors: raw(attrs.colors),
        legend: tri(attrs.legend),
        showValues: tri(attrs['show-values']),
      },
    }
  if (kind === 'scatter')
    return {
      kind,
      component: ScatterChart,
      props: {
        rows,
        x: text(attrs.x),
        y: text(attrs.y),
        size: text(attrs.size),
        sizeFmt: text(attrs['size-fmt']),
        density: text(attrs.density),
        pointRadius: number(attrs['point-radius']),
        pointOpacity: number(attrs['point-opacity']),
        label: text(attrs.label),
        series: text(attrs.series),
        name: text(attrs.title),
        fmt: text(attrs.fmt),
        xFmt: text(attrs['x-fmt']),
        currency: text(attrs.currency),
        height: number(attrs.height),
        controls: tri(attrs.controls),
        colors: raw(attrs.colors),
        legend: tri(attrs.legend),
      },
    }
  if (kind === 'treemap')
    return {
      kind,
      component: TreemapChart,
      props: {
        rows,
        path: raw(attrs.path),
        radius: number(attrs.radius),
        x: text(attrs.x),
        series: text(attrs.series),
        y: text(attrs.y),
        name: text(attrs.title),
        fmt: text(attrs.fmt),
        currency: text(attrs.currency),
        height: number(attrs.height),
        controls: tri(attrs.controls),
        colors: raw(attrs.colors),
      },
    }
  // Only what the receiving component declares: a prop it does not take would
  // fall through onto the frame's root element as a DOM attribute.
  const props = {
    rows,
    columns,
    name: text(attrs.title),
    fmt: text(attrs.fmt),
    currency: text(attrs.currency),
    controls: tri(attrs.controls),
    showValues: tri(attrs['show-values']),
    height: number(attrs.height),
    ...(kind === 'heatmap' ? {} : { colors: raw(attrs.colors), legend: tri(attrs.legend) }),
    ...NATIVE_CHART_TYPES[attrs.type].fixed,
  }
  // An explicit attribute outranks the spelling's default, `bar-h` says
  // horizontal, `orientation="v"` says otherwise and wins, and an attribute
  // nobody wrote leaves the component's own default in place.
  for (const [key, value] of Object.entries(byKind(kind, attrs))) {
    if (value !== undefined) props[key] = value
  }
  return { kind, component: NATIVE_CHART_COMPONENTS[kind], props }
}

function byKind(kind, attrs) {
  if (kind === 'bar') {
    return {
      x: text(attrs.x),
      xType: text(attrs['x-type']),
      y: text(attrs.y),
      series: text(attrs.series),
      orientation: text(attrs.orientation),
      mode: text(attrs.mode),
      sort: text(attrs.sort),
      top: raw(attrs.top),
      colorBy: text(attrs['color-by']),
      radius: number(attrs.radius),
      roundBase: flag(attrs['round-base']),
      roundSegments: flag(attrs['round-segments']),
      stackTotal: flag(attrs['stack-total']),
      ...tooltip(attrs),
    }
  }
  if (kind === 'line') {
    return {
      x: text(attrs.x),
      xType: text(attrs['x-type']),
      orientation: text(attrs.orientation),
      y: text(attrs.y),
      series: text(attrs.series),
      area: flag(attrs.area),
      stacked: flag(attrs.stacked),
      markers: tri(attrs.markers),
      step: tri(attrs.step),
      lastValue: tri(attrs['last-value']),
      pointsOnly: flag(attrs['points-only']),
      dashSeries: raw(attrs['dash-series']),
      top: raw(attrs.top),
      yZero: flag(attrs['y-zero']),
      ...tooltip(attrs),
    }
  }
  if (kind === 'combo') {
    return {
      x: text(attrs.x),
      xType: text(attrs['x-type']),
      y: text(attrs.y),
      series: text(attrs.series),
      orientation: text(attrs.orientation),
      bars: raw(attrs.bars),
      radius: number(attrs.radius),
      roundBase: flag(attrs['round-base']),
      roundSegments: flag(attrs['round-segments']),
      lines: raw(attrs.lines),
      right: raw(attrs.right),
      rightFmt: text(attrs['right-fmt']),
      rightCurrency: text(attrs['right-currency']),
      rightLabel: text(attrs['right-label']),
      stacked: flag(attrs.stacked),
      markers: tri(attrs.markers),
      lastValue: tri(attrs['last-value']),
      pointsOnly: flag(attrs['points-only']),
      step: tri(attrs.step),
      dashSeries: raw(attrs['dash-series']),
      sort: text(attrs.sort),
      top: raw(attrs.top),
      yZero: flag(attrs['y-zero']),
      ...tooltip(attrs),
    }
  }
  if (kind === 'pie') {
    // A pie has no axes: the markup keeps writing x / y and they map onto the
    // ring's own label and value.
    return {
      label: text(attrs.x),
      value: text(attrs.y),
      donut: tri(attrs.donut),
      hole: number(attrs['saved-hole']),
      radius: number(attrs.radius),
      top: raw(attrs.top),
      sort: text(attrs.sort),
      direction: text(attrs['saved-direction']),
      rotation: number(attrs['saved-rotation']),
      shareDecimals: number(attrs['saved-share-decimals']),
      shareLabel: text(attrs['share-label']),
      tooltipExtra: raw(attrs['tooltip-extra']),
      extraDecimals: raw(attrs['saved-extra-decimals']),
    }
  }
  return {
    x: text(attrs.x),
    y: text(attrs.y),
    value: text(attrs.value),
    sizeCol: text(attrs.size),
    sizeLabel: text(attrs['size-label']),
    colorScale: text(attrs['color-scale']),
  }
}

/**
 * The annotation children of a `<chart>` node as `{ component, props }`, in
 * document order. `<highlight>` takes a range as a pair of attributes
 * (`x1`/`x2`) where its component takes an array, which is the one place the
 * markup and the prop differ.
 *
 * `at` and `of` are the computed anchor, a reading the chart takes off its own
 * rows instead of a value the author typed, and they pass through as written;
 * the words themselves are the parser's vocabulary (`ANNOTATION_AT_WORDS`), so
 * a typo is a build message rather than something to re-check here.
 *
 * A child with nothing to anchor to is dropped rather than mounted: the parser
 * refuses one at compile time, and markup written before it did must not turn
 * into a runtime warning on a card that otherwise draws.
 *
 * `<markers>` is the one child that reads a **second** query: `datasets` is the
 * app's whole map (the renderer already has it, as it does for a KPI's
 * `spark-source`), and its rows travel as a prop. A `source` no dataset answers
 * mounts nothing, the parser refuses an undefined query, and a query that
 * merely returned no rows is the build's advisory to give, not a blank pill's.
 */
export function chartAnnotations(children = [], datasets = null) {
  const out = []
  for (const child of children || []) {
    const component = ANNOTATION_COMPONENTS[child?.tag]
    if (!component) continue
    const attrs = child.attrs || {}
    if (['ref-line', 'ref-band'].includes(child.tag) && attrs['saved-shape']) {
      out.push({ tag: child.tag, component, props: { savedShape: attrs['saved-shape'] } })
      continue
    }
    if (child.tag === 'markers') {
      const rows = datasets?.[attrs.source]?.rows
      if (!rows?.length) continue
      out.push({
        tag: child.tag,
        component,
        props: {
          rows,
          x: text(attrs.x),
          label: text(attrs.label),
          kind: text(attrs.kind),
          until: text(attrs.until),
          weight: text(attrs.weight),
        },
      })
      continue
    }
    const props = {
      label: text(attrs.label),
      text: text(attrs.text),
      placement: text(attrs.placement),
      axis: text(attrs.axis),
      at: text(attrs.at),
      of: text(attrs.of),
      // How loudly it speaks (`annotationWeight.js`); every kind takes it, and
      // an attribute nobody wrote leaves that kind's own default in place.
      weight: text(attrs.weight),
      ...(child.tag === 'note' && attrs['saved-note'] ? { savedNote: attrs['saved-note'] } : {}),
    }
    if (child.tag === 'ref-band') {
      Object.assign(props, { x1: raw(attrs.x1), x2: raw(attrs.x2), y1: raw(attrs.y1), y2: raw(attrs.y2) })
    } else if (child.tag === 'highlight') {
      Object.assign(props, { x: range(attrs.x, attrs.x1, attrs.x2), y: range(attrs.y, attrs.y1, attrs.y2) })
    } else if (child.tag === 'delta') {
      Object.assign(props, { from: raw(attrs.from), to: raw(attrs.to) })
    } else if (child.tag !== 'trend') {
      Object.assign(props, { x: raw(attrs.x), y: raw(attrs.y) })
    }
    if (anchored(child.tag, props)) out.push({ tag: child.tag, component, props })
  }
  return out
}

const range = (single, from, to) => {
  if (single != null && single !== '') return single
  return from != null && from !== '' && to != null && to !== '' ? [from, to] : undefined
}

function anchored(tag, props) {
  const at = props.at !== undefined
  // A trend is the whole series: there is nothing for it to anchor to.
  if (tag === 'trend') return true
  if (tag === 'delta') return props.from !== undefined && props.to !== undefined
  if (tag === 'note') return (props.x !== undefined || at) && props.text !== undefined
  if (tag === 'ref-line') return props.x !== undefined || props.y !== undefined || at
  if (tag === 'ref-band') {
    return (props.x1 !== undefined && props.x2 !== undefined) || (props.y1 !== undefined && props.y2 !== undefined)
  }
  return props.x !== undefined || at
}
