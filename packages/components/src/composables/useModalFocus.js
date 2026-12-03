import { nextTick, onBeforeUnmount, onMounted, unref, watch } from 'vue'

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ')

function isVisibleFocusable(el) {
  if (!el || typeof el.focus !== 'function') return false
  if (el.hidden || el.getAttribute?.('aria-hidden') === 'true') return false
  if (el.style?.display === 'none' || el.style?.visibility === 'hidden') return false
  if (typeof el.closest === 'function' && el.closest('[hidden], [aria-hidden="true"]')) return false
  return true
}

export function getFocusableElements(container) {
  if (!container || typeof container.querySelectorAll !== 'function') return []
  return [...container.querySelectorAll(FOCUSABLE_SELECTOR)].filter(isVisibleFocusable)
}

/**
 * Accessible modal focus management:
 *  - Remembers the previously focused element (opener) when the dialog opens
 *  - Moves focus into the dialog container
 *  - Traps Tab / Shift+Tab inside the dialog while open
 *  - Restores focus to the opener when closed or unmounted while open
 */
export function useModalFocus(isOpenSource, containerRef) {
  let openerEl = null
  let trapping = false

  function readOpen() {
    return Boolean(typeof isOpenSource === 'function' ? isOpenSource() : unref(isOpenSource))
  }

  function handleKeydown(event) {
    if (event.key !== 'Tab' || !readOpen()) return
    const container = containerRef.value
    if (!container) return

    const focusables = getFocusableElements(container)
    if (!focusables.length) {
      event.preventDefault()
      container.focus?.()
      return
    }

    const first = focusables[0]
    const last = focusables[focusables.length - 1]
    const active = typeof document !== 'undefined' ? document.activeElement : null

    if (!active || !container.contains(active)) {
      event.preventDefault()
      ;(event.shiftKey ? last : first).focus()
      return
    }

    if (event.shiftKey) {
      if (active === first || active === container) {
        event.preventDefault()
        last.focus()
      }
    } else if (active === last) {
      event.preventDefault()
      first.focus()
    }
  }

  function attachTrap() {
    if (trapping || typeof window === 'undefined') return
    window.addEventListener('keydown', handleKeydown, true)
    trapping = true
  }

  function detachTrap() {
    if (!trapping || typeof window === 'undefined') return
    window.removeEventListener('keydown', handleKeydown, true)
    trapping = false
  }

  function restoreFocus() {
    const target = openerEl
    openerEl = null
    if (target && typeof target.focus === 'function' && target.isConnected !== false) {
      target.focus()
    }
  }

  function focusDialog() {
    const container = containerRef.value
    if (!container) return
    const focusables = getFocusableElements(container)
    if (focusables.length > 0) {
      focusables[0].focus()
    } else {
      container.focus?.()
    }
  }

  watch(
    readOpen,
    async (open, wasOpen) => {
      if (open) {
        if (!wasOpen && typeof document !== 'undefined') {
          openerEl = document.activeElement || null
        }
        attachTrap()
        await nextTick()
        if (readOpen()) {
          focusDialog()
        }
      } else if (wasOpen) {
        detachTrap()
        await nextTick()
        if (!readOpen()) {
          restoreFocus()
        }
      }
    },
    { immediate: true }
  )

  onMounted(() => {
    if (readOpen() && containerRef.value && typeof document !== 'undefined' && !containerRef.value.contains(document.activeElement)) {
      focusDialog()
    }
  })

  onBeforeUnmount(() => {
    const wasOpen = trapping || readOpen()
    detachTrap()
    if (wasOpen) {
      restoreFocus()
    } else {
      openerEl = null
    }
  })
}
