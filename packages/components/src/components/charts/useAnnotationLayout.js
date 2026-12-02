import { computed, provide, reactive } from 'vue'
import { CHART_PLACEMENT } from './chartContext'
import { PLACEMENT_ORDER, resolvePlacement, shedCountOffers, shedTitle } from './annotationPlacement'
import { measureText } from './textMeasure'
import { pillBox } from './chartTypography'

const EMPTY = Object.freeze({ byId: new Map(), shed: [], boxes: [], annotations: [], taken: [] })
const WITHDRAWN = Object.freeze({ index: 0, dx: 0, dy: 0, box: null, lead: null, shed: true, onInk: false })
// The air between the count and the edge it stands at.
const SHED_PAD = 6

/**
 * The placement host every chart shell runs: it provides `CHART_PLACEMENT`,
 * resolves every claim its annotations make in one pass
 * (`annotationPlacement.js`) and counts what had nowhere to go, so a note
 * that loses its words says so on a pie or a heatmap exactly as it does on a
 * bar chart.
 *
 * `geometry()` is null until the chart has a layout, then
 * `{ bounds, reserved, hitsInk, inkReach, plot, noteBand, right, type, axisText }`:
 * the drawing, the boxes the shell itself keeps (a colour key, the tools
 * gutter), how a box is tested against the marks, the plot and its note band,
 * the x the count's right edge may reach, the chart's typography, and,
 * optionally, a function giving the boxes of its axes' own words, which the
 * count keeps off wherever it has an offer clear of them.
 *
 * Returns `claims`, what each annotation asked for, keyed by registration;
 * `placement`, `{ byId, shed, boxes, annotations, taken }` (every resolution,
 * the words of each shed label, the boxes the labels took, the part of those
 * an annotation's own label took, and everything taken including the
 * reserved boxes and the leads); and `shedMark`, the count's own box with its
 * text and title, or null when nothing was shed.
 *
 * `annotations` leaves out a saved figure's text labels: they go through the
 * pass (`saved-value`), but they are the figure's readings, bare words as wide
 * as their box, and a gridline runs on under them as it does under the marks'.
 *
 * `leftOut()`, the words of labels the marks themselves had no room for (a
 * saved figure's, `CHART_UNDRAWN_LABELS`), which the count stands for too: a
 * reader on a phone sees that the chart left them out, and the title says
 * them.
 */
export function useAnnotationLayout(geometry, leftOut = () => []) {
  const claims = reactive(new Map())
  const reserves = reactive(new Map())
  // What no label may cover: the boxes the shell keeps and the readings the
  // marks print. Read from the layout and the marks alone, never from a
  // claim, so an annotation that trims its own ink to these cannot move a
  // label by doing so.
  const reserved = computed(() => {
    const out = [...(geometry()?.reserved || [])]
    for (const boxes of reserves.values()) for (const box of boxes || []) if (box) out.push(box)
    return out
  })
  const placement = computed(() => {
    const g = geometry()
    const flat = []
    for (const [id, list] of claims) {
      for (const claim of list || [])
        if (claim?.candidates)
          flat.push({
            ...claim,
            id: `${id} ${claim.key ?? ''}`,
            together: claim.together == null ? null : `${id} ${claim.together}`,
          })
    }
    if (!g || !flat.length) return EMPTY
    const options = { bounds: g.bounds, reserved: reserved.value, hitsInk: g.hitsInk, inkReach: g.inkReach }
    let byId = resolvePlacement(flat, options)
    // Labels that print all or none (`together`) are withdrawn whole where
    // the pass sheds any of them, and it runs again without them, so no box
    // stays taken by a label that is not drawn. Each run withdraws at least
    // one more group, so this ends.
    const withdrawn = new Set()
    for (;;) {
      const more = flat.filter(c => c.together && !withdrawn.has(c.together) && byId.get(c.id)?.shed)
      if (!more.length) break
      for (const c of more) withdrawn.add(c.together)
      byId = resolvePlacement(
        flat.filter(c => !withdrawn.has(c.together)),
        options
      )
    }
    for (const c of flat) if (withdrawn.has(c.together)) byId.set(c.id, WITHDRAWN)
    const shed = []
    const boxes = []
    const annotations = []
    const leads = []
    for (const claim of flat) {
      const at = byId.get(claim.id)
      if (at?.shed) {
        if (!claim.quietShed) shed.push(claim.label || claim.kind)
      } else if (at?.box) {
        boxes.push(at.box)
        if (PLACEMENT_ORDER.includes(claim.kind)) annotations.push(at.box)
        if (at.lead) leads.push(at.lead)
      }
    }
    return { byId, shed, boxes, annotations, taken: [...reserved.value, ...boxes, ...leads] }
  })
  provide(CHART_PLACEMENT, {
    claim: (id, list) => claims.set(id, list),
    reserve: (id, boxes) => reserves.set(id, boxes),
    remove: id => {
      claims.delete(id)
      reserves.delete(id)
    },
    placements: computed(() => placement.value.byId),
    reserved,
  })

  // The count stands where the labels are and goes through the same pass,
  // against everything that pass already placed and the axes' own words. It
  // is the one thing on the chart that is never itself shed, since the
  // evidence must not be what vanishes: with nowhere free it is drawn at its
  // last offer anyway, beneath the plot, where the axis gives way to it.
  const shedMark = computed(() => {
    const g = geometry()
    const { taken } = placement.value
    const shed = [...placement.value.shed, ...leftOut()]
    if (!g?.plot || !shed.length) return null
    const text = `+${shed.length}`
    const w = Math.ceil(measureText(text, g.type.font.annotation)) + 12
    const h = pillBox(g.type.size.annotation)
    const candidates = shedCountOffers({ plot: g.plot, noteBand: g.noteBand, right: g.right, w, h, pad: SHED_PAD })
    const at = resolvePlacement([{ id: 'shed', kind: 'shed', candidates }], {
      bounds: g.bounds,
      reserved: [...taken, ...(g.axisText?.() ?? [])],
      hitsInk: g.hitsInk,
      inkReach: g.inkReach,
    }).get('shed')
    const box = at?.box ?? candidates[candidates.length - 1].box
    return { ...box, text, title: shedTitle(shed) }
  })

  return { placement, shedMark, claims }
}
