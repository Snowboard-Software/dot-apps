<template>
  <!-- One element at the root either way, for the chart's <Transition>: the
       preview's own root is the popover's fragment. -->
  <div v-if="interactive" class="dot-tip-host">
    <ChartInlinePreview
      ref="inline"
      :extension="extension"
      :point="point || readingPoint"
      :x="x"
      :y="y"
      :host="host"
      :label="label"
      :readings-only="!extension?.hasPreview"
      @activate="$emit('activate')"
      @close="$emit('close', $event)"
    >
      <div class="dot-tip-readings"><slot /></div>
    </ChartInlinePreview>
  </div>
  <div
    v-else
    ref="tip"
    class="dot-tip"
    :class="{ 'dot-tip--glide': glide, 'dot-tip--clickable': clickable }"
    :style="style"
    aria-hidden="true"
  >
    <slot />
  </div>
</template>

<script setup>
  import { ref, computed, watch, onUpdated, onBeforeUnmount } from 'vue'
  import ChartInlinePreview from './ChartInlinePreview.vue'
  import { TIP_MAX_W, TIP_PAD_X, TIP_PAD_Y, TIP_LINE_HEIGHT, placeTip } from './tooltipSpec'

  /**
   * A hover card anchored to a point inside its chart frame, beside the marks
   * it describes rather than over them (`placeTip`), and never past the
   * frame's edges. Every chart in the kit shares this one look. It fades in,
   * glides from mark to mark, and fades out when its chart unmounts it inside
   * `<Transition name="dot-tip" type="transition">`. It is what the eye reads:
   * a screen reader hears the same reading once, from the chart's own live
   * region, and never this card's copy of it.
   */
  const props = defineProps({
    strictBounds: { type: Boolean, default: false },
    extension: { type: Object, default: null },
    point: { type: Object, default: null },
    host: { type: Object, default: null },
    label: { type: String, default: 'View details' },
    x: { type: Number, required: true },
    y: { type: Number, required: true },
    frameWidth: { type: Number, required: true },
    frameHeight: { type: Number, required: true },
    /** Distance kept between the anchor and the card. */
    gap: { type: Number, default: 10 },
    /** The box `{x, y, w, h}` of the marks the card describes, which it never covers where it can help it. */
    avoid: { type: Object, default: null },
    /** The sides `placeTip` tries, in order, where its own (above first) is not the one. */
    sides: { type: Array, default: null },
    /** The card may stand past its frame where no side holds it, as a narrow KPI tile's
     *  does, but never past the page: the page's edges in the frame's coordinates,
     *  `{ left, right }`. It keeps its own width there rather than wrap to the room the
     *  frame leaves. */
    loose: { type: Object, default: null },
    /** The card is part of the control it names, as a KPI tile's is of its number: it
     *  takes the pointer, and its owner's listeners (click, pointerenter) reach it. */
    clickable: { type: Boolean, default: false },
  })

  defineEmits(['activate', 'close'])
  const inline = ref(null)
  const oversized = ref(false)
  const interactive = computed(() => !!(props.extension?.hasPreview && props.point) || oversized.value)
  const readingPoint = computed(() => ({ title: props.label }))
  watch(
    () => [props.x, props.y, props.point, props.frameWidth, props.frameHeight],
    () => {
      oversized.value = false
    }
  )
  // The card glides only once it has a place to glide from: on its first
  // frame it is still being measured, and that jump happens unseen, under the
  // appearance delay.
  const glide = ref(false)
  watch(
    () => [props.x, props.y],
    () => {
      glide.value = true
    }
  )
  defineExpose({
    interactive,
    seed: event => inline.value?.seed(event),
    transit: event => inline.value?.transit(event) || false,
    leave: () => inline.value?.leave(),
    cancelLeave: () => inline.value?.cancelLeave(),
    contains: target => inline.value?.contains(target) || false,
    focus: () => inline.value?.focus(),
  })
  const tip = ref(null)
  const size = ref({ w: 160, h: 48 })
  const measure = () => {
    const el = tip.value
    if (!el) return
    const rect = el.getBoundingClientRect()
    if (props.strictBounds && rect.height > Math.min(320, props.frameHeight - 8)) {
      // A long reading is valid data, not a reason to replace the whole chart.
      // Use the existing accessible popover, which can leave the plot's bounds
      // and keeps every field available within the browser viewport.
      oversized.value = true
      return
    }
    // Assign only on a real change: a fresh object per update would re-render
    // into another measure, and Vue has no depth to that loop.
    if (rect.width && rect.height && (rect.width !== size.value.w || rect.height !== size.value.h)) {
      size.value = { w: rect.width, h: rect.height }
    }
  }
  let resize
  // Rich previews have no passive tooltip element. Follow the DOM ref across
  // conditional replacement instead of observing a component instance/null.
  watch(
    tip,
    element => {
      resize?.disconnect()
      if (!(element instanceof Element)) return
      measure()
      if (typeof ResizeObserver !== 'undefined') {
        resize = new ResizeObserver(measure)
        resize.observe(element)
      }
    },
    { flush: 'post' }
  )
  onBeforeUnmount(() => resize?.disconnect())
  onUpdated(measure)

  const style = computed(() => {
    const placed = placeTip({
      ...size.value,
      x: props.x,
      y: props.y,
      frameW: props.frameWidth,
      frameH: props.frameHeight,
      gap: props.gap,
      avoid: props.avoid,
      sides: props.sides,
    })
    const { top } = placed
    // A card past its frame's edge shifts back rather than stand past the page's.
    const left = props.loose
      ? Math.max(props.loose.left, Math.min(placed.left, props.loose.right - size.value.w))
      : placed.left
    // The box the card's own height model spends (`tooltipSpec.js`) is set
    // here rather than declared a second time in the stylesheet: a row
    // budgeted at one height and drawn at another is how a card grows past
    // the chart it belongs to.
    const room = props.loose ? Infinity : props.frameWidth - 8
    return {
      left: `${left}px`,
      top: `${top}px`,
      width: props.loose ? 'max-content' : null,
      maxWidth: `${Math.max(0, Math.min(TIP_MAX_W, room))}px`,
      minWidth: `${Math.max(0, Math.min(128, room))}px`,
      padding: `${TIP_PAD_Y}px ${TIP_PAD_X}px`,
      lineHeight: String(TIP_LINE_HEIGHT),
    }
  })
