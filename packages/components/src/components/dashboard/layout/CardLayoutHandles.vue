<template>
  <component :is="HostComponent" v-if="HostComponent" v-bind="$attrs" :node-id="nodeId" />
  <span v-else style="display: none" />
</template>

<script setup>
  import { computed, inject, unref } from 'vue'
  import { getDotAppsHost } from '@/host'
  import { APP_LAYOUT_EDITOR } from './editorKey'

  defineOptions({ inheritAttrs: false })

  defineProps({
    nodeId: { type: String, default: '' },
  })

  const layoutEditor = inject(APP_LAYOUT_EDITOR, null)
  const HostComponent = computed(
    () => unref(layoutEditor)?.CardLayoutHandles || getDotAppsHost().CardLayoutHandles || null
  )
</script>
