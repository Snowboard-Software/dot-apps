<template>
  <!-- Teleport to body so the dialog never inherits an app's white-label theme vars: mounted
       inside a themed app root, gold-500 (and the font) resolve through the CUSTOMER's brand,
       so a modal's gold "Save" button would render in their colour, not Dot's. -->
  <Teleport :to="teleportTarget">
    <Transition name="motion-dialog" appear @before-leave="onLeave" @after-leave="emit('closed')">
      <div
        v-if="open"
        ref="overlay"
        class="dot-dialog-overlay fixed inset-0 flex items-center justify-center bg-black/40 p-4"
        :class="[z, themeClass]"
        @pointerdown="onPress"
        @click.self="onBackdrop"
      >
        <div
          ref="panel"
          role="dialog"
          :aria-modal="manageFocus ? 'true' : undefined"
          :aria-labelledby="title ? titleId : undefined"
          :aria-describedby="describedBy || ($slots.subtitle ? subtitleId : undefined)"
          :aria-label="title ? undefined : ariaLabel"
          :tabindex="manageFocus ? -1 : undefined"
          :data-test="dataTest || undefined"
          class="motion-dialog-panel rounded-20 relative flex max-h-[90vh] w-full flex-col overflow-hidden bg-white shadow-xl dark:bg-gray-900"
          :class="[maxWidth, borderless ? '' : 'border border-gray-200 dark:border-gray-700']"
          @keydown="onKey"
        >
          <header
            v-if="title || $slots.subtitle || $slots.actions"
            class="flex shrink-0 items-start justify-between gap-3 px-5 py-3.5"
            :class="borderless ? '' : 'border-b border-gray-200 dark:border-gray-700'"
          >
            <div class="min-w-0">
              <h3 v-if="title" :id="titleId" class="heading-xs truncate text-dark-text dark:text-white">
                {{ title }}
              </h3>
              <div v-if="$slots.subtitle" :id="subtitleId" class="text-11 mt-0.5 text-gray-500 dark:text-gray-400">
                <slot name="subtitle" />
              </div>
            </div>
            <div class="flex shrink-0 items-center gap-1">
              <slot name="actions" />
              <button
                v-if="!persistent"
                type="button"
                aria-label="Close"
                data-test="dialog-close"
                class="flex h-8 w-8 items-center justify-center rounded-full text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-700 disabled:opacity-50 dark:hover:bg-gray-800 dark:hover:text-gray-200"
                :disabled="busy"
                @click="$emit('close')"
              >
                <Icon icon="lucide:x" class="h-4 w-4" />
              </button>
            </div>
          </header>
          <div :class="bodyClass"><slot /></div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<script>
  // Shared across instances so one Escape never closes a parent dialog too.
  const dialogs = []
  let managedCount = 0
  let previousOverflow = ''
  let previousOverflowPriority = ''

  // A dialog opened by a key handler (a tab acting on Enter's keydown) moves focus to one of
  // its buttons before that same key finishes: Enter's keypress, or Space's keyup, would then
  // press that button, and the dialog answers itself. The key held when a dialog opens
  // belongs to whatever opened it, so its activation is swallowed.
  let heldKey = null
  if (typeof document !== 'undefined') {
    document.addEventListener('keydown', event => (heldKey = event.key), true)
    document.addEventListener('keyup', () => (heldKey = null), true)
    window.addEventListener('blur', () => (heldKey = null))
  }
  function swallowHeldKey() {
    const key = heldKey
    if (key !== 'Enter' && key !== ' ') return
    // Held here, not read from the global when the timer fires: by then a test's document
    // may already be torn down.
    const doc = document
    const swallow = event => event.key === key && event.preventDefault()
    const release = event => {
      if (event.key !== key) return
      event.preventDefault()
      stop()
    }
    const stop = () => {
      clearTimeout(timer)
      doc.removeEventListener('keypress', swallow, true)
      doc.removeEventListener('keyup', release, true)
    }
    doc.addEventListener('keypress', swallow, true)
    doc.addEventListener('keyup', release, true)
    const timer = setTimeout(stop, 1000)
  }
