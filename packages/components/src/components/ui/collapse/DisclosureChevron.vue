<template>
  <!-- The one disclosure arrow: a single glyph that turns, never two glyphs swapped.
       `right` turns to point down (tree rows, accordions); `down` flips to point up
       (a menu trigger). Size it with a class, e.g. class="size-4". -->
  <Icon
    :icon="direction === 'down' ? 'lucide:chevron-down' : 'lucide:chevron-right'"
    class="motion-chevron shrink-0"
    :data-open="open || undefined"
    :data-direction="direction"
    aria-hidden="true"
  />
</template>

<script setup>
  import { Icon } from '@iconify/vue'

  defineProps({
    open: { type: Boolean, default: false },
    direction: { type: String, default: 'right', validator: value => ['right', 'down'].includes(value) },
  })
</script>
