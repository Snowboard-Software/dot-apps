/**
 * How every chart wrapper reads the attributes it shares. Bar, line and combo
 * take the same `[Boolean, String]` tri-state props, the same CSV-or-array
 * lists and the same dash rule, and the README promises those are one rule,
 * so they are written once here rather than three times in the wrappers.
 */

/**
 * What an untitled chart is called: its full-screen heading, the start of
 * its accessible name and its PNG's name, the name an untitled Plotly chart
 * saves under too (`chartFileStem`). A titled chart takes its card's title.
 */
export const CHART_NAME = 'Chart'

/**
 * The props bar, line and combo declare alike, spread into each wrapper's
 * `defineProps`, so a column reading or a hover option is declared once and
 * no wrapper drops it. What a wrapper reads its own way (`showValues`,
 * `yZero`, the props its marks take) it declares itself.
 */
export const CARTESIAN_PROPS = {
  rows: { type: Array, required: true },
  columns: { type: Array, default: null },
  /** Category or time column; the first column when not named. */
  x: { type: String, default: '' },
  /** Keep dates/numbers as ordered categories when the author explicitly asks. */
  xType: { type: String, default: 'auto' },
  /** Value column, or a CSV of value columns for wide rows (one series each). */
  y: { type: String, default: '' },
  /** Long-format series column: one series per distinct value. */
  series: { type: String, default: '' },
  /** `v` upright, `h` categories down the left. */
  orientation: { type: String, default: 'v' },
  fmt: { type: String, default: '' },
  currency: { type: String, default: '' },
  /** How many series to keep; the rest are ranked away. Unwritten reads the palette; `0` keeps every series. */
  top: { type: [Number, String], default: '' },
  /** CSV or array of hex colours overriding the palette, positionally. */
  colors: { type: [String, Array], default: null },
  /** The card's title; `CHART_NAME` when it has none. */
  name: { type: String, default: CHART_NAME },
  /** The frame's tools gutter; `[Boolean, String]` like `legend`, so markup's `controls="false"` is false. */
  controls: { type: [Boolean, String], default: true },
  /** SVG height in px, axes included. */
  height: { type: Number, default: 320 },
  /** 'auto' shows the legend for two or more series; true/false force it (a bare attribute is true). */
  legend: { type: [Boolean, String], default: 'auto' },
  /** Columns the query returned that the chart does not plot, read on hover: `units:integer,margin:percent`. */
  tooltipExtra: { type: String, default: '' },
  /** Hover rows in `value` order (the default), `series` order, or `stack` order (top first). */
  tooltipSort: { type: String, default: '' },
  /** Hover rows before a `+ N more` line; unwritten is what the chart is tall enough for, `0` every row. */
  tooltipMax: { type: [Number, String], default: '' },
  /** The hover card's sum: `auto` | `false` | `true` | the word it goes by. */
  tooltipTotal: { type: [Boolean, String], default: 'auto' },
  /** Bounded, already parsed readings from a saved Plotly figure. */
  savedHover: { type: Array, default: null },
  /** An app's `dot.tooltip` for this chart (`chartTooltipRegistry.js`). */
  tooltipExtension: { type: Object, default: null },
  /** Called with the reading a click or Enter lands on: a nested chart's next drill level. */
  selectHandler: { type: Function, default: null },
  drillLabel: { type: String, default: '' },
  /** The chart, source and dataset a drill selection names; the wrapper adds its resolved columns. */
  drillContext: { type: Object, default: null },
}

/** The dash a `dashSeries` name gets: 6 on, 4 off. */
const DASH = '6 4'

/**
 * A `[Boolean, String]` prop read as true. A bare attribute
 * (`<BarChart show-values>`) arrives as the empty string, and markup written
 * by hand or by an LLM says `show-values="true"`; neither is a third state.
 */
export const truthy = v => v === true || v === 'true' || v === ''

/** The same prop read as false, so `'auto'` stays its own answer. */
export const falsy = v => v === false || v === 'false'

/** A CSV attribute (or an array prop) as a list of names, blanks dropped. */
export const listOf = raw =>
  (Array.isArray(raw) ? raw : String(raw ?? '').split(',')).map(s => String(s).trim()).filter(Boolean)

/** A `colors=` override as a list, or null when the chart keeps the palette. */
export const colorListOf = raw => {
  const list = raw ? listOf(raw) : []
  return list.length ? list : null
}

/**
 * `series => dash | undefined` for the names `dashSeries` holds, matched
 * against a series' name and its key (the column, or the value of the series
 * column), case folded. A dash is cosmetic, so a name matching no series is
 * ignored rather than refused.
 */
export function dashedBy(raw) {
  const named = new Set(listOf(raw).map(n => n.toLowerCase()))
  if (!named.size) return () => undefined
  const has = v => named.has(String(v ?? '').toLowerCase())
  return s => (has(s.name) || has(s.key) ? DASH : undefined)
}

/* ---------------------------------------------------------------------
 * The app-markup gate. It lives here, with the other pure attribute
 * readings, because `appSeriesColors` needs to ask the question and
 * `appChart` imports every chart component, importing the gate from
 * there put the components in a cycle that left them in the temporal
 * dead zone under native ESM, blanking the showcase in dev. `DotChartCard`
 * reads it from here for a second reason: asking the question must not
 * pull in the kit it decides to draw with, which lives behind
 * `NativeChart`'s async boundary.
 * ------------------------------------------------------------------ */

/**
 * Each native `type`, the component that draws it and the shape the spelling
 * already fixes: `bar-h` is horizontal, `stacked-bar-100` a 100% stack, `area`
 * a filled line. An explicit `orientation` / `mode` / `area` attribute wins.
 */
export const NATIVE_CHART_TYPES = {
  bar: { kind: 'bar', fixed: {} },
  'bar-h': { kind: 'bar', fixed: { orientation: 'h' } },
  'stacked-bar': { kind: 'bar', fixed: { mode: 'stacked' } },
  'stacked-bar-100': { kind: 'bar', fixed: { mode: 'stacked-100' } },
  line: { kind: 'line', fixed: {} },
  area: { kind: 'line', fixed: { area: true } },
  combo: { kind: 'combo', fixed: {} },
  pie: { kind: 'pie', fixed: {} },
  heatmap: { kind: 'heatmap', fixed: {} },
  waterfall: { kind: 'waterfall', fixed: {} },
  treemap: { kind: 'treemap', fixed: {} },
  scatter: { kind: 'scatter', fixed: {} },
  bubble: { kind: 'scatter', fixed: {} },
}

/**
 * The card kind a `<chart>` is drawn as, or null when Plotly still draws it.
 * `variant="pills"` on a `bar-h` is the card's own pill rendering, HTML rows
 * rather than an SVG chart, and the author's explicit choice of it outranks
 * the kit, which is what `native_chart_kind` answers on the backend too.
 */
export function nativeChartKind(attrs = {}) {
  const spec = NATIVE_CHART_TYPES[attrs.type]
  if (!spec) return null
  if (spec.kind === 'heatmap') return 'heatmap'
  if (spec.kind === 'treemap') return (attrs.path || attrs.x) && attrs.y ? 'treemap' : null
  if (spec.kind === 'waterfall') return attrs.x && attrs.y ? 'waterfall' : null
  if (spec.kind === 'scatter') return attrs.x && attrs.y && (attrs.type !== 'bubble' || attrs.size) ? 'scatter' : null
  if (attrs.type === 'bar-h' && attrs.variant === 'pills') return null
  return attrs.x && (attrs.y || attrs.series) ? spec.kind : null
}
