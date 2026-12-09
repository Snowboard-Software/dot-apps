/**
 * The data side of the heatmap: which columns play x, y and value, the pivot
 * into a grid, the value → opacity rule and the compact cell reading. Pure
 * functions, so the component stays a renderer and this stays testable.
 */
import { compactValue as _compactValue, humanizeColumn as _humanizeColumn } from './format'

// The readings moved to format.js so every chart shares them; wrapped here so
// Rollup preserveModules keeps both exports on heatmapLayout.js as well.
export function compactValue(...args) {
  return _compactValue(...args)
}

export function humanizeColumn(...args) {
  return _humanizeColumn(...args)
}

export const isNumeric = v => v != null && v !== '' && Number.isFinite(Number(v))

/** A column name as written in markup → the row key it names, folding case when that is unambiguous. */
export function resolveName(names, wanted) {
  if (!wanted) return null
  if (names.includes(wanted)) return wanted
  // Snowflake and friends uppercase every identifier, so exact-match alone
  // would blank the chart there. Only an unambiguous case-insensitive hit counts.
  const folded = names.filter(n => n.toLowerCase() === wanted.toLowerCase())
  return folded.length === 1 ? folded[0] : null
}

/**
 * Resolve the column roles from explicit attrs or from the shape of the rows.
 *
 * Long format (the SQL default): `y`, `x`, `value`, first column, second
 * column, first numeric column after them unless named. Wide format: one
 * label column and three or more numeric columns, each row label appearing
 * once, so the column names become the x axis. A `size` column never plays
 * another role. Returns null when no reading works.
 */
export function resolveHeatmapColumns(rows, columns, { x, y, value, size } = {}) {
  if (!rows?.length) return null
  const names = columns?.length ? columns.map(c => c.name) : Object.keys(rows[0])
  const named = { x: resolveName(names, x), y: resolveName(names, y), value: resolveName(names, value) }
  // A named column that is not in the result cannot be guessed around.
  if ((x && !named.x) || (y && !named.y) || (value && !named.value)) return null
  const sizeCol = resolveName(names, size)
  const numeric = names.filter(
    n => rows.some(r => isNumeric(r[n])) && rows.every(r => r[n] == null || r[n] === '' || isNumeric(r[n]))
  )
  const yCol = named.y || names.find(n => n !== sizeCol)
  if (!yCol) return null
  const rest = names.filter(n => n !== yCol && n !== sizeCol)
  // Wide rows name each row once; long rows repeat the row label across its x
  // values. That, not the column types, tells a product × quarter grid from a
  // cohort table whose period column happens to be numeric. Two remaining
  // columns are always read as (x, value).
  const rowLabelRepeats = new Set(rows.map(r => String(r[yCol]))).size < rows.length
  if (!named.x && !named.value && rest.length >= 3 && !rowLabelRepeats && rest.every(n => numeric.includes(n))) {
    return { x: null, y: yCol, value: null, size: sizeCol, wide: true, xColumns: rest }
  }
  const xCol = named.x || rest[0]
  if (!xCol) return null
  const valueCol = named.value || rest.find(n => n !== xCol && numeric.includes(n))
  if (!valueCol) return null
  return { x: xCol, y: yCol, value: valueCol, size: sizeCol, wide: false, xColumns: null }
}

const ISO_DATE_RE = /^\d{4}-\d{2}(-\d{2})?/

