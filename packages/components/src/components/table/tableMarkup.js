/**
 * Markup → engine input for <data-table>. Kept free of component imports so
 * the card can ask its questions without loading the table chunk.
 */

// Mirrors app_compiler.MAX_ROWS: a query that returns this many rows may have
// been cut, so totals over it are flagged rather than trusted.
export const TABLE_MAX_QUERY_ROWS = 20000

/**
 * The <column> children, in order, with the <column-group> each sits in.
 * Returns [{ attrs, group }] where group = { label, index } | null.
 */
export function tableColumnDefs(node) {
  const defs = []
  let groupIndex = 0
  for (const child of node?.children || []) {
    const tag = String(child?.tag || '').toLowerCase()
    if (tag === 'column') defs.push({ attrs: child.attrs || {}, group: null })
    if (tag === 'column-group') {
      const group = { label: child.attrs?.label || '', index: groupIndex++ }
      for (const inner of child.children || []) {
        if (String(inner?.tag || '').toLowerCase() === 'column') defs.push({ attrs: inner.attrs || {}, group })
      }
    }
  }
  return defs
}

/**
 * `view-columns="metric"` shows only the <column>s the control names, matched
 * on label or name: a segmented control picks one, pills pick several. Null
 * when the table is not bound or the control names nothing it holds.
 */
export function tableVisibleValues(attrs, spec, viewValues) {
  const control = attrs?.['view-columns']
  if (!control) return null
  const raw = viewValues?.[control]
  const picked = (Array.isArray(raw) ? raw : raw === undefined || raw === null || raw === '' ? [] : [raw]).map(v =>
    String(v).trim().toLowerCase()
  )
  if (!picked.length) return null
  const ids = spec.values
    .filter(v => picked.includes(String(v.label).trim().toLowerCase()) || picked.includes(String(v.id).toLowerCase()))
    .map(v => v.id)
  return ids.length ? ids : null
}
