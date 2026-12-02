/**
 * Repeat-aware series→color slots for one app: a series name appearing on two or
 * more cards gets a stable app-wide palette slot, so the same metric keeps one
 * color everywhere. Names unique to a card keep per-card positional colors:
 * DotChartCard fills those, skipping the slots claimed here.
 *
 * Slots are given the way a map is coloured: a shared name takes the lowest slot
 * that no name it shares a card with holds, so names that never meet may share
 * one. Numbering every shared name in turn ran a dashboard with a dozen of them
 * past the palette, onto its grey tail and the paler colours derived after it,
 * though no card drew more than eight. Those are now reached only by a card
 * that does.
 *
 * A card's names come from wherever that card draws: a Plotly figure's trace
 * names, or, for a bar / line / combo the chart kit draws from the rows, the
 * series those rows make. Counting only the Plotly ones would break the promise
 * on any app mixing the two, and one converted card would recolor its neighbour.
 *
 * Deterministic by construction: cards are walked in document order and names
 * sorted within each card, so query row order (which drives trace and series
 * order) cannot reshuffle assignments between refreshes, exports, or PDF renders.
 *
 * Deliberately excluded (unchanged behavior): cards whose request pins hex colors
 * or carry a colors= attr. Donuts share their slice names and native treemaps
 * their top-level groups, so a product retains its color across chart types.
 */
import { nativeChartKind } from '@/components/charts/chartProps'
import { resolveCartesianColumns, buildSeries, toNumber } from '@/components/charts/cartesianLayout'
import { categoryName } from '@/components/charts/format'
import { resolvePieColumns } from '@/components/charts/pieLayout'
import { resolveName } from '@/components/charts/heatmapLayout'

const SLICE_TYPES = new Set(['pie', 'funnelarea', 'sunburst', 'treemap', 'icicle'])
const HEX_IN_TEXT = /#[0-9A-Fa-f]{6}/
const SERIES_KINDS = new Set(['bar', 'line', 'combo', 'scatter', 'pie', 'treemap'])

/** Cards still waiting for their artifact — assignment would be load-order dependent. */
const INCOMPLETE = Symbol('incomplete')

export const normSeriesName = s =>
  (s ?? '')
    .toString()
    .toLowerCase()
    .replace(/[\s_-]+/g, '')

export function isSliceFamilyChart(traces) {
  return Array.isArray(traces) && traces.some(t => SLICE_TYPES.has(t?.type))
}

function chartNodesInOrder(node, out = []) {
  if (!node || typeof node !== 'object') return out
  if (node.tag === 'chart' || node.tag === 'dot-chart-card') out.push(node)
  for (const child of node.children || []) chartNodesInOrder(child, out)
  return out
}

function identityEligible(node) {
  if (HEX_IN_TEXT.test(node.attrs?.request || '')) return false
  if (node.attrs?.colors) return false
  return true
}

/**
 * The series a natively drawn card makes, by name, the chart's own
 * reading of its rows (`resolveCartesianColumns` + `buildSeries`), so the map
 * speaks of exactly the names `CartesianChart` will look up in it.
 */
function nativeSeriesNames(node, dataset) {
  const rows = dataset?.rows
  if (!rows?.length) return []
  const attrs = node.attrs || {}
  if (nativeChartKind(attrs) === 'pie') {
    const spec = resolvePieColumns(rows, dataset.columns, { label: attrs.x, value: attrs.y })
    return spec ? rows.filter(row => toNumber(row[spec.value]) != null).map(row => categoryName(row[spec.label])) : []
  }
  if (nativeChartKind(attrs) === 'treemap') {
    const names = [...new Set(rows.flatMap(row => Object.keys(row || {})))]
    const path = Array.isArray(attrs.path)
      ? attrs.path
      : String(attrs.path || '')
          .split(',')
          .map(name => name.trim())
          .filter(Boolean)
    const group = resolveName(names, path[0] || attrs.series || attrs.x)
    const measure = resolveName(names, attrs.y)
    return group && measure ? rows.filter(row => toNumber(row[measure]) > 0).map(row => categoryName(row[group])) : []
  }
  const spec = resolveCartesianColumns(rows, dataset.columns, { x: attrs.x, y: attrs.y, series: attrs.series })
  return spec ? buildSeries(rows, spec).series.map(s => s.name) : []
}

