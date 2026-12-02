/**
 * Where every label a chart's annotations draw actually ends up.
 *
 * Each annotation was built and tested on its own, and on its own each one is
 * right: a note takes the band above the plot, a reference line's label sits
 * just above its rule, a highlight's pill rides its outline's top edge, a
 * bracket's reading sits beside its rule. Put six of them on one card and
 * every one of those sentences is still true and the card is unreadable, two
 * notes a month apart share one box, a mean and a target band stack their
 * labels on one row, a reading lands on the line it measures. None of them
 * can fix it alone, because none of them can see the others.
 *
 * So the chart resolves them in **one pass**, and this file is that pass.
 *
 * **What an annotation hands in** is not a position but a set of positions it
 * would accept, best first (`candidates`), each saying which axis it may
 * slide along and how far, and whether it would lie over the marks. The pass
 * walks the claims in a stated order and gives each the first candidate, and
 * within a candidate the least movement, that is inside the drawing, clear
 * of every box already placed, and clear of the marks where it must be. What
 * finds nothing **sheds**: its label is not drawn, its ink is, and the chart
 * says so (`shed`), because a label that vanishes with no trace is worse than
 * one that never claimed the room.
 *
 * **The order is what the reader loses.** A trend's dashed fit still shows the
 * direction with no reading on it, so a trend gives way first; a marker's rule
 * still stands on its period and the hover card still names it; a reference
 * line still stands at a height the axis can be read against; an outline still
 * points at its range. A bracket without its number measures nothing, and a
 * note is *only* its sentence, a shed note leaves a dot and a lead pointing
 * at nothing, so those two are the last to give way. Placed first is kept
 * longest: one list, read from both ends.
 *
 * **The pass reads the layout and never writes to it.** Room a child asks the
 * shell to keep (`CHART_EXTENTS`, a note's band, an axis' margin, the strip
 * past the plot) is asked for from the layout alone, never from the outcome
 * here; that is what keeps the two registries from chasing each other's tails
 * through a resize, and why a chart of six annotations settles instead of
 * oscillating.
 *
 * Pure functions with no Vue and no DOM: every rule above is a test.
 */

/** The air two labels keep between them, and between a label and a mark. */
export const PLACEMENT_GAP = 4

/**
 * Placed first, shed last, by what the reader still has without the label.
 * A kind not named here is placed after every kind that is.
 *
 * A `<markers>` draws two kinds of ink and they are not worth the same: a
 * **span** lays a wash across the plot, which is a large mark with no name on
 * it once its pill is gone, while a **moment** is one hairline the hover card
 * still answers for. So a span's pill is placed before a moment's.
 */
export const PLACEMENT_ORDER = Object.freeze(['note', 'delta', 'highlight', 'ref', 'markers-span', 'markers', 'trend'])

const rankOf = kind => {
  const i = PLACEMENT_ORDER.indexOf(kind)
  return i < 0 ? PLACEMENT_ORDER.length : i
}

/** Do two boxes touch, with `gap` of air demanded between them? */
export function overlaps(a, b, gap = 0) {
  return a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap
}

/** Is the box wholly inside the drawing? Half a pixel of slack for rounding. */
export function inside(box, bounds) {
  if (!bounds) return true
  return (
    box.x >= bounds.x - 0.5 &&
    box.y >= bounds.y - 0.5 &&
    box.x + box.w <= bounds.x + bounds.w + 0.5 &&
    box.y + box.h <= bounds.y + bounds.h + 0.5
  )
}

/**
 * The rows each segment of a drawn polyline covers between the columns x0
 * and x1, `[top, bottom]` per segment that reaches them. A segment runs
 * through a box exactly when its rows across the box's columns meet the
 * box's rows, which is the whole of the test a label needs. A polyline drawn
 * left to right (`sorted`) is entered by bisecting, so labelling every point
 * of a long line costs a search per label, not a walk.
 */
