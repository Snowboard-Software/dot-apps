<template>
  <CartesianChart
    ref="chart"
    :xs="kit.xs"
    :time-x="kit.timeX"
    :x-grain="kit.xGrain || ''"
    :series="kit.series"
    :horizontal="orientation === 'h'"
    :stacked="stacked"
    :fmt="fmt"
    :currency="currency"
    :right-fmt="rightFmt"
    :right-currency="rightCurrency"
    :right-label="rightLabel"
    :height="height"
    :name="name"
    role-description="combo chart"
    :controls="controls"
    :legend="legend"
    :y-zero="yZero"
    :show-values="showValues"
    :colors="colorList"
    :collapsed="kit.collapsed"
    :tooltip-extras="extras"
    :saved-hover="savedHover"
    :tooltip-sort="tooltipSort"
    :tooltip-max="tooltipMax"
    :tooltip-total="tooltipTotal"
    :tooltip-extension="tooltipExtension"
    :select-handler="selectHandler"
    :drill-label="drillLabel"
    :drill-context="{ ...drillContext, rows: drillContext?.rows || rows, spec }"
    :empty-message="emptyMessage"
    class="dot-combo-chart"
  >
    <template #marks="marks">
      <BarMarks
        v-bind="marks"
        :show-values="barValues"
        :radius="radius"
        :round-base="roundBase"
        :round-segments="roundSegments"
      />
      <LineMarks
        v-bind="marks"
        :show-values="hasBars ? false : showValues"
        :markers="markers"
        :last-value="lastValueOn"
        :points-only="pointsOnly"
        :step="step"
      />
    </template>
    <!-- Annotations anchor to the bars and the points through the shell's scales. -->
    <slot />
  </CartesianChart>
</template>

