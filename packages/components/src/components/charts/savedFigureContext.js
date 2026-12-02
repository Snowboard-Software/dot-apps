/** Internal, serializable presentation from the authoritative saved figure. */
import { attachBarObservations } from './savedBarObservations'
import { inside, overlaps, PLACEMENT_GAP } from './annotationPlacement'

export const SAVED_FIGURE = Symbol('saved figure presentation')

/** Snapshot source identities before releasing a native renderer. */
export function savedHiddenTraceIndices(attrs, hidden, series) {
  const keys = new Set(hidden),
    sources = attrs['saved-series-sources'] || {},
    sourceMap = attrs['saved-source-map']?.traces
  return [
    ...new Set(
      series
        .filter(series => keys.has(series.key))
        .map(series => {
          const index = Object.hasOwn(sources, series.name) ? sources[series.name] : null
          return sourceMap?.[index] ?? index
        })
        .filter(index => Number.isInteger(index) && index >= 0)
    ),
  ]
}

export function savedLabelMap(presentation) {
  return presentation?.labels
    ? new Map(Object.entries(presentation.labels).map(([name, values]) => [name, new Map(values)]))
    : null
}

// The air a label keeps from the labels before it, where nothing else
// decides it; a repeated measure that the placement pass then sheds is
// thinned quietly (`savedLabelClaims`).
const REPEAT_GAP = 2

// The marks' labels in the chart's placement pass. One shed there is not
// counted on the chart: its series' reading carries its words, as one
// `fitSavedLabels` found no place for. The author's numbers print all or
// none there too, a series at a time or the bars together (`together`, the
// group `fitSavedLabels` settles them in); a name goes alone.
export function savedLabelClaims(series) {
  return series.flatMap(s =>
    s.labels.map(label => ({
      key: label.key,
      kind: 'saved-value',
      order: label.required ? 0 : 1,
      label: label.text,
      quietShed: true,
      together: label.required && !label.each ? (label.group ?? label.series) : null,
      candidates: [{ box: label.box }],
    }))
  )
}

/**
 * Where a saved figure's labels stand. A label offers its places best first
 * (`candidates`, each `{ box }` and whatever its marks draw it from, or its
 * one `box`), and each is tried inside its own `bounds`, else the label's,
 * and clear of every label placed before it. Returns `placed`, each label to
 * the place it took, and `leftOut`, the series whose labels are not drawn.
 *
 * The author's own readings (`required`) go first, a series at a time, or
 * the series that stand side by side (one `group`, a chart's bars) at once.
 * They take one form throughout, their labels' first places, else their
 * second, and so on (a bar's label within its slot, then turned), a form one
 * label lacks (`null`) being one none of them takes; or where its places are
 * the sides of a point (`sides`), each label the first side that is clear,
 * as the kit's own line values do. They print every label or none: a reader
 * compares the marks that carry a number, so a series with some numbers
 * missing, or one left bare beside labelled ones, reads as though the
 * unlabelled marks said less, or nothing. Their readings keep the words
 * instead (the marks report `leftOut`). Names (`each`), a scatter's point
 * names, are placed one by one, each at the first of its places that is
 * clear: a point with no name beside it is still a point, and its reading
 * names it. Labels that only repeat their measure then thin, label by label,
 * into the room that is left.
 *
 * Options: `air`, what the author's labels keep from each other, the
 * placement pass's own (`PLACEMENT_GAP`) where the marks send them through it
 * after this, so none is placed here and then shed there; `forms`, how many of
 * a label's places are tried, 1 for the places the author gave; `onInk(box,
 * label)`, whether a place covers marks a label must stay off.
 */
export function fitSavedLabels(labels, bounds, { air = REPEAT_GAP, forms = Infinity, onInk = null } = {}) {
  const offers = label => (label.candidates || [{ box: label.box }]).slice(0, forms)
  const step = Math.max(4, ...labels.flatMap(label => offers(label).flatMap(offer => (offer ? [offer.box.h + 2] : []))))
  const rows = new Map()
  const reach = box => [Math.floor((box.y - PLACEMENT_GAP) / step), Math.floor((box.y + box.h + PLACEMENT_GAP) / step)]
  const clear = (label, { box, bounds: room }, pending, gap) => {
    if (!inside(box, room || label.bounds || bounds) || onInk?.(box, label)) return false
    const [first, last] = reach(box)
    for (let row = first; row <= last; row++)
      if ((rows.get(row) || []).some(other => overlaps(box, other, gap))) return false
    return !pending.some(other => overlaps(box, other.box, gap))
  }
  const placed = new Map()
  const take = (label, offer) => {
    placed.set(label, offer)
    const [first, last] = reach(offer.box)
    for (let row = first; row <= last; row++) {
      if (!rows.has(row)) rows.set(row, [])
      rows.get(row).push(offer.box)
    }
  }
  const choose = label =>
    offers(label).find(offer => offer && clear(label, offer, [], label.required ? air : REPEAT_GAP))
  const leftOut = new Set()
  const done = new Set()
  const groupOf = label => label.group ?? label.series
  for (const label of labels) {
    if (!label.required) continue
    if (label.each) {
      const offer = choose(label)
      if (offer) take(label, offer)
      continue
    }
    if (done.has(groupOf(label))) continue
    done.add(groupOf(label))
    const series = labels.filter(other => other.required && !other.each && groupOf(other) === groupOf(label))
    const forms = label.sides ? 1 : Math.max(...series.map(member => offers(member).length))
    let fitted = null
    for (let form = 0; !fitted && form < forms; form++) {
      const pending = []
      for (const member of series) {
        const list = offers(member)
        const offer = member.sides ? list.find(other => clear(member, other, pending, air)) : list[form]
        if (!offer || (!member.sides && !clear(member, offer, pending, air))) break
        pending.push({ label: member, box: offer.box, offer })
      }
      if (pending.length === series.length) fitted = pending
    }
    if (fitted) for (const { label: member, offer } of fitted) take(member, offer)
    else for (const member of series) leftOut.add(member.series)
  }
  for (const label of labels) {
    if (label.required) continue
    const offer = choose(label)
    if (offer) take(label, offer)
  }
  return { placed, leftOut }
}

