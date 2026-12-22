<script setup>
  import { useAttrs } from 'vue'
  import { PopoverContent as RekaPopoverContent, PopoverPortal } from 'reka-ui'
  import { cn } from '@/lib/utils'

  defineOptions({ inheritAttrs: false })
  const attrs = useAttrs()

  const props = defineProps({
    class: { type: String, default: '' },
    align: { type: String, default: 'center' },
    sideOffset: { type: Number, default: 4 },
    side: { type: String, default: 'bottom' },
    disablePortal: { type: Boolean, default: false },
  })

  // Forward reka-ui's lifecycle events so callers can e.g. preventDefault on
  // openAutoFocus to keep the popover from stealing + selecting input text.
  const emit = defineEmits([
    'openAutoFocus',
    'closeAutoFocus',
    'escapeKeyDown',
    'pointerDownOutside',
    'focusOutside',
    'interactOutside',
  ])
</script>

<template>
  <!-- When disablePortal, render inline (inherits scoped CSS vars).
       Otherwise use portal (renders at body level). -->
  <component :is="disablePortal ? 'div' : PopoverPortal">
    <RekaPopoverContent
      v-bind="attrs"
      :align="align"
      :side-offset="sideOffset"
      :side="side"
      :class="
        cn(
          // In dark mode a floating panel takes a fill one step above the page, and a stronger edge.
          // Inside a themed app (.dot-themed) the fill follows its card and the edge its border.
          'motion-floating z-50 w-72 border border-line bg-white p-4 text-[hsl(var(--popover-foreground))] shadow-md outline-none dark:border-line-strong dark:bg-gray-900 [.dot-themed_&]:border-[hsl(var(--border))]',
          props.class
        )
      "
      style="border-radius: var(--radius, 0.5rem); transform-origin: var(--reka-popper-transform-origin)"
      @open-auto-focus="emit('openAutoFocus', $event)"
      @close-auto-focus="emit('closeAutoFocus', $event)"
      @escape-key-down="emit('escapeKeyDown', $event)"
      @pointer-down-outside="emit('pointerDownOutside', $event)"
      @focus-outside="emit('focusOutside', $event)"
      @interact-outside="emit('interactOutside', $event)"
    >
      <slot />
    </RekaPopoverContent>
  </component>
</template>
