<template>
  <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden="true">
    <template v-if="item.color">
      <line
        v-if="item.shape === 'line'"
        x1="0"
        y1="5"
        x2="14"
        y2="5"
        :style="{ stroke: item.color }"
        stroke-width="2"
        :stroke-dasharray="item.dash || undefined"
      />
      <rect v-else-if="!item.marker" x="2" y="0" width="10" height="10" rx="2" :style="{ fill: item.color }" />
      <component :is="marker.tag" v-if="marker" v-bind="marker.attrs" />
    </template>
  </svg>
</template>
<script setup>
  import { computed } from 'vue'
  import { markerElement } from './savedMarkerShape'
  const props = defineProps({ item: { type: Object, required: true } })
  const marker = computed(
    () =>
      props.item.marker &&
      markerElement({
        symbol: props.item.marker,
        x: 7,
        y: 5,
        radius: 3,
        style: { fill: props.item.markerColor || props.item.color },
      })
  )
</script>
