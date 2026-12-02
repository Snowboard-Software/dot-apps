import { resolveName } from './heatmapLayout'
import { toNumber } from './cartesianLayout'

/** Source order is the calculation order. An unknown movement breaks the balance until an explicit total. */
export function waterfallSteps(rows, { x, y, role }) {
  const names = Object.keys(rows[0] || {})
  const xCol = resolveName(names, x),
    yCol = resolveName(names, y),
    roleCol = role && resolveName(names, role)
  if (!xCol || !yCol || (role && !roleCol)) return { steps: [], missing: 0, invalidRoles: 0 }
  let balance = 0,
    missing = 0,
    invalidRoles = 0
  const steps = rows.map((row, index) => {
    const kind = roleCol
      ? String(row[roleCol] ?? '')
          .toLowerCase()
          .trim()
      : 'delta'
    const value = toNumber(row[yCol])
    const knownRole = ['delta', 'total', 'subtotal'].includes(kind)
    let start = null,
      end = null
    if (!knownRole) {
      invalidRoles++
      balance = null
    } else if (kind === 'total') {
      start = value == null ? null : 0
      end = value
      balance = value
    } else if (kind === 'subtotal') {
      start = balance == null ? null : 0
      end = balance
    } else if (value != null && balance != null) {
      start = balance
      end = balance + value
      balance = end
    } else balance = null
    if (end == null) missing++
    return {
      index,
      name: row[xCol] == null ? '(blank)' : String(row[xCol]),
      kind,
      value: kind === 'subtotal' ? end : value,
      start,
      end,
    }
  })
  return { steps, missing, invalidRoles }
}
