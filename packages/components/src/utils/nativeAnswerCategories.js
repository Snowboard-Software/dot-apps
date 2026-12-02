import { decodeY } from './viewTransforms'

const scalar = value => typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))

/** Category slots are axis metadata, including empty slots, never invented rows. */
export function savedCategoryOrder(rows, x, y, axis = {}) {
  const values = rows.map(row => row[x])
  if (!values.every(scalar) || values.some(value => value === '')) return null
  const unique = [...new Set(values)]
  const members = new Map(unique.map(value => [String(value), value]))
  if (members.size !== unique.length) return null
  const mode = axis.categoryorder ?? (axis.categoryarray != null ? 'array' : 'trace')
  if (mode === 'category ascending' || mode === 'category descending') {
    const keys = [...members.keys()].sort()
    if (mode === 'category descending') keys.reverse()
    return keys.map(key => members.get(key))
  }
  const byTotal = /^(?:total|sum) (ascending|descending)$/.exec(mode)
  if (byTotal) {
    const totals = new Map(unique.map(value => [String(value), 0]))
    for (const row of rows) {
      if (Number.isFinite(row[y])) totals.set(String(row[x]), totals.get(String(row[x])) + row[y])
    }
    if (![...totals.values()].every(Number.isFinite)) return null
    const direction = byTotal[1] === 'descending' ? -1 : 1
    return unique.sort((a, b) => direction * (totals.get(String(a)) - totals.get(String(b))))
  }
  if (!['trace', 'array'].includes(mode)) return null
  if (mode !== 'array') return unique
  const supplied = axis.categoryarray
  const binary = supplied != null && !Array.isArray(supplied)
  if (
    binary &&
    (typeof supplied.bdata !== 'string' ||
      !['f8', 'f4', 'i4', 'i2', 'i1', 'u4', 'u2', 'u1'].includes(supplied.dtype) ||
      (supplied.shape != null &&
        (!['string', 'number'].includes(typeof supplied.shape) || !/^\d+$/.test(String(supplied.shape)))))
  )
    return null
  const maxCategories = 10000
  if (
    (supplied?.length || 0) > maxCategories ||
    (supplied?.bdata?.length || 0) > Math.ceil((maxCategories * 8) / 3) * 4 + 16
  )
    return null
  const requested = supplied == null ? [] : decodeY(supplied)
  if (!requested || requested.length > maxCategories || !requested.every(scalar) || requested.includes('')) return null
  const ordered = new Map(requested.map(value => [String(value), members.get(String(value)) ?? value]))
  for (const value of unique) if (!ordered.has(String(value))) ordered.set(String(value), value)
  return ordered.size <= maxCategories ? [...ordered.values()] : null
}
