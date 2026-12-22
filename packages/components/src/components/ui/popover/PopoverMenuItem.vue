<template>
  <!-- Under a finger every line is 40px tall at 14px, so a menu's lines (Delete beside Archive)
       are each a finger's target; with a pointer it keeps its compact size. Keyboard focus is a
       ring inside the line. -->
  <button
    type="button"
    class="rounded-8 text-12 flex w-full items-center gap-2 px-2.5 py-2 text-left hover:bg-gray-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-gold-300 disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-gray-800 [@media(pointer:coarse)]:min-h-10 [@media(pointer:coarse)]:text-sm"
    :class="
      danger
        ? 'text-red-600 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300'
        : 'text-dark-text dark:text-white'
    "
  >
    <!-- An explicit empty icon reserves space for checkmarks in selection menus. -->
    <Icon v-if="icon" :icon="icon" class="size-4 shrink-0" />
    <span v-else-if="icon === ''" class="size-4 shrink-0" />
    <slot />
  </button>
</template>

<script setup>
  import { Icon } from '@iconify/vue'

  defineProps({
    icon: { type: String, default: null },
    // A destructive item (Delete) reads red before the hover, in .cancel-btn's colors.
    danger: { type: Boolean, default: false },
  })
</script>
