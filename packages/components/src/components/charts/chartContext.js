import { computed, inject, nextTick, watch, watchEffect, onBeforeUnmount, Comment, Text, Fragment } from 'vue'
import { CHART_QUALITY } from './chartQuality'

/**
 * Scales a chart provides to the annotation primitives rendered inside it.
 *
 * Shape: `{ plot: { x, y, w, h }, xBand(label) -> { x, w } | null,
 * yBand(label) -> { y, h } | null }` for grids (the heatmap), and for
 * cartesian charts `{ plot, x(value) -> px | null, y(value) -> px | null,
 * yRight(value) -> px | null (only with a right axis), xBand(label) -> { x, w }
 * | null, noteBand: { y, h } | null, horizontal: bool }`, every pixel in the
 * chart's SVG space, so a note or a highlight anchors to data and follows
 * every resize. In a horizontal chart `x()` and `xBand()` run down the
 * category axis and `y()` across the value axis; annotations swap accordingly.
 *
 * Three keys are the **data** rather than the geometry, for an annotation that
 * points at a reading instead of at a value the author typed (see
 * `annotationData.js`): `data` (the series the chart drew, whole chart, with
 * what is hidden and each axis' format), `xsInView` (the categories or periods
 * on screen, so a line drawn across the plot is clipped to the zoom without
 * being refitted to it) and `xEndRoomMax` (the most the strip past the plot's
 * end can ever hold, so a reading printed there is reserved and never
 * borrowed).
 */
export const CHART_SCALES = Symbol('dotChartScales')

export function useChartScales() {
  return inject(CHART_SCALES, null)
}

/**
 * Room a chart's children ask it to keep. Every shell provides
 * `{ set(id, extent), remove(id) }` and lays itself out to hold what was
 * registered. Each shell reads the keys its layout has a use for (a pie only
 * `pin`, a heatmap only `noteBandHeight`); an extent carries any of:
 *
 * - `y`, `yRight`: a value or `[lo, hi]` the axis must include, so a
 *   reference line at a target above every bar is still drawn;
 * - `x`: the same along a numeric or time category axis (a saved note or
 *   shape at a coordinate);
 * - `endRoom`: pixels kept past the value axis' high end (above the plot when
 *   upright, beneath the axis titles and the note band, right of it when
 *   horizontal) for what marks print past their longest bar;
 * - `startRoom`: pixels kept inside the plot past the value axis' low end
 *   where that end is a sliver past zero (`niceWithStep`), set by the data
 *   rather than a tick, for what marks print past their lowest bar (a
 *   negative bar's value, a note under it);
 * - `xEndRoom`: pixels kept past the category axis' end, right of an upright
 *   plot, for what marks print past their last point (`LineMarks`'
 *   last-value labels), short of the frame's tools gutter;
 * - `xEndRows`: the pixel rows those readings ended up on, so the value axis
 *   standing beside that strip prints no tick of its own on one of them, two
 *   numbers at one height that disagree are one number too many;
 * - `paperEndFraction`: how far past the plot's right end a saved note's
 *   paper position stands, as a share of the plot, kept inside the SVG;
 * - `markPads`: the marks that can reach past each axis' ends, `{ x, y }`
 *   lists of `[value, reach px]`, which a numeric chart draws its data-ranged
 *   axes far enough inside the plot to hold, so no marker is cut at its edge;
 * - `noteBand`: true when a note wants the band above the plot, with
 *   `noteBandHeight` (pixels its wrapped words need) and `noteBandFraction`
 *   (the share of the chart a saved note's paper position stands above the
 *   plot) where it needs more than one row, and `noteBandPath`, the saved
 *   note a band that cannot fit is reported against;
 * - `pin`: `{ x, y, axis }`, the point a note is pinned to, which the chart
 *   hands its marks (a bar under one gives its outside label to the note);
 * - `markers`: a `<markers>` pill's periods and what it names, `[{ from, to,
 *   items }]`, so the hover card at a period lists every marker on it.
 */
export const CHART_EXTENTS = Symbol('dotChartExtents')

/**
 * Series keys whose marks carry no markers, so the chart draws a dot per
 * series at the hovered x in its own hover layer and the marks never
 * re-render on hover. A `{ set(id, keys), remove(id) }` registry of its own:
 * the layout reads every extent, so a wish it has no use for registered there
 * would lay the chart out again.
 */
export const CHART_HOVER_DOTS = Symbol('dotChartHoverDots')

