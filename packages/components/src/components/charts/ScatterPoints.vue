<!--
  A scatter's points, one element each, in a layer of their own. A hover
  re-renders the chart around them but never the points, which at a few
  thousand cost more than the rest of the chart together. The chart says how a
  point is drawn (`glyph`); the layer listens once for all of its points and
  reports the one a pointer entered (`enter`) or clicked (`select`).
-->
<template>
  <g @pointerenter.capture="report('enter', $event)" @click="report('select', $event)">
    <component :is="mark.tag" v-for="mark in marks" :key="mark.key" v-bind="mark.attrs" />
  </g>
</template>

<script setup>
  import { computed } from 'vue'
  import { markerElement } from './savedMarkerShape'

  const props = defineProps({
    points: { type: Array, required: true },
    xScale: { type: Function, required: true },
    yScale: { type: Function, required: true },
    glyph: { type: Function, required: true },
  })
  const emit = defineEmits(['enter', 'select'])

  const marks = computed(() =>
    props.points.map(point => ({
      key: point.key,
      ...markerElement({ ...props.glyph(point, props.xScale, props.yScale), class: 'dot-scatter-point' }),
    }))
  )

  // The marks stand in the order of `points`, so a mark's place names its point.
  function report(name, event) {
    const index = Array.prototype.indexOf.call(event.currentTarget.children, event.target)
    if (index >= 0) emit(name, props.points[index], event)
  }
</script>

<style scoped>
  .dot-scatter-point {
    cursor: crosshair;
    transition: fill-opacity 80ms;
  }
</style>
