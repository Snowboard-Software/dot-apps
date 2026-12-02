// Live charts are the heaviest thing in a long chat: each Plotly figure holds hundreds of
// SVG nodes, its data and its event wiring, and every one of them costs layout, paint and
// hit-testing on every scroll frame. A chat keeps every chart it has drawn while there are
// few; past MAX_LIVE_CHARTS, the answers furthest from the reader give theirs back (their
// cards keep the exact height, so nothing moves) and draw again when the reader returns.
// Only an answer already far from view (see `far`) is ever released, and never one whose
// chart the reader has handled (zoomed, toggled a legend, opened full screen).
export const MAX_LIVE_CHARTS = 12

const owners = new Set()

/**
 * @param {{ liveCharts: () => number, far: () => boolean, pinned: () => boolean,
 *           distance: () => number, release: () => void }} owner
 * @returns {() => void} unregister
 */
export function registerChartOwner(owner) {
  owners.add(owner)
  return () => owners.delete(owner)
}

/** Release the furthest far-away charts until the live ones fit the budget again. */
export function enforceChartBudget() {
  let live = 0
  for (const owner of owners) live += owner.liveCharts()
  if (live <= MAX_LIVE_CHARTS) return
  const releasable = [...owners]
    .filter(owner => owner.liveCharts() > 0 && owner.far() && !owner.pinned())
    .map(owner => ({ owner, distance: owner.distance() }))
    .sort((a, b) => b.distance - a.distance)
  for (const { owner } of releasable) {
    if (live <= MAX_LIVE_CHARTS) break
    live -= owner.liveCharts()
    owner.release()
  }
}

// An app keeps every chart it draws, unlike a chat: a printout, full screen
// and a shared app's frame show the whole page, and none of them scrolls it
// first. What an app gains is its first screen sooner: those charts draw as
// their rows arrive and the rest while the page is idle, so no one task draws
// them all.
const waiting = new Set()
let turnBooked = false

/**
 * Draw an app chart without holding up the page. `draw` runs at once when
 * `target` is within a screen of the viewport, else in an idle moment, one
 * chart per moment and the waiting one nearest the reader first, so a scroll
 * finds its charts drawn and the page soon holds every chart. Returns a
 * function that gives up the chart's turn.
 */
export function drawNearestFirst(target, draw) {
  if (distanceFromView(target) < window.innerHeight) {
    draw()
    return () => {}
  }
  const chart = { target, draw }
  waiting.add(chart)
  bookTurn()
  return () => waiting.delete(chart)
}

function bookTurn() {
  if (turnBooked || !waiting.size) return
  turnBooked = true
  // A page that is never idle still draws a chart a second. Safari has no
  // requestIdleCallback: a turn a frame apart there.
  if (typeof requestIdleCallback === 'function') requestIdleCallback(takeTurn, { timeout: 1000 })
  else setTimeout(takeTurn, 16)
}

function takeTurn() {
  turnBooked = false
  let next = null
  for (const chart of waiting) {
    chart.distance = distanceFromView(chart.target)
    if (!next || chart.distance < next.distance) next = chart
  }
  waiting.delete(next)
  next?.draw()
  bookTurn()
}

// Cmd+P lays the page out straight after beforeprint, so a print made before
// the queue drains draws every waiting chart then. A native chart reaches the
// paper once the kit has loaded; a saved figure still compiles too late.
addEventListener('beforeprint', () => {
  for (const chart of waiting) chart.draw()
  waiting.clear()
})

// How far outside the viewport an element is, 0 when it shows.
function distanceFromView(el) {
  const box = el.getBoundingClientRect()
  return Math.max(box.top - window.innerHeight, -box.bottom, 0)
}
