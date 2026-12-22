import { createApp, shallowReactive } from 'vue'
import VueDOMPurifyHTML from 'vue-dompurify-html'
import TooltipLayer from '@/components/ui/tooltip/TooltipLayer.vue'
import { chatMarkdownSanitizerConfig, chatMarkdownSanitizerHooks, createChatMarkdown } from '@/utils/markdownLinks'

const TOOLTIP_ID = 'dot-tooltip'
const SHOW_DELAY_MS = 200
const WARM_WINDOW_MS = 500
const LEAVE_GRACE_MS = 120
const PLACEMENTS = new Set(['top', 'bottom', 'left', 'right'])
const INTERACTIVE_SELECTOR = [
  'a[href]',
  'button',
  'input',
  'select',
  'textarea',
  'summary',
  'label',
  '[contenteditable="true"]',
  '[role="button"]',
  '[role="link"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="checkbox"]',
  '[role="switch"]',
  '[role="option"]',
].join(',')
const FOCUSABLE_SELECTOR = `${INTERACTIVE_SELECTOR},[tabindex]`

const markdown = createChatMarkdown({ html: false, breaks: true, linkify: true })

let shown = null
let showTimer = null
let hideTimer = null
let lastHiddenAt = 0
// When the pointer last moved. A trigger that comes to lie under a pointer that has not moved
// since (a drawer sliding out beneath it) was not pointed at, so its tooltip waits for a move.
let pointerMovedAt = -1
let watchingPointer = false

function watchPointer() {
  if (watchingPointer) return
  watchingPointer = true
  document.addEventListener('pointermove', () => (pointerMovedAt = performance.now()), { capture: true, passive: true })
}

function layer() {
  if (shown) return shown
  shown = shallowReactive({ trigger: null, options: null, html: '', disabled: false, instant: false })
  const host = document.createElement('div')
  document.body.append(host)
  createApp(TooltipLayer, {
    state: shown,
    onPointerenter: () => clearTimeout(hideTimer),
    onPointerleave: () => scheduleHide(LEAVE_GRACE_MS),
  })
    .use(VueDOMPurifyHTML, {
      namedConfigurations: { chatMarkdown: chatMarkdownSanitizerConfig },
      hooks: chatMarkdownSanitizerHooks,
    })
    .mount(host)
  return shown
}

function readOptions(value, modifiers) {
  if (value === null || value === undefined || value === false) return null
  const options = typeof value === 'object' ? value : { content: value }
  if (options.content === null || options.content === undefined || options.content === '') return null
  const delay = typeof options.delay === 'object' ? options.delay?.show : options.delay
  return {
    content: String(options.content),
    title: options.title ? String(options.title) : '',
    icon: options.icon ? String(options.icon) : '',
    markdown: Boolean(options.markdown),
    placement: options.placement ?? Object.keys(modifiers).find(name => PLACEMENTS.has(name)) ?? 'top',
    delay: typeof delay === 'number' ? delay : SHOW_DELAY_MS,
    keepOnClick: Boolean(options.keepOnClick),
  }
}

function isInteractive(el) {
  return Boolean(el.closest(INTERACTIVE_SELECTOR))
}

function isDisabled(el) {
  return Boolean(el.matches(':disabled, [aria-disabled="true"]') || el.querySelector(':disabled'))
}

function keepsTooltipOnPress(el) {
  return el._dotTooltip.options.keepOnClick || !isInteractive(el) || isDisabled(el)
}

function isCutOff(el) {
  return [el, ...el.querySelectorAll('*')].some(
    node => node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1
  )
}

function repeatsVisibleText(el, options) {
  if (options.markdown || options.title) return false
  const visible = (el.innerText ?? el.textContent).replace(/\s+/g, ' ').trim()
  return visible === options.content.replace(/\s+/g, ' ').trim() && !isCutOff(el)
}

function describe(el, on) {
  const ids = (el.getAttribute('aria-describedby') || '').split(/\s+/).filter(id => id && id !== TOOLTIP_ID)
  if (on) ids.push(TOOLTIP_ID)
  if (ids.length) el.setAttribute('aria-describedby', ids.join(' '))
  else el.removeAttribute('aria-describedby')
}

function show(el) {
  const state = layer()
  const { options } = el._dotTooltip
  state.options = options
  state.html = options.markdown ? markdown.render(options.content) : ''
  state.disabled = isDisabled(el)
  state.trigger = el
}

// `instant` skips the fade for warm, keyboard, press and tap opens: only a cold
// hover fades in.
function open(el, instant = false) {
  if (!el.isConnected || !el._dotTooltip?.options) return
  if (repeatsVisibleText(el, el._dotTooltip.options)) return
  if (shown?.trigger && shown.trigger !== el) close()
  layer().instant = instant
  show(el)
  if (!el._dotTooltip.namedByTooltip) describe(el, true)
  document.addEventListener('keydown', onDocumentKeydown, true)
  document.addEventListener('pointerdown', onDocumentPointerdown, true)
}

function close() {
  clearTimeout(showTimer)
  clearTimeout(hideTimer)
  if (!shown?.trigger) return
  describe(shown.trigger, false)
  shown.trigger = null
  lastHiddenAt = Date.now()
  document.removeEventListener('keydown', onDocumentKeydown, true)
  document.removeEventListener('pointerdown', onDocumentPointerdown, true)
}