export function segmentRows(poly, x0, x1, sorted) {
  let i = 1
  if (sorted) {
    let hi = poly.length - 1
    while (i < hi) {
      const mid = (i + hi) >> 1
      if (poly[mid][0] < x0) i = mid + 1
      else hi = mid
    }
  }
  const rows = []
  for (; i < poly.length; i++) {
    const [ax, ay] = poly[i - 1]
    const [bx, by] = poly[i]
    if (sorted && ax > x1) break
    const from = Math.max(x0, Math.min(ax, bx))
    const to = Math.min(x1, Math.max(ax, bx))
    if (from > to) continue
    const ends = ax === bx ? [ay, by] : [from, to].map(x => ay + ((by - ay) * (x - ax)) / (bx - ax))
    rows.push([Math.min(...ends), Math.max(...ends)])
  }
  return rows
}

/** Do a segment's rows `[top, bottom]` meet the box's rows, or come `pad` short of them? */
export const meets = ([top, bottom], box, pad = 0) => top < box.y + box.h + pad && bottom > box.y - pad

/** Does a run's line (`{ top, sorted }`, its drawn edge in pixels) pass through the box, or `pad` short of its rows? */
export const strikes = ({ top, sorted }, box, pad = 0) =>
  segmentRows(top, box.x, box.x + box.w, sorted).some(rows => meets(rows, box, pad))

/**
 * Does the box cover any of the marks' ink (`CHART_MARK_INK`, each `{ boxes,
 * runs }`): a box they fill, or a line through `strokeBox`, the part of a
 * label a line may not strike (its digits), as wide as the line is drawn
 * (a run's `pad`, half its stroke)?
 */
export function onMarkInk(inks, box, strokeBox = box) {
  return inks.some(
    ink => ink.boxes.some(mark => overlaps(box, mark)) || ink.runs.some(run => strikes(run, strokeBox, run.pad))
  )
}

const shift = (box, axis, by) => (axis === 'y' ? { ...box, y: box.y + by } : { ...box, x: box.x + by })

// A label's words inside the capsule that claims them: a line of its type
// sits 3px inside the capsule's top and bottom and 8px inside its sides
// (`pillBox` against `lineBox`, and the 16px `pillForms` adds).
const CAPSULE_PAD = Object.freeze({ x: 8, y: 3 })

/** The words a placed label's box holds, its capsule's padding taken off. */
export function labelText(box) {
  return {
    x: box.x + CAPSULE_PAD.x,
    y: box.y + CAPSULE_PAD.y,
    w: Math.max(0, box.w - 2 * CAPSULE_PAD.x),
    h: Math.max(0, box.h - 2 * CAPSULE_PAD.y),
  }
}

/**
 * A straight line with every box it runs through cut out of it, `air` px
 * clear of each on every side: a category's rule giving way to the pill that
 * names it, a gridline to the words standing on it. A line struck through a
 * label's text is read as part of it, and a backing drawn to hide the stroke
 * is one more mark covering ink we chose to draw. A box the line passes
 * beside leaves it whole.
 */
export function cutLine(line, boxes, air = 2) {
  let segments = [line]
  for (const box of boxes || []) if (box) segments = segments.flatMap(seg => cutOnce(seg, box, air))
  return segments
}

function cutOnce(line, box, air) {
  const flat = line.y1 === line.y2
  const across = flat ? line.y1 : line.x1
  const [c0, c1] = flat ? [box.y, box.y + box.h] : [box.x, box.x + box.w]
  if (across <= c0 - air || across >= c1 + air) return [line]
  const [lo, hi] = flat ? [line.x1, line.x2] : [line.y1, line.y2]
  const [a, b] = [Math.min(lo, hi), Math.max(lo, hi)]
  const [from, to] = flat ? [box.x - air, box.x + box.w + air] : [box.y - air, box.y + box.h + air]
  if (to <= a || from >= b) return [line]
  const part = (p, q) => (flat ? { ...line, x1: p, x2: q } : { ...line, y1: p, y2: q })
  return [from > a ? part(a, from) : null, to < b ? part(to, b) : null].filter(Boolean)
}

/**
 * The positions a candidate would take along the axis it slides on, nearest
 * its own first: where it wants to be, and, for every box already placed,
 * just before and just after that box. Those are the only positions that can
 * turn a collision into a fit, so the search is over them rather than over a
 * step size somebody had to invent.
 */
