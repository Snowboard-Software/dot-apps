<template>
  <tbody class="table-body">
    <tr>
      <td :colspan="colspan" class="px-6 py-16 text-center">
        <div class="mx-auto flex max-w-md flex-col items-center justify-center gap-2 text-gray-500 dark:text-gray-400">
          <Icon v-if="icon" :icon="icon" class="mb-1 h-8 w-8 text-gray-300 dark:text-gray-600" />
          <p class="text-sm font-medium text-gray-600 dark:text-gray-300">{{ title }}</p>
          <p v-if="description" class="text-sm">{{ description }}</p>
          <div v-if="$slots.default" class="mt-3">
            <slot />
          </div>
        </div>
      </td>
    </tr>
  </tbody>
</template>

<script setup>
  import { Icon } from '@iconify/vue'

  defineProps({
    colspan: { type: [Number, String], default: 1 },
    title: { type: String, default: 'Nothing here yet' },
    description: { type: String, default: '' },
    icon: { type: String, default: '' },
  })
</script>
