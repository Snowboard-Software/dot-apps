<!--
  One card's native chart, and the boundary the whole kit loads behind.

  `DotChartCard` renders every chart card in an app, a Plotly one, a KPI tile,
  a pill bar, a native one, so anything it imports statically travels with all
  of them. Importing `appChart` there would also load the native kit for an app
  holding nothing but Plotly cards. The components stay on the far side of this
  file, and this file is reached through `defineAsyncComponent`, so the kit is
  fetched when a card actually draws one.

  It is a component rather than a dynamic `import()` in the card because the
  slot has to be built where the components are: `CartesianChart` sorts the
  annotation children into its two layers by **identity** (`RefLine`, `RefBand`,
  `ChartTrend` and `ChartMarkers` draw under the marks), which an async wrapper
  around each child would not answer to.
-->
<template>
  <FacetChart
    v-if="attrs.facet"
    ref="renderer"
    :attrs="chartAttrs"
    :dataset="dataset"
    :children="children"
    :datasets="datasets"
    :select-handler="selectHandler"
    :drill-label="drillLabel"
    @unsupported="emit('unsupported', $event)"
  />
  <component :is="chart.component" v-else-if="chart" ref="renderer" v-bind="{ ...chart.props, ...detailProps }">
    <ChartInterval v-if="interval" v-bind="interval" />
    <component
      :is="annotation.component"
      v-for="(annotation, i) in annotations"
      :key="`${annotation.tag}-${i}`"
      v-bind="annotation.props"
    />
  </component>
</template>

