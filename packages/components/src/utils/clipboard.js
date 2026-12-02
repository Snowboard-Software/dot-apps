// Copy on any surface. A sandboxed app frame is granted no `clipboard-write`, so the
// async API is refused there; the copy event still works right after a click.

/** Put `text` (and `html`, when given) on the clipboard through the copy event. */
export function copyViaEvent({ html, text }) {
  const onCopy = e => {
    if (html) e.clipboardData.setData('text/html', html)
    e.clipboardData.setData('text/plain', text)
    e.preventDefault()
  }
  document.addEventListener('copy', onCopy)
  try {
    return document.execCommand('copy')
  } finally {
    document.removeEventListener('copy', onCopy)
  }
}

/** Copy text; resolves false when it was refused. */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return copyViaEvent({ text })
  }
}
