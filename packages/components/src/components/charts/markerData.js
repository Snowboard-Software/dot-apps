/**
 * One annotation, many markers, read from a dataset.
 *
 * Every other annotation in the kit is written out by hand, so a chart can
 * carry three of them. The things people actually annotate a time series with,
 * releases, price changes, outages, campaigns, holidays, live in a table,
 * and there may be twenty. `<markers>` names that table: which column is the
 * position, which is the label, and optionally which is a kind or an end, so a
 * row is a moment or a span.
 *
 * Three rules decide everything here, and each has a reason a reader could
 * check:
 *
 * - **A marker belongs to a period, not to a pixel.** A price change dated
 *   2025-03-14 on a monthly axis belongs to March, so both sides are floored
 *   to the chart's own grain and matched (`periodKey`), the same comparison
 *   `annotation_warnings` makes on the backend, generalised from its month
 *   grain to whatever the axis draws. A marker that lands on no period the
 *   chart drew is **not drawn and is counted**, never silently dropped.
 * - **Twenty labels do not fit, twenty rules do.** Every marker keeps its own
 *   hairline, that ink is the data, while the labels are folded left to
 *   right until each has room (`clusterPins`), and a fold says what it swallowed
 *   (`pinLabel` counts, the hover card names them). Nothing is thinned in
 *   silence.
 * - **Markers at one period are one pin.** A chart draws a bounded number of
 *   periods, so grouping by period is what keeps a thousand rows from becoming
 *   a thousand lines: the bound is the axis', not a cap invented here.
 *
 * Pure functions with no Vue and no DOM, so every rule above is testable.
 */
import { parseTime, periodFloor } from './scales'
import { resolveName } from './heatmapLayout'
import { formatPeriod } from './format'

/**
 * How many markers a pin's `<title>` names before it counts the rest. A title
 * costs nothing to draw and a reader who opened one is looking for a name, so
 * this is generous, but a tooltip is still a tooltip, and past this the
 * count and the hover card are the way back (see the README, which states
 * both caps rather than promising "everything").
 */
const TITLE_MAX = 40

const blank = v => v == null || v === '' || (typeof v === 'string' && !v.trim())

/**
 * The period a value belongs to, at the chart's own grain: `2025-03-14` on a
 * monthly axis is March, and a row dated at its month's end (`last_day()`) is
 * the same March, because both sides are floored the same way.
 *
 * A categorical axis has no periods to floor to, its x values are labels, and
 * `2019 … 2025` are deliberately categories rather than dates (see the README),
 * so there the key is the label itself, which is the match every other
 * annotation already makes.
 */
export function periodKey(value, { timeX = false, grain = 'day' } = {}) {
  if (value == null || value === '') return null
  if (!timeX) return String(value)
  const t = typeof value === 'number' ? value : parseTime(value)
  if (t == null) return null
  return String(periodFloor(t, grain) ?? t)
}

/**
 * The columns a `<markers>` names, resolved against the rows the way every
 * other column name in the kit resolves (exact, else an unambiguous case fold,
 * for the warehouses that uppercase every identifier). `null` for a name the
 * rows do not carry, so the caller can say which one rather than drawing
 * nothing and saying nothing.
 */
export function markerColumns(rows, { x, label, kind, until } = {}) {
  if (!rows?.length) return null
  const names = Object.keys(rows[0])
  return {
    x: x ? resolveName(names, x) : null,
    label: label ? resolveName(names, label) : null,
    kind: kind ? resolveName(names, kind) : null,
    until: until ? resolveName(names, until) : null,
  }
}

/** The two columns a marker cannot exist without, and the two that shape it. */
const REQUIRED_ROLES = Object.freeze(['x', 'label'])
const OPTIONAL_ROLES = Object.freeze(['kind', 'until'])

