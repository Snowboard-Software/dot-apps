import { ref, onUnmounted } from 'vue'

/**
 * Composable for table column resizing functionality
 * Extracted from DataTable.vue for reuse across all tables
 *
 * @returns {Object} Resize state and methods
 */
export function useTableResize() {
  const resizing = ref(false)
  const resizeIndex = ref(null)
  const initialX = ref(0)
  const initialWidth = ref(0)
  const currentElement = ref(null)

  /**
   * Start resizing a column
   * @param {MouseEvent} event - Mouse event
   * @param {number} index - Column index
   */
  const startResize = (event, index) => {
    resizing.value = true
    resizeIndex.value = index

    // Prevent text selection during resizing
    document.body.style.userSelect = 'none'

    // Get a reference to the <th> element - exactly like DataTable.vue
    const thElement = event.target.closest('th')
    currentElement.value = thElement

    // Capture the initial mouse position and column width
    initialX.value = event.clientX
    // Use getComputedStyle to get the actual calculated width
    initialWidth.value = parseFloat(window.getComputedStyle(thElement).width)

    // Add event listeners for resizing logic
    window.addEventListener('mousemove', handleResize)
    window.addEventListener('mouseup', stopResize)
  }

  /**
   * Handle resize movement
   * @param {MouseEvent} event - Mouse event
   */
  const handleResize = event => {
    if (!resizing.value) return

    const delta = event.clientX - initialX.value
    let newWidth = initialWidth.value + delta

    // Set minimum column width
    newWidth = Math.max(newWidth, 50)

    if (currentElement.value) {
      currentElement.value.style.width = `${newWidth}px`
    }
  }

  /**
   * Stop resizing
   */
  const stopResize = () => {
    resizing.value = false
    resizeIndex.value = null
    currentElement.value = null

    // Restore text selection ability
    document.body.style.userSelect = ''

    // Remove event listeners
    window.removeEventListener('mousemove', handleResize)
    window.removeEventListener('mouseup', stopResize)
  }

  // Cleanup on unmount
  onUnmounted(() => {
    window.removeEventListener('mousemove', handleResize)
    window.removeEventListener('mouseup', stopResize)
  })

  return {
    resizing,
    resizeIndex,
    startResize,
    stopResize,
  }
}
