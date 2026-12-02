<template>
  <CartesianChart
    ref="chart"
    :xs="kit.xs"
    :time-x="kit.timeX"
    :x-grain="kit.xGrain || ''"
    :series="kit.series"
    :stacked="mode === 'stacked'"
    :percent="mode === 'stacked-100'"
    :horizontal="orientation === 'h'"
    :fmt="fmt"
    :currency="currency"
    :height="height"
    :name="name"
    role-description="bar chart"
    :controls="controls"
    :legend="legend"
    y-zero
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
    class="dot-bar-chart"
  >
    <template #marks="marks">
      <BarMarks
        v-bind="marks"
        :color-by="signColoured ? 'sign' : ''"
        :round-base="roundBase"
        :round-segments="roundSegments"
        :radius="radius"
        :stack-total="stackTotal && mode === 'stacked'"
      />
    </template>
    <!-- Annotations anchor to the bars through the shell's scales. -->
    <slot />
  </CartesianChart>
</template>

<script setup>
  import { ref, computed, toRef, inject } from 'vue'
  import CartesianChart from './CartesianChart.vue'
  import { CHART_FACET, alignFacetKit } from './facetLayout'
  import BarMarks from './BarMarks.vue'
  import {
    resolveCartesianColumns,
    buildSeries,
    rankSeries,
    ranksSeries,
    cartesianRowsMessage,
    CARTESIAN_VIEW,
    applyNativeViewTransforms,
  } from './cartesianLayout'
  import { CARTESIAN_PROPS, colorListOf } from './chartProps'
  import { cartesianExtras } from './tooltipSpec'
  import { useTopSeries } from './seriesColors'
  import { humanizeColumn } from './format'
  import { DEFAULT_CHART_RADIUS } from './chartShape'
  import { SAVED_FIGURE, withSavedSeriesStyle } from './savedFigureContext'

  /**
   * Bars from rows: the author names the category column and a value column
   * (or a CSV of them, or a series column), Dot draws. Upright or horizontal;
   * single, grouped, stacked or a 100% stack; sorted by total when asked.
   * Everything but the bars themselves, axes, the zero line, the legend,
   * tooltip, keyboard, zoom, the note band, is `CartesianChart`'s, and the
   * bars are `BarMarks` in its `marks` slot. The default slot takes
   * annotations (`ChartNote`, `ChartHighlight`, `RefLine`, `RefBand`).
   */
  const props = defineProps({
    ...CARTESIAN_PROPS,
    /** `desc` | `asc` order categories by total; `none` keeps the query's order. A time x is always chronological. */
    sort: { type: String, default: 'none' },
    /** `single` | `grouped` | `stacked` | `stacked-100`; two or more series group unless stacked. */
    mode: { type: String, default: 'single' },
    /** 'auto' labels every bar when every label has a place; true/false force it (a bare attribute is true). */
    showValues: { type: [Boolean, String], default: 'auto' },
    /** `sign`: a single series colours its negative bars with the destructive token. */
    colorBy: { type: String, default: '' },
    /** Also round the end on the baseline, which is square by default; stack joins stay square. */
    roundBase: { type: Boolean, default: false },
    roundSegments: { type: Boolean, default: false },
    radius: { type: Number, default: DEFAULT_CHART_RADIUS },
    /** Each stack's total past its end; a stacked chart only. */
    stackTotal: { type: Boolean, default: false },
    /** Bars always measure from zero; kept for API symmetry with the line chart and never relaxed. */
    yZero: { type: Boolean, default: true },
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
  // A hundred products are ten bands: the series are ranked by magnitude and
  // the tail collapsed. A stack sums it into one band, the sum is already the
  // stack's height, and a 100% stack must keep shares of the real whole,
  // while grouped bars set it aside and name the count, since a bar that is
  // the sum of ninety-one others standing beside nine products is a different
  // quantity in the same row. An explicit `y` CSV is not ranked: those series
  // are the author's own list, not whatever the query returned.
  const localKit = computed(() => {
    const rawBuilt = buildSeries(props.rows, spec.value, {
      sort: props.sort,
      xType: props.xType,
      coordinateAxis: savedFigure?.value?.axes?.category,
    })
    const view = cartesianView?.value
    const built = view ? applyNativeViewTransforms(rawBuilt, view.attrs, view.views) : rawBuilt
    const stacked = props.mode === 'stacked' || props.mode === 'stacked-100'
    const series = built.series.map(s => ({ ...withSavedSeriesStyle(s, savedFigure?.value), kind: 'bar' }))
    if (!ranksSeries(spec.value, props.y)) return { ...built, series, collapsed: null }
    return { ...built, ...rankSeries(series, { top: topN.value, sum: stacked }) }
  })
  const kit = computed(() => alignFacetKit(localKit.value, facet?.plan.value))
  // Columns the query returned that the chart does not plot, read at every x
  // the chart drew: the wrapper has the rows and the resolved x column, the
  // shell takes the readings (`tooltipSpec.js`).
  const extras = computed(() => cartesianExtras(props.rows, spec.value, kit.value, props))

  const signColoured = computed(() => props.colorBy === 'sign' && kit.value.series.length === 1)
  // What the rows could not give: a value column of text is named with what
  // it holds, rows whose categories are all empty say so, and rows with no
  // readable category and value say which columns arrived. No rows at all is
  // the shell's own message.
  const emptyMessage = computed(() => {
    if (!props.rows?.length) return ''
    if (spec.value) {
      if (kit.value.xs.length) return ''
      return `Nothing to draw: every category is empty (${humanizeColumn(spec.value.x)}).`
    }
    return cartesianRowsMessage(props.rows, props.columns, { y: props.y, chart: 'bar chart', x: 'a category column' })
  })

  defineExpose({ spec, kit, chart })
</script>
