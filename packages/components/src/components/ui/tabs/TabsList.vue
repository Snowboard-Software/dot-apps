<script setup>
  import { TabsList as RekaTabsList } from 'reka-ui'
  import { cn } from '@/lib/utils'

  const props = defineProps({
    class: { type: String, default: '' },
  })
</script>

<template>
  <RekaTabsList
    :class="
      cn(
        'inline-flex h-9 items-center justify-center rounded-[var(--radius,0.5rem)] bg-[hsl(var(--muted))] p-1 text-[hsl(var(--muted-foreground))]',
        props.class
      )
    "
  >
    <slot />
  </RekaTabsList>
</template>