/**
 * The markers a dataset holds: `{ markers, columns, missing, optional, blank }`.
 *
 * `missing` names the columns **a marker cannot exist without** that the rows
 * do not carry, a position and a label, and `optional` names the two that
 * only shape it, each with what its absence costs. The split is the whole
 * point: a `<markers>` whose `until` column the rows do not carry still draws
 * every one of its markers, as moments, and saying "nothing is drawn" there
 * tells the author to delete an annotation that works. `blank` counts the rows
 * that carry no position or no label, all of it reported rather than
 * swallowed, since a marker nobody can see is the silent no-op this whole
 * contract exists to refuse.
 */
export function readMarkers(rows, spec = {}) {
  const columns = markerColumns(rows, spec)
  const unresolved = role => spec[role] && !columns?.[role]
  const missing = columns ? REQUIRED_ROLES.filter(unresolved).map(role => spec[role]) : []
  const optional = columns ? OPTIONAL_ROLES.filter(unresolved).map(role => ({ role, name: spec[role] })) : []
  if (!columns || !columns.x || !columns.label) return { markers: [], columns, missing, optional, blank: 0 }
  const markers = []
  let empty = 0
  for (const row of rows) {
    const pos = row[columns.x]
    const text = row[columns.label]
    if (blank(pos) || blank(text)) {
      empty += 1
      continue
    }
    markers.push({
      pos,
      // An end equal to the start is a moment written with both columns
      // filled in, not a span of no length; the placement decides that once
      // both ends are matched to periods.
      until: columns.until && !blank(row[columns.until]) ? row[columns.until] : null,
      label: String(text).trim(),
      kind: columns.kind && !blank(row[columns.kind]) ? String(row[columns.kind]).trim() : '',
    })
  }
  return { markers, columns, missing, optional, blank: empty }
}

/**
 * Markers matched to the periods the chart drew: `{ pins, unplaced }`.
 *
 * A pin is **one position on the category axis** carrying every marker that
 * landed there, so a period with three releases is one hairline and one label
 * rather than three of each. A marker with an end that lands on a later period
 * is a span and keeps its own pin, since it has an extent nothing else shares.
 *
 * `xs` are the chart's own categories or periods, whole chart, the same list
 * a computed reading is taken over, so a marker outside the data's window is
 * `unplaced` here rather than clamped onto an edge it never happened at. What a
 * *zoom* hides is a separate question the scales answer later.
 */
export function placeMarkers(markers, xs, { timeX = false, xGrain = 'day' } = {}) {
  const opts = { timeX, grain: xGrain || 'day' }
  const index = new Map()
  ;(xs || []).forEach((x, i) => {
    const key = periodKey(x, opts)
    if (key != null && !index.has(key)) index.set(key, i)
  })
  const pins = []
  const byIndex = new Map()
  const unplaced = []
  for (const marker of markers) {
    const from = index.get(periodKey(marker.pos, opts))
    if (from == null) {
      unplaced.push(marker)
      continue
    }
    const to = marker.until == null ? from : index.get(periodKey(marker.until, opts))
    // An end the chart never drew is an end the reader cannot see; the marker
    // keeps its start and reads as the moment it certainly is.
    if (to != null && to > from) {
      pins.push({ from, to, x: xs[from], xEnd: xs[to], span: true, markers: [marker] })
      continue
    }
    const pin = byIndex.get(from)
    if (pin) pin.markers.push(marker)
    else {
      const fresh = { from, to: from, x: xs[from], xEnd: xs[from], span: false, markers: [marker] }
      byIndex.set(from, fresh)
      pins.push(fresh)
    }
  }
  pins.sort((a, b) => a.from - b.from || Number(a.span) - Number(b.span))
  return { pins, unplaced }
}

/**
 * What one pin says. A pin holding one marker says its label; a pin holding
 * several says what they have in common, their shared kind, where they have
 * one, and otherwise the first marker's own label, and counts the rest, the
 * way a collapsed series band names its largest and counts what is behind it.
 */
