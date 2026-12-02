<template>
  <div
    v-if="lines.length"
    role="status"
    class="flex flex-col gap-0.5 rounded-md bg-gray-100 px-3 py-1.5 text-xs text-gray-600 dark:bg-gray-800/60 dark:text-gray-300"
  >
    <p v-for="line in lines" :key="line.text" :data-test="line.test || null">
      {{ line.text }}
      <component
        :is="line.action.href ? 'a' : 'button'"
        v-if="line.action"
        v-bind="
          line.action.href
            ? { href: line.action.href, target: '_blank', rel: 'noopener noreferrer' }
            : { type: 'button' }
        "
        class="link rounded-6 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-500"
        :data-test="line.action.test || null"
        @click="line.action.run"
      >
        {{ line.action.label }}
      </component>
    </p>
  </div>
</template>

<script setup>
  import { computed } from 'vue'

  // The one notice line every app surface uses, directly under its header row
  // and flush with the title: lint errors in the editor, build advisories on
  // the app page, paused scripts everywhere. A faint warm-gray tint sets it
  // apart; no icon, no border: it informs, it does not shout. `items` are strings or
  // `{ text, test, action }` (a data-test for the line, and an optional inline
  // `{ label, run, test }` text button after it, or `{ label, href, test }` for a
  // link that leaves the product, opened in a new tab).
  const props = defineProps({
    items: { type: Array, default: () => [] },
  })
  const lines = computed(() =>
    props.items.filter(Boolean).map(item => (typeof item === 'string' ? { text: item } : item))
  )
</script>
