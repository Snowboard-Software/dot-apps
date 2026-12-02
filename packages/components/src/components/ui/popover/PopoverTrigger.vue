<script setup>
  import { PopoverTrigger as RekaPopoverTrigger } from 'reka-ui'

  const props = defineProps({
    asChild: { type: Boolean, default: false },
    class: { type: String, default: '' },
  })
</script>

<template>
  <RekaPopoverTrigger :as-child="asChild" :class="props.class">
    <slot />
  </RekaPopoverTrigger>
</template>