</script>

<style scoped>
  /* No box of its own: the preview's anchor is placed in the chart's frame. */
  .dot-tip-host {
    display: contents;
  }
  .dot-tip {
    position: absolute;
    z-index: 5;
    min-width: 8rem;
    border-radius: 0.5rem;
    border: 1px solid hsl(var(--border, 24 6% 90%));
    /* Use the floating surface, independent of authored card fills. */
    background: hsl(var(--popover, 0 0% 100%));
    color: hsl(var(--popover-foreground, 24 10% 10%));
    box-shadow: 0 4px 14px rgba(0, 0, 0, 0.08);
    font-size: var(--dot-chart-tooltip-size, 13px);
    pointer-events: none;
    animation: dot-tip-appear 150ms ease-out 65ms both;
  }
  /* A card that is part of its control takes the pointer, until it fades out. */
  .dot-tip--clickable {
    pointer-events: auto;
    cursor: pointer;
  }
  .dot-tip--clickable.dot-tip-leave-active {
    pointer-events: none;
  }
  /* Short enough to follow the pointer rather than trail it. */
  .dot-tip--glide {
    transition:
      left 70ms ease-out,
      top 70ms ease-out;
  }
  /* The fade out runs on `filter`, not `opacity`: the appearance holds its
     opacity once it ends (`both`), and an animated value beats a declared
     one, so an opacity fade never showed. The appearance stops where it
     stands, so a card the pointer left before it had shown fades from that,
     never in. */
  .dot-tip.dot-tip-leave-active {
    animation-play-state: paused;
    transition: filter 100ms var(--ease-out);
  }
  .dot-tip.dot-tip-leave-to {
    filter: opacity(0);
  }
  @keyframes dot-tip-appear {
    from {
      opacity: 0;
      transform: translateY(2px);
    }
    to {
      opacity: 1;
      transform: translateY(0);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .dot-tip,
    .dot-tip.dot-tip-leave-active {
      animation: none;
      transition: none;
    }
  }
  @media print {
    .dot-tip {
      display: none;
    }
  }
  :is(.dot-tip, .dot-tip-readings) :deep(.dot-tip-title) {
    font-weight: 600;
    margin-bottom: 0.2rem;
    overflow-wrap: anywhere;
  }
  :is(.dot-tip, .dot-tip-readings) :deep(.dot-tip-authored) {
    overflow-wrap: anywhere;
  }
  :is(.dot-tip, .dot-tip-readings) :deep(.dot-tip-hint) {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
    margin-top: 6px;
    padding-top: 6px;
    border-top: 1px solid hsl(var(--border, 24 6% 90%));
    font-weight: 500;
    overflow-wrap: anywhere;
  }
  /* A card that only names its action (a KPI tile's) has no readings to rule off. */
  :is(.dot-tip, .dot-tip-readings) :deep(.dot-tip-hint:first-child) {
    margin-top: 0;
    padding-top: 0;
    border-top: 0;
  }
  :is(.dot-tip, .dot-tip-readings) :deep(.dot-tip-row) {
    display: flex;
    justify-content: space-between;
    gap: 1rem;
    color: hsl(var(--muted-foreground, 24 5% 45%));
  }
  :is(.dot-tip, .dot-tip-readings) :deep(.dot-tip-value) {
    color: hsl(var(--popover-foreground, 24 10% 10%));
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  :is(.dot-tip, .dot-tip-readings) :deep(.dot-tip-name) {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    min-width: 0;
  }
  :is(.dot-tip, .dot-tip-readings) :deep(.dot-tip-name-text) {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  :is(.dot-tip, .dot-tip-readings) :deep(.dot-tip-swatch) {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 2px;
  }
  /* What a collapsed band holds: its largest series, one fitted line each,
     then how many more. A reading of the band, never a second legend. An
     undrawn tail's members carry their value here, since nothing else does. */
  :is(.dot-tip, .dot-tip-readings) :deep(.dot-tip-member) {
    display: flex;
    justify-content: space-between;
    gap: 0.75rem;
    padding-left: 0.875rem;
    font-size: var(--dot-chart-tooltip-row-size, 12px);
    color: hsl(var(--muted-foreground, 24 5% 45%));
  }
  :is(.dot-tip, .dot-tip-readings) :deep(.dot-tip-member-name) {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  :is(.dot-tip, .dot-tip-readings) :deep(.dot-tip-member-value) {
    flex: none;
    font-variant-numeric: tabular-nums;
  }
  :is(.dot-tip, .dot-tip-readings) :deep(.dot-tip-member--rest) {
    font-variant-numeric: tabular-nums;
  }
  /* A series that reported nothing at this x is named, never as a value. */
  :is(.dot-tip, .dot-tip-readings) :deep(.dot-tip-row--missing) .dot-tip-value {
    color: hsl(var(--muted-foreground, 24 5% 45%));
    font-weight: 400;
  }
  :is(.dot-tip, .dot-tip-readings) :deep(.dot-tip-row--missing) .dot-tip-swatch {
    opacity: 0.4;
  }
  :is(.dot-tip, .dot-tip-readings) :deep(.dot-tip-row--total) {
    margin-top: 0.2rem;
    padding-top: 0.2rem;
    border-top: 1px solid hsl(var(--border, 24 6% 90%));
    color: hsl(var(--popover-foreground, 24 10% 10%));
  }
  /* The rows the card could not hold: counted, never dropped, a collapsed
     band's own reading, one level out. */
  :is(.dot-tip, .dot-tip-readings) :deep(.dot-tip-row--rest) {
    font-variant-numeric: tabular-nums;
  }
  /* Readings from columns the chart does not plot: a block of their own,
     under the series drawn from them and above the sum of those. */
  :is(.dot-tip, .dot-tip-readings) :deep(.dot-tip-extras) {
    margin-top: 0.2rem;
    padding-top: 0.2rem;
    border-top: 1px solid hsl(var(--border, 24 6% 90%));
  }
  /* What happened at this period (`<markers>`): directly under the title,
     because it is context for every reading below rather than one more
     reading. It is what a folded pill above the plot left out, so it reads in
     the foreground, the answer, not a footnote. */
  :is(.dot-tip, .dot-tip-readings) :deep(.dot-tip-markers) {
    margin-bottom: 0.3rem;
    padding-bottom: 0.25rem;
    border-bottom: 1px solid hsl(var(--border, 24 6% 90%));
  }
  :is(.dot-tip, .dot-tip-readings) :deep(.dot-tip-marker) {
    display: flex;
    justify-content: space-between;
    gap: 0.75rem;
    color: hsl(var(--popover-foreground, 24 10% 10%));
  }
  :is(.dot-tip, .dot-tip-readings) :deep(.dot-tip-marker-name) {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  :is(.dot-tip, .dot-tip-readings) :deep(.dot-tip-marker-kind) {
    flex: none;
    color: hsl(var(--muted-foreground, 24 5% 45%));
  }
  :is(.dot-tip, .dot-tip-readings) :deep(.dot-tip-marker--rest) {
    color: hsl(var(--muted-foreground, 24 5% 45%));
    font-variant-numeric: tabular-nums;
  }
</style>
