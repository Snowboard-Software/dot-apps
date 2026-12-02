<template>
  <!-- Content that opens and closes in place (an accordion row, a "show filters"
       section). Height eases through grid rows, so nothing is measured. Put padding,
       borders and scroll caps on your slot content, never on this component. -->
  <div
    ref="root"
    class="motion-collapse"
    :data-open="open || undefined"
    :data-settled="settled || undefined"
    :inert="!open || undefined"
    @transitionend="onTransitionEnd"
  >
    <div class="motion-collapse__inner">
      <slot v-if="rendered" />
    </div>
  </div>
</template>

<script setup>
  import { onBeforeUnmount, ref, watch } from 'vue'
  import { DURATION } from '@/utils/motion'

  const props = defineProps({
    open: { type: Boolean, default: false },
    // Mount the content on first open (then keep it, so closing still animates).
    // Use it for heavy content such as tables and charts that may never be opened.
    lazy: { type: Boolean, default: false },
  })

  const root = ref(null)
  const rendered = ref(!props.lazy || props.open)
  // Open and finished opening: the inner box stops clipping, so focus rings and menus
  // inside it are not cut off. Starts settled when mounted open (nothing animates).
  const settled = ref(props.open)

  // Settles when the opacity transition ends, or after the opening time when no
  // transition runs at all (opened inside a hidden tab, or cancelled midway).
  let settleTimer = null
  function settle() {
    clearTimeout(settleTimer)
    settled.value = props.open
  }

  watch(
    () => props.open,
    open => {
      if (open) rendered.value = true
      settled.value = false
      clearTimeout(settleTimer)
      if (open) settleTimer = setTimeout(settle, DURATION.collapse + 50)
    }
  )

  function onTransitionEnd(event) {
    if (event.target === root.value && event.propertyName === 'opacity') settle()
  }

  onBeforeUnmount(() => clearTimeout(settleTimer))
</script>
