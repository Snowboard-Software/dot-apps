<script setup>
  import { TabsRoot } from 'reka-ui'
  import { cn } from '@/lib/utils'

  const props = defineProps({
    defaultValue: { type: String, default: undefined },
    modelValue: { type: String, default: undefined },
    class: { type: String, default: '' },
  })

  const emit = defineEmits(['update:modelValue'])
</script>

<template>
  <TabsRoot
    :default-value="defaultValue"
    :model-value="modelValue"
    :class="cn(props.class)"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <slot />
  </TabsRoot>
</template>
