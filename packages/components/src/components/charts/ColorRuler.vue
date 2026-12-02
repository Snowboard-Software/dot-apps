<template>
  <g
    v-if="layout"
    class="dot-color-ruler"
    :transform="`translate(0 ${y})`"
    :style="{ '--dot-chart-tick-size': `${layout.fontSize}px` }"
  >
    <defs>
      <linearGradient :id="id" x1="0" x2="1" y1="0" y2="0">
        <stop v-for="([offset, color], index) in ruler.stops" :key="index" :offset="offset" :stop-color="color" />
      </linearGradient>
    </defs>
    <text
      v-for="(line, index) in layout.title"
      :key="`title${index}`"
      :x="layout.barX"
      :y="(index + 1) * layout.lineHeight"
      class="dot-color-ruler-title"
    >
      {{ line }}
    </text>
    <rect
      :x="layout.barX"
      :y="layout.barY"
      :width="layout.barWidth"
      :height="layout.barHeight"
      rx="2"
      :fill="`url(#${id})`"
    />
    <text
      v-for="(label, index) in layout.labels"
      :key="`label${index}`"
      :x="label.x"
      :y="layout.labelY"
      :text-anchor="label.anchor"
    >
      {{ label.text }}
    </text>
  </g>
</template>
<script setup>
  import { inject, watch, useId } from 'vue'
  import { CHART_QUALITY } from './chartQuality'
  const props = defineProps({
    ruler: { type: Object, required: true },
    layout: { type: Object, default: null },
    y: { type: Number, default: 0 },
  })
  const id = `color-ruler-${useId()}`,
    quality = inject(CHART_QUALITY, null)
  let reported = false
  watch(
    () => props.layout,
    layout => {
      if (!layout || layout.fits || reported) return
      reported = true
      quality?.unsupported({
        code: 'marker.color_scale',
        path: props.ruler.path || 'figure',
        message: 'The complete numeric color key does not fit this viewport. Plotly retained.',
      })
    },
    { immediate: true, flush: 'post' }
  )
</script>
<style scoped>
  text {
    fill: hsl(var(--muted-foreground, 24 5% 45%));
    font-size: var(--dot-chart-tick-size, 11px);
    font-family: inherit;
  }
  .dot-color-ruler-title {
    font-weight: 600;
  }
</style>
