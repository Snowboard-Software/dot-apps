<template>
  <!-- Labels the placement pass could not fit: the count stands where the
       labels are and names every one of them, since a label that vanishes
       without a trace is worse than one that never claimed the room. -->
  <g v-if="mark" class="dot-annot-shed" data-test="chart-shed-count">
    <title>{{ mark.title }}</title>
    <rect :x="mark.x" :y="mark.y" :width="mark.w" :height="mark.h" rx="4" class="dot-annot-shed-pill" />
    <text
      :x="mark.x + mark.w / 2"
      :y="mark.y + mark.h / 2"
      text-anchor="middle"
      dominant-baseline="central"
      class="dot-annot-shed-text"
    >
      {{ mark.text }}
    </text>
  </g>
</template>

<script setup>
  /** The `shedMark` of `useAnnotationLayout`: `{ x, y, w, h, text, title }`, or null. */
  defineProps({ mark: { type: Object, default: null } })
</script>

<style scoped>
  /* Quiet, like a tick, since it is the chart admitting a limit rather than a
     reading of its own. */
  .dot-annot-shed-pill {
    fill: var(--dot-card-bg, hsl(var(--card, 0 0% 100%)));
    stroke: hsl(var(--muted-foreground, 24 5% 45%));
    stroke-opacity: 0.5;
    stroke-width: 1;
  }
  .dot-annot-shed-text {
    font-size: var(--dot-chart-annotation-size, 11px);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    fill: hsl(var(--muted-foreground, 24 5% 45%));
    pointer-events: none;
  }
</style>
