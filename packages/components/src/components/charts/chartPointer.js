import { onBeforeUnmount } from 'vue'
import { BRUSH_MIN_PX } from './chartMetrics'

// A finger has no hover. It reads the mark a tap lifts from, and on a chart
// that claims sideways slides (`touch-action: pan-y pinch-zoom`) it scrubs
// the readings, where a mouse or a pen would brush a zoom. The reading stays
// when it lifts, until a press lands elsewhere. Nothing reads on the press:
// the page keeps vertical slides, so a reading made there would flash on
// every scroll that starts on a chart.

export const isTouch = event => event?.pointerType === 'touch'

/** Where a press starts, for `isTap`. */
export const pressAt = event => ({ id: event.pointerId, x: event.clientX, y: event.clientY })

/**
 * A press (`pressAt`) and this release are one tap: the same pointer, and a
 * mouse or a pen moved less than a brush. A finger is the browser's to judge,
 * with a fingertip's slop (8 to 15 px, not a mouse's 6): a slide it takes for
 * a scroll is cancelled before it lifts, and a lift it does not count as a
 * tap sends no click. So a finger's lift reads, and what a tap opens waits
 * for that click.
 */
export const isTap = (press, event) =>
  !!press &&
  press.id === event.pointerId &&
  (isTouch(event) || Math.hypot(event.clientX - press.x, event.clientY - press.y) < BRUSH_MIN_PX)

/**
 * Calls `dismiss` once, on the next press outside `element`, and returns
 * what stops listening. A finger's pointerleave fires as it lifts, so it can
 * never end a reading. A press on the reading the kit floats over the page
 * (`.dot-inline-preview`) is not outside: its own controls take it.
 */
function onPressOutside(element, dismiss) {
  const press = event => {
    if (element?.contains(event.target) || event.target?.closest?.('.dot-inline-preview')) return
    stop()
    dismiss()
  }
  const stop = () => window.removeEventListener('pointerdown', press, true)
  window.addEventListener('pointerdown', press, true)
  return stop
}

/**
 * Holds a reading a finger made until the next press outside `element` (a
 * ref), then calls `clear`. Returns `hold`, called whenever a finger reads.
 */
export function useTouchReading(element, clear) {
  let stop = null
  onBeforeUnmount(() => stop?.())
  return function hold() {
    if (stop) return
    stop = onPressOutside(element.value, () => {
      stop = null
      clear()
    })
  }
}