export function slidePositions(candidate, placed, gap = PLACEMENT_GAP, inkReach = null) {
  const { box, slide } = candidate
  if (!slide?.axis) return [0]
  const axis = slide.axis
  const start = axis === 'y' ? box.y : box.x
  const size = axis === 'y' ? box.h : box.w
  const lo = Number.isFinite(slide.lo) ? slide.lo : start
  const hi = Number.isFinite(slide.hi) ? slide.hi : start
  const wanted = [start]
  for (const p of placed) {
    const pStart = axis === 'y' ? p.y : p.x
    const pSize = axis === 'y' ? p.h : p.w
    wanted.push(pStart - gap - size, pStart + pSize + gap)
  }
  // A box that would lie on the marks steps to where that ink ends, and on
  // from there, each way, for as long as the next marks still cover it: a
  // label beside a rule that crosses a row of bars finds the nearest clear air
  // rather than only the gap beside the first bar. Without this the search
  // has only the other labels to go by, and a reading beside a bracket on a
  // chart of bars would find no way off them at all. Each step lands past all
  // the ink the box was on, so a walk always ends; the cap bounds what one
  // costs on a plot of hundreds of thin marks, where 64 steps have passed at
  // least 64 of them. A step past the end of the travel still tries the end
  // itself: the air
  // between the last mark and the plot's edge can hold the box without the
  // gap kept from the mark, and a label that sheds there had room.
  if (candidate.clearOfInk && inkReach) {
    const [min, max] = [Math.min(lo, hi), Math.max(lo, hi)]
    for (const down of [true, false]) {
      let reach = inkReach(box, axis)
      for (let step = 0; reach && step < 64; step++) {
        const want = down ? reach.lo - gap - size : reach.hi + gap
        const at = Math.max(min, Math.min(want, max))
        wanted.push(at)
        if (at !== want) break
        reach = inkReach(shift(box, axis, at - start), axis)
      }
    }
  }
  const seen = new Set()
  const out = []
  for (const v of wanted) {
    const at = Math.max(Math.min(lo, hi), Math.min(v, Math.max(lo, hi)))
    const key = Math.round(at * 2)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(at)
  }
  return out.sort((a, b) => Math.abs(a - start) - Math.abs(b - start)).map(v => v - start)
}

/**
 * Resolve every claim to `{ index, dx, dy, box, lead, shed, onInk }`, keyed by the claim's id.
 *
 * `onInk` is what makes a label's **backing earned rather than default**: it
 * says whether the box it actually got lies on the marks. In the axis margin,
 * in the note band, in the strip past the plot and in clear air inside it the
 * answer is no and the label is text and nothing else; a label that had to
 * land on a bar or a line gets the card behind it, because `--foreground` on
 * the worst of Dot's own palette slots measures 2.28:1 and `--muted-foreground`
 * 1.03:1, against the 4.5:1 an 11px label needs. It is read from where the box
 * **ended up**, never from where it asked to go.
 *
 * `claims` are `{ id, kind, order, label, candidates: [{ box, slide, clearOfInk, lead, rise }] }`.
 * A claim with no candidates at all is a label that cannot be drawn anywhere
 * (its words fit no box), and it sheds like any other. `rise` is a second
 * travel, across `slide`'s: the rows the box may step to, each searched along
 * `slide` in turn, nearest row first, and the answer's `dx`/`dy` carry both.
 * `reserved` are boxes nothing may cover and nobody claimed, the marks' own
 * value labels, the frame's tools gutter: the data's readings outrank every
 * annotation, since they *are* the data.
 *
 * `lead` is the hairline a candidate draws from its point to its box, as a
 * box of no width (or no height). A candidate that slides only as far as its
 * point stays inside its box draws the same lead wherever it lands, so the
 * lead is fixed per candidate. Among the annotations it is taken like a box:
 * a lead may cross no annotation's label placed before it, and no
 * annotation's label placed after may cover it, which is what keeps a note in
 * the row beneath the band off the lead of the note above it. The marks are
 * another matter, as they always were: a lead may cross a bar, and a mark's
 * own reading (reserved, or a kind `PLACEMENT_ORDER` does not name) keeps
 * its place over a lead, since the data outranks every annotation.
 *
 * `clearOfInk` is a candidate saying it must not lie on the marks, which is
 * every label the kit draws **in an opaque box**, a note, a pill, since one
 * of those does not sit over a bar, it hides it. Bare text hides nothing, so
 * a reading that is the whole annotation (a bracket's number, which without it
 * measures nothing) offers a last candidate that does not ask, and prints over
 * the marks rather than shedding.
 */
