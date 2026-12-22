<script setup>
  import { SelectContent as RekaSelectContent, SelectViewport, SelectPortal } from 'reka-ui'
  import { cn } from '@/lib/utils'

  const props = defineProps({
    class: { type: String, default: '' },
    position: { type: String, default: 'popper' },
    side: { type: String, default: 'bottom' },
    sideOffset: { type: Number, default: 8 },
    disablePortal: { type: Boolean, default: false },
  })
</script>

<template>
  <component :is="disablePortal ? 'div' : SelectPortal">
    <RekaSelectContent
      :position="position"
      :side="side"
      :side-offset="sideOffset"
      :class="
        cn(
          'motion-floating relative z-50 max-h-96 min-w-32 overflow-hidden rounded-md border border-line bg-white text-[hsl(var(--popover-foreground))] shadow-md dark:border-line-strong dark:bg-gray-900 [.dot-themed_&]:border-[hsl(var(--border))]',
          props.class
        )
      "
      :style="{ transformOrigin: 'var(--reka-select-content-transform-origin)' }"
    >
      <SelectViewport
        :class="
          cn(
            'p-1',
            position === 'popper'
              ? 'h-[var(--reka-select-trigger-height)] w-full min-w-[var(--reka-select-trigger-width)]'
              : ''
          )
        "
      >
        <slot />
      </SelectViewport>
    </RekaSelectContent>
  </component>
</template>
