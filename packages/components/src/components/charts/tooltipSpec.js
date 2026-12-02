/**
 * What a chart's hover card shows, and in what order: one attribute surface
 * read by every chart type, the way the annotation children are one set for
 * all of them.
 *
 * `ChartTooltip.vue` is a positioning shell with a slot, so the configuration
 * belongs to what the charts put in that slot, and it belongs *here* rather
 * than in each of them, or a bar, a line, a combo and a pie would grow four
 * spellings of one idea.
 *
 * - `tooltip-extra`, columns the query already returned that the chart does
 *   not plot, each with its own reading (`units:integer, margin:percent`).
 * - `tooltip-sort`, `value` (the default), `series` (the order they were
 *   written or returned) or `stack` (as the stack reads, top first).
 * - `tooltip-max`, how many rows before a `+ N more` line. Unwritten, the
 *   card holds what its own chart is tall enough for.
 * - `tooltip-total`, the sum: `auto`, `false`, or the word it goes by.
 *
 * A pie takes `tooltip-extra` alone: its card is one slice, so there is
 * nothing to order, to cap or to total. A heatmap takes none, its rows are a
 * pivot rather than a row behind each reading, and a per-row count is what
 * `size` already is.
 */
import { listOf, truthy, falsy } from './chartProps'
import { humanizeColumn } from './format'
import { resolveName } from './heatmapLayout'
import { measureText } from './textMeasure'
import { toNumber } from './cartesianLayout'
import { parseTime } from './scales'
import { preciseValueLabel } from '@/utils/kpiFormat'

/** The readings an extra column may name: `<kpi fmt>`'s own vocabulary. */
export const EXTRA_FORMATS = new Set(['integer', 'decimal', 'currency', 'percent', 'percent-ratio', 'percent-unit'])

/** How the rows may be ordered, and the one a chart takes when nobody says. */
export const TOOLTIP_SORTS = new Set(['value', 'series', 'stack'])
const DEFAULT_TOOLTIP_SORT = 'value'

/** Rows a card always keeps, however short it is: a cap of one says nothing. */
const MIN_ROWS = 3

/**
 * Markers a card names at one period before it counts the rest. A `<markers>`
 * annotation folds labels that would collide and the card is where a reader
 * gets at what it folded, so this is generous, but a period where eight
 * things happened is a card about the markers and not about the data.
 */
export const MAX_TIP_MARKERS = 4

/**
 * The card's own box, in the one place both the stylesheet that draws it and
 * the budget that fills it read. `ChartTooltip.vue` applies these to the card
 * itself rather than declaring them again in CSS: a row budgeted at one height
 * and drawn at another is exactly how a card comes to grow past its chart.
 */
export const TIP_MAX_W = 288
export const TIP_PAD_X = 10
export const TIP_PAD_Y = 8
export const TIP_LINE_HEIGHT = 1.35
/**
 * The row one line of the card's text occupies. `lineBox` is the SVG's own
 * row, an axis' height, the step last values are pushed apart by, while
 * this is the HTML card's, set on its own line height.
 */
export const tipRow = px => Math.ceil(px * TIP_LINE_HEIGHT)
/** The width a line of the card's text has before it wraps. */
export const TIP_INNER_W = TIP_MAX_W - 2 * TIP_PAD_X - 2
/** The card's padding and border, and the gap it keeps from both frame edges. */
const CARD_CHROME = 2 * TIP_PAD_Y + 2 + 4
/** The rule and the padding a block of its own adds: the extras, and the sum. */
const BLOCK_CHROME = 8
/** The margin the title keeps under itself. */
const TITLE_GAP = 4

/** The room a card keeps from its frame's side edges, and from its top and bottom. */
const EDGE_X = 4
const EDGE_Y = 2

/**
 * Where a card `w` by `h` stands in its frame, as `{ side, left, top }`.
 *
 * `avoid` is the box of the marks the card describes: a category's bars from
 * their ends to their baseline, or a line's points. Without one it is the
 * anchor itself. The card takes the first side that holds it whole without
 * covering that box: above, below, right, left. So a line keeps its card
 * above the point, and below it where the top is too close, while a bar that
 * reaches the top of its plot gets its card beside it, since below a bar is
 * the bar. Above and below centre the card on the anchor; beside, its top is
 * level with the anchor, clamped to the frame. Where no side holds it, it
 * takes the side that covers least of the box and its gap, clamped.
 *
 * `sides` orders them otherwise, for a card that reads best beside what it
 * describes: a KPI's number, which has its title above it.
 */
