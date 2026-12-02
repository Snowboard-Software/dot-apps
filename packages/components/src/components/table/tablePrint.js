/**
 * Paper cannot scroll sideways. A table a little too wide prints smaller; one
 * that would print smaller than MIN_PRINT_ZOOM prints in column bands instead:
 * each band a complete table that repeats the row labels and the header levels,
 * the way a spreadsheet repeats its print titles. Pure layout arithmetic over
 * widths the component measured at the print width.
 */

export const MIN_PRINT_ZOOM = 0.8
// Only a single column wider than the page goes this small.
const LAST_RESORT_ZOOM = 0.5

/** The zoom that fits `need` into `room`, keeping 2% spare: a page can run a few pixels narrower than measured. */
export function fitZoom(room, need) {
  if (!room || !need || room / need >= 1.02) return 1
  return Math.max(LAST_RESORT_ZOOM, Math.floor((room / need) * 98) / 100)
}

/**
 * What stays together on paper, per body column, outermost first: a pivot's
 * top-level member, then the member each column belongs to (its values side by
 * side); elsewhere the column group.
 */
export function bandKeys(columns, mode) {
  let group = 0
  return columns.map((column, i) => {
    if (mode === 'pivot') {
      const path = JSON.parse(column.colKey)
      return [path.length ? JSON.stringify(path[0]) : 'grand', column.colKey]
    }
    if (i > 0 && column.edge === 'group') group++
    return [group]
  })
}

/**
 * Pack body columns into bands no wider than `room`, in order. A whole unit
 * moves to the next band rather than splitting; a unit wider than the page
 * splits at the next level down, and a single column wider than the page gets
 * a band of its own. `fixed` columns repeat at the start of every band and do
 * not count against `room` (the caller takes them off).
 *
 *   widths  measured width per body column
 *   keys    per column, its keys outermost first (bandKeys)
 * Returns arrays of body column indexes.
 */
export function printBands(widths, keys, room, fixed = []) {
  const bands = []
  let band = []
  let used = 0
  const widthOf = run => run.reduce((sum, i) => sum + widths[i], 0)
  const close = () => {
    if (band.length) bands.push([...fixed, ...band])
    band = []
    used = 0
  }
  const runsOf = (indexes, level) => {
    const runs = []
    for (const i of indexes) {
      const key = level < keys[i].length ? keys[i][level] : i
      const last = runs[runs.length - 1]
      if (last && last.key === key) last.items.push(i)
      else runs.push({ key, items: [i] })
    }
    return runs.map(run => run.items)
  }
  const place = (indexes, level) => {
    for (const run of runsOf(indexes, level)) {
      const width = widthOf(run)
      if (used + width <= room) {
        band.push(...run)
        used += width
      } else if (width <= room) {
        close()
        band.push(...run)
        used = width
      } else if (run.length > 1) {
        place(run, level + 1)
      } else {
        close()
        band.push(run[0])
        used = width
      }
    }
  }
  place(
    widths.map((_, i) => i).filter(i => !fixed.includes(i)),
    0
  )
  close()
  return bands
}

// The widths of the outermost units (a pivot's years, a flat table's column groups), in order.
function unitWidths(widths, keys, fixed) {
  const units = []
  let last
  widths.forEach((width, i) => {
    if (fixed.includes(i)) return
    const key = keys[i][0] ?? i
    if (units.length && key === last) units[units.length - 1] += width
    else units.push(width)
    last = key
  })
  return units
}

/**
 * The bands a table prints in: as few as fit `room` at full size, or as fit it at MIN_PRINT_ZOOM
 * when that takes fewer (a grand total alone on its band would cost the reader pages of row
 * labels), then as even as whole units allow, so the last band is no stub beside full ones.
 * Arguments as printBands; returns arrays of body column indexes.
 */
export function planBands(widths, keys, room, fixed = []) {
  const count = capacity => printBands(widths, keys, capacity, fixed).length
  const full = count(room)
  const smaller = count(room / MIN_PRINT_ZOOM)
  const target = Math.min(full, smaller)
  let high = smaller < full ? room / MIN_PRINT_ZOOM : room
  // Evened out by whole units only: a unit is never split to even the bands.
  const units = unitWidths(widths, keys, fixed)
  const widest = Math.max(0, ...units)
  let low = widest <= high ? widest : Math.max(0, ...widths.filter((_, i) => !fixed.includes(i)))
  while (high - low > 1) {
    const mid = (low + high) / 2
    if (count(mid) <= target) high = mid
    else low = mid
  }
  return printBands(widths, keys, high, fixed)
}
