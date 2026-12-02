// Motion for code that animates from JS (WAAPI, timers, scrolling). The CSS side,
// and the rules for when to animate at all, are in src/styles/motion.css and the
// "Motion" section of DESIGN.md. Keep these numbers equal to the CSS tokens.

// Literal curves: element.animate() cannot resolve var(--ease-out).
export const EASE = {
  out: 'cubic-bezier(0.23, 1, 0.32, 1)',
  inOut: 'cubic-bezier(0.77, 0, 0.175, 1)',
  drawer: 'cubic-bezier(0.32, 0.72, 0, 1)',
}

export const DURATION = {
  press: 140,
  fast: 150,
  base: 200,
  modal: 220,
  collapse: 220,
  drawer: 240,
}

// How long the "you landed here" highlight (.motion-flash) holds and fades.
export const FLASH_MS = 1800

// How long a copy button shows its check before returning to the copy glyph.
export const COPY_RESET_MS = 2000

export function prefersReducedMotion() {
  return typeof window !== 'undefined' && (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false)
}

// For scrollIntoView / scrollTo. A literal `behavior: 'smooth'` overrides the CSS
// reduced-motion rule, so always go through this.
export function scrollBehavior() {
  return prefersReducedMotion() ? 'auto' : 'smooth'
}

// Plays the one-shot highlight on `el`, restarting it if it is already playing (a
// second click on the same citation replays it), and removes the class when it ends.
// 'motion-flash-child' tints the element's first child instead of the element.
// Other animations inside (spinners, pulses) bubble `animationend` here too; the
// name check ignores them.
export function flash(el, className = 'motion-flash') {
  if (!el) return
  el.classList.remove(className)
  void el.offsetWidth // restart the animation
  el.classList.add(className)
  const done = event => {
    if (event.animationName !== 'motion-flash') return
    el.classList.remove(className)
    el.removeEventListener('animationend', done)
  }
  el.addEventListener('animationend', done)
}
