<script setup>
  import { SelectValue as RekaSelectValue } from 'reka-ui'

  // eslint-disable-next-line no-unused-vars
  const props = defineProps({
    placeholder: { type: String, default: '' },
  })
</script>

<template>
  <RekaSelectValue :placeholder="placeholder">
    <slot />
  </RekaSelectValue>
</template>
