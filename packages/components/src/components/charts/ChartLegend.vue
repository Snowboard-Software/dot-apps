<template>
  <div
    ref="root"
    class="dot-legend"
    :class="{ 'dot-legend--column': column }"
    :style="toolsRoom"
    role="list"
    :aria-label="`${chartName} series`"
  >
    <div v-for="item in shown" :key="item.id" role="listitem" class="dot-legend-entry">
      <button
        v-if="item.inspect"
        type="button"
        class="dot-legend-item dot-chart-focus"
        :aria-label="item.spoken"
        :aria-expanded="inspecting"
        :aria-controls="inspectId || undefined"
        :title="`Inspect ${item.name}${item.title ? `. ${item.title}` : ''}`"
        @click="emit('inspect', $event)"
        @mouseenter="emit('highlight', item.id)"
        @mouseleave="emit('highlight', null)"
        @focus="emit('highlight', item.id)"
        @blur="emit('highlight', null)"
      >
        <ChartLegendSwatch class="dot-legend-swatch" :item="item" />
        <span class="dot-legend-name">{{ item.text }}</span>
        <span v-if="item.value" class="dot-legend-value">{{ item.value }}</span>
      </button>
      <!-- A static entry cannot be toggled and is never emphasised: a count of
           series nothing is drawn for (no swatch to promise ink, and its title
           names the largest it stands for), or a band a 100% stack's shares
           are measured against, which is drawn and keeps its swatch. The
           swatch's place is held either way, so a wrapped legend's columns
           stay in line. -->
      <span v-else-if="item.static" class="dot-legend-item dot-legend-item--static" :title="item.title">
        <ChartLegendSwatch class="dot-legend-swatch" :item="item" />
        <span class="dot-legend-name">{{ item.text }}</span>
        <span v-if="item.value" class="dot-legend-value">{{ item.value }}</span>
      </span>
      <button
        v-else
        type="button"
        class="dot-legend-item dot-chart-focus"
        :class="{ 'dot-legend-item--hidden': hiddenSet.has(item.id) }"
        :aria-label="item.spoken"
        :aria-pressed="!hiddenSet.has(item.id)"
        :title="item.title ?? (item.text === item.name ? undefined : item.name)"
        @click="toggle(item.id)"
        @mouseenter="emit('highlight', item.id)"
        @mouseleave="emit('highlight', null)"
        @focus="emit('highlight', item.id)"
        @blur="emit('highlight', null)"
      >
        <ChartLegendSwatch class="dot-legend-swatch" :item="item" />
        <span class="dot-legend-name">{{ item.text }}</span>
        <span v-if="item.value" class="dot-legend-value">{{ item.value }}</span>
      </button>
    </div>
    <!-- Said where the entries stop, in every browser: a scroll box's cue
         was a thumb at the far edge, or nothing at all on touch. -->
    <div v-if="folded" role="listitem" class="dot-legend-entry">
      <button
        type="button"
        class="dot-legend-item dot-legend-more dot-chart-focus"
        :aria-expanded="expanded"
        data-test="chart-legend-more"
        @click="expanded = !expanded"
      >
        {{ expanded ? 'Show fewer' : `Show all ${items.length}` }}
      </button>
    </div>
  </div>
</template>