<script setup>
  import { computed, provide, inject, unref, shallowRef } from 'vue'
  import ChartInterval from './ChartInterval.vue'
  import FacetChart from './FacetChart.vue'
  import { CHART_INTERVAL, intervalSeries } from './intervalLayout'
  import { nativeChart, chartAnnotations } from './appChart'
  import { chartTooltipExtensions, CHART_DETAIL_KINDS } from './chartTooltipRegistry'
  import { CHART_RADIUS } from './chartShape'
  import { CARD_CHART_TOOLBAR, CHART_TOOLBAR } from './chartToolbar'
  import { CHART_QUALITY } from './chartQuality'
  import {
    SAVED_FIGURE,
    paintSavedPointStyles,
    paintSavedSeriesStyles,
    savedDiagnosticSource,
    savedHiddenTraceIndices,
  } from './savedFigureContext'
  import { useCardPaint } from './seriesColors'
  import { CHART_EXPORT } from './chartExport'
  import { CHART_FACET } from './facetLayout'
  import { CARTESIAN_VIEW } from './cartesianLayout'
  import { useAppStore } from '@/stores/appStore'
  import { boundViewControls, resolveNativeViewState } from '@/utils/viewTransforms'

  const emit = defineEmits(['unsupported'])
  const exporter = shallowRef(null)
  const renderer = shallowRef(null)
  provide(CHART_EXPORT, exporter)
  defineExpose({
    exportSvg: () => {
      if (!exporter.value) throw new Error('This chart has no exportable composition.')
      return exporter.value()
    },
    hiddenTraceIndices: () => {
      const view = renderer.value
      if (props.attrs.facet) return view?.hiddenTraceIndices?.() || []
      const sources = props.attrs['saved-series-sources'] || {},
        hidden = view?.chart?.hidden || view?.hidden || [],
        series = view?.kit?.series || Object.keys(sources).map(name => ({ name, key: name }))
      return savedHiddenTraceIndices(props.attrs, hidden, series)
    },
  })
  provide(CHART_QUALITY, {
    unsupported: diagnostic => emit('unsupported', savedDiagnosticSource(diagnostic, props.attrs['saved-source-map'])),
  })

  const props = defineProps({
    /** Private per-panel context for a compiled saved figure. */
    facetContext: { type: Object, default: null },
    /** Only the primary card chart uses its header; nested previews keep their own tools. */
    cardToolbar: { type: Boolean, default: false },
    selectHandler: { type: Function, default: null },
    drillLabel: { type: String, default: '' },
    selectionFacet: { type: Object, default: null },
    selectionDataset: { type: Object, default: null },
    /** The `<chart>` node's attributes, the markup, as the parser read it. */
    attrs: { type: Object, default: () => ({}) },
    /** The card's own dataset: `{ rows, columns }`. */
    dataset: { type: Object, default: null },
    /** The node's children; the annotation tags among them are drawn. */
    children: { type: Array, default: () => [] },
    /** The app's whole dataset map, which `<markers>` reads its second query from. */
    datasets: { type: Object, default: null },
  })

  if (props.facetContext)
    provide(CHART_FACET, {
      plan: computed(() => props.facetContext.plan),
      colors: computed(() => props.facetContext.colors),
      get hidden() {
        return props.facetContext.hidden
      },
      get extents() {
        return props.facetContext.extents
      },
      setMargins: value => props.facetContext.setMargins(value),
      viewport: computed(() => unref(props.facetContext.viewport)),
      setViewport: patch => props.facetContext.setViewport(patch),
      resetViewport: () => props.facetContext.resetViewport(),
    })

  const inheritedToolbar = inject(CARD_CHART_TOOLBAR, null)
  const cardToolbar = computed(() => (props.cardToolbar ? inheritedToolbar : null))
  // Shared view-* transforms (`view-scale`, `view-window`, `view-normalize`,
  // `view-smooth`, `view-series`) read `useAppStore().viewValues` ONLY when
  // this chart actually binds at least one view control.
  const activeViewValues = computed(() => (boundViewControls(props.attrs).size ? useAppStore().viewValues : null))
  const nativeViewState = computed(() => resolveNativeViewState(props.attrs, activeViewValues.value))
  provide(
    CARTESIAN_VIEW,
    computed(() =>
      activeViewValues.value
        ? { attrs: props.attrs, views: activeViewValues.value, state: nativeViewState.value }
        : null
    )
  )

  // A saved figure on an app card gave its heading to the card (DotChartCard
  // blanks `layout.title`), so it takes the card's back as its name: the
  // full-screen heading, the image's title and what a screen reader hears.
  const chartAttrs = computed(() => {
    const title = !props.attrs.title && unref(cardToolbar.value?.title)
    const next = title ? { ...props.attrs, title } : { ...props.attrs }
    const vs = nativeViewState.value
    if (vs.fmtOverride !== undefined) next.fmt = vs.fmtOverride
    if (vs.clearCurrency) next.currency = ''
    return next
  })
  // On a dark card the figure's own colours are lifted with the palette's
  // (`seriesColors.js`), so a pinned trace colour reads like a palette slot,
  // and the colours it grew past its colorway are grown again for the card.
  const paint = useCardPaint(() => props.attrs['saved-palette'])
  const forCard = (painter, styles) => (paint.value ? painter(styles, paint.value) : styles)
  provide(
    SAVED_FIGURE,
    computed(() => {
      const baseAxes = props.attrs['saved-axes']
      const axes =
        nativeViewState.value.scale === 'log'
          ? { ...(baseAxes || {}), left: { ...(baseAxes?.left || {}), scale: 'log' } }
          : baseAxes
      return {
        axes,
        locale: props.attrs['saved-locale'] || null,
        seriesStyles: forCard(paintSavedSeriesStyles, props.attrs['saved-series-styles']),
        labels: props.attrs['saved-labels'],
        labelPolicy: props.attrs['saved-label-policy'],
        sharedHover: props.attrs['saved-hover-shared'],
        cellReadings: props.attrs['saved-cell-readings'],
        pointReadings: props.attrs['saved-point-readings'],
        pointStyles: forCard(paintSavedPointStyles, props.attrs['saved-point-styles']),
        stackMode: props.attrs['saved-stack-mode'],
        barMode: props.attrs['saved-bar-mode'],
        barLanes: props.attrs['saved-bar-lanes'],
        funnel: props.attrs['saved-funnel'],
        colorRuler: props.attrs['saved-color-ruler'],
        labelColor: props.attrs['saved-label-color'],
        // A compiled saved figure (only it carries `export-captions`) names its
        // image's subtitle, even an empty one, so it never takes its toolbar's:
        // in chat that is AnswerChart's header line, which joins in the
        // footnotes the image prints under the chart. Markup takes its card's.
        subtitle: Object.hasOwn(props.attrs, 'export-captions')
          ? props.attrs['export-subtitle'] || ''
          : unref(cardToolbar.value?.subtitle) || '',
        captions: props.attrs['export-captions'] || [],
        minHeight: props.attrs['saved-min-height'] || 0,
        title: Object.hasOwn(props.attrs, 'export-captions') ? chartAttrs.value.title || '' : null,
      }
    })
  )
  provide(CHART_TOOLBAR, cardToolbar)

  const inheritedRadius = inject(CHART_RADIUS, null)
  const chart = computed(() =>
    nativeChart(
      { ...chartAttrs.value, radius: props.attrs.radius ?? unref(inheritedRadius) ?? undefined },
      props.dataset || {}
    )
  )
  const detailProps = computed(() => {
    if (CHART_DETAIL_KINDS.has(chart.value?.kind)) {
      return {
        tooltipExtension: chartTooltipExtensions.get(props.attrs.id) || null,
        selectHandler: props.selectHandler,
        drillLabel: props.drillLabel,
        drillContext: {
          chartId: props.attrs.id,
          source: props.attrs.source,
          dataset: props.selectionDataset || props.dataset,
          rows: props.selectionDataset?.rows || props.dataset?.rows || [],
          facet: props.selectionFacet,
        },
      }
    }
    if (chart.value?.kind === 'pie' && props.selectHandler) {
      return { selectHandler: props.selectHandler }
    }
    return {}
  })
  const interval = computed(() =>
    props.attrs.interval && ['bar', 'line'].includes(chart.value?.kind)
      ? {
          rows: props.dataset?.rows || [],
          x: props.attrs.x,
          xType: props.attrs['x-type'],
          y: props.attrs.y,
          series: props.attrs.series,
          lower: props.attrs.lower,
          upper: props.attrs.upper,
          mode: props.attrs.interval,
        }
      : null
  )
  provide(
    CHART_INTERVAL,
    computed(() =>
      interval.value
        ? {
            bounds: intervalSeries(interval.value.rows, interval.value),
            mode: interval.value.mode,
            label: props.attrs['interval-label'] || 'Reported interval',
          }
        : null
    )
  )
  const annotations = computed(() => (chart.value ? chartAnnotations(props.children, props.datasets) : []))
</script>