/** A panel's measured failure still names the authoritative figure's field. */
export function savedDiagnosticSource(diagnostic, source) {
  if (!source) return diagnostic
  let path = diagnostic.path || 'figure'
  path = path.replace(/^data\[(\d+)\]/, (match, index) =>
    source.traces?.[index] == null ? match : `data[${source.traces[index]}]`
  )
  path = path.replace(/^layout\.annotations\[(\d+)\]/, (match, index) =>
    source.annotations?.[index] == null ? match : `layout.annotations[${source.annotations[index]}]`
  )
  path = path.replace(/^layout\.shapes\[(\d+)\]/, (match, index) =>
    source.shapes?.[index] == null ? match : `layout.shapes[${source.shapes[index]}]`
  )
  path = path.replace(/^layout\.(xaxis|yaxis2?)(?=\.|$)/, (_, axis) => `layout.${source[axis] || axis}`)
  return { ...diagnostic, path, sourcePath: path }
}

const painted = (object, keys, paint) => {
  const out = { ...object }
  for (const key of keys) if (object[key] != null) out[key] = paint(object[key])
  return out
}

/** One point's paint as `paint` gives it; a colour scale's paint is the scale's. */
function paintPoint(style, paint) {
  return !style || style.colorScale ? style : painted(style, ['color', 'strokeColor'], paint)
}

/**
 * A saved figure's own colours, every one as `paint` gives it (the card's,
 * `useCardPaint`): each series' marker, fill, interval and marker outline,
 * its bars' and its points' colours. They reach the marks without passing
 * through a series' colour plan, so they are painted here, the one place the
 * figure's presentation enters the kit. A series whose colours a numeric
 * scale chose (`colorScale`) is left as written: its lightness is the value
 * it encodes, and its key reads the same colours.
 */
export function paintSavedSeriesStyles(styles, paint) {
  if (!styles) return styles
  return Object.fromEntries(
    Object.entries(styles).map(([name, style]) => {
      if (!style || style.colorScale) return [name, style]
      const point = s => paintPoint(s, paint)
      return [
        name,
        {
          ...painted(style, ['markerColor', 'fillColor', 'intervalColor'], paint),
          ...(style.markerStroke ? { markerStroke: painted(style.markerStroke, ['color'], paint) } : {}),
          ...(style.connector
            ? {
                connector: {
                  fill: paint(style.connector.fill),
                  line: style.connector.line && painted(style.connector.line, ['color'], paint),
                },
              }
            : {}),
          ...(style.pointColors ? { pointColors: style.pointColors.map(([x, color]) => [x, paint(color)]) } : {}),
          ...(style.observations ? { observations: style.observations.map(o => painted(o, ['color'], paint)) } : {}),
          ...(style.markerStyles ? { markerStyles: style.markerStyles.map(([x, s]) => [x, point(s)]) } : {}),
          ...(style.lineObservations
            ? {
                lineObservations: style.lineObservations.map(o =>
                  o.markerStyle ? { ...o, markerStyle: point(o.markerStyle) } : o
                ),
              }
            : {}),
        },
      ]
    })
  )
}

/** A scatter's per-point paint, as `paintSavedSeriesStyles` paints a series'. */
export const paintSavedPointStyles = (styles, paint) => styles?.map(style => paintPoint(style, paint))

export function withSavedSeriesStyle(series, presentation, dash) {
  const savedStyle = presentation?.seriesStyles?.[series.name]
  return {
    ...attachBarObservations(series, savedStyle?.observations),
    ...(savedStyle?.lineObservations ? { sourcePoints: savedStyle.lineObservations } : {}),
    savedStyle,
    pointColors: savedStyle?.pointColors ? new Map(savedStyle.pointColors) : null,
    dash: savedStyle?.dash ?? dash,
  }
}

/** Source paths ignore alignment holes, while explicit nulls still break runs. */
export function savedLineRuns(points, style) {
  if (!style?.xOrder) return null
  const indexes = new Map(points.map((point, index) => [point.x, index]))
  const runs = []
  let run = null
  for (const [sourceIndex, x] of style.xOrder.entries()) {
    const index = style.lineObservations ? sourceIndex : indexes.get(x)
    const point = points[index]
    if (point && Number.isFinite(point.y)) {
      if (!run) runs.push((run = []))
      run.push(index)
    } else if (!point || !style.connectGaps) run = null
  }
  return runs
}

/** A source legend group toggles its helper traces along with visible entries. */
export function savedLegendSelection(next, previous, styles, series) {
  const result = new Set(next),
    before = new Set(previous)
  const changed = [...new Set([...next, ...previous])].filter(key => result.has(key) !== before.has(key))
  for (const key of changed) {
    const selected = series.find(item => (item.key ?? item.name) === key)
    const group = styles?.[selected?.name]?.legendGroup
    if (!group) continue
    for (const item of series)
      if (styles?.[item.name]?.legendGroup === group) {
        const member = item.key ?? item.name
        if (result.has(key)) result.add(member)
        else result.delete(member)
      }
  }
  return [...result]
}
