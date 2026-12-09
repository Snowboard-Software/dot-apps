<template>
  <!-- Copies `text` and confirms in place: the copy glyph turns into a check for
       COPY_RESET_MS. That replaces a "Copied." toast, which confirms a click at the
       far edge of the screen. The live region keeps the confirmation audible.
       Style it with a class like any button (e.g. class="dt-icon-btn"); a default
       slot adds a label after the icon and receives { copied }. The slot renders in both
       states, stacked in one cell with the inactive one hidden, so the button is always as
       wide as its longer label and "Copy" turning into "Copied" moves nothing beside it. -->
  <button
    type="button"
    class="motion-press"
    :aria-label="copied ? 'Copied' : label"
    :data-copied="copied || undefined"
    @click.stop="copy"
  >
    <IconSwap :swapped="copied" icon="lucide:copy" swapped-icon="lucide:check" :icon-class="iconClass" />
    <span v-if="$slots.default" class="copy-button-labels inline-grid">
      <span :class="{ invisible: copied }" :aria-hidden="copied || undefined"><slot :copied="false" /></span>
      <span :class="{ invisible: !copied }" :aria-hidden="!copied || undefined"><slot :copied="true" /></span>
    </span>
    <span class="sr-only" aria-live="polite">{{ copied ? 'Copied' : '' }}</span>
  </button>
</template>

<script setup>
  import { computed } from 'vue'
  import { IconSwap } from '@/components/ui/icon-swap'
  import { useCopyToClipboard } from '@/composables/useCopyToClipboard'
  import { notify } from '@/utils/notificationQueue'

  const props = defineProps({
    // The text to copy, or a function returning it (read at click time).
    text: { type: [String, Function], required: true },
    label: { type: String, default: 'Copy' },
    iconClass: { type: [String, Array, Object], default: 'size-4' },
  })
  const emit = defineEmits(['copied'])

  const { copied: copiedLabel, copyToClipboard } = useCopyToClipboard()
  const copied = computed(() => Boolean(copiedLabel.value))

  async function copy() {
    const text = typeof props.text === 'function' ? props.text() : props.text
    if (await copyToClipboard(text ?? '', 'copied')) emit('copied')
    else notify.error('Could not copy to the clipboard.')
  }
</script>

<style scoped>
  .copy-button-labels > * {
    grid-area: 1 / 1;
  }
</style>