export function placeTip({ x, y, w, h, frameW, frameH, gap = 10, avoid = null, sides: order = null }) {
  const box = avoid ?? { x, y, w: 0, h: 0 }
  const clampX = left => Math.max(EDGE_X, Math.min(left, frameW - w - EDGE_X))
  const clampY = top => Math.max(EDGE_Y, Math.min(top, frameH - h - EDGE_Y))
  const centred = clampX(x - w / 2)
  const level = clampY(y)
  const all = [
    { side: 'above', left: centred, top: box.y - gap - h },
    { side: 'below', left: centred, top: box.y + box.h + gap },
    { side: 'right', left: box.x + box.w + gap, top: level },
    { side: 'left', left: box.x - gap - w, top: level },
  ]
  const sides = order ? order.map(name => all.find(s => s.side === name)).filter(Boolean) : all
  const fits = s => s.left >= EDGE_X && s.left + w <= frameW - EDGE_X && s.top >= EDGE_Y && s.top + h <= frameH - EDGE_Y
  const clear = sides.find(fits)
  if (clear) return clear
  // The gap counts as covered: a card flush against a point hides it as
  // surely as one drawn over it.
  const covers = s =>
    Math.max(0, Math.min(s.left + w, box.x + box.w + gap) - Math.max(s.left, box.x - gap)) *
    Math.max(0, Math.min(s.top + h, box.y + box.h + gap) - Math.max(s.top, box.y - gap))
  return sides
    .map(s => ({ ...s, left: clampX(s.left), top: clampY(s.top) }))
    .reduce((best, s) => (covers(s) < covers(best) ? s : best))
}

/** What a reader sees instead of a reading nobody reported. */
const NO_DATA = 'no data'
/**
 * What an extra column reads when the rows at one x disagree about it. An
 * extra is a reading of the period, not of a series: a column that changes
 * per series has no one value that period holds, and printing whichever row
 * came last would be a number nobody reported for the thing being hovered.
 */
const VARIES = 'varies'

/**
 * `units:integer, margin:percent, owner` → `[{ column, fmt, name }]`.
 *
 * The suffix is a format only when it is one of the vocabulary's own words, so
 * a column whose name really does carry a colon keeps it. A column with no
 * format prints the decimals its value has, the way every precise reading in
 * the kit does.
 */
export function parseExtras(raw) {
  return listOf(raw).map(entry => {
    const at = entry.lastIndexOf(':')
    const suffix =
      at > 0
        ? entry
            .slice(at + 1)
            .trim()
            .toLowerCase()
        : ''
    const named = EXTRA_FORMATS.has(suffix)
    const column = named ? entry.slice(0, at).trim() : entry
    return { column, fmt: named ? suffix : '', name: humanizeColumn(column) }
  })
}

/**
 * One cell as the reading its column asked for. A text column reads as its
 * text, an extra is whatever the query put in it, and a note beside a number
 * is a perfectly good thing to hover, and a blank cell has no reading at all.
 */
export function extraText(value, { fmt = '', currency = '', decimals = null } = {}) {
  if (value == null || value === '') return null
  const n = toNumber(value)
  return n == null ? String(value) : preciseValueLabel(n, { fmt, currency, decimals })
}

/** The x key `buildSeries` files a row under, so extras line up with the series. */
const keyOfX = (value, timeX) => (timeX ? parseTime(value) : String(value))

/**
 * The columns of `extras` this chart can actually print: resolved against the
 * rows, and never one the chart already draws.
 *
 * An extra is **a column the chart does not plot**. Naming a drawn one reads
 * the same number twice, `Jan / Revenue $100 / Revenue $100`, which is the
 * silent no-op the rest of this surface is validated to prevent. The app
 * compiler refuses it by name; everywhere else it is dropped, the way a
 * column the rows do not carry is.
 */
const wantedExtras = (extras, names, drawn = []) => {
  const plotted = new Set(drawn.filter(Boolean).map(n => String(n).toLowerCase()))
  return extras
    .map(spec => ({ ...spec, resolved: resolveName(names, spec.column) }))
    .filter(spec => spec.resolved && !plotted.has(spec.resolved.toLowerCase()))
}

/** One column's readings at one place, as the row a reader sees. */
const reading = (name, texts) => {
  if (!texts.length) return { name, value: NO_DATA, missing: true, extra: true }
  if (texts.length > 1) return { name, value: VARIES, missing: true, extra: true }
  return { name, value: texts[0], extra: true }
}

