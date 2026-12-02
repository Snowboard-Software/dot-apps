<template>
  <span class="dot-editable-text-stub">{{ value }}</span>
</template>

<script setup>
  defineProps({
    value: { type: String, default: '' },
    label: { type: String, default: '' },
  })
  defineEmits(['commit', 'cancel'])
</script>