export function pinLabel(markers) {
  if (!markers?.length) return ''
  if (markers.length === 1) return markers[0].label
  const kinds = new Set(markers.map(m => m.kind).filter(Boolean))
  const name = kinds.size === 1 && kinds.has(markers[0].kind) ? markers[0].kind : markers[0].label
  return `${name} +${markers.length - 1}`
}

/** A marker's period as the axis prints it, so a `<title>` reads like the axis. */
const markerWhen = (marker, { timeX = false, xGrain = 'day' } = {}) =>
  timeX ? formatPeriod(parseTime(marker.pos) ?? marker.pos, xGrain || 'day') : String(marker.pos)

/**
 * Everything a pin holds, named, its full text, the way every fitted label in
 * the kit carries its own. A label that folded three markers into `Price change
 * +2` is the one place a reader would otherwise have to guess.
 */
export function pinTitle(markers, opts = {}) {
  const said = markers.slice(0, TITLE_MAX).map(m => `${markerWhen(m, opts)}: ${m.label}${m.kind ? ` (${m.kind})` : ''}`)
  const rest = markers.length - said.length
  return said.join('\n') + (rest > 0 ? `\n+ ${rest} more` : '')
}

/**
 * Pins whose labels would overlap, folded into one another left to right.
 *
 * `measure(label)` is the room a label takes **along the category axis**, its
 * width on an upright chart, one line of type on a horizontal one, so the
 * same pass resolves both orientations. Folding widens a label (it gains its
 * count), which can reach back into the pin before it, so each push settles
 * backwards until every neighbour has its `gap` of air. The cluster keeps the
 * position of the first pin it holds, so the label always stands over a rule
 * it names and the same rows always fold the same way.
 */
export function clusterPins(pins, measure, { gap = 10 } = {}) {
  const out = []
  const fits = (a, b) => b.pos - a.pos >= (a.w + b.w) / 2 + gap
  for (const pin of [...pins].sort((a, b) => a.pos - b.pos)) {
    const label = pinLabel(pin.markers)
    // `holds` is every position this cluster swallowed, its own first. A fold
    // takes a label away from the ink it named, and for a span that ink is a
    // wash across the plot, a mark far too big to leave unexplained, so the
    // caller draws a lead back to each one rather than only to the first.
    out.push({ ...pin, label, w: measure(label), markers: [...pin.markers], holds: [pin.pos] })
    while (out.length > 1 && !fits(out[out.length - 2], out[out.length - 1])) {
      const folded = out.pop()
      const into = out[out.length - 1]
      into.markers.push(...folded.markers)
      into.holds.push(...folded.holds)
      // A fold that swallowed a span **is** a span: the wash is the biggest
      // mark this pill now stands for, and that is what decides where it comes
      // in the shed order.
      into.span = into.span || folded.span
      into.label = pinLabel(into.markers)
      into.w = measure(into.label)
    }
  }
  return out
}

/**
 * What this annotation drew, said in words, for its own `<title>`, the
 * question a label reading `Price change +2` leaves open, and the one place a
 * marker the chart could not place is admitted to on the face itself.
 */
const OPTIONAL_COST = {
  until: name => `no column named ${name} in these rows, so every marker is a moment`,
  kind: name => `no column named ${name} in these rows, so a folded label is named by its first marker`,
}

export function markersProvenance({ drawn = 0, rows = 0, unplaced = 0, blank = 0, missing = [], optional = [] } = {}) {
  // Only a column a marker cannot exist without justifies this sentence. A
  // missing `kind` or `until` changes the shape of what is drawn, not whether
  // anything is.
  if (missing.length) return `Markers: no column named ${missing.join(', ')} in these rows, nothing is drawn.`
  const said = [`${drawn} of ${rows} marker${rows === 1 ? '' : 's'} drawn`]
  if (unplaced) said.push(`${unplaced} outside the periods this chart draws`)
  if (blank) said.push(`${blank} with no date or no label`)
  for (const { role, name } of optional) if (OPTIONAL_COST[role]) said.push(OPTIONAL_COST[role](name))
  return `${said.join('; ')}.`
}