function useChartExtents() {
  return inject(CHART_EXTENTS, null)
}

// Extents are small trees of plain objects, arrays and primitives.
const sameExtent = (a, b) => {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  return keys.every(k => sameExtent(a[k], b[k]))
}

/**
 * Keep `value` registered with a `{ set, remove }` registry for this
 * component's life, forwarding only a change in what it holds. A child's ask
 * is often derived from the very layout the chart computes from it, so
 * anything resolving to the same tree again never reaches the registry: the
 * layout settles instead of chasing its own tail. It is kept under `key`
 * where one is given, else under a fresh chart id.
 */
function useRegistration(registry, value, prefix, set = (r, id, v) => r.set(id, v), key = null) {
  if (!registry) return null
  const id = key ?? nextChartId(prefix)
  let last = null
  watchEffect(() => {
    const next = value.value
    if (sameExtent(next, last)) return
    last = next
    if (next) set(registry, id, next)
    else registry.remove(id)
  })
  onBeforeUnmount(() => registry.remove(id))
  return id
}

/**
 * Keep `extent` (a ref to an extent object or null) registered with the chart
 * for this component's life: the chart it is drawn in, or the chart's own
 * `registry` for an ask the shell makes for its marks.
 */
export function useExtentRegistration(extent, registry = useChartExtents()) {
  useRegistration(registry, extent, 'extent')
}

/** Keep `keys` (a ref to a list of series keys, or null) registered as `CHART_HOVER_DOTS`. */
export function useHoverDotsRegistration(keys) {
  useRegistration(inject(CHART_HOVER_DOTS, null), keys, 'hover-dots')
}

/**
 * Each mark component's ink, for a saved figure's labels another one fits:
 * a combo's line labels stay off its bars, and its bar labels off its line.
 * A `{ set(id, ink), remove(id), others(id) }` registry of its own, as
 * `CHART_HOVER_DOTS` is, since the layout never reads it. `ink` is
 * `{ boxes, runs }`: the boxes the marks fill (bars, markers) and the lines
 * they stroke (`{ top, sorted }`, as `strikes` reads them).
 */
export const CHART_MARK_INK = Symbol('dotChartMarkInk')

/**
 * A mark component's place in `CHART_MARK_INK`: `others()`, every other
 * component's ink (`onMarkInk` tests a box against it), and `register(ink)`,
 * which keeps this one's (a ref to `{ boxes, runs }`, or null) there for the
 * component's life. Read the others only where a label is fitted: that is
 * what makes one component's labels follow another's marks.
 */
export function useMarkInk() {
  const registry = inject(CHART_MARK_INK, null)
  // Its own key, not a chart id: the SVG's ids stay what they were.
  const id = Symbol('mark-ink')
  return {
    others: () => (registry ? registry.others(id) : []),
    register: ink => useRegistration(registry, ink, 'mark-ink', undefined, id),
  }
}

/**
 * A saved figure's labels the marks found no place for, so the reading at
 * each of those points carries the label's words instead (`fitSavedLabels`).
 * A `{ set(id, labels), remove(id) }` registry of its own, as
 * `CHART_HOVER_DOTS` is, since the layout never reads it.
 */
export const CHART_UNDRAWN_LABELS = Symbol('dotChartUndrawnLabels')

/**
 * Whether the chart is drawn as a still image (the export page): nothing on
 * it can be hovered or read from the keyboard, so a label the marks leave out
 * has nowhere else to be read.
 */
export const CHART_STILL = Symbol('dotChartStill')

const LOST_LABELS = Object.freeze({
  still: 'The authored labels do not all fit this image, which has no reading to carry the rest.',
  unread: 'The authored labels do not all fit, and their series has no reading to carry the rest.',
  stacked: 'The authored labels do not all fit inside their stacked segments.',
  funnel: "The funnel's stage labels do not all fit, and Plotly prints every one.",
})

/**
 * Keep `labels` (a ref to a list of `{ series, where: [category index,
 * observation index or null], text, pinned, unread, stacked, funnel }`) registered as
 * `CHART_UNDRAWN_LABELS`. A label with no reading to carry it is lost if it
 * is left out: in a still image, or where its series' reading is turned off
 * (`unread`, an author's `hoverinfo` of `skip` or `none`). So is a stack's
 * label its segment cannot hold across (`stacked`): the kit has no other
 * place for it, while Plotly turns or shrinks every label to stand in its
 * segment and on a phone's stack prints them all; and so is a funnel's
 * (`funnel`), whose stage labels Plotly prints every one. There one the marks found
 * no room for keeps the figure in Plotly, which prints every label; one given
 * up to a note pinned at its mark (`pinned`) does not, since the note stands
 * there in its place.
 */
