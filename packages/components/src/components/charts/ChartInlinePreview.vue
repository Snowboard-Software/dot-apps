<template>
  <Popover :open="true" @update:open="close">
    <PopoverAnchor as-child>
      <span class="dot-inline-anchor" :style="{ left: `${x}px`, top: `${y}px` }" />
    </PopoverAnchor>
    <PopoverContent
      side="top"
      :side-offset="10"
      :collision-padding="12"
      align="center"
      class="dot-inline-preview"
      :class="{ dark: theme.dark }"
      :style="theme.themeStyle"
      :aria-label="point.title || 'Chart preview'"
      @open-auto-focus.prevent
      @close-auto-focus.prevent
      @pointerenter="cancelLeave"
      @pointermove="pointerMoved"
      @pointerleave="pointerLeft"
      @focusin="cancelLeave"
      @focusout="leave"
      @escape-key-down="close(true)"
      @interact-outside="outside"
    >
      <div ref="body" class="dot-inline-body" tabindex="-1" @keydown.esc.prevent.stop="close(true)">
        <slot />
        <template v-if="content">
          <p v-if="content.title" class="font-medium">{{ content.title }}</p>
          <p v-if="content.description" class="dot-inline-description">{{ content.description }}</p>
          <NativeChart v-if="content.chart" :attrs="chartAttrs" :dataset="{ rows: content.chart.rows }" />
          <div v-if="content.actions?.length" class="dot-inline-actions">
            <Button
              v-for="(action, index) in content.actions"
              :key="index"
              variant="outline"
              size="sm"
              :disabled="busy"
              @click="run(action)"
            >
              {{ action.label }}
            </Button>
          </div>
          <p v-if="actionError" role="alert">Unable to open details. Please try again.</p>
        </template>
        <Button v-if="!readingsOnly" variant="ghost" size="sm" class="dot-inline-open" @click="emit('activate')">
          {{ label }}
        </Button>
      </div>
    </PopoverContent>
  </Popover>
