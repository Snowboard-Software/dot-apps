<script setup>
  import { computed } from 'vue'
  import { cn } from '@/lib/utils'

  const props = defineProps({
    variant: { type: String, default: 'default' },
    size: { type: String, default: 'default' },
    class: { type: String, default: '' },
    asChild: { type: Boolean, default: false },
    disabled: { type: Boolean, default: false },
    type: { type: String, default: 'button' },
  })

  const variantClasses = {
    default: 'bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))] shadow hover:bg-[hsl(var(--primary))]/90',
    destructive:
      'bg-[hsl(var(--destructive))] text-[hsl(var(--destructive-foreground))] shadow-sm hover:bg-[hsl(var(--destructive))]/90',
    outline:
      'border border-[hsl(var(--input))] bg-[hsl(var(--background))] shadow-sm hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--accent-foreground))]',
    secondary:
      'bg-[hsl(var(--secondary))] text-[hsl(var(--secondary-foreground))] shadow-sm hover:bg-[hsl(var(--secondary))]/80',
    ghost: 'hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--accent-foreground))]',
    link: 'text-[hsl(var(--primary))] underline-offset-4 hover:underline',
  }

  const sizeClasses = {
    default: 'h-9 px-4 py-2',
    sm: 'h-8 rounded-md px-3 text-xs',
    lg: 'h-10 rounded-md px-8',
    icon: 'h-9 w-9',
  }

  const classes = computed(() =>
    cn(
      'inline-flex items-center justify-center gap-2 whitespace-nowrap text-sm font-medium motion-press focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[hsl(var(--ring))] disabled:pointer-events-none disabled:opacity-50',
      variantClasses[props.variant] || variantClasses.default,
      sizeClasses[props.size] || sizeClasses.default,
      props.class
    )
  )
</script>

<template>
  <button
    :class="classes"
    :disabled="disabled"
    :type="type"
    :style="{
      borderRadius: 'calc(var(--radius, 0.5rem) - 2px)',
      padding: size === 'icon' ? '0' : 'calc(0.5rem * var(--dot-spacing, 1)) calc(1rem * var(--dot-spacing, 1))',
    }"
  >
    <slot />
  </button>
</template>
