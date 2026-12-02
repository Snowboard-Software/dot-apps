<script setup>
  import { SelectItem as RekaSelectItem, SelectItemIndicator, SelectItemText } from 'reka-ui'
  import { cn } from '@/lib/utils'

  const props = defineProps({
    value: { type: String, required: true },
    disabled: { type: Boolean, default: false },
    class: { type: String, default: '' },
    textValue: { type: String, default: undefined },
  })
</script>

<template>
  <RekaSelectItem
    :value="value"
    :disabled="disabled"
    :text-value="textValue"
    :class="
      cn(
        'relative flex w-full cursor-default select-none items-center rounded-sm py-1.5 pl-2 pr-8 text-sm outline-none focus:bg-[hsl(var(--accent))] focus:text-[hsl(var(--accent-foreground))] data-[disabled]:pointer-events-none data-[disabled]:opacity-50',
        props.class
      )
    "
  >
    <span class="absolute right-2 flex h-3.5 w-3.5 items-center justify-center">
      <SelectItemIndicator>
        <svg
          xmlns="http://www.w3.org/2000/svg"
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="M20 6 9 17l-5-5" />
        </svg>
      </SelectItemIndicator>
    </span>
    <SelectItemText>
      <slot />
    </SelectItemText>
  </RekaSelectItem>
</template>
