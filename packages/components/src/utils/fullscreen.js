// iOS WebKit (all iPhone browsers) has no element Fullscreen API — calling
// el.requestFullscreen() throws. Detect the standard API only: the webkit-
// prefixed variant returns void (not a Promise) and exists only on old iPads,
// which callers' CSS overlay fallback covers anyway.

// A frame the embedder did not allow fullscreen (an MCP host's sandboxed view)
// has the API but rejects every request; callers' overlay covers it there too.
export function supportsNativeFullscreen(el) {
  return typeof el?.requestFullscreen === 'function' && document.fullscreenEnabled !== false
}

export function enterNativeFullscreen(el) {
  if (!supportsNativeFullscreen(el)) {
    return Promise.reject(new Error('Native fullscreen is not supported'))
  }
  return Promise.resolve(el.requestFullscreen())
}

export function exitNativeFullscreen() {
  // exitFullscreen rejects/throws when the document isn't actually fullscreen.
  if (!document.fullscreenElement || typeof document.exitFullscreen !== 'function') {
    return Promise.resolve()
  }
  return Promise.resolve(document.exitFullscreen())
}

// Both native and Plotly overlays keep keyboard navigation inside the viewer.
export function trapFullscreenFocus(event, root) {
  const elements = [...(root?.querySelectorAll('button, select, input, [tabindex="0"]') || [])].filter(
    el => !el.disabled && el.getClientRects().length
  )
  const first = elements[0],
    last = elements.at(-1)
  if (event.shiftKey && (document.activeElement === first || document.activeElement === root)) {
    event.preventDefault()
    last?.focus()
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault()
    first?.focus()
  }
}
