import { ref, watch, onMounted, onBeforeUnmount } from 'vue'

/** Live width/height, following a replaced slot host as well as a resize. */
export function useElementSize(elRef) {
  const width = ref(0)
  const height = ref(0)
  let observer = null
  let observed = null
  function observe(el) {
    if (el === observed) return
    observer?.disconnect()
    observer = null
    observed = el
    if (!el) return
    const rect = el.getBoundingClientRect()
    width.value = rect.width
    height.value = rect.height
    if (typeof ResizeObserver === 'undefined') return
    observer = new ResizeObserver(entries => {
      const box = entries[0]?.contentRect
      if (!box) return
      width.value = box.width
      height.value = box.height
    })
    observer.observe(el)
  }
  onMounted(() => observe(elRef.value))
  watch(elRef, observe, { flush: 'post' })
  onBeforeUnmount(() => observer?.disconnect())
  return { width, height }
}
