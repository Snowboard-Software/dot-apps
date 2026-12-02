<script setup>
  import { computed } from 'vue'
  import { cn } from '@/lib/utils'

  const props = defineProps({
    variant: { type: String, default: 'default' },
    class: { type: String, default: '' },
  })

  const variantClasses = {
    default: 'bg-[hsl(var(--background))] text-[hsl(var(--foreground))]',
    destructive:
      'border-[hsl(var(--destructive))]/50 text-[hsl(var(--destructive))] dark:border-[hsl(var(--destructive))] [&>svg]:text-[hsl(var(--destructive))]',
  }

  const classes = computed(() =>
    cn(
      'relative w-full border border-[hsl(var(--border))] px-4 py-3 text-sm [&>svg+div]:translate-y-[-3px] [&>svg]:absolute [&>svg]:left-4 [&>svg]:top-4 [&>svg]:text-[hsl(var(--foreground))] [&>svg~*]:pl-7',
      variantClasses[props.variant] || variantClasses.default,
      props.class
    )
  )
</script>

<template>
  <div :class="classes" role="alert" style="border-radius: var(--radius, 0.5rem)">
    <slot />
  </div>
</template>