export function useUndrawnLabels(labels) {
  useRegistration(
    inject(CHART_UNDRAWN_LABELS, null),
    computed(() => labels.value.map(label => [label.series, ...label.where, label.text, !!label.pinned])),
    'undrawn-labels'
  )
  const still = inject(CHART_STILL, false)
  const quality = inject(CHART_QUALITY, null)
  // Why a label left out is lost, or null where its reading carries it.
  const lost = label =>
    label.pinned
      ? null
      : still
        ? 'still'
        : label.unread
          ? 'unread'
          : label.stacked
            ? 'stacked'
            : label.funnel
              ? 'funnel'
              : null
  watch(
    () => labels.value.map(lost).find(Boolean) ?? null,
    async (reason, _, onCleanup) => {
      // A first layout, before the shell grants the room its labels ask for,
      // may leave one out that the next layout places.
      let stale = false
      onCleanup(() => {
        stale = true
      })
      await nextTick()
      if (!stale && reason)
        quality?.unsupported({
          code: 'text.label_overflow',
          path: 'data',
          message: LOST_LABELS[reason],
        })
    },
    { immediate: true, flush: 'post' }
  )
}

/**
 * The one pass that decides where every annotation's label goes when a chart
 * carries several (`annotationPlacement.js`). Every shell provides
 * `{ claim, reserve, remove, placements }` through `useAnnotationLayout`:
 *
 * - `claim(id, [{ key, kind, order, label, candidates }])`, the positions an
 *   annotation would accept, best first. One component may draw many labels (a
 *   `<markers>` draws a pill per period), so a claim is always a list and the
 *   answer comes back per `key`.
 * - `reserve(id, [box])`, boxes nothing may cover and nobody claimed: the
 *   readings the marks themselves print. The marks are the ones who decide
 *   which of those they draw, so they are the ones who can say where they are.
 * - `placements`, a ref to the resolved map: `{ index, dx, dy, box, lead,
 *   shed, onInk }` per claim, which is what a label reads to know where it
 *   ended up.
 * - `reserved`, a ref to every box nothing may cover (the shell's own and
 *   every `reserve`), derived from no claim (`useReservedInk`).
 *
 * A claim is derived from the layout and **never from the answer**: the room
 * asks go through `CHART_EXTENTS`, which this registry never touches, so the
 * two can never chase each other.
 */
export const CHART_PLACEMENT = Symbol('dotChartPlacement')

function useChartPlacement() {
  return inject(CHART_PLACEMENT, null)
}

// What an annotation is told outside any chart that runs the placement pass
// (a spec mounting one annotation on bare scales): draw the first thing you
// asked for, where you asked for it, and on nothing.
const UNPLACED = Object.freeze({ index: 0, dx: 0, dy: 0, shed: false, onInk: false })

/**
 * Claim room for this component's labels and read back where they went:
 * returns `key => { index, dx, dy, shed, onInk }`. `onInk` is whether the box
 * it got lies on the marks, which is what earns a label its backing.
 */
export function useAnnotationPlacement(claims) {
  const registry = useChartPlacement()
  const id = useRegistration(registry, claims, 'claim', (r, rid, v) => r.claim(rid, v))
  return key => (registry && id ? (registry.placements.value?.get(`${id} ${key ?? ''}`) ?? UNPLACED) : UNPLACED)
}

/**
 * The `<g>` a cartesian shell draws its marks' value labels in, as a ref:
 * after every mark and before the hover line and the annotations over the
 * marks, so a combo's line never strikes through a bar's number. Null
 * outside a shell, where a mark draws its labels in place.
 */
export const CHART_MARK_LABELS = Symbol('dotChartMarkLabels')

export function useMarkLabelLayer() {
  return inject(CHART_MARK_LABELS, null)
}

/** Boxes the marks print their own readings in; no annotation may cover one. */
export function useReservedBoxes(boxes) {
  useRegistration(useChartPlacement(), boxes, 'reserve', (r, id, v) => r.reserve(id, v))
}

/**
 * Every box the chart keeps clear, for an annotation whose own ink must stop
 * short of the marks' readings as its label does; none outside a chart. Read
 * it where the ink is drawn, never in a claim.
 */
