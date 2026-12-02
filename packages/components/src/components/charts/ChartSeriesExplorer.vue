<template>
  <span ref="origin" class="hidden" aria-hidden="true" />
  <Popover :open="true" @update:open="open => !open && emit('close', false)">
    <PopoverAnchor :reference="reference" as-child>
      <span class="hidden" aria-hidden="true" />
    </PopoverAnchor>
    <PopoverContent
      :id="id"
      align="start"
      :side="isMobile ? 'bottom' : side"
      :side-offset="8"
      :collision-padding="12"
      class="dot-other-inspector"
      :class="{ dark }"
      :style="themeStyle"
      :aria-label="heading"
      data-test="chart-other-inspector"
      @close-auto-focus.prevent
      @interact-outside="event => anchor?.contains(event.target) && event.preventDefault()"
      @escape-key-down.prevent.stop="emit('close', true)"
    >
      <div class="dot-other-heading">
        <div>
          <h3>{{ heading }}</h3>
          <p v-if="showPeriod && hasPoint">{{ periodLabel(xs[index]) }}</p>
          <p v-else-if="contextLabel">{{ contextLabel }}</p>
        </div>
        <Button
          variant="ghost"
          size="icon"
          class="dot-other-close"
          aria-label="Close Other"
          @click="emit('close', true)"
        >
          <Icon icon="lucide:x" class="size-4" />
        </Button>
      </div>
      <ChartSeriesReadings
        :series="series"
        :xs="xs"
        :index="index"
        :fmt="fmt"
        :currency="currency"
        :right-fmt="rightFmt"
        :right-currency="rightCurrency"
        :percent="percent"
        :title="heading"
      />
    </PopoverContent>
  </Popover>
</template>

<script setup>
  import { computed, defineAsyncComponent, h, onMounted, ref } from 'vue'
  import { Icon } from '@iconify/vue'
  import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
  import Button from '@/components/ui/button/Button.vue'
  import { formatPeriod } from './format'
  import { useIsMobile } from '@/composables/useIsMobile'
  import { chartDetailTheme } from './chartDetailTheme'

  // Mount the shared popover immediately so Escape and outside dismissal work
  // even while the optional value readout is still downloading.
  const ChartSeriesReadings = defineAsyncComponent({
    loader: () => import('./ChartSeriesReadings.vue'),
    delay: 0,
    loadingComponent: {
      setup: () => () => h('p', { role: 'status', class: 'dot-other-caption' }, 'Loading members…'),
    },
  })

  const props = defineProps({
    id: { type: String, default: '' },
    /** What opened the list: a press on it toggles the list rather than dismissing it. */
    anchor: { type: Object, default: null },
    /**
     * Where the list opens from its anchor, with its heading in line with
     * what was clicked: below an entry of a legend above the plot, beside an
     * entry of a legend standing in a column, so the entries stay in view.
     */
    side: { type: String, default: 'bottom' },
    /** A point `{x, y}` inside the anchor to open from instead of its box: the slice clicked, not the whole ring. */
    at: { type: Object, default: null },
    series: { type: Array, required: true },
    xs: { type: Array, default: () => [] },
    index: { type: Number, default: null },
    timeX: { type: Boolean, default: false },
    xGrain: { type: String, default: '' },
    fmt: { type: String, default: '' },
    currency: { type: String, default: '' },
    rightFmt: { type: String, default: '' },
    rightCurrency: { type: String, default: '' },
    title: { type: String, default: 'Inside Other' },
    percent: { type: Boolean, default: false },
    showPeriod: { type: Boolean, default: true },
    contextLabel: { type: String, default: '' },
  })
  const emit = defineEmits(['close'])
  const { isMobile } = useIsMobile()
  const origin = ref(null)
  const themeStyle = ref({})
  const dark = ref(false)
  onMounted(() => {
    const theme = chartDetailTheme(origin.value)
    themeStyle.value = theme.themeStyle
    dark.value = theme.dark
  })
  // floating-ui places against anything with a box, so a point inside the
  // anchor is a box of no size, read from the anchor wherever it has moved.
  const reference = computed(() => {
    const { anchor, at } = props
    if (!anchor || !at) return anchor
    return {
      contextElement: anchor,
      getBoundingClientRect() {
        const box = anchor.getBoundingClientRect()
        return new DOMRect(box.left + at.x, box.top + at.y, 0, 0)
      },
    }
  })
  const heading = computed(() => (props.title === 'Inside Other' ? `Other (${props.series.length})` : props.title))
  const hasPoint = computed(() => Number.isInteger(props.index) && props.index >= 0 && props.index < props.xs.length)
  const periodLabel = value =>
    props.timeX ? formatPeriod(value, props.xGrain || 'day', { full: true }) : String(value)
</script>

<style>
  .dot-other-inspector {
    z-index: 11000;
    width: min(21rem, calc(100vw - 24px));
    max-width: var(--reka-popper-available-width);
    max-height: var(--reka-popper-available-height);
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    padding: 0.875rem;
  }
  .dot-other-heading {
    display: flex;
    justify-content: space-between;
    gap: 0.5rem;
    flex: none;
  }
  .dot-other-close {
    flex: none;
    width: 1.5rem;
    height: 1.5rem;
  }
  .dot-other-close > svg {
    flex: none;
  }
  .dot-other-heading h3 {
    font-size: 13px;
    font-weight: 600;
  }
  .dot-other-heading p,
  .dot-other-caption,
  .dot-other-axis {
    font-size: 12px;
    color: hsl(var(--muted-foreground));
  }
  .dot-other-readings {
    min-height: 0;
    overflow: auto;
    max-height: 28rem;
    overscroll-behavior: contain;
  }
  .dot-other-search {
    flex: none;
    height: 2rem;
    font-size: 12px;
  }
  .dot-other-axis {
    margin-bottom: 0.375rem;
  }
  .dot-other-readings > div + div {
    margin-top: 0.75rem;
  }
  .dot-other-readings .dot-legend {
    gap: 0.375rem;
  }
  /* The list exists to show these names, so a long one wraps in the panel
     rather than being cut to a fixed width. */
  .dot-other-readings .dot-legend-item {
    display: flex;
    align-items: baseline;
    margin: 0;
    text-align: left;
    white-space: normal;
  }
  .dot-other-readings .dot-legend-name {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .dot-other-readings .dot-legend-swatch {
    display: none;
  }
  .dot-other-readings .dot-legend-value {
    flex: none;
    white-space: nowrap;
    color: hsl(var(--popover-foreground));
  }
  @media print {
    .dot-other-inspector {
      display: none !important;
    }
  }
</style>