/**
 * The extra readings at each x, aligned to `xs`, `null` where nothing was
 * asked for, so a chart with no extras carries no per-x array at all.
 *
 * Each column is collected from every row at that x and read as one value:
 * where the rows agree (one row per x, or a period-level column repeated on
 * each of them) that is the reading; where they disagree it says so
 * (`varies`), because an extra describes the period the reader is on and a
 * column that changes per series describes no single thing there; and where
 * none of them reported it, it is named with `no data`, as a series with
 * nothing at that x is. A named column the rows do not carry is dropped: on
 * the app path the compiler already refused it, and a phantom row on a chart
 * that draws would say less than nothing.
 */
export function alignExtras(rows, xs, { column, timeX = false, extras = [], currency = '', drawn = [] } = {}) {
  if (!extras.length || !xs?.length || !rows?.length) return null
  const wanted = wantedExtras(extras, Object.keys(rows[0]), drawn)
  if (!wanted.length) return null
  // One bag of readings per x: the text each row printed for each column, so
  // two rows that read alike are one reading rather than a disagreement.
  const seen = new Map()
  for (const row of rows) {
    const raw = row[column]
    if (raw == null || raw === '') continue
    const key = keyOfX(raw, timeX)
    if (key == null) continue
    let bag = seen.get(key)
    if (!bag) seen.set(key, (bag = wanted.map(() => [])))
    wanted.forEach((spec, i) => {
      const text = extraText(row[spec.resolved], { fmt: spec.fmt, currency })
      if (text != null && !bag[i].includes(text)) bag[i].push(text)
    })
  }
  return xs.map(x => {
    const bag = seen.get(x)
    return wanted.map((spec, i) => reading(spec.name, bag?.[i] ?? []))
  })
}

/**
 * The extra readings of one row, a pie's slice, which is one row by
 * construction. A spec's `decimals` fixes the decimals its reading prints.
 */
export function rowExtras(row, { extras = [], currency = '', drawn = [] } = {}) {
  if (!extras.length || !row) return []
  return wantedExtras(extras, Object.keys(row), drawn).map(spec =>
    reading(
      spec.name,
      [extraText(row[spec.resolved], { fmt: spec.fmt, currency, decimals: spec.decimals })].filter(t => t != null)
    )
  )
}

/**
 * What a bar, line or combo wrapper hands its shell: the readings of
 * `tooltip-extra` at every x it drew, or null. The wrapper is where the rows
 * and the resolved x column live, the shell has neither, and takes readings.
 */
export function cartesianExtras(rows, spec, kit, { tooltipExtra = '', currency = '' } = {}) {
  if (!spec || !tooltipExtra) return null
  return alignExtras(rows, kit?.xs, {
    column: spec.x,
    timeX: !!kit?.timeX,
    extras: parseExtras(tooltipExtra),
    currency,
    drawn: [spec.x, spec.series, ...spec.ys],
  })
}

/** The order the rows read in; anything unknown is the default. */
export const resolveTooltipSort = raw => {
  const named = String(raw ?? '').trim()
  return TOOLTIP_SORTS.has(named) ? named : DEFAULT_TOOLTIP_SORT
}

/**
 * The sum's answer: `auto` (a stack's own total, as it has always been),
 * `false`, `true`, or the word it goes by, naming it is asking for it, so
 * `tooltip-total="Net sales"` both turns it on and says what to call it.
 */
export function resolveTooltipTotal(raw) {
  if (falsy(raw)) return { show: false, label: 'Total', named: false }
  if (raw == null || raw === 'auto') return { show: 'auto', label: 'Total', named: false }
  if (truthy(raw)) return { show: true, label: 'Total', named: false }
  const label = String(raw).trim()
  return label ? { show: true, label, named: true } : { show: 'auto', label: 'Total', named: false }
}

/** A sum missing one of its own series never reads as the total. */
export const partialLabel = total => (total.named ? `${total.label} (partial)` : 'Partial total')

/**
 * How many rows the **author** asked for: a number, `Infinity` for `0` (the
 * escape hatch `top="0"` already is), or `null` where nobody said and the
 * card's own chart answers instead (`fitTooltip`).
 */
export function resolveTooltipMax(raw) {
  if (raw === 0 || raw === '0') return Infinity
  const n = Number(raw)
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : null
}

