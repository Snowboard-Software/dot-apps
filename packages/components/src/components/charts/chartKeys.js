/**
 * The keys a native chart takes from the page, the same in every family so a
 * reader can predict them: Left and Up step back, Right and Down step
 * forward, Home and End jump to the ends, Escape dismisses one layer a
 * press, and Enter and Space act on a reading where the chart offers an
 * action (a drill, a selection, a breakdown). A family calls preventDefault
 * only when one of these answers, so every other key (PageDown, a letter, a
 * shortcut held with Alt, Control or Meta, such as Alt+Left for Back or
 * Control+Enter) still reaches the page and the browser.
 */

const BACK = new Set(['ArrowLeft', 'ArrowUp'])
const FORWARD = new Set(['ArrowRight', 'ArrowDown'])

/** A key held with Alt, Control or Meta, which a chart leaves to the page (but a grid's Control+Home and End). */
export const shortcut = event => event.altKey || event.ctrlKey || event.metaKey

/** Enter or Space pressed alone: the keys that act on a reading where the chart offers an action. */
export const actionKey = event => (event.key === 'Enter' || event.key === ' ') && !shortcut(event)

/**
 * Where a walk along a line of `count` readings goes on `event` from `index`
 * (null or negative before the first reading), or undefined when the key is
 * not the chart's. The first step forward lands on the first reading and the
 * first step back on the last. `wrap` makes a ring of them, as a pie's slices
 * are; every other family stops at its ends.
 */
export function stepKey(event, index, count, { wrap = false } = {}) {
  if (!count || shortcut(event)) return undefined
  if (event.key === 'Home') return 0
  if (event.key === 'End') return count - 1
  const step = FORWARD.has(event.key) ? 1 : BACK.has(event.key) ? -1 : 0
  if (!step) return undefined
  if (index == null || index < 0) return step > 0 ? 0 : count - 1
  return wrap ? (index + step + count) % count : Math.max(0, Math.min(count - 1, index + step))
}

const GRID_MOVES = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] }

/**
 * Where a walk over a `cols` by `rows` grid goes on `event` from `cell`
 * (`{ xi, yi }`, null before the first reading), or undefined when the key is
 * not the chart's. Arrows move one cell and stop at the edges, Home and End
 * go to the ends of the row, and Control with them to the first and last
 * cell, as in the WAI-ARIA grid pattern. The first arrow lands on the first
 * cell.
 */
export function gridKey(event, cell, cols, rows) {
  if (!cols || !rows || event.altKey || event.metaKey) return undefined
  const yi = cell?.yi ?? 0
  if (event.key === 'Home') return event.ctrlKey ? { xi: 0, yi: 0 } : { xi: 0, yi }
  if (event.key === 'End') return event.ctrlKey ? { xi: cols - 1, yi: rows - 1 } : { xi: cols - 1, yi }
  const move = !event.ctrlKey && GRID_MOVES[event.key]
  if (!move) return undefined
  if (!cell) return { xi: 0, yi: 0 }
  return {
    xi: Math.max(0, Math.min(cols - 1, cell.xi + move[0])),
    yi: Math.max(0, Math.min(rows - 1, cell.yi + move[1])),
  }
}

/**
 * Escape closes one layer a press. When the chart has something `open` to
 * dismiss (a reading, a zoom), it takes the key, so the full-screen frame or
 * dialog around it stays open until the next press, and answers true for the
 * caller to dismiss it. With nothing open, the key is the next layer's.
 */
export function dismissKey(event, open) {
  if (event.key !== 'Escape' || !open) return false
  event.preventDefault()
  return true
}
