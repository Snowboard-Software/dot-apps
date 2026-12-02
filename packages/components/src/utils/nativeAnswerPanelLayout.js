import { MAX_FACETS } from '@/components/charts/facetLayout'
import { savedAxisDefaults } from './nativeAnswerAxes'
import { savedAxisRef } from './nativeAnswerCoordinates'

const axisKey = ref => `${ref[0]}axis${ref.slice(1)}`
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const close = (a, b) => Math.abs(a - b) < 1e-6
const validDomain = domain =>
  Array.isArray(domain) &&
  domain.length === 2 &&
  domain.every(Number.isFinite) &&
  domain[0] >= 0 &&
  domain[1] <= 1 &&
  domain[0] < domain[1]
const matchFields = ['range', 'autorange', 'rangemode', 'type', 'categoryorder', 'categoryarray']

/** Source axis ownership is separate from the native grid's presentation. */
export function savedPanelLayout(layout, traces, axisType) {
  const axes = new Map()
  const readAxis = ref => {
    if (axes.has(ref)) return axes.get(ref)
    const inherited = layout.template?.layout?.[axisKey(ref)] || layout.template?.layout?.[axisKey(ref[0])] || {}
    const axis = savedAxisDefaults(inherited, layout[axisKey(ref)])
    if (!axis || axis.scaleanchor || (axis.domain != null && !validDomain(axis.domain))) return null
    axes.set(ref, { ...axis })
    // Plotly ignores a self match; it does not create a linked-axis cycle.
    if (axes.get(ref).matches === ref) delete axes.get(ref).matches
    return axes.get(ref)
  }
  const overlayRoot = ref => {
    const seen = new Set()
    while (true) {
      if (seen.has(ref)) return null
      seen.add(ref)
      const axis = readAxis(ref)
      if (!axis) return null
      if (axis.overlaying == null || axis.overlaying === false) return ref
      const owner = savedAxisRef(axis.overlaying, ref[0])
      if (!owner || owner.kind !== 'data') return null
      ref = owner.ref
    }
  }
  const horizontal = traces.every(trace => trace.type === 'bar' && trace.orientation === 'h')
  const panels = []
  for (const trace of traces) {
    const x = savedAxisRef(trace.xaxis, 'x'),
      y = savedAxisRef(trace.yaxis, 'y')
    if (!x || !y || x.kind !== 'data' || y.kind !== 'data') return null
    const rootX = overlayRoot(x.ref),
      rootY = overlayRoot(y.ref)
    if (!rootX || !rootY || rootX !== x.ref || (horizontal && rootY !== y.ref)) return null
    let panel = panels.find(panel => panel.x === x.ref && panel.y === rootY)
    if (!panel) {
      panel = {
        x: x.ref,
        y: rootY,
        traces: [],
        annotations: [],
        annotationIndexes: [],
        shapes: [],
        shapeIndexes: [],
        title: '',
      }
      panels.push(panel)
    }
    if (y.ref !== rootY) {
      if ((panel.right && panel.right !== y.ref) || readAxis(y.ref).overlaying !== rootY) return null
      panel.right = y.ref
    }
    panel.traces.push(trace)
  }
  if (panels.length < 2 || panels.length > MAX_FACETS || layout.grid) return null
  const groupOf = ref => {
    const seen = new Set()
    while (axes.get(ref)?.matches) {
      if (seen.has(ref)) return null
      seen.add(ref)
      const next = savedAxisRef(axes.get(ref).matches, ref[0])
      if (!next || next.kind !== 'data' || !axes.has(next.ref)) return null
      ref = next.ref
    }
    return ref
  }
  const groups = new Map()
  for (const [ref, axis] of axes) {
    if (!axis.matches) continue
    const target = axes.get(axis.matches)
    if (!target) return null
    const ownType = axisType(ref, axis),
      targetType = axisType(axis.matches, target)
    if (!ownType || !targetType) return null
    // Plotly ignores matches between independently resolved different types.
    if (ownType !== targetType) delete axis.matches
  }
  for (const ref of axes.keys()) {
    const group = groupOf(ref)
    if (!group) return null
    if (!groups.has(group)) groups.set(group, [])
    groups.get(group).push(ref)
  }
  for (const members of groups.values())
    for (const field of matchFields) {
      const values = members.map(ref => axes.get(ref)[field]).filter(value => value != null)
      if (values.some(value => !same(value, values[0]))) return null
      if (values.length) for (const ref of members) axes.get(ref)[field] = values[0]
    }
  for (const panel of panels) {
    const anchor = axes.get(panel.y).anchor != null ? savedAxisRef(axes.get(panel.y).anchor, 'x') : null
    if (
      anchor?.kind === 'data' &&
      axes.has(anchor.ref) &&
      groupOf(anchor.ref) === groupOf(panel.x) &&
      same(axes.get(anchor.ref).domain || [0, 1], axes.get(panel.x).domain || [0, 1])
    )
      panel.x = anchor.ref
    panel.xDomain = axes.get(panel.x).domain || [0, 1]
    panel.yDomain = axes.get(panel.y).domain || [0, 1]
    panel.xGroup = groupOf(panel.x)
    panel.yGroup = groupOf(panel.y)
    panel.rightGroup = panel.right ? groupOf(panel.right) : null
  }
  // A matched axis with the same physical domain can be used by a trace in
  // another row. It is the same ruler in that frame, not an overlapping panel.
  for (let index = panels.length - 1; index >= 0; index--) {
    const panel = panels[index]
    const owner = panels.find(
      (other, otherIndex) =>
        otherIndex < index &&
        other.xGroup === panel.xGroup &&
        other.y === panel.y &&
        same(other.xDomain, panel.xDomain) &&
        same(other.yDomain, panel.yDomain)
    )
    if (!owner) continue
    // Matched rulers do not merge Plotly's original bar grouping/stacking lanes.
    const bars = [...owner.traces, ...panel.traces].filter(trace => trace.type === 'bar')
    if (new Set(bars.map(trace => trace.xaxis || 'x')).size > 1) return null
    if (owner.right && panel.right && owner.right !== panel.right) return null
    if (!owner.right) owner.right = panel.right
    if (!owner.rightGroup) owner.rightGroup = panel.rightGroup
    owner.traces.push(...panel.traces)
    owner.traces.sort((a, b) => traces.indexOf(a) - traces.indexOf(b))
    panels.splice(index, 1)
  }
  if (panels.length < 2) return null
  const xs = [...new Set(panels.map(panel => JSON.stringify(panel.xDomain)))]
    .map(JSON.parse)
    .sort((a, b) => a[0] - b[0])
  const ys = [...new Set(panels.map(panel => JSON.stringify(panel.yDomain)))]
    .map(JSON.parse)
    .sort((a, b) => b[0] - a[0])
  for (const domains of [xs, [...ys].reverse()])
    if (
      domains.some(
        (domain, index) => index && domain[0] < domains[index - 1][1] && !close(domain[0], domains[index - 1][1])
      )
    )
      return null
  for (const panel of panels) {
    panel.row = ys.findIndex(domain => same(domain, panel.yDomain))
    panel.column = xs.findIndex(domain => same(domain, panel.xDomain))
  }
  panels.sort((a, b) => a.row - b.row || a.column - b.column)
  if (new Set(panels.map(panel => `${panel.row}:${panel.column}`)).size !== panels.length) return null
  return { axes, groups, panels, columns: xs.length, rows: ys.length }
}
