import { resolveName } from './heatmapLayout'
import { toNumber } from './cartesianLayout'

/** The renderer and app color registry read the same label/value columns. */
export function resolvePieColumns(rows, columns, { label, value } = {}) {
  if (!rows?.length) return null
  const names = columns?.length ? columns.map(column => column.name) : Object.keys(rows[0] || {})
  const labelCol = label ? resolveName(names, label) : null
  if (label && !labelCol) return null
  const valueCol = value ? resolveName(names, value) : null
  if (value && !valueCol) return null
  const blank = reading => reading == null || reading === ''
  const hasNumbers = name => rows.some(row => toNumber(row[name]) != null)
  const numericOrBlank = name => rows.every(row => blank(row[name]) || toNumber(row[name]) != null)
  if (valueCol && !hasNumbers(valueCol) && !rows.every(row => blank(row[valueCol]))) return null
  const valueName = valueCol || names.find(name => name !== labelCol && hasNumbers(name) && numericOrBlank(name))
  if (!valueName) return null
  const labelName = labelCol || names.find(name => name !== valueName)
  return labelName ? { label: labelName, value: valueName } : null
}
