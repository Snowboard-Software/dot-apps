import { ref } from 'vue'
import { COPY_RESET_MS } from '@/utils/motion'

/**
 * Copy text with a labelled "copied" indicator that clears after COPY_RESET_MS.
 * `copied` holds the label of the last copied item ('' when idle).
 * Resolves true when the text reached the clipboard, false when it did not.
 */
export function useCopyToClipboard() {
  const copied = ref('')
  let resetTimer = null

  async function copyToClipboard(text, label) {
    let ok = true
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      const textarea = document.createElement('textarea')
      textarea.value = text
      document.body.appendChild(textarea)
      textarea.select()
      ok = document.execCommand('copy')
      document.body.removeChild(textarea)
    }
    if (!ok) return false
    copied.value = label
    // A second copy restarts the timer instead of being cut short by the first.
    clearTimeout(resetTimer)
    resetTimer = setTimeout(() => {
      copied.value = ''
    }, COPY_RESET_MS)
    return true
  }

  return { copied, copyToClipboard }
}
