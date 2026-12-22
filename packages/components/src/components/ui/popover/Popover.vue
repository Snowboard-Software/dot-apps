<script setup>
  import { PopoverRoot } from 'reka-ui'

  // eslint-disable-next-line no-unused-vars
  const props = defineProps({
    defaultOpen: { type: Boolean, default: false },
    open: { type: Boolean, default: undefined },
    // Modal: while open, the page under it takes no clicks, so the tap that closes it on a
    // phone does not also open what it lands on.
    modal: { type: Boolean, default: false },
  })

  const emit = defineEmits(['update:open'])
</script>

<template>
  <PopoverRoot :default-open="defaultOpen" :open="open" :modal="modal" @update:open="emit('update:open', $event)">
    <slot />
  </PopoverRoot>
</template>
