import { hierarchy, treemap, treemapSquarify } from 'd3-hierarchy'
import { datasetMetadata } from './drillSelection'
import { categoryName } from './format'

// NULL and the empty string are one nameless group that reads `(blank)`, as
// on every other chart: their rows add, rather than two groups drawn under
// one name and one colour that nobody can tell apart.
const nameless = value => value == null || value === ''
const identity = value => (nameless(value) ? ['blank'] : [typeof value, value])
const number = value =>
  value == null || !['number', 'string'].includes(typeof value) || (typeof value === 'string' && !value.trim())
    ? null
    : Number.isFinite(Number(value))
      ? Number(value)
      : null

/** Positive measures own area; excluded rows remain separately inspectable. */
export function treemapData(rows = [], { path, x, series, y } = {}) {
  const names = [...new Set(rows.flatMap(row => Object.keys(row || {})))]
  const resolve = name =>
    names.find(key => key === name) || names.find(key => key.toLowerCase() === String(name).toLowerCase())
  const requested = (Array.isArray(path) ? path : String(path || '').split(','))
    .map(s => String(s).trim())
    .filter(Boolean)
  const columns = (requested.length ? requested : [series, x].filter(Boolean)).map(resolve)
  const measure = resolve(y)
  const root = { key: '[]', label: 'All items', path: [], children: [], rowIndices: [], value: 0 }
  const excluded = []
  if (!columns.length || columns.some(c => !c) || !measure)
    return { root, excluded, columns, measure, error: 'Choose hierarchy columns and a numeric measure.' }
  const nodes = new Map([[root.key, root]])
  rows.forEach((row, index) => {
    const value = number(row?.[measure])
    const values = columns.map(column => row?.[column] ?? null)
    if (
      values.some(
        value =>
          (value !== null && !['string', 'number', 'boolean'].includes(typeof value)) ||
          (typeof value === 'number' && !Number.isFinite(value))
      )
    ) {
      excluded.push({ index, row, reason: 'Invalid hierarchy value' })
      return
    }
    if (value == null || value <= 0) {
      excluded.push({
        index,
        row,
        reason: value == null ? 'Missing or nonnumeric measure' : value === 0 ? 'Zero measure' : 'Negative measure',
      })
      return
    }
    let parent = root
    root.rowIndices.push(index)
    values.forEach((raw, depth) => {
      const pathValues = values.slice(0, depth + 1)
      const key = JSON.stringify(pathValues.map(identity))
      let node = nodes.get(key)
      if (!node) {
        node = {
          key,
          label: categoryName(raw),
          path: pathValues,
          rawValues: [],
          children: [],
          rowIndices: [],
          value: 0,
        }
        nodes.set(key, node)
        parent.children.push(node)
      }
      // Every value the source holds for this one group, which a selection
      // filters on: a nameless group is both NULL and ''.
      if (!node.rawValues.some(seen => Object.is(seen, raw))) node.rawValues.push(raw)
      node.rowIndices.push(index)
      if (depth === values.length - 1) node.value += value
      parent = node
    })
  })
  const total = [...nodes.values()].reduce((sum, node) => sum + node.value, 0)
  if (!Number.isFinite(total))
    return {
      root: { ...root, children: [], rowIndices: [] },
      excluded,
      columns,
      measure,
      error: 'The positive total exceeds the supported numeric range.',
    }
  return { root, excluded, columns, measure, error: null }
}

/**
 * The order the top-level groups take colour slots in: by key, so a group
 * keeps its colour when a refresh changes the values. A saved figure that
 * Plotly coloured by value lists its colours in this order too.
 */
export const colorSlotOrder = groups => [...groups].sort((a, b) => a.key.localeCompare(b.key))

export function layoutTreemap(data, width, height) {
  const root = hierarchy(data.root, node => (node.children.length ? node.children : null))
    .sum(node => (node.children.length ? 0 : node.value))
    .sort((a, b) => b.value - a.value || a.data.key.localeCompare(b.data.key))
  treemap()
    .tile(treemapSquarify)
    .size([Math.max(0, width), Math.max(0, height)])
    .round(false)
    .paddingInner(0)
    .paddingOuter(0)(root)
  return {
    root,
    leaves: root.leaves().filter(node => node.value > 0),
    total: root.value || 0,
  }
}

export function treemapSelection(data, node, rows, context = {}) {
  const rowIndices = [...node.data.rowIndices]
  // The group at each level down to this tile, the root left out.
  const levels = node
    .ancestors()
    .reverse()
    .slice(1)
    .map(level => level.data)
  return {
    chartId: context?.chartId || null,
    source: context?.source || null,
    category: { column: data.columns.at(-1), value: node.data.path.at(-1), rawValues: [...node.data.rawValues] },
    hierarchy: data.columns.slice(0, node.data.path.length).map((column, i) => ({ column, value: node.data.path[i] })),
    filters: levels.map(({ rawValues }, i) =>
      rawValues.length === 1
        ? { column: data.columns[i], op: 'eq', value: rawValues[0] }
        : { column: data.columns[i], op: 'in', values: [...rawValues] }
    ),
    rowIndices,
    retainedRowIndices: rowIndices,
    rows: rowIndices.map(index => rows[index]),
    quality: {
      aggregation: 'sum-positive-measures',
      duplicateResolution: 'sum',
      missing: false,
      partial: data.excluded.length > 0,
      ambiguous: false,
    },
    dataset: datasetMetadata(context?.dataset, rows),
  }
}
