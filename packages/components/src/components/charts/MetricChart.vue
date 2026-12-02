<template>
  <div ref="host">
    <ChartFrame v-slot="{ width }" :name="name" :controls="controls" :exporter="download">
      <div
        v-if="width > 0"
        class="dot-metric-content"
        :role="trend ? 'group' : 'img'"
        :aria-label="announcement"
        :style="{ fontFamily: type.stack }"
      >
        <KpiMetric
          fit
          :reading="reading"
          :series="sparkline"
          :name="name"
          :label="name"
          :format-value="trendValue"
          :delta="delta"
          :value-style="color ? { color } : null"
          @overflow="onOverflow"
        />
      </div>
    </ChartFrame>
  </div>
</template>
<script setup>
  import { computed, ref, inject } from 'vue'
  import ChartFrame from './ChartFrame.vue'
  import KpiMetric from './KpiMetric.vue'
  import { useChartTypography } from './chartTypography'
  import { useFigureExport } from './chartExport'
  import { CHART_QUALITY } from './chartQuality'
  import { useCardPaint } from './seriesColors'
  const props = defineProps({
    reading: { type: String, required: true },
    trend: { type: Object, default: null },
    delta: { type: Object, default: null },
    color: { type: String, default: '' },
    value: { type: Number, required: true },
    reference: { type: Number, default: null },
    name: { type: String, default: 'Metric' },
    controls: { type: [Boolean, String], default: true },
  })
  const paint = useCardPaint()
  // The trend's line is a series mark in the figure's own colour, so a dark
  // card lifts it as it lifts any series.
  const sparkline = computed(() =>
    paint.value && props.trend?.color ? { ...props.trend, color: paint.value(props.trend.color) } : props.trend
  )
  const readings = computed(() => new Map((props.trend?.points || []).map(point => [point.y, point.formatted])))
  const trendValue = value => readings.value.get(value) ?? String(value)
  const type = useChartTypography()
  const host = ref(null)
  const announcement = computed(() =>
    [
      props.name,
      props.reading,
      `Exact value: ${props.value}`,
      props.delta?.aria,
      props.reference != null ? `Reference: ${props.reference}` : '',
    ]
      .filter(Boolean)
      .join(', ')
  )
  const quality = inject(CHART_QUALITY, null)
  function onOverflow() {
    quality?.unsupported({
      code: 'metric.overflow',
      path: 'data[0].number',
      message: 'This metric reading cannot fit legibly. Plotly retained.',
    })
  }
  const { download } = useFigureExport(host, () => ({ name: props.name }))
</script>
<style scoped>
  .dot-metric-content {
    padding: 0.25rem 0;
  }
</style>