export function resolvePlacement(
  claims,
  { bounds = null, reserved = [], hitsInk = null, inkReach = null, gap = PLACEMENT_GAP } = {}
) {
  const ordered = (claims || [])
    .map((claim, i) => ({ claim, i }))
    .sort((a, b) => rankOf(a.claim.kind) - rankOf(b.claim.kind) || cmp(a.claim.order, b.claim.order) || a.i - b.i)
  const kept = (reserved || []).filter(Boolean).map(box => ({ ...box }))
  // What the labels took, apart from what the marks kept, and the leads.
  const labels = []
  const leads = []
  const out = new Map()
  for (const { claim } of ordered) {
    const annotation = PLACEMENT_ORDER.includes(claim.kind)
    const taken = place(claim, kept, labels, annotation ? leads : [], { bounds, hitsInk, inkReach, gap })
    if (taken) {
      labels.push(taken.box)
      if (taken.lead) leads.push(taken.lead)
      out.set(claim.id, {
        index: taken.index,
        dx: taken.dx,
        dy: taken.dy,
        box: taken.box,
        lead: taken.lead,
        shed: false,
        // A candidate that demanded clear air got it; only the ones that would
        // rather print on the marks than lose their number can land on ink.
        onInk: !!hitsInk && !claim.candidates[taken.index]?.clearOfInk && hitsInk(taken.box),
      })
    } else {
      out.set(claim.id, { index: 0, dx: 0, dy: 0, box: null, lead: null, shed: true, onInk: false })
    }
  }
  return out
}

const cmp = (a, b) => (a == null ? 0 : b == null ? 0 : a < b ? -1 : a > b ? 1 : 0)

function place(claim, kept, labels, leads, { bounds, hitsInk, inkReach, gap }) {
  const placed = [...kept, ...labels, ...leads]
  const candidates = claim?.candidates || []
  for (let index = 0; index < candidates.length; index++) {
    const candidate = candidates[index]
    if (!candidate?.box) continue
    const lead = candidate.lead ?? null
    if (lead && [...labels, ...leads].some(p => overlaps(lead, p))) continue
    const axis = candidate.slide?.axis
    // A candidate that may also step off its row (`rise`) tries each row it
    // could take, nearest first, and slides along each as any other would.
    // The rows are found the way a slide's positions are, past the boxes and,
    // for a label that keeps off the marks, past the ink. From the boxes
    // alone, a label with only bars in its way would have no row but its own,
    // and one more box anywhere (a colour key, the tools gutter) would let it
    // rise: whether it may leave its rule would hang on boxes nowhere near it.
    const across = candidate.rise?.axis
    const rows = across ? slidePositions({ ...candidate, slide: candidate.rise }, placed, gap, inkReach) : [0]
    for (const up of rows) {
      const row = across ? { ...candidate, box: shift(candidate.box, across, up) } : candidate
      for (const by of slidePositions(row, placed, gap, inkReach)) {
        const box = shift(row.box, axis, by)
        if (!inside(box, bounds)) continue
        if (candidate.clearOfInk && hitsInk && hitsInk(box)) continue
        if (placed.some(p => overlaps(box, p, gap))) continue
        const moved = along => (axis === along ? by : 0) + (across === along ? up : 0)
        return { index, dx: moved('x'), dy: moved('y'), box, lead }
      }
    }
  }
  return null
}

// How far a label's capsule tucks over the rule it names, so the words sit
// just beside the line rather than a capsule's padding away from it: the
// capsule is 3px taller than a line of its type on each side and 8px wider.
const TUCK = Object.freeze({ x: 4, y: 2 })
// A label in a band's own wash keeps this far inside each edge, so its box
// stays off the 1px hairline that draws the edge.
const EDGE_INSET = 1

