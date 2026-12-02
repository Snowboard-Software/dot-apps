<script setup>
  import { PopoverRoot } from 'reka-ui'

  // eslint-disable-next-line no-unused-vars
  const props = defineProps({
    defaultOpen: { type: Boolean, default: false },
    open: { type: Boolean, default: undefined },
  })

  const emit = defineEmits(['update:open'])
</script>

<template>
  <PopoverRoot :default-open="defaultOpen" :open="open" @update:open="emit('update:open', $event)">
    <slot />
  </PopoverRoot>
</template>
