/**
 * Number lineage for app text: split interpolatable text into segments and
 * resolve the query behind a bound value, so any surface that renders
 * `{{query.column}}` (renderer text nodes, alerts) can attach the same
 * click-to-source affordance.
 */

import { formatInterpolatedValue } from '@/utils/formatters'

// Three-state interpolation for `{{query_name.column_name}}`:
//  1. Query is declared in the app source but its dataset hasn't
//     hydrated yet (initial render, filter recompute) → em-dash
//     placeholder so end users don't see raw template literals
//     during the 1–10s load window (Bug L).
//  2. Query name doesn't exist in the source at all (author typo)
//     → preserve the raw `{{...}}` so the bug is visible in the
//     editor.
//  3. Dataset is loaded but value is null/empty (zero rows after a
//     filter narrow, division-by-zero → NULL) → em-dash.
// Resolved values carry `cite` (query + column) for the affordance.
export function segmentText(text, datasets, declaredNames) {
  const segments = []
  const re = /\{\{(\w+)\.(\w+)\}\}/g
  let last = 0
  let m
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) segments.push({ text: text.slice(last, m.index) })
    const [match, queryName, columnName] = m
    const ds = (datasets || {})[queryName]
    if (!ds) {
      segments.push({ text: declaredNames && declaredNames.has(queryName) ? '—' : match })
    } else if (!ds.rows?.length || ds.rows[0][columnName] === undefined || ds.rows[0][columnName] === null) {
      segments.push({ text: '—' })
    } else {
      segments.push({
        text: formatInterpolatedValue(ds.rows[0][columnName]),
        cite: { q: queryName, col: columnName },
      })
    }
    last = m.index + match.length
  }
  if (last < text.length) segments.push({ text: text.slice(last) })
  return segments
}

/** Compiled SQL the adapter actually ran, falling back to the source body
 * for python/api adapters — never for inline-data queries, whose body is
 * the data itself. */
export function queryBodyByName(datasets, queries, name) {
  if (!name) return ''
  const dataset = datasets?.[name]
  if (dataset?.compiled_query) return dataset.compiled_query
  const match = queries?.find(q => q.name === name)
  if (!match || match.kind === 'data') return ''
  return match.body || ''
}

/** `language` names a semantic query language (Malloy) and `warehouseSql` the SQL it
 * compiled to, so the Source pane can show both under their own labels. A query that does
 * not declare its type takes the language its run reported. */
export function queryMetaByName(queries, name, datasets) {
  const query = name ? queries?.find(q => q.name === name) : null
  if (!query) return null
  const dataset = datasets?.[name]
  const malloy = query.declared_query_type === 'malloy' || dataset?.query_language === 'malloy'
  const cube = query.declared_query_type === 'cubejs' || dataset?.query_language === 'cubejs'
  return {
    name: query.name,
    kind: query.kind || null,
    language: malloy ? 'malloy' : cube ? 'cubejs' : null,
    connection: query.connection || null,
    leadTable: query.lead_table || null,
    warehouseSql: dataset?.warehouse_sql || null,
  }
}