</script>

<script setup>
  import { ref, useId, nextTick, watch, onBeforeUnmount } from 'vue'
  import { Icon } from '@iconify/vue'

  const props = defineProps({
    // Keep the shell mounted and toggle this to get the exit animation too; a caller that
    // v-ifs the shell instead still gets the entrance.
    open: { type: Boolean, default: true },
    title: { type: String, default: '' },
    ariaLabel: { type: String, default: 'Details' },
    // The id of the words a screen reader reads with the title (a confirm's consequences); the
    // subtitle slot otherwise.
    describedBy: { type: String, default: '' },
    // Opt in for modal content; existing shells may contain independent teleported controls.
    manageFocus: { type: Boolean, default: false },
    bodyClass: { type: [String, Array, Object], default: 'min-h-0 overflow-y-auto' },
    teleportTarget: { type: [String, Object], default: 'body' },
    // Carry light/dark context across a teleport without inheriting brand colors.
    themeClass: { type: [String, Object, Array], default: '' },
    // Tailwind max-w-* gives one dial for panel width across every dialog.
    maxWidth: { type: String, default: 'max-w-2xl' },
    // z-index class. Default sits above the page; a dialog opened OVER another surface (e.g. the
    // SQL modal launched from inside the lineage overlay) passes a higher one.
    z: { type: String, default: 'z-50' },
    dataTest: { type: String, default: '' },
    borderless: { type: Boolean, default: false },
    // Block Esc / backdrop close while a save is in flight.
    busy: { type: Boolean, default: false },
    // A gate that must be answered (an acknowledgement): no close button, and Esc and the
    // backdrop do nothing. The caller's own buttons are the only way out.
    persistent: { type: Boolean, default: false },
  })
  // `closed` fires once the exit animation has finished: clear what the dialog showed there,
  // not on `close`, so its contents do not blank out while it fades.
  const emit = defineEmits(['close', 'closed'])

  const panel = ref(null)
  const overlay = ref(null)
  const titleId = `dialog-title-${useId()}`
  const subtitleId = `${titleId}-description`
  let previousFocus = null
  let observer = null
  let locksScroll = false
  // A fresh object per open, null while closed: lets activate() tell whether the dialog
  // closed (or closed and reopened) while it waited for the render.
  let currentOpen = null
  const entry = { panel, overlay }
  // Between opening and the next render an entry has no overlay yet.
  function zIndex(item) {
    const el = item.overlay.value
    return el ? Number.parseInt(getComputedStyle(el).zIndex) || 0 : 0
  }
  function topmost() {
    return dialogs.reduce((top, item) => (!top || zIndex(item) >= zIndex(top) ? item : top), null) === entry
  }
  function controls() {
    return [
      ...(panel.value?.querySelectorAll(
        'button, input, select, textarea, a[href], [tabindex], [contenteditable="true"]'
      ) || []),
    ].filter(
      node =>
        node.tabIndex >= 0 &&
        !node.matches(':disabled') &&
        !node.closest('[hidden], [inert], [aria-hidden="true"]') &&
        getComputedStyle(node).visibility !== 'hidden' &&
        ![node, ...ancestors(node)].some(el => getComputedStyle(el).display === 'none')
    )
  }
  function ancestors(node) {
    const result = []
    for (let parent = node.parentElement; parent && parent !== panel.value; parent = parent.parentElement)
      result.push(parent)
    return result
  }
  function focusFirst() {
    const candidates = controls()
    const target = candidates.find(node => node.hasAttribute('autofocus')) || candidates[0] || panel.value
    target?.focus({ preventScroll: true })
  }
  // Menus, selects and popovers opened from the dialog render in a portal outside the panel.
  // They are still part of the dialog: focus may go there, and Escape and Tab belong to them.
  function inLayer(node) {
    return node instanceof Element && !!node.closest('[data-dismissable-layer], [data-reka-popper-content-wrapper]')
  }
  function containFocus(event) {
    if (props.manageFocus && topmost() && !panel.value?.contains(event.target) && !inLayer(event.target)) focusFirst()
  }
  // A backdrop click closes only when its press began on the backdrop too. A
  // press in the panel released outside it, or the click a touch tap sends
  // after whatever its pointerup opened, lands here without one.
  let pressedBackdrop = false
  function onPress(event) {
    pressedBackdrop = event.target === overlay.value
  }
  function onBackdrop() {
    const pressed = pressedBackdrop
    pressedBackdrop = false
    if (pressed && topmost() && !props.busy && !props.persistent) emit('close')
  }
  function onKey(e) {
    if (!topmost() || e.defaultPrevented || inLayer(e.target)) return
    if (e.key === 'Escape') {
      // Consume inside the panel before parent chart/fullscreen document listeners.
      e.preventDefault()
      e.stopImmediatePropagation()
      if (!props.busy && !props.persistent) emit('close')
    }
    if (e.key === 'Tab' && props.manageFocus) {
      const candidates = controls()
      const index = candidates.indexOf(document.activeElement)
      if (!candidates.length || index < 0 || (e.shiftKey ? index === 0 : index === candidates.length - 1)) {
        e.preventDefault()
        const target = e.shiftKey ? candidates.at(-1) : candidates[0]
        ;(target || panel.value)?.focus({ preventScroll: true })
      }
    }
  }
  // Runs before the overlay renders on open, and as soon as closing starts (not after the
  // exit animation), so the stack, listeners, scroll lock and focus are released at once.
  async function activate() {
    if (currentOpen) return
    const thisOpen = (currentOpen = {})
    swallowHeldKey()
    previousFocus = document.activeElement
    dialogs.push(entry)
    document.addEventListener('keydown', onKey)
    document.addEventListener('focusin', containFocus)
    if (!props.manageFocus) return
    locksScroll = true
    if (managedCount++ === 0) {
      previousOverflow = document.body.style.getPropertyValue('overflow')
      previousOverflowPriority = document.body.style.getPropertyPriority('overflow')
      document.body.style.setProperty('overflow', 'hidden')
    }
    await nextTick()
    if (thisOpen !== currentOpen || !panel.value || !topmost()) return
    focusFirst()
    observer = new MutationObserver(() => {
      const active = document.activeElement
      if (topmost() && !panel.value?.contains(active) && !inLayer(active)) focusFirst()
    })
    observer.observe(panel.value, { childList: true, subtree: true })
  }
  function deactivate() {
    if (!currentOpen) return
    currentOpen = null
    const ownedFocus = panel.value?.contains(document.activeElement)
    const wasTop = topmost()
    observer?.disconnect()
    observer = null
    if (locksScroll && --managedCount === 0) {
      if (previousOverflow) document.body.style.setProperty('overflow', previousOverflow, previousOverflowPriority)
      else document.body.style.removeProperty('overflow')
    }
    locksScroll = false
    document.removeEventListener('keydown', onKey)
    document.removeEventListener('focusin', containFocus)
    const index = dialogs.indexOf(entry)
    if (index >= 0) dialogs.splice(index, 1)
    if (props.manageFocus && wasTop && ownedFocus && previousFocus?.isConnected)
      previousFocus.focus({ preventScroll: true })
  }
  // A closing dialog stays on screen for its exit. Inert drops focus and blocks the
  // keyboard there, so a held Enter cannot confirm twice.
  function onLeave(el) {
    el.inert = true
  }
  watch(
    () => props.open,
    open => (open ? activate() : deactivate()),
    { immediate: true }
  )
  onBeforeUnmount(deactivate)
</script>

<style scoped>
  @media print {
    .dot-dialog-overlay {
      display: none !important;
    }
  }
</style>
