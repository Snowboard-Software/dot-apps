<script setup>
  import { TabsContent as RekaTabsContent } from 'reka-ui'
  import { cn } from '@/lib/utils'

  const props = defineProps({
    value: { type: String, required: true },
    class: { type: String, default: '' },
  })
</script>

<template>
  <RekaTabsContent
    :value="value"
    :class="
      cn(
        'mt-2 ring-offset-[hsl(var(--background))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] focus-visible:ring-offset-2',
        props.class
      )
    "
  >
    <slot />
  </RekaTabsContent>
</template>
