<template>
  <g class="dot-chart-interval" pointer-events="none" :clip-path="savedBand ? `url(#${clipId})` : scales?.clipPath">
    <defs v-if="savedBand && scales">
      <clipPath :id="clipId">
        <rect :x="scales.plot.x" :y="scales.plot.y" :width="scales.plot.w" :height="scales.plot.h" />
      </clipPath>
    </defs>
    <g v-for="item in drawn" :key="item.key" :style="{ color: item.color, opacity: item.opacity }">
      <template v-if="mode === 'band'">
        <path
          v-for="(path, i) in item.paths"
          :key="i"
          :d="path"
          class="dot-interval-band"
          :style="savedBand ? { fill: item.fill, fillOpacity: item.fill ? 1 : undefined, stroke: 'none' } : undefined"
        />
      </template>
      <template v-else>
        <path v-for="(path, i) in item.errors" :key="i" :d="path" class="dot-interval-error" />
      </template>
    </g>
  </g>
</template>
<script setup>
  import { computed, inject } from 'vue'
  import { useChartScales, useExtentRegistration, nextChartId } from './chartContext'
  import { intervalSeries, intervalRuns } from './intervalLayout'
  import { SAVED_FIGURE } from './savedFigureContext'
  const props = defineProps({
    rows: { type: Array, required: true },
    x: { type: String, required: true },
    xType: { type: String, default: 'auto' },
    y: { type: String, required: true },
    series: { type: String, default: '' },
    lower: { type: String, required: true },
    upper: { type: String, required: true },
    mode: { type: String, default: 'band' },
  })
  const scales = useChartScales()
  const savedFigure = inject(SAVED_FIGURE, null)
  const savedBand = computed(() => props.mode === 'band' && !!savedFigure?.value?.seriesStyles)
  const clipId = nextChartId('saved-interval-clip')
  const bounds = computed(() =>
    intervalSeries(props.rows, {
      ...props,
      coordinateAxis: savedFigure?.value?.axes?.category,
    })
  )
  const shown = computed(() => {
    const data = scales?.value?.data
    if (!data || data.stacked) return []
    const hidden = new Set(data.hidden)
    return data.series.filter(s => !hidden.has(s.key) && bounds.value.has(s.key))
  })
  useExtentRegistration(
    computed(() => {
      const view = new Set(scales?.value?.xsInView || [])
      const values = shown.value.flatMap(s =>
        [...bounds.value.get(s.key).entries()]
          .filter(([x]) => savedFigure?.value?.seriesStyles || view.has(x))
          .map(([, b]) => b)
          .filter(Boolean)
          .flatMap(b => [b.lower, b.upper])
      )
      return values.length ? { y: [Math.min(...values), Math.max(...values)] } : null
    })
  )
  const drawn = computed(() => {
    const scale = scales?.value
    if (!scale) return []
    const view = new Set(scale.xsInView)
    const xy = (cat, val) => (scale.horizontal ? `${val},${cat}` : `${cat},${val}`)
    return shown.value.map(series => {
      const style = savedFigure?.value?.seriesStyles?.[series.name]
      const sourceBand = props.mode === 'band' && style?.xOrder
      const xs = sourceBand
        ? style.intervalXOrder || style.xOrder
        : series.points.filter(p => view.has(p.x)).map(p => p.x)
      const points = xs.map(x => {
        const b = bounds.value.get(series.key).get(x)
        if (!b) return null
        const c = sourceBand ? scale.sourceX(x) : scale.seriesX ? scale.seriesX(series.key, x) : scale.x(x)
        if (c == null) return null
        return { c, low: scale.y(b.lower), high: scale.y(b.upper) }
      })
      const paths = intervalRuns(sourceBand && style.intervalConnectGaps ? points.filter(Boolean) : points)
        .filter(run => run.length > 1)
        .map(
          run =>
            `M${run.map(p => xy(p.c, p.high)).join('L')}L${[...run]
              .reverse()
              .map(p => xy(p.c, p.low))
              .join('L')}Z`
        )
      const errors = points
        .filter(Boolean)
        .map(
          p =>
            `M${xy(p.c, p.low)}L${xy(p.c, p.high)}M${xy(p.c - 4, p.low)}L${xy(p.c + 4, p.low)}M${xy(p.c - 4, p.high)}L${xy(p.c + 4, p.high)}`
        )
      return {
        key: series.key,
        color: scale.seriesColors?.get(series.key) || 'hsl(var(--primary))',
        fill: style?.intervalColor,
        opacity: props.mode === 'band' ? (style?.intervalOpacity ?? 1) : (style?.opacity ?? 1),
        paths,
        errors,
      }
    })
  })
</script>
<style scoped>
  .dot-interval-band {
    fill: currentColor;
    fill-opacity: 0.12;
    stroke: currentColor;
    stroke-opacity: 0.3;
    stroke-width: 1;
  }
  .dot-interval-error {
    fill: none;
    stroke: hsl(var(--foreground));
    stroke-opacity: 0.65;
    stroke-width: 1.5;
  }
</style>
