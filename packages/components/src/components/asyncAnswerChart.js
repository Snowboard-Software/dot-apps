import { defineAsyncComponent, h, shallowRef, watch } from 'vue'
import { chartCardHeight } from '@/utils/chartCardHeight'
import { trackChartError } from '@/utils/errorTracking'

const chartProps = {
  chartConfig: { type: Object, default: null },
  canEdit: Boolean,
  show_controls: { type: Boolean, default: true },
  autoHeight: Boolean,
  themeOverride: { type: Object, default: null },
}
// The card's height while its chart loads, or until it draws (DotChartCard).
export const ChartPlaceholder = {
  props: chartProps,
  emits: ['edit-chart', 'legend-change'],
  render() {
    return h('div', {
      'data-test': 'chart-container',
      'aria-hidden': 'true',
      style: this.autoHeight
        ? { height: '100%' }
        : { minHeight: `${chartCardHeight(this.chartConfig, { showControls: this.show_controls })}px` },
    })
  },
}
const PlotlyChart = defineAsyncComponent({
  loader: async () => (await import('./PlotlyChart.vue')).default,
  loadingComponent: ChartPlaceholder,
  delay: 0,
})
const ChartLoadError = {
  props: { ...chartProps, error: Error },
  emits: ['edit-chart', 'legend-change'],
  setup(props, { emit }) {
    const figure = shallowRef(null)
    watch(
      () => JSON.stringify(props.chartConfig),
      serialized => {
        figure.value = serialized ? JSON.parse(serialized) : null
      },
      { immediate: true }
    )
    trackChartError(props.error, figure.value, 'AnswerChart')
    return () =>
      h(PlotlyChart, {
        chartConfig: figure.value,
        canEdit: props.canEdit,
        show_controls: props.show_controls,
        autoHeight: props.autoHeight,
        themeOverride: props.themeOverride,
        'data-chart-renderer': 'plotly',
        onEditChart: () => emit('edit-chart'),
        onLegendChange: change => emit('legend-change', change),
      })
  },
}

// Every generated-chart surface shares this boundary and reserves its card's
// height while loading. The compiler and native kit stay out of chat entry.
export default defineAsyncComponent({
  loader: async () => (await import('./AnswerChart.vue')).default,
  loadingComponent: ChartPlaceholder,
  errorComponent: ChartLoadError,
  delay: 0,
})