function scheduleShow(el, immediate = false) {
  clearTimeout(hideTimer)
  clearTimeout(showTimer)
  if (shown?.trigger === el) return
  const warm = Boolean(shown?.trigger) || Date.now() - lastHiddenAt < WARM_WINDOW_MS
  const delay = immediate || warm ? 0 : el._dotTooltip.options.delay
  if (delay === 0) open(el, immediate || warm)
  else showTimer = setTimeout(() => open(el), delay)
}

function scheduleHide(grace = 0) {
  clearTimeout(showTimer)
  clearTimeout(hideTimer)
  if (!shown?.trigger) return
  if (grace && shown.options.markdown) hideTimer = setTimeout(close, grace)
  else close()
}

function onDocumentKeydown(event) {
  if (event.key === 'Escape') close()
}

function onDocumentPointerdown(event) {
  if (shown.trigger?.contains(event.target) || document.getElementById(TOOLTIP_ID)?.contains(event.target)) return
  close()
}

function isKeyboardFocus(el) {
  try {
    return el.matches(':focus-visible')
  } catch {
    return true
  }
}

function listeners(el) {
  const state = el._dotTooltip
  return {
    pointerenter(event) {
      if (event.pointerType === 'touch' || !state.options || state.suppressed) return
      if (pointerMovedAt < state.mountedAt) {
        if (state.waitForMove) el.removeEventListener('pointermove', state.waitForMove)
        state.waitForMove = () => state.options && !state.suppressed && scheduleShow(el)
        el.addEventListener('pointermove', state.waitForMove, { once: true })
        return
      }
      scheduleShow(el)
    },
    pointerleave(event) {
      if (event.pointerType === 'touch') return
      if (state.waitForMove) el.removeEventListener('pointermove', state.waitForMove)
      state.waitForMove = null
      state.suppressed = false
      if (shown?.trigger === el || showTimer) scheduleHide(LEAVE_GRACE_MS)
    },
    pointerdown(event) {
      if (!state.options || event.pointerType === 'touch') return
      if (keepsTooltipOnPress(el)) scheduleShow(el, true)
      else {
        state.suppressed = true
        scheduleHide()
      }
    },
    pointerup(event) {
      if (!state.options || event.pointerType !== 'touch' || !keepsTooltipOnPress(el)) return
      if (shown?.trigger === el) close()
      else scheduleShow(el, true)
    },
    focusin() {
      if (state.options && isKeyboardFocus(el)) scheduleShow(el, true)
    },
    focusout(event) {
      if (!el.contains(event.relatedTarget) && shown?.trigger === el) close()
    },
  }
}

function plainText(options) {
  if (!options.markdown) return options.content
  return new DOMParser().parseFromString(markdown.render(options.content), 'text/html').body.textContent.trim()
}

function hasOwnName(el) {
  return (
    el.hasAttribute('aria-label') ||
    el.hasAttribute('aria-labelledby') ||
    el.labels?.length > 0 ||
    el.textContent.trim() !== ''
  )
}

function decorate(el) {
  const state = el._dotTooltip
  const { options } = state
  const nonInteractive = !isInteractive(el)
  el.classList.toggle('dot-tooltip-trigger', Boolean(options) && nonInteractive)
  if (options && !state.namedByTooltip && !hasOwnName(el)) state.namedByTooltip = true
  if (options && state.namedByTooltip) el.setAttribute('aria-label', plainText(options))
  else if (state.namedByTooltip) {
    el.removeAttribute('aria-label')
    state.namedByTooltip = false
  }
  if (state.namedByTooltip && nonInteractive && !el.matches(FOCUSABLE_SELECTOR)) {
    el.setAttribute('tabindex', '0')
    el.removeAttribute('aria-hidden')
    if (!el.hasAttribute('role')) el.setAttribute('role', 'img')
    state.madeFocusable = true
  } else if (!state.namedByTooltip && state.madeFocusable) {
    el.removeAttribute('tabindex')
    state.madeFocusable = false
  }
}

export function hideTooltip() {
  close()
}

export function isTooltipShown() {
  return Boolean(shown?.trigger)
}

export const vTooltip = {
  mounted(el, binding) {
    watchPointer()
    el._dotTooltip = {
      options: readOptions(binding.value, binding.modifiers),
      suppressed: false,
      mountedAt: performance.now(),
    }
    el._dotTooltip.listeners = listeners(el)
    for (const [type, handler] of Object.entries(el._dotTooltip.listeners)) el.addEventListener(type, handler)
    decorate(el)
  },
  updated(el, binding) {
    const state = el._dotTooltip
    if (!state) return
    state.options = readOptions(binding.value, binding.modifiers)
    decorate(el)
    if (shown?.trigger !== el) return
    if (state.options) show(el)
    else close()
  },
  beforeUnmount(el) {
    const state = el._dotTooltip
    if (!state) return
    if (shown?.trigger === el) close()
    for (const [type, handler] of Object.entries(state.listeners)) el.removeEventListener(type, handler)
    if (state.waitForMove) el.removeEventListener('pointermove', state.waitForMove)
    delete el._dotTooltip
  },
}