export function useReservedInk() {
  const registry = useChartPlacement()
  return computed(() => registry?.reserved?.value ?? [])
}

const renderableCount = nodes => {
  let n = 0
  for (const node of nodes || []) {
    if (node == null || node === false) continue
    if (typeof node === 'string' || typeof node === 'number') {
      if (String(node).trim()) n += 1
      continue
    }
    if (Array.isArray(node)) {
      n += renderableCount(node)
      continue
    }
    if (node.type === Comment) continue
    if (node.type === Text) {
      if (String(node.children ?? '').trim()) n += 1
      continue
    }
    if (node.type === Fragment) {
      n += renderableCount(node.children)
      continue
    }
    n += 1
  }
  return n
}

/**
 * Whether a slot draws anything. A wrapper forwarding `<slot />` always has a
 * default slot, and a child behind a false `v-if` is a comment node; a grid
 * reserves its note band only for annotations that are actually there.
 */
export function slotHasContent(slot) {
  return typeof slot === 'function' && renderableCount(slot()) > 0
}

/**
 * The pixel span a category or period range covers along a cartesian chart's
 * category axis, clipped to the plot, or null when the range is not in view.
 *
 * Both ends resolve unclamped first, so a range lying entirely before or
 * entirely after what is on screen (its ends then clamp to the same edge) is
 * not drawn at all, the way `RefLine` already refuses an x outside the view;
 * a range that overlaps or spans the view is clipped to what is visible.
 * `minWidth` gives a range of no width (both ends on one point of a line)
 * that much room before clipping. `RefBand` and `ChartHighlight` share this,
 * so two annotations never disagree about the same x.
 */
export function visibleXSpan(scales, x1, x2, { minWidth = 0 } = {}) {
  if (!scales || typeof scales.x !== 'function' || !scales.plot) return null
  const bandAt = (v, clamp) => {
    const band = scales.xBand ? scales.xBand(v, { clamp }) : null
    if (band) return band
    const px = scales.x(v, { clamp })
    return px == null ? null : { x: px, w: 0 }
  }
  let a = bandAt(x1, false)
  let b = bandAt(x2, false)
  if (!a || !b) {
    const ca = a ?? bandAt(x1, true)
    const cb = b ?? bandAt(x2, true)
    if (!ca || !cb) return null
    if (!a && !b && ca.x === cb.x) return null
    a = ca
    b = cb
  }
  let lo = Math.min(a.x, b.x)
  let hi = Math.max(a.x + a.w, b.x + b.w)
  if (hi - lo < minWidth) {
    const grow = (minWidth - (hi - lo)) / 2
    lo -= grow
    hi += grow
  }
  const { plot } = scales
  const [edge0, edge1] = scales.horizontal ? [plot.y, plot.y + plot.h] : [plot.x, plot.x + plot.w]
  lo = Math.max(edge0, lo)
  hi = Math.min(edge1, hi)
  return hi > lo ? { lo, hi } : null
}

const flattenNodes = (nodes, out = []) => {
  for (const node of nodes || []) {
    if (node == null || node === false || typeof node === 'string' || typeof node === 'number') continue
    if (Array.isArray(node)) flattenNodes(node, out)
    else if (node.type === Fragment) flattenNodes(node.children, out)
    else if (node.type !== Comment && node.type !== Text) out.push(node)
  }
  return out
}

/**
 * A slot's vnodes in two lists, `under` and `over`, by whether `isUnder`
 * accepts the vnode's type: a cartesian chart draws a reference line or band
 * beneath its marks (a wash never tints a bar or a line, a target's hairline
 * never strikes through one) and every other annotation over them. Fragments
 * (a wrapper's forwarded slot, a `v-for`) are flattened and comments dropped,
 * so each annotation is mounted exactly once.
 */
export function splitNodes(nodes, isUnder) {
  const under = []
  const over = []
  for (const node of flattenNodes(nodes)) (isUnder(node.type, node) ? under : over).push(node)
  return { under, over }
}

let idSeq = 0
/** A page-unique id for SVG defs (gradients, clip paths); per component instance, never per module. */
export function nextChartId(prefix) {
  idSeq += 1
  return `${prefix}-${idSeq}`
}
/** Number ids from 1 again, on a page that holds no chart: the server's export page between images. */
export function restartChartIds() {
  idSeq = 0
}