/**
 * The rows a card can hold, and how many it left out. The last rows in the
 * effective order are the ones that go, by value that is the smallest, and
 * in every order the series that reported nothing there, since those sort
 * last wherever they are and a `no data` row is the one a reader needs least.
 */
export function capRows(rows, max) {
  if (!Number.isFinite(max) || rows.length <= max) return { rows, more: 0 }
  const kept = rows.slice(0, Math.max(1, max - 1))
  return { rows: kept, more: rows.length - kept.length }
}

/** The lines a collapsed band lists under its own row: its members, then the count. */
const memberLines = row => (row.members?.length ?? 0) + (row.more ? 1 : 0)

/**
 * How many lines the title takes. It is the one line of the card that is not
 * one of the kit's own labels: a 60-character ERP name, the case the README
 * calls normal, wraps to two at every level, and charging it one row is how
 * the budget was short by a row before it started.
 */
export const titleLines = (title, font, innerWidth = TIP_INNER_W) =>
  Math.max(1, Math.ceil(measureText(String(title ?? ''), font) / Math.max(1, innerWidth)))

/**
 * Fill the card top-down while there is room, keeping a line for the `+ N
 * more` the rows that did not fit are counted on. A row's own lines include
 * the author's words it says (`authored`, a label its chart left out), which
 * are drawn at a row's size and never shed.
 */
function fillRows(rows, budget, { rowPx, memberPx, members }) {
  const kept = []
  let used = 0
  for (const row of rows) {
    const cost = rowPx * (1 + (row.authored?.length ?? 0)) + (members ? memberLines(row) * memberPx : 0)
    const rest = kept.length + 1 < rows.length ? rowPx : 0
    if (used + cost + rest > budget) break
    used += cost
    kept.push(row)
  }
  return { rows: kept, more: rows.length - kept.length }
}

/**
 * What the card prints, and what it says it left out.
 *
 * **The budget is every line the card will draw**: the title (which wraps,
 * where the category is a 60-character ERP name), the extras, the sum, and the
 * names a collapsed band lists under its own row. Counting only the series and
 * then standing three more on a floor is how the card came to end 21px past
 * the bottom of a 160px chart with no attribute written at all: once those
 * other lines alone spent the budget, `MIN_ROWS` was added on top of a
 * negative number.
 *
 * Rows give way first, counted as `+ N more` the way a collapsed band counts
 * its own. Where even `MIN_ROWS` of them will not fit, the card sheds what is
 * a detail rather than a reading, first a band's member names, then the block
 * of extras, and only then stands on the floor, so the floor is never applied
 * to a budget those lines have already spent.
 *
 * An author's own `tooltip-max` outranks all of it: they counted rows, and the
 * card holds what they asked for.
 */
export function fitTooltip(
  rows,
  { max = null, height = 0, rowPx = 18, memberPx = 17, titleRows = 1, extras = 0, markers = 0, total = 0 } = {}
) {
  if (max != null || !height) return { ...capRows(rows, max ?? Infinity), showMembers: true, showExtras: true }
  // What happened at this period is the card's own subject when a pill above
  // the plot folded it away, so it is charged to the budget before the rows
  // and never shed, the way the sum is not.
  const markersPx = markers ? markers * rowPx + BLOCK_CHROME : 0
  const room = height - CARD_CHROME - titleRows * rowPx - TITLE_GAP - markersPx
  const totalPx = total ? rowPx + BLOCK_CHROME : 0
  const extrasPx = extras ? extras * rowPx + BLOCK_CHROME : 0
  // The floor counts the series block's own lines, the `+ N more` among them:
  // two readings and the count of what went is three lines that say something.
  const floor = Math.min(MIN_ROWS, rows.length)
  const lines = held => held.rows.length + (held.more ? 1 : 0)
  // In reverse priority: everything, then without a band's member names, then
  // without the extras block. The sum is never shed, it is the one reading
  // the rows that gave way are still counted in.
  for (const [showMembers, showExtras] of [
    [true, true],
    [false, true],
    [false, false],
  ]) {
    const budget = room - totalPx - (showExtras ? extrasPx : 0)
    const held = { ...fillRows(rows, budget, { rowPx, memberPx, members: showMembers }), showMembers, showExtras }
    if (lines(held) >= floor) return held
  }
  // Nothing fits: a card of one row says nothing, so it keeps the floor and
  // is the one place it may stand taller than its chart.
  return { ...capRows(rows, MIN_ROWS), showMembers: false, showExtras: false }
}
