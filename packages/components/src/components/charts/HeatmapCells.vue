<template>
  <g class="dot-heat-cells">
    <template v-for="cell in cells" :key="cell.key">
      <rect
        v-if="!cell.missing"
        :x="cell.x"
        :y="cell.y"
        :width="cell.w"
        :height="cell.h"
        rx="2"
        class="dot-heat-cell"
        :class="{ 'dot-heat-cell--neg': cell.neg }"
        :fill-opacity="cell.opacity"
        :style="cell.fill ? { fill: cell.fill } : undefined"
      />
      <text
        v-if="cell.label"
        :x="cell.x + cell.w / 2"
        :y="cell.y + cell.h / 2"
        text-anchor="middle"
        dominant-baseline="central"
        class="dot-heat-value"
        :class="{ 'dot-heat-value--strong': cell.opacity > 0.55, 'dot-heat-value--neg': cell.neg }"
        :style="cell.ink ? { fill: cell.ink } : undefined"
      >
        {{ cell.label }}
      </text>
    </template>
  </g>
</template>

<script setup>
  /**
   * The grid's cells, kept in their own component so a hover, which only
   * moves the outline and the tooltip in the parent, never re-diffs the
   * thousands of nodes that draw the cells.
   */
  defineProps({
    /** Precomputed by the heatmap: { key, x, y, w, h, opacity, neg, label, missing }. Missing cells may own text without ink. */
    cells: { type: Array, required: true },
  })
</script>

<style scoped>
  .dot-heat-cell {
    fill: hsl(var(--primary, 36 92% 47%));
  }
  .dot-heat-cell--neg {
    fill: hsl(var(--destructive, 0 84% 60%));
  }
  .dot-heat-value {
    font-size: var(--dot-chart-value-size, 11px);
    font-variant-numeric: tabular-nums;
    fill: hsl(var(--foreground, 24 10% 10%));
    pointer-events: none;
  }
  .dot-heat-value--strong {
    fill: var(--primary-btn-text, hsl(var(--primary-foreground, 0 0% 100%)));
  }
  .dot-heat-value--neg.dot-heat-value--strong {
    fill: hsl(var(--destructive-foreground, 0 0% 98%));
  }
</style>
