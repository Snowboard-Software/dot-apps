import { nextTick, onBeforeUnmount, ref, watch } from 'vue'

/**
 * A table's search field: the words the viewer types, the query the table runs
 * once typing pauses, and the tool the focus returns to when the field closes.
 */
export function useTableSearch(delayMs = 120) {
  const open = ref(false)
  const text = ref('')
  const query = ref('')
  const inputEl = ref(null)
  const toolEl = ref(null)
  let timer = null
  watch(text, value => {
    clearTimeout(timer)
    timer = setTimeout(() => (query.value = value.trim()), delayMs)
  })

  async function show() {
    open.value = true
    await nextTick()
    inputEl.value?.focus()
  }
  // Esc and the clear button: every row back at once, and the focus on the tool.
  async function clear() {
    clearTimeout(timer)
    text.value = ''
    query.value = ''
    open.value = false
    await nextTick()
    toolEl.value?.focus()
  }
  // An empty field folds back into its tool once the focus leaves it.
  function onBlur() {
    if (!text.value.trim()) open.value = false
  }
  onBeforeUnmount(() => clearTimeout(timer))

  return { open, text, query, inputEl, toolEl, show, clear, onBlur }
}
