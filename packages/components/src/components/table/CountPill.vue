<template>
  <span
    class="text-11 inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full px-1.5 font-medium tabular-nums leading-none text-ink-muted transition-colors"
    :class="
      raised
        ? 'bg-gray-200 dark:bg-gray-700'
        : 'bg-gray-100 group-hover:bg-gray-200 dark:bg-gray-800 dark:group-hover:bg-gray-700'
    "
  >
    <slot />
  </span>
</template>

<script setup>
  // A count beside a row's name (a note's nested notes, a table's fields that are off). A pill, not
  // a bare number, so it never reads as the end of a name like "Targets 2026". It steps up a shade
  // on a hovered row (the row is a Tailwind `group`), whose background would swallow it, and stays
  // up while `raised` (an expanded row).
  defineProps({ raised: { type: Boolean, default: false } })
</script>
