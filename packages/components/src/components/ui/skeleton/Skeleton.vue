<script setup>
  import { computed } from 'vue'
  import { cn } from '@/lib/utils'

  const props = defineProps({
    class: { type: String, default: '' },
  })

  // A caller's rounded-* wins. cn() drops the default for Tailwind's own sizes; the
  // check also covers index.css radii (rounded-12, rounded-16) that tailwind-merge
  // does not recognise.
  const classes = computed(() =>
    cn(/(^|\s)!?rounded(-|\s|$)/.test(props.class) ? '' : 'rounded-md', 'dot-skeleton-shimmer', props.class)
  )
</script>

<template>
  <div :class="classes" />
</template>

<style scoped>
  .dot-skeleton-shimmer {
    background: hsl(var(--muted));
    animation: dot-skeleton-pulse 2.4s ease-in-out infinite;
  }

  @keyframes dot-skeleton-pulse {
    0%,
    100% {
      opacity: 1;
    }
    50% {
      opacity: 0.55;
    }
  }
</style>