function computeFreshSlots(document, artifacts, datasets) {
  const cards = chartNodesInOrder(document?.body).filter(identityEligible)
  if (cards.length < 2) return null
  const perCard = []
  const counts = new Map()
  for (const node of cards) {
    const cardId = node.attrs?.id || node.attrs?.source
    const artifact = cardId && artifacts ? artifacts[cardId] : undefined
    if (artifact === undefined) return INCOMPLETE
    const kind = nativeChartKind(node.attrs || {})
    let names
    if (kind) {
      const source = node.attrs?.source
      if (!SERIES_KINDS.has(kind) || !source) continue
      // The card draws from its rows whatever the artifact holds, so the rows
      // are what it is waited for, as an artifact is for a Plotly card. With
      // no datasets to consult (a host that passes none) it contributes no
      // names rather than blocking every other card's.
      const dataset = datasets ? datasets[source] : undefined
      if (datasets && dataset === undefined) return INCOMPLETE
      names = nativeSeriesNames(node, dataset)
    } else {
      const data = artifact?.output?.data
      if (artifact?.kind !== 'plotly' || artifact?.status !== 'compiled' || !Array.isArray(data) || !data.length) {
        continue // errored/non-plotly render, contributes no names, doesn't block
      }
      if (isSliceFamilyChart(data)) {
        if (!data.every(trace => trace.type === 'pie')) continue
        names = data.flatMap(trace => (trace.marker?.colors?.length ? [] : trace.labels || []))
      } else names = data.map(t => t?.name)
    }
    const unique = [...new Set(names.map(normSeriesName).filter(Boolean))]
    if (!unique.length) continue
    perCard.push(unique)
    for (const name of unique) counts.set(name, (counts.get(name) || 0) + 1)
  }
  const shared = names => names.filter(name => counts.get(name) >= 2)
  const neighbours = new Map()
  for (const names of perCard.map(shared)) {
    for (const name of names) {
      const met = neighbours.get(name) || new Set()
      for (const other of names) if (other !== name) met.add(other)
      neighbours.set(name, met)
    }
  }
  const slots = new Map()
  for (const names of perCard) {
    for (const name of shared([...names].sort())) {
      if (!slots.has(name)) slots.set(name, freeSlot(name, neighbours, slots))
    }
  }
  return slots.size ? { slots, neighbours } : null
}

/** `wanted` when no name `name` shares a card with holds it, else the lowest slot none holds. */
function freeSlot(name, neighbours, slots, wanted) {
  const taken = new Set()
  for (const other of neighbours.get(name) || []) if (slots.has(other)) taken.add(slots.get(other))
  if (wanted !== undefined && !taken.has(wanted)) return wanted
  let slot = 0
  while (taken.has(slot)) slot++
  return slot
}

/**
 * Per-host provider with two stability guarantees the pure function can't give:
 * - slots only ever grow, so filter interactions that re-stream artifacts can't
 *   recolor unrelated charts mid-session;
 * - the same Map reference is returned until slots actually grow, so chart
 *   configs don't recompute per streamed artifact (each recompute deep-clones
 *   the config and re-runs Plotly.react).
 * Names added mid-session adopt their fresh-recompute slot when none of the
 * names they share a card with holds it, so the live view usually matches what
 * a reload of the same state would show; otherwise they take the lowest slot
 * free among those names, and the sticky claims stand until the next full load.
 */
export function createSeriesSlotsProvider() {
  let currentKey
  let served = null
  return function slotsFor(document, artifacts, appKey, datasets) {
    if (appKey !== currentKey) {
      currentKey = appKey
      served = null
    }
    const fresh = computeFreshSlots(document, artifacts, datasets)
    if (fresh === INCOMPLETE) return served
    if (!served) {
      served = fresh?.slots ?? null
      return served
    }
    const added = fresh ? [...fresh.slots.keys()].filter(name => !served.has(name)) : []
    if (!added.length) return served
    const grown = new Map(served)
    for (const name of added) grown.set(name, freeSlot(name, fresh.neighbours, grown, fresh.slots.get(name)))
    served = grown
    return served
  }
}