<script setup>
  import { computed, inject, ref, watchEffect } from 'vue'
  import { fitLabel, measureText } from './textMeasure'
  import { useChartTypography } from './chartTypography'
  import { useElementSize } from './useElementSize'
  import ChartLegendSwatch from './ChartLegendSwatch.vue'
  import { CHART_TOOLS_ROW } from './chartToolbar'
  import { CHART_NAME } from './chartProps'

  /**
   * One row above the plot naming the series: a swatch in the series' colour
   * (a square for bars and pie slices, a 14px line carrying the series' dash
   * for lines) and the name fitted to `nameMax` with the full name in a
   * `title`. An item may carry a reading of its own after the name, a pie
   * slice's share, right-aligned, so a column of them reads as a column of
   * numbers. Click toggles the series, hover or focus asks the chart to
   * emphasise it. Every item is a button, so the keyboard reaches it. A series
   * is identified by its `key` (its name when it has none), so two columns
   * that humanise to one name stay two series; the name is display only.
   *
   * A dense legend, more than twenty entries, shows the ones that fit in
   * `maxRows` rows and a `Show all N` button after them, rather than a box
   * that scrolls: the button says where the key stops, and the keyboard
   * crosses the rows it shows rather than every entry before the chart.
   */
  const props = defineProps({
    /**
     * `{ name, key?, color, shape: 'square' | 'line', dash?, value? }` per
     * series, or `{ name, static: true, title, color? }` for an entry that
     * cannot be toggled: series the chart did not draw (a ranked-away tail,
     * with no colour and so no swatch), or a band the rest of the chart is
     * measured against (a 100% stack's summed tail, which keeps its swatch).
     */
    items: { type: Array, required: true },
    /** Keys currently hidden; an Array or a Set. */
    hidden: { type: [Array, Set], default: () => [] },
    /** One item per line with its reading right-aligned: a legend standing beside a chart rather than above it. */
    column: { type: Boolean, default: false },
    /** Pixels a name may take before it is fitted with an ellipsis. */
    nameMax: { type: Number, default: 160 },
    chartName: { type: String, default: CHART_NAME },
    inspecting: { type: Boolean, default: false },
    inspectId: { type: String, default: '' },
    /** Rows a dense legend shows before its `Show all`; `Infinity` lists every entry, as a list of members must. */
    maxRows: { type: Number, default: 4 },
    /** This legend is its chart's first row, which holds a card's floating tools when it has no heading. */
    holdsTools: { type: Boolean, default: false },
  })
  const emit = defineEmits(['update:hidden', 'highlight', 'inspect'])

  // The name is fitted in the font it is drawn in, the theme's, at the
  // kit's legend size, so a serif theme never cuts a name that fits.
  const chartText = useChartTypography()

  // The tools stand at the end of the first row: the entries wrap short of
  // them, and the row is as tall as they are, its entries centred on them.
  const toolsRow = inject(CHART_TOOLS_ROW, null)
  watchEffect(onCleanup => {
    if (props.holdsTools && toolsRow) onCleanup(toolsRow.hold())
  })
  const toolsRoom = computed(() => {
    const inset = props.holdsTools ? toolsRow?.inset.value : null
    // As tall as the tools plus the legend's own bottom pad, read from the one
    // custom property the stylesheet pads with, so the two never drift.
    return inset
      ? { paddingRight: `${inset.width + 8}px`, minHeight: `calc(${inset.height}px + var(--dot-legend-pad))` }
      : null
  })

  const hiddenSet = computed(() => new Set(props.hidden))
  // A button is named for its whole series and its reading, apart: the drawn
  // name may be cut to fit, and the two spans run together read aloud.
  const fitted = computed(() =>
    props.items.map(item => ({
      ...item,
      id: item.key ?? item.name,
      text: fitLabel(item.name, props.nameMax, chartText.value.font.legend),
      spoken: item.value ? `${item.name}, ${item.value}` : item.name,
    }))
  )

  // How many entries fill `maxRows` rows, laid as the flex row wraps them: a
  // swatch, its 6px gap and the name, then the reading after 8px, with 12px
  // between entries (the stylesheet's own `gap`). A legend not yet measured
  // shows every entry rather than guessing at its width.
  const DENSE = 20
  const root = ref(null)
  const { width } = useElementSize(root)
  const expanded = ref(false)
  const fit = computed(() => {
    const items = fitted.value
    if (items.length <= DENSE || !Number.isFinite(props.maxRows)) return items.length
    if (props.column) return Math.min(items.length, props.maxRows)
    if (!width.value) return items.length
    const font = chartText.value.font.legend
    let rows = 1
    let x = 0
    for (const [i, item] of items.entries()) {
      const w = 14 + 6 + measureText(item.text, font) + (item.value ? 8 + measureText(item.value, font) : 0)
      if (x && x + 12 + w > width.value) {
        if (++rows > props.maxRows) return i
        x = w
      } else x += (x ? 12 : 0) + w
    }
    return items.length
  })
  const folded = computed(() => fit.value < fitted.value.length)
  const shown = computed(() => (folded.value && !expanded.value ? fitted.value.slice(0, fit.value) : fitted.value))

  function toggle(id) {
    const next = new Set(hiddenSet.value)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    emit('update:hidden', [...next])
  }
</script>

<style scoped>
  .dot-legend-entry {
    display: contents;
  }
  .dot-legend {
    --dot-legend-pad: 0.375rem;
    display: flex;
    flex-wrap: wrap;
    gap: 0.125rem 0.75rem;
    padding: 0 0 var(--dot-legend-pad);
    font-size: var(--dot-chart-legend-size, 12px);
    line-height: 1.2;
    color: hsl(var(--muted-foreground, 24 5% 45%));
  }
  .dot-legend--column {
    flex-direction: column;
    flex-wrap: nowrap;
    align-items: stretch;
    gap: 0.25rem 0;
    padding: 0;
  }
  .dot-legend-item {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    padding: 0.125rem 0.25rem;
    margin: 0 -0.25rem;
    border-radius: 0.25rem;
    cursor: pointer;
    color: inherit;
    background: none;
    border: 0;
    font: inherit;
    white-space: nowrap;
  }
  .dot-legend-item:hover,
  .dot-legend-item:focus-visible {
    color: hsl(var(--foreground, 24 10% 10%));
  }
  /* A count the reader cannot act on: quiet, and it does not light up on hover. */
  .dot-legend-item--static,
  .dot-legend-item--static:hover {
    cursor: default;
    color: hsl(var(--muted-foreground, 24 5% 45%));
  }
  .dot-legend-more,
  .dot-legend-more:hover {
    color: hsl(var(--foreground, 24 10% 10%));
    font-weight: 500;
  }
  .dot-legend-swatch {
    flex: none;
    display: block;
  }
  .dot-legend-value {
    margin-left: auto;
    padding-left: 0.5rem;
    font-variant-numeric: tabular-nums;
  }
  .dot-legend-item--hidden .dot-legend-swatch {
    opacity: 0.35;
  }
  .dot-legend-item--hidden .dot-legend-name,
  .dot-legend-item--hidden .dot-legend-value {
    text-decoration: line-through;
    opacity: 0.6;
  }
</style>