</template>
<script setup>
  import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
  import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
  import Button from '@/components/ui/button/Button.vue'
  import { chartDetailTheme } from './chartDetailTheme'
  import { isTouch } from './chartPointer'
  const NativeChart = defineAsyncComponent(() => import('./NativeChart.vue'))
  const props = defineProps({
    extension: { type: Object, default: null },
    readingsOnly: { type: Boolean, default: false },
    point: { type: Object, required: true },
    x: { type: Number, default: 0 },
    y: { type: Number, default: 0 },
    host: { type: Object, default: null },
    label: { type: String, default: 'View details' },
  })
  const emit = defineEmits(['close', 'activate'])
  const body = ref(null)
  const theme = shallowRef({ themeStyle: {}, dark: false })
  onMounted(() => {
    if (props.host) theme.value = chartDetailTheme(props.host)
  })
  const result = computed(() => {
    void props.extension?.revision
    return props.extension?.preview(props.point)
  })
  // A preview chart with no rows is not drawn: "Nothing to draw" under the
  // preview's title told the reader less than the readings above it. With
  // nothing else to show, the preview is left out and the readings stand alone.
  const content = computed(() => {
    const ready = result.value?.status === 'ready' ? result.value.content : null
    if (!ready?.chart || ready.chart.rows?.length) return ready
    return ready.description || ready.actions?.length ? { ...ready, chart: null } : null
  })
  const chartAttrs = computed(() => {
    const attrs = { ...content.value?.chart }
    delete attrs.rows
    delete attrs.onSelect
    delete attrs.drillLabel
    return { ...attrs, id: undefined, facet: undefined, controls: 'false', height: 180 }
  })
  let timer,
    previousPointer,
    controller = new AbortController()
  const busy = ref(false),
    actionError = ref(false)
  function cancelLeave() {
    clearTimeout(timer)
  }
  function close(restoreFocus = false) {
    cancelLeave()
    emit('close', restoreFocus === true)
  }
  function leave() {
    cancelLeave()
    timer = setTimeout(() => {
      if (!body.value?.contains(document.activeElement)) close()
    }, 220)
  }
  // Only a pointer that moved in the preview leaves it. One resting where the
  // preview opens (from the keyboard, or a parked mouse) is entered and left
  // as the preview appears and moves on with each key, and a finger fires
  // pointerleave as it lifts: neither is a reader walking away.
  let pointerInside = false
  function pointerMoved() {
    pointerInside = true
  }
  function pointerLeft(event) {
    if (pointerInside && !isTouch(event)) leave()
  }
  watch(
    () => [props.x, props.y],
    () => {
      pointerInside = false
    }
  )
  function outside(event) {
    if (props.host?.contains(event.target)) event.preventDefault()
  }
  function contains(target) {
    return !!body.value?.contains(target)
  }
  function focus() {
    ;(body.value?.querySelector('button:not([disabled])') || body.value)?.focus()
  }
  // A triangular transit corridor to the nearest edge of the floating card.
  // Crossing adjacent marks on the way to its actions must not replace the point.
  function seed(event) {
    previousPointer = { x: event.clientX, y: event.clientY }
  }
  function transit(event) {
    const p = { x: event.clientX, y: event.clientY },
      box = body.value?.getBoundingClientRect()
    if (!box) {
      previousPointer = p
      return false
    }
    if (contains(event.target)) {
      cancelLeave()
      return true
    }
    if (previousPointer) {
      const o = previousPointer
      const edge = p.y < box.top ? box.top : p.y > box.bottom ? box.bottom : null
      const vertical = edge !== null
      const a = vertical ? { x: box.left - 8, y: edge } : { x: p.x < box.left ? box.left : box.right, y: box.top - 8 }
      const b = vertical ? { x: box.right + 8, y: edge } : { x: a.x, y: box.bottom + 8 }
      const cross = (v, w, z) => (v.x - z.x) * (w.y - z.y) - (w.x - z.x) * (v.y - z.y)
      const signs = [cross(p, o, a), cross(p, a, b), cross(p, b, o)]
      if ((signs.every(v => v >= 0) || signs.every(v => v <= 0)) && Math.hypot(p.x - o.x, p.y - o.y) > 0) {
        cancelLeave()
        return true
      }
    }
    previousPointer = p
    return false
  }
  async function run(action) {
    if (busy.value) return
    busy.value = true
    actionError.value = false
    const current = controller
    const success = await props.extension.run(action, { signal: current.signal })
    if (current !== controller || current.signal.aborted) return
    busy.value = false
    actionError.value = !success
  }
  watch(
    () => props.point,
    () => {
      controller.abort()
      controller = new AbortController()
      busy.value = false
      actionError.value = false
    }
  )
  onBeforeUnmount(() => {
    cancelLeave()
    controller.abort()
  })
  defineExpose({ seed, transit, leave, cancelLeave, contains, focus })
</script>
<style>
  .dot-inline-anchor {
    position: absolute;
    width: 1px;
    height: 1px;
    pointer-events: none;
  }
  .dot-inline-preview {
    z-index: 11000;
    width: min(24rem, calc(100vw - 24px));
    max-width: var(--reka-popper-available-width);
    /* Let the shared Popover choose the side with room before limiting a
       preview. Capping to the current side's available height prevented a
       tall preview from flipping below a point near the chart's top. */
    max-height: min(28rem, calc(100vh - 24px));
    overflow: auto;
    font-size: var(--dot-chart-tooltip-size, 13px);
  }
  .dot-inline-body {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  .dot-inline-preview[role='dialog'][data-state='open'] {
    animation: dot-preview-appear 150ms var(--ease-out) 65ms both;
  }
  @keyframes dot-preview-appear {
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
    .dot-inline-preview[role='dialog'][data-state] {
      animation: none;
    }
  }
  .dot-inline-description {
    color: hsl(var(--muted-foreground));
    font-size: 12px;
  }
  .dot-inline-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
  }
  .dot-inline-preview .dot-tip-readings .dot-tip-hint {
    display: none;
  }
  .dot-inline-preview .dot-tip-row {
    display: flex;
    justify-content: space-between;
    gap: 1rem;
  }
  .dot-inline-preview .dot-tip-value {
    font-variant-numeric: tabular-nums;
  }
  .dot-inline-open {
    align-self: start;
  }
  @media print {
    .dot-inline-preview,
    .dot-inline-anchor {
      display: none !important;
    }
  }
</style>
