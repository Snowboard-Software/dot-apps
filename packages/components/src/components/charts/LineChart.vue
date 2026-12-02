<template>
  <CartesianChart
    ref="chart"
    :xs="kit.xs"
    :time-x="kit.timeX"
    :x-grain="kit.xGrain || ''"
    :series="kit.series"
    :horizontal="orientation === 'h'"
    :stacked="stackedAreas"
    :step-x="stepAfter"
    :fmt="fmt"
    :currency="currency"
    :height="height"
    :name="name"
    :role-description="area ? 'area chart' : 'line chart'"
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
    class="dot-line-chart"
  >
    <template #marks="marks">
      <LineMarks v-bind="marks" :markers="markers" :step="step" :last-value="lastValueOn" :points-only="pointsOnly" />
    </template>
    <!-- Annotations anchor to the points through the shell's scales. -->
    <slot />
  </CartesianChart>
</template>

<script setup>
  import { ref, computed, toRef, inject } from 'vue'
  import CartesianChart from './CartesianChart.vue'
  import { CHART_FACET, alignFacetKit } from './facetLayout'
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
  import { CARTESIAN_PROPS, truthy, falsy, colorListOf, dashedBy } from './chartProps'
  import { cartesianExtras } from './tooltipSpec'
  import { useTopSeries } from './seriesColors'
  import { humanizeColumn, formatPeriod } from './format'
  import { SAVED_FIGURE, withSavedSeriesStyle } from './savedFigureContext'

  /**
   * Lines from rows: the author names the x column and a value column (or a
   * CSV of them, or a series column), Dot draws. A time x sorts the rows
   * chronologically, gets calendar ticks and breaks the line over a period
   * the rows skipped; a categorical x keeps the query's order, a repeated
   * label keeping its first position with its last value. Areas fill to zero
   * and pile when `stacked`; a plain line never stacks, since a line among
   * lines has nothing to sit on. Everything but the lines themselves, axes,
   * the legend, tooltip, keyboard, zoom, the note band, is
   * `CartesianChart`'s, and the lines are `LineMarks` in its `marks` slot.
   * The default slot takes annotations (`ChartNote`, `ChartHighlight`,
   * `RefLine`, `RefBand`).
   */
  const props = defineProps({
    ...CARTESIAN_PROPS,
    /** Saved categorical scatter reuses the same axes, points and intervals. */
    pointsOnly: { type: Boolean, default: false },
    /** 'auto' marks a series with fewer than 30 points; true/false force it (a bare attribute is true). */
    markers: { type: [Boolean, String], default: 'auto' },
    /** Fill every series to zero at 0.18 opacity. */
    area: { type: Boolean, default: false },
    /** Pile the areas; ignored for plain lines. */
    stacked: { type: Boolean, default: false },
    /** CSV or array of series names drawn dashed: comparisons, budgets, prior years. */
    dashSeries: { type: [String, Array], default: '' },
    /** Hold zero in the value axis; false hugs the data, keeping a tick at zero when zero is inside the range. */
    yZero: { type: Boolean, default: false },
    /** `after` holds each value until the next x: list prices, headcount. */
    step: { type: [Boolean, String], default: false },
    /** Print each line's last value past its end; 'auto' does when there are fewer than 4 series. */
    lastValue: { type: [Boolean, String], default: 'auto' },
    /** 'auto' labels every point when every label has a place; true/false force it (a bare attribute is true). */
    showValues: { type: [Boolean, String], default: 'auto' },
  })

  const chart = ref(null)
  const facet = inject(CHART_FACET, null)
  const savedFigure = inject(SAVED_FIGURE, null)
  const cartesianView = inject(CARTESIAN_VIEW, null)
  const colorList = computed(() => colorListOf(props.colors))
  const topN = useTopSeries(toRef(props, 'top'), colorList)

  const spec = computed(() =>
    resolveCartesianColumns(props.rows, props.columns, { x: props.x, y: props.y, series: props.series })
  )
  // The rows as aligned series, a skipped period a gap.
  const built = computed(() => {
    const kit = buildSeries(props.rows, spec.value, {
      xType: props.xType,
      coordinateAxis: savedFigure?.value?.axes?.category,
    })
    const filled = savedFigure?.value?.seriesStyles ? kit : fillTimeGaps(kit)
    const view = cartesianView?.value
    return view ? applyNativeViewTransforms(filled, view.attrs, view.views) : filled
  })
  const stackedAreas = computed(() => props.area && props.stacked)
  const savedMarker = computed(() =>
    Object.values(savedFigure?.value?.seriesStyles || {}).some(style => style.mode?.split('+').includes('markers'))
  )
  // A single x is not a line: the kit is emptied so the shell says so instead
  // of drawing a lone axis. Points and saved markers still show one, and a
  // facet panel keeps its place in the grid.
  const singleX = computed(() => built.value.xs.length === 1 && !facet && !props.pointsOnly && !savedMarker.value)
  // Every series a line (or an area), the dashed ones marked, the shell
  // reading the dash for the legend too.
  //
  // A hundred lines are spaghetti whatever the colours: the series are ranked
  // by magnitude and the tail collapsed. Stacked areas sum it into a band,
  // the band edge is already the sum, while plain lines set it aside and name
  // the count, since nothing on a line chart says that lines add up, and a
  // summed line would move the axis every kept series is read against. An
  // explicit `y` CSV is not ranked: those series are the author's own list.
  const localKit = computed(() => {
    const b = built.value
    if (singleX.value) return { ...b, xs: [], series: [], collapsed: null }
    const dashOf = dashedBy(props.dashSeries)
    const kind = props.area ? 'area' : 'line'
    const series = b.series.map(s => {
      const styled = withSavedSeriesStyle(s, savedFigure?.value, dashOf(s))
      return {
        ...styled,
        kind: styled.savedStyle?.fill != null ? (styled.savedStyle.fill === 'tozeroy' ? 'area' : 'line') : kind,
      }
    })
    if (!ranksSeries(spec.value, props.y)) return { ...b, series, collapsed: null }
    return { ...b, ...rankSeries(series, { top: topN.value, sum: stackedAreas.value }) }
  })
  const kit = computed(() => alignFacetKit(localKit.value, facet?.plan.value))
  // Columns the query returned that the chart does not plot, read at every x
  // the chart drew: the wrapper has the rows and the resolved x column, the
  // shell takes the readings (`tooltipSpec.js`).
  const extras = computed(() => cartesianExtras(props.rows, spec.value, kit.value, props))
  // A step's last value covers the period after its point, so the axis keeps
  // that period: the newest level reads as a level, not a riser at the edge.
  const stepAfter = computed(() => props.step === 'after' || truthy(props.step))
  const lastValueOn = computed(() => {
    if (truthy(props.lastValue)) return true
    if (falsy(props.lastValue)) return false
    return kit.value.series.length > 0 && kit.value.series.length < 4
  })

  // What the rows could not give: a single x names itself, a value column of
  // text is named with what it holds, rows whose categories are all empty
  // say so, and rows with no readable x and value say which columns
  // arrived. No rows at all is the shell's own message.
  const emptyMessage = computed(() => {
    if (!props.rows?.length) return ''
    if (spec.value) {
      const b = built.value
      if (singleX.value) {
        const unit = b.timeX ? 'periods' : 'categories'
        const one = b.timeX ? formatPeriod(b.xs[0], b.xGrain || 'day', { full: true }) : String(b.xs[0])
        return `Nothing to draw: a line needs at least two ${unit}; the query returned one (${one}).`
      }
      if (b.xs.length) return ''
      return `Nothing to draw: every category is empty (${humanizeColumn(spec.value.x)}).`
    }
    return cartesianRowsMessage(props.rows, props.columns, { y: props.y, chart: 'line chart' })
  })

  defineExpose({ spec, kit, chart })
</script>
