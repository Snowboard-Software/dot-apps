<template>
  <!-- A hanging label stacks its lines down from its top; a central one
       (a horizontal chart's row) centres them on its row. -->
  <text
    v-for="label in labels"
    :key="label.key"
    :x="label.x"
    :y="label.y"
    :text-anchor="label.anchor"
    :dominant-baseline="label.baseline"
    :transform="label.rotate ? `rotate(-45 ${label.x} ${label.y})` : undefined"
    :visibility="label.underCount ? 'hidden' : undefined"
    :data-under-count="label.underCount ? '' : undefined"
    class="dot-axis-label"
    :class="{ 'dot-axis-label--tick': label.tick, 'dot-axis-label--active': active != null && active === label.xi }"
  >
    <title v-if="label.full !== label.text">{{ label.full }}</title>
    <template v-if="label.lines">
      <tspan
        v-for="(line, index) in label.lines"
        :key="index"
        :x="label.x"
        :y="label.y + (index - (label.baseline === 'hanging' ? 0 : (label.lines.length - 1) / 2)) * label.lineHeight"
      >
        {{ spaced(label, index) }}
      </tspan>
    </template>
    <template v-else>{{ label.text }}</template>
  </text>
</template>

<script setup>
  /**
   * The names along a category axis, as a shell's layout placed them
   * (`planCategoryLabels`, or a horizontal chart's label column): straight,
   * wrapped or turned, the full name in a `<title>` wherever it was cut. A
   * numeric category axis' ticks (`tick: true`) print in the value axes' type.
   * One the count of what had no room stands on (`underCount`) is hidden.
   */
  defineProps({
    labels: { type: Array, required: true },
    /** The category the reader is on, drawn in the foreground ink. */
    active: { type: Number, default: null },
  })
  // A wrapped name keeps the space between its lines, so it reads, and is
  // copied, as one name. Under an end anchor the space opens the next line:
  // closing the line before, it would stand that line a space short of x.
  const spaced = (label, index) => {
    const line = label.lines[index]
    if (label.anchor === 'end') return index ? ` ${line}` : line
    return index < label.lines.length - 1 ? `${line} ` : line
  }
</script>

<style scoped>
  .dot-axis-label {
    font-size: var(--dot-chart-label-size, 12px);
    fill: hsl(var(--muted-foreground, 24 5% 45%));
    pointer-events: none;
  }
  .dot-axis-label--tick {
    font-size: var(--dot-chart-tick-size, 11px);
  }
  .dot-axis-label--active {
    fill: hsl(var(--foreground, 24 10% 10%));
    font-weight: 600;
  }
</style>