/** Pivot rows into `cells[yi][xi]` (number or null), preserving categorical label order. */
export function pivotHeatmap(rows, spec) {
  const ys = []
  const yValues = []
  let numericY = true
  const yIndex = new Map()
  const xs = []
  const xIndex = new Map()
  const grid = []
  const sizes = []
  const addY = label => {
    numericY = numericY && typeof label === 'number' && Number.isFinite(label)
    const key = String(label)
    if (!yIndex.has(key)) {
      yIndex.set(key, ys.length)
      ys.push(key)
      yValues.push(label)
      grid.push([])
      sizes.push(null)
    }
    return yIndex.get(key)
  }
  const addX = label => {
    const key = String(label)
    if (!xIndex.has(key)) {
      xIndex.set(key, xs.length)
      xs.push(key)
    }
    return xIndex.get(key)
  }
  const toNumber = v => (isNumeric(v) ? Number(v) : null)
  // A duplicate (x, y) pair is a query without its GROUP BY; the last row wins.
  const setCell = (yi, xi, v) => {
    grid[yi][xi] = v
  }
  const setSize = (yi, r) => {
    if (spec.size && sizes[yi] == null) sizes[yi] = toNumber(r[spec.size])
  }
  if (spec.wide) {
    spec.xColumns.forEach(addX)
    for (const r of rows) {
      if (r[spec.y] == null) continue
      const yi = addY(r[spec.y])
      spec.xColumns.forEach((c, xi) => setCell(yi, xi, toNumber(r[c])))
      setSize(yi, r)
    }
  } else {
    for (const r of rows) {
      if (r[spec.y] == null || r[spec.x] == null) continue
      const yi = addY(r[spec.y])
      setCell(yi, addX(r[spec.x]), toNumber(r[spec.value]))
      setSize(yi, r)
    }
  }
  // Period indexes ("0", "1", … "11") read in numeric order and ISO dates in
  // calendar order, whatever the row order was; anything else keeps it.
  const order = xs.map((_, i) => i)
  if (xs.length && xs.every(isNumeric)) order.sort((a, b) => Number(xs[a]) - Number(xs[b]))
  else if (xs.length && xs.every(l => ISO_DATE_RE.test(l)))
    order.sort((a, b) => (xs[a] < xs[b] ? -1 : xs[a] > xs[b] ? 1 : 0))
  // Numeric coordinates form an ordered domain, rather than categories whose
  // first source row chooses their position. Keep the grid's top-to-bottom
  // reading convention, and move row sizes with the same permutation. Numeric
  // looking strings remain categories; this does not infer their meaning.
  const yOrder = ys.map((_, i) => i)
  if (numericY) yOrder.sort((a, b) => yValues[a] - yValues[b])
  const cells = yOrder.map(yi => order.map(xi => grid[yi][xi] ?? null))
  let min = Infinity
  let max = -Infinity
  for (const row of cells) {
    for (const v of row) {
      if (v == null) continue
      if (v < min) min = v
      if (v > max) max = v
    }
  }
  if (!Number.isFinite(min)) {
    min = 0
    max = 0
  }
  return { xs: order.map(i => xs[i]), ys: yOrder.map(i => ys[i]), cells, sizes: yOrder.map(i => sizes[i]), min, max }
}

/** Every nth column label, so labels never collide on narrow cells. */
export function labelStep(cellW, minLabelPx = 30) {
  return Math.max(1, Math.ceil(minLabelPx / Math.max(1, cellW)))
}

/**
 * Whether the ramp should run on the square root of the value. ERP data is
 * skewed, one product carries the P&L, and a linear ramp then paints every
 * other cell the same faint tint. When the largest magnitude is far above the
 * typical one, the square root keeps the middle of the range readable while
 * the top stays the top.
 */
export function rampShape(cells) {
  const mags = []
  for (const row of cells) for (const v of row) if (v != null && v !== 0) mags.push(Math.abs(v))
  if (mags.length < 8) return 'linear'
  mags.sort((a, b) => a - b)
  const median = mags[Math.floor(mags.length / 2)]
  const max = mags[mags.length - 1]
  return median > 0 && max / median >= 8 ? 'sqrt' : 'linear'
}

/**
 * The value → opacity rule: the cell is the theme primary at this opacity, so a
 * ramp follows whatever colour the app is themed with, in both modes, with no
 * colour math. Sequential runs faint→solid from min to max; diverging is |v|
 * against the larger magnitude, and the sign chooses the hue.
 */
export function cellOpacity(v, { min, max, diverging, shape = 'linear' }) {
  if (v == null) return 0
  let t
  if (diverging) {
    const m = Math.max(Math.abs(min), Math.abs(max)) || 1
    t = Math.abs(v) / m
  } else {
    const span = max - min
    t = span > 0 ? (v - min) / span : 1
  }
  t = Math.max(0, Math.min(1, t))
  if (shape === 'sqrt') t = Math.sqrt(t)
  return diverging ? 0.1 + 0.9 * t : 0.08 + 0.92 * t
}
