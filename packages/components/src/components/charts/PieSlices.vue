<template>
  <g class="dot-pie-slices">
    <template v-for="m in marks" :key="m.key">
      <path :d="m.d" :transform="m.transform" class="dot-pie-slice" :style="{ fill: m.color }" />
      <polyline v-if="m.leader" :points="m.leader" class="dot-pie-leader" />
      <text
        v-if="m.label"
        :x="m.label.x"
        :y="m.label.y"
        :text-anchor="m.label.anchor"
        dominant-baseline="central"
        class="dot-pie-value"
        :class="{ 'dot-pie-value--inside': m.label.inside }"
        :style="m.label.inside ? { '--dot-slice-ink': m.label.ink } : undefined"
      >
        {{ m.label.text }}
      </text>
    </template>
  </g>
</template>

<script setup>
  /**
   * The slices, their share labels and the leaders that reach the ones sitting
   * outside, kept in their own component so a hover, which dims this group
   * and redraws the one slice under the pointer in the chart's own layer,
   * never re-diffs the paths. Like `HeatmapCells` and `BarMarks`: everything
   * here is precomputed by the chart's layout.
   *
   * Every fill goes through `style`, never a `fill` attribute: a lone slice's
   * colour is `hsl(var(--primary))`, which resolves only in CSS. (That note
   * lives here rather than in the template because a comment inside the
   * exported SVG must not contain two dashes.)
   *
   * An inside reading's ink arrives as a custom property rather than a fill of
   * its own, because the ring's emphasis has to be able to re-point it: the
   * ink `inkOn` chose was chosen for a fill at full strength, and a dimmed
   * slice is a wash the card shows through. `PieChart` owns that rule.
   */
  defineProps({
    /** `{ key, d, color, label: { x, y, anchor, text, inside, ink } | null, leader }` per slice. */
    marks: { type: Array, required: true },
  })
</script>

<style scoped>
  .dot-pie-slice {
    transition: fill-opacity 0.15s;
  }
  .dot-pie-leader {
    fill: none;
    stroke: hsl(var(--muted-foreground, 24 5% 45%));
    stroke-width: 1;
    pointer-events: none;
  }
  .dot-pie-value {
    font-size: var(--dot-chart-value-size, 11px);
    font-variant-numeric: tabular-nums;
    fill: hsl(var(--muted-foreground, 24 5% 45%));
    pointer-events: none;
  }
  .dot-pie-value--inside {
    font-weight: 600;
    fill: var(--dot-slice-ink, hsl(var(--foreground, 24 10% 10%)));
  }
</style>
