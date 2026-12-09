<template>
  <component
    :is="HostComponent"
    v-if="HostComponent"
    v-bind="$attrs"
    :value="value"
    :label="label"
    @commit="$emit('commit', $event)"
    @cancel="$emit('cancel')"
  />
  <span v-else class="dot-editable-text-stub">{{ value }}</span>
</template>

<script setup>
  import { computed, inject, unref } from 'vue'
  import { getDotAppsHost } from '@/host'
  import { APP_LAYOUT_EDITOR } from './editorKey'

  defineOptions({ inheritAttrs: false })

  defineProps({
    value: { type: String, default: '' },
    label: { type: String, default: '' },
  })
  defineEmits(['commit', 'cancel'])

  const layoutEditor = inject(APP_LAYOUT_EDITOR, null)
  const HostComponent = computed(() => unref(layoutEditor)?.EditableText || getDotAppsHost().EditableText || null)
</script>
