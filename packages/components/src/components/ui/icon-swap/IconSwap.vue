<template>
  <!-- One glyph turning into another in place (copy → check, play → pause). Both
       share one grid cell and cross at once, so a fast second toggle retargets
       instead of waiting for the first swap to finish. -->
  <span class="icon-swap inline-grid shrink-0 place-items-center" aria-hidden="true">
    <Transition name="motion-icon-swap">
      <Icon :key="current" :icon="current" :class="iconClass" />
    </Transition>
  </span>
</template>

<script setup>
  import { computed } from 'vue'
  import { Icon } from '@iconify/vue'

  const props = defineProps({
    swapped: { type: Boolean, default: false },
    icon: { type: String, required: true },
    swappedIcon: { type: String, required: true },
    iconClass: { type: [String, Array, Object], default: 'size-4' },
  })

  const current = computed(() => (props.swapped ? props.swappedIcon : props.icon))
</script>

<style scoped>
  .icon-swap > :deep(*) {
    grid-area: 1 / 1;
  }
</style>