/**
 * Where a value reference's label stands, best first, one answer for
 * `RefLine` and `RefBand` both, so a line and a band never disagree about
 * where a label belongs.
 *
 * **Inside the plot, at the far end of its rule**: right-aligned just above a
 * level, or beside an upright rule at the plot's top, on the side its values
 * grow; then just past the rule's other side. A band first offers its own
 * wash, when its words fit there. Each slides back along the rule until it is
 * clear of the marks, which keeps it on the line it names.
 *
 * **Then a step off the rule**, by at most the label's own depth: the same
 * offers again, each free to move away from the line (`rise`). On a card that
 * prints its bars' values the readings stand just over the bars' tops, a few
 * pixels from an average that runs through them, and the box tucked on the
 * rule touches one of them where the air a few pixels higher is clear: a
 * half-width card's Monthly revenue had 78px of it over its first months and
 * shed its average for want of 5. Only after every form has failed on the
 * rule, since a label on its line is read against it without a second look.
 *
 * Never in the value axis' margin, where its value's tick would be: there it
 * took that tick's text (the ruler read $200K, Average, $100K) and widened the
 * margin by its own width, a third of a phone's card. Not even as a last
 * resort, since room kept for a label only when it turns out to need it would
 * be the layout reading this pass (see the header).
 *
 * And never on the marks. A reference is drawn beneath them, so a label there
 * is either painted over or cut out of the bars, and a bar cut short under a
 * label reads as a shorter bar: Monthly revenue's Aug and Sep, above their
 * average, read as below it. `widths` are the label's forms, widest first
 * (`labelCuts`), and each offer says which one it holds (`fit`): every
 * position for the whole label comes before any for a cut one, and a label
 * that no form clears sheds, its rule standing, its words in the chart's
 * count. There are no offers at all for words wider or taller than the plot.
 *
 * `lo`/`hi` are the band's ends along the value axis in pixels; a line is a
 * band with no width.
 */
export function refValueOffers(s, { lo, hi = lo, w, widths = [w], h }) {
  const plot = s.plot
  const [a, b] = [Math.min(lo, hi), Math.max(lo, hi)]
  const offers = widths.flatMap((w, fit) => {
    // Across the rule: a band's own wash where its words fit, then `ahead`,
    // just past the edge its values grow towards (above a level, right of an
    // upright rule), then `behind`, just past the other. The tuck never takes
    // a capsule past the plot's edge, so a rule on the edge has its words
    // just inside it.
    const ahead = s.horizontal ? Math.max(plot.x, b - TUCK.x) : Math.min(plot.y + plot.h - h, a - h + TUCK.y)
    const behind = s.horizontal ? Math.min(plot.x + plot.w - w, a - w + TUCK.x) : Math.max(plot.y, b - TUCK.y)
    const holds = b - a >= (s.horizontal ? w : h) + 2 * EDGE_INSET
    const inBand = !holds ? null : s.horizontal ? b - w - EDGE_INSET : a + EDGE_INSET
    const slide = s.horizontal
      ? { axis: 'y', lo: plot.y, hi: plot.y + plot.h - h }
      : { axis: 'x', lo: plot.x, hi: plot.x + plot.w - w }
    // How far a box beside the rule may step away from it: its own depth
    // across the rule, inside the plot. `grows` is the way values grow in
    // pixels, which is the way `ahead` steps off.
    const [depth, from, to] = s.horizontal ? [w, plot.x, plot.x + plot.w - w] : [h, plot.y, plot.y + plot.h - h]
    const grows = s.horizontal ? 1 : -1
    const away = (at, dir) => ({
      axis: s.horizontal ? 'x' : 'y',
      lo: dir < 0 ? Math.max(from, at - depth) : at,
      hi: dir < 0 ? at : Math.min(to, at + depth),
    })
    return [
      [inBand, 0],
      [ahead, grows],
      [behind, -grows],
    ]
      .filter(([at]) => at != null)
      .map(([at, dir]) => ({
        box: s.horizontal ? { x: at, y: plot.y, w, h } : { x: plot.x + plot.w - w, y: at, w, h },
        slide,
        clearOfInk: true,
        fit,
        rise: dir ? away(at, dir) : null,
      }))
      .filter(offer => inside(offer.box, plot))
  })
  // Every form on its rule first, then the same offers again, each free to
  // step off the rule by its own depth. A band's own wash is no rule's side,
  // so it never steps.
  return [...offers.map(offer => ({ ...offer, rise: null })), ...offers.filter(offer => offer.rise)]
}

