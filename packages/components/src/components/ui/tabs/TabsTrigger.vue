<script setup>
  import { TabsTrigger as RekaTabsTrigger } from 'reka-ui'
  import { cn } from '@/lib/utils'

  const props = defineProps({
    value: { type: String, required: true },
    class: { type: String, default: '' },
    disabled: { type: Boolean, default: false },
  })
</script>

<template>
  <RekaTabsTrigger
    :value="value"
    :disabled="disabled"
    :class="
      cn(
        'motion-press inline-flex items-center justify-center whitespace-nowrap rounded-[calc(var(--radius,0.5rem)_-_4px)] px-3 py-1 text-sm font-medium ring-offset-[hsl(var(--background))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 data-[state=active]:bg-[hsl(var(--background))] data-[state=active]:text-[hsl(var(--foreground))] data-[state=active]:shadow',
        props.class
      )
    "
  >
    <slot />
  </RekaTabsTrigger>
</template>
