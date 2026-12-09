<template>
  <div
    v-if="state.trigger"
    id="dot-tooltip"
    ref="floating"
    role="tooltip"
    class="dot-tooltip z-[10000] flex w-max gap-1.5 rounded-xl bg-gray-900 text-left font-[Inter,'Inter_Fallback',sans-serif] text-[12.5px] text-gray-100 opacity-0 shadow-[0_4px_14px_rgb(12_10_9/0.14)] [overflow-wrap:anywhere] [text-wrap:pretty] dark:bg-gray-800 dark:shadow-[0_4px_16px_rgb(0_0_0/0.28),inset_0_1px_0_rgb(255_255_255/0.06)]"
    :class="[
      rich
        ? 'max-w-[min(320px,calc(100vw-16px))] px-[13px] py-2.5 leading-normal'
        : 'max-w-[min(340px,calc(100vw-16px))] px-3 py-1.5 leading-[1.45]',
      { 'pointer-events-none': !state.options.markdown },
    ]"
    :data-side="side"
    :data-open="isPositioned || undefined"
    :data-instant="state.instant || undefined"
    :data-disabled="state.disabled || undefined"
    :style="[floatingStyles, { visibility: middlewareData.hide?.referenceHidden ? 'hidden' : undefined }]"
    @pointerenter="emit('pointerenter')"
    @pointerleave="emit('pointerleave')"
  >
    <Icon
      v-if="icon"
      :icon="icon"
      class="h-[1lh] w-[13px] flex-none -translate-y-[0.1em]"
      :class="state.disabled ? 'text-amber-400' : 'text-gray-400'"
    />
    <div class="min-w-0">
      <div v-if="state.options.title" class="text-13 mb-[3px] font-semibold text-white">
        {{ state.options.title }}
      </div>
      <div
        v-if="state.options.markdown"
        v-dompurify-html:chatMarkdown="state.html"
        class="dot-tooltip__body [&>*+*]:mt-1 [&_a]:text-white [&_code]:rounded [&_code]:bg-white/10 [&_code]:px-1 [&_code]:font-mono [&_code]:text-[0.92em] [&_li+li]:mt-0.5 [&_ol]:list-decimal [&_ol]:pl-4 [&_strong]:font-semibold [&_strong]:text-white [&_ul]:list-disc [&_ul]:pl-4"
      />
      <div v-else class="dot-tooltip__body whitespace-pre-line">{{ state.options.content }}</div>
    </div>
    <div ref="arrowEl" class="absolute size-2 rotate-45 rounded-sm bg-inherit" :style="arrowStyle" />
  </div>
</template>

<script setup>
  import { computed, ref } from 'vue'
  import { Icon } from '@iconify/vue'
  import { arrow, autoUpdate, flip, hide, offset, shift, useFloating } from '@floating-ui/vue'

  const props = defineProps({
    state: { type: Object, required: true },
  })

  const emit = defineEmits(['pointerenter', 'pointerleave'])

  const floating = ref(null)
  const arrowEl = ref(null)

  const { floatingStyles, placement, middlewareData, isPositioned } = useFloating(
    computed(() => props.state.trigger),
    floating,
    {
      open: computed(() => Boolean(props.state.trigger)),
      placement: computed(() => props.state.options?.placement ?? 'top'),
      strategy: 'fixed',
      middleware: [
        offset(8),
        flip({ padding: 8 }),
        shift({ padding: 8 }),
        arrow({ element: arrowEl, padding: 10 }),
        hide(),
      ],
      whileElementsMounted: autoUpdate,
    }
  )

  const side = computed(() => placement.value.split('-')[0])
  const icon = computed(() => (props.state.disabled ? 'lucide:lock' : props.state.options.icon))
  const OPPOSITE = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' }
  const arrowStyle = computed(() => {
    const { x, y } = middlewareData.value.arrow ?? {}
    return { left: x != null ? `${x}px` : '', top: y != null ? `${y}px` : '', [OPPOSITE[side.value]]: '-4px' }
  })
  const rich = computed(() => props.state.options.markdown || Boolean(props.state.options.title))
</script>

<style>
  .dot-tooltip[data-open] {
    opacity: 1;
    animation: dot-tooltip-in var(--duration-fast) var(--ease-out);
  }
  .dot-tooltip[data-open][data-instant] {
    animation: none;
  }
  @keyframes dot-tooltip-in {
    from {
      opacity: 0;
    }
  }
  .dot-tooltip__body {
    max-height: calc(100dvh - 48px);
    overflow: hidden auto;
  }
  :where(.dot-tooltip-trigger) {
    cursor: pointer;
  }
  :where(svg.dot-tooltip-trigger) {
    border-radius: 9999px;
  }
  .dot-tooltip-trigger:focus {
    outline: none;
  }
  .dot-tooltip-trigger:focus-visible {
    outline: 2px solid theme('colors.gold.300');
    outline-offset: 2px;
  }
</style>