/**
 * Where a category reference's pill stands: it rides the end of its own rule
 * and slides back along it, down it where the rule stands up, back along it
 * where the categories run down the plot, which is what keeps it on the line
 * it names whatever it has to clear. Like a value's label it never lands on
 * the marks it is drawn beneath: each of its forms (`widths`, `fit`) rides
 * the rule in turn, and one that none clears sheds.
 */
export function refCategoryOffers(s, { pos, w, widths = [w], h }) {
  const plot = s.plot
  // `onOwnInk` says the pill lands on the annotation's **own** rule, which the
  // marks-only ink test cannot see: a category's pill sits on the line it
  // names, so that line is cut at the pill rather than the pill growing a box
  // to hide it.
  return widths.map((w, fit) => {
    const along = p => Math.max(plot.x + w / 2, Math.min(p, plot.x + plot.w - w / 2))
    const onRule = s.horizontal
      ? {
          box: { x: plot.x + plot.w - w - 4, y: pos - h / 2, w, h },
          slide: { axis: 'x', lo: plot.x, hi: plot.x + plot.w - w - 4 },
        }
      : {
          box: { x: along(pos) - w / 2, y: plot.y - h / 2, w, h },
          slide: { axis: 'y', lo: plot.y - h / 2, hi: plot.y + plot.h - h },
        }
    return { ...onRule, clearOfInk: true, onOwnInk: true, fit }
  })
}

/**
 * Where the count of shed labels stands, best first, each tried against what
 * the pass already placed: at the end of the note band, where the labels
 * are; then the plot's own top right, walking down its edge until it is
 * clear of the marks, and then along the plot's top; and last the row
 * beneath the plot, which is outside it and so never over one, but is the
 * axis' own. A shell names its axis' words (`axisText`): the count stands
 * clear of them wherever an offer is, and where none is, they give way to it
 * in that last row. `right` is the x its right edge may reach.
 */
export function shedCountOffers({ plot, noteBand, right, w, h, pad }) {
  const x = right - pad - w
  const list = []
  if (noteBand) {
    list.push({ box: { x, y: noteBand.y + (noteBand.h - h) / 2, w, h }, slide: { axis: 'x', lo: plot.x, hi: x } })
  }
  const top = { x, y: plot.y + pad, w, h }
  list.push({ box: top, slide: { axis: 'y', lo: plot.y + pad, hi: plot.y + plot.h - h }, clearOfInk: true })
  list.push({ box: top, slide: { axis: 'x', lo: plot.x, hi: x }, clearOfInk: true })
  list.push({ box: { x, y: plot.y + plot.h + pad, w, h }, slide: { axis: 'x', lo: plot.x, hi: x } })
  return list
}

/**
 * What a chart says when labels were shed: how many, and which, one line per
 * shed label, so the count above the plot leads back to the words it stands
 * for rather than merely admitting that something is missing.
 */
export function shedTitle(labels) {
  const list = (labels || []).filter(Boolean)
  if (!list.length) return ''
  const what = list.length === 1 ? 'label' : 'labels'
  return `${list.length} ${what} had no room on this chart: ${list.join('; ')}.`
}

/** The same evidence for a screen reader, joined onto the chart's own label; empty when nothing was shed. */
export function unplacedPhrase(n) {
  return n > 0 ? `${n} annotation ${n === 1 ? 'label' : 'labels'} not shown` : ''
}

/** The same for an author's labels the marks left to the reading at their points. */
export function leftOutPhrase(n) {
  return n > 0
    ? `${n} data ${n === 1 ? 'label' : 'labels'} not shown, read at ${n === 1 ? 'its point' : 'their points'}`
    : ''
}