<script setup>
  import { ref, computed, toRef, inject } from 'vue'
  import { SAVED_FIGURE, withSavedSeriesStyle } from './savedFigureContext'
  import CartesianChart from './CartesianChart.vue'
  import BarMarks from './BarMarks.vue'
  import LineMarks from './LineMarks.vue'
  import {
    resolveCartesianColumns,
    buildSeries,
    fillTimeGaps,
    rankSeries,
    ranksSeries,
    cartesianRowsMessage,
    CARTESIAN_VIEW,
    applyNativeViewTransforms,
  } from './cartesianLayout'
  import { CARTESIAN_PROPS, truthy, falsy, listOf, colorListOf, dashedBy } from './chartProps'
  import { cartesianExtras } from './tooltipSpec'
  import { useTopSeries } from './seriesColors'
  import { humanizeColumn } from './format'
  import { DEFAULT_CHART_RADIUS } from './chartShape'
  import { comboSeriesRoles } from './comboLayout'

  /**
   * Bars and lines on one x: revenue with a margin line, volume with a price,
   * actuals with a run rate. Composition, not a third chart, the shell draws
   * the axes, the legend, the tooltip, the keyboard and the zoom, `BarMarks`
   * draws the series of kind `bar` and `LineMarks` those of kind `line`, both
   * in the same `marks` slot, each ignoring the other's. Bars own the band and
   * the lines run through its centres, since the shell lays out a band scale
   * whenever a bar is in view.
   *
   * The split: `bars` and `lines` name the two sides (by series name or
   * column, case folded). A series named in neither takes the side that was
   * not named, `bars="revenue"` makes every other series a line, and a line
   * when both were named. With neither named the first value column is the
   * bars and the rest are lines, which is what an author writing
   * `y="revenue,margin_pct"` means; one value column alone is therefore a bar
   * chart, not a refusal. That rule counts value columns, not series: long
   * rows (`series="region"`) hold one value column, so with neither side
   * named every region is a bar, a grouped or stacked bar chart, rather
   * than whichever region the query happened to return first standing alone
   * as bars among four lines. `right` moves series to the right axis, which
   * keeps its own formatter (`right-fmt`, `right-currency`) so a percent line
   * reads as percent while the bars read as currency.
   *
   * What it refuses to draw, instead of guessing: a series named as both a bar
   * and a line, a name that matches no series, every series on the right axis
   * (the left would be a 0–1 axis nobody reported). Horizontal combinations
   * share one value axis; independent units belong in separate panels.
   */
  const props = defineProps({
    ...CARTESIAN_PROPS,
    /** CSV or array of series drawn as bars; with neither list named the first value column is the bars. */
    bars: { type: [String, Array], default: '' },
    /** CSV or array of series drawn as lines. */
    lines: { type: [String, Array], default: '' },
    /** CSV or array of series read against the right axis. */
    right: { type: [String, Array], default: '' },
    /** The right axis' own format; it reads in the left's when not given. */
    rightFmt: { type: String, default: '' },
    rightCurrency: { type: String, default: '' },
    /** Title above the right axis. */
    rightLabel: { type: String, default: '' },
    /** Hold zero in both axes; the left holds it anyway while it carries bars. */
    yZero: { type: Boolean, default: false },
    /** Pile the bars; a line among them always keeps its own value. */
    stacked: { type: Boolean, default: false },
    /** `desc` | `asc` order categories by total; `none` keeps the query's order. A time x is always chronological. */
    sort: { type: String, default: 'none' },
    /** Labels the bars (true | false; 'auto' prints none while a line shares the plot); with no bars it labels the points. */
    showValues: { type: [Boolean, String], default: 'auto' },
    /** Print each line's last value past the plot's end; 'auto' does for fewer than four lines. */
    lastValue: { type: [Boolean, String], default: 'auto' },
    /** 'auto' marks a line with fewer than 30 points; true/false force it (a bare attribute is true). */
    markers: { type: [Boolean, String], default: 'auto' },
    /** Saved marker-only traces share the band without a connecting line. */
    pointsOnly: { type: Boolean, default: false },
    step: { type: [Boolean, String], default: false },
    /** CSV or array of series drawn dashed: targets, budgets, prior years. */
    dashSeries: { type: [String, Array], default: '' },
    radius: { type: Number, default: DEFAULT_CHART_RADIUS },
    /** Also round the bars' end on the baseline, which is square by default. */
    roundBase: { type: Boolean, default: false },
    roundSegments: { type: Boolean, default: false },
  })

  const HORIZONTAL_MESSAGE =
    'Horizontal combinations share one value axis. Use separate panels for measures with different units.'
  const chart = ref(null)
  const savedFigure = inject(SAVED_FIGURE, null)
  const cartesianView = inject(CARTESIAN_VIEW, null)
  const colorList = computed(() => colorListOf(props.colors))
  const topN = useTopSeries(toRef(props, 'top'), colorList)

  const spec = computed(() =>
    resolveCartesianColumns(props.rows, props.columns, { x: props.x, y: props.y, series: props.series })
  )
  // The rows as aligned series, a skipped period a gap, the line breaks over
  // the month nobody reported while the bars simply have none there.
  const built = computed(() => {
    const kit = buildSeries(props.rows, spec.value, {
      sort: props.sort,
      xType: props.xType,
      coordinateAxis: savedFigure?.value?.axes?.category,
    })
    const filled = savedFigure?.value?.seriesStyles ? kit : fillTimeGaps(kit)
    const view = cartesianView?.value
    return view ? applyNativeViewTransforms(filled, view.attrs, view.views) : filled
  })

  /**
   * Every series with its kind, axis and dash, or the one thing the chart
   * says instead. Names are matched against a series' name and its key (the
   * column, or the value of the series column), case folded.
   */
  const plan = computed(() => {
    const roles = comboSeriesRoles(built.value.series, {
      bars: props.bars,
      lines: props.lines,
      right: props.right,
      longFormat: !!spec.value?.series,
    })
    const dashOf = dashedBy(props.dashSeries)
    return {
      ...roles,
      series: roles.series.map(s => {
        const styled = withSavedSeriesStyle(s, savedFigure?.value, dashOf(s))
        return { ...styled, kind: s.kind === 'line' && styled.savedStyle?.fill === 'tozeroy' ? 'area' : s.kind }
      }),
    }
  })

  // An authored horizontal combo keeps one value axis; a saved figure's
  // second one (its top axis) stands over the plot, where Plotly drew it.
  const horizontalRight = computed(
    () => props.orientation === 'h' && listOf(props.right).length > 0 && !savedFigure?.value?.axes?.right
  )
  const refusal = computed(() => (horizontalRight.value ? HORIZONTAL_MESSAGE : plan.value.message || ''))
  // A combo ranks its series only where it is the bar chart those rows make:
  // the rows' own series (`ranksSeries`) with neither side named, so every one
  // of them is already a bar. Where bars and lines share the plot the author
  // named the columns one by one, and a chart of named columns is not a chart
  // of a hundred series, collapsing one of those names into `Other` would
  // answer a question nobody asked, and a tail summed across a bar and a line
  // is not a quantity at all.
  const rankable = computed(
    () =>
      ranksSeries(spec.value, props.y) &&
      !listOf(props.bars).length &&
      !listOf(props.lines).length &&
      !listOf(props.right).length &&
      plan.value.series.every(s => s.kind === 'bar')
  )
  const kit = computed(() => {
    if (refusal.value) return { ...built.value, xs: [], series: [], collapsed: null }
    const series = plan.value.series
    if (!rankable.value) return { ...built.value, series, collapsed: null }
    return { ...built.value, ...rankSeries(series, { top: topN.value, sum: props.stacked }) }
  })
  const hasBars = computed(() => kit.value.series.some(s => s.kind === 'bar'))
  const lineCount = computed(() => kit.value.series.filter(s => s.kind === 'line' || s.kind === 'area').length)
  // `auto` prints no bar values while a line shares the plot: the room above
  // the bars is where the line runs, and two readings per mark is ink over
  // the data. `show-values` still prints them; a combo with no lines is a bar
  // chart and keeps the bar chart's own rule.
  const barValues = computed(() => (lineCount.value && !truthy(props.showValues) ? false : props.showValues))
  const lastValueOn = computed(() => {
    if (truthy(props.lastValue)) return true
    if (falsy(props.lastValue)) return false
    return lineCount.value > 0 && lineCount.value < 4
  })
  // Columns the query returned that the chart does not plot, read at every x
  // the chart drew: the wrapper has the rows and the resolved x column, the
  // shell takes the readings (`tooltipSpec.js`).
  const extras = computed(() => cartesianExtras(props.rows, spec.value, kit.value, props))

  // What the rows could not give, or what the author asked for twice: the
  // refusals above first, then a value column of text named with what it
  // holds, rows whose categories are all empty, and rows with no readable x
  // and value naming the columns that arrived. No rows at all is the shell's.
  const emptyMessage = computed(() => {
    if (horizontalRight.value) return HORIZONTAL_MESSAGE
    if (!props.rows?.length) return ''
    if (spec.value) {
      if (plan.value.message) return plan.value.message
      if (built.value.xs.length) return ''
      return `Nothing to draw: every category is empty (${humanizeColumn(spec.value.x)}).`
    }
    return cartesianRowsMessage(props.rows, props.columns, {
      y: props.y,
      chart: 'combo chart',
      values: 'value columns',
    })
  })

  defineExpose({ spec, kit, chart })
</script>
