<script setup>
  import { cn } from '@/lib/utils'

  const props = defineProps({
    class: { type: String, default: '' },
    type: { type: String, default: 'text' },
    modelValue: { type: [String, Number], default: '' },
    placeholder: { type: String, default: '' },
    disabled: { type: Boolean, default: false },
  })

  const emit = defineEmits(['update:modelValue'])

  function onInput(event) {
    emit('update:modelValue', event.target.value)
  }
</script>

<template>
  <input
    :type="type"
    :value="modelValue"
    :placeholder="placeholder"
    :disabled="disabled"
    :class="
      cn(
        'flex h-9 w-full border border-[hsl(var(--input))] bg-transparent px-3 py-1 text-sm shadow-sm transition-colors file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-[hsl(var(--muted-foreground))] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[hsl(var(--ring))] disabled:cursor-not-allowed disabled:opacity-50',
        props.class
      )
    "
    style="border-radius: calc(var(--radius, 0.5rem) - 2px)"
    @input="onInput"
  />
</template>
