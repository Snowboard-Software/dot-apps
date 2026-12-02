/**
 * Number lineage for app text: split interpolatable text into segments and
 * resolve the query behind a bound value, so any surface that renders
 * `{{query.column}}` (renderer text nodes, alerts) can attach the same
 * click-to-source affordance.
 */

import { formatInterpolatedValue } from '@/utils/formatters'

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const DECIMAL_FMT_RE = /^decimal(?::(\d+))?$/

function toFiniteNumber(val) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : NaN
  if (typeof val === 'string' && val.trim() !== '') {
    const n = Number(val)
    return Number.isFinite(n) ? n : NaN
  }
  return NaN
}

/**
 * Format a value via an inline pipe formatter from `{{query.column | fmt}}`.
 * Preserves non-numeric / unparseable inputs cleanly instead of emitting NaN.
 */
export function formatPipeValue(val, fmt) {
  if (val === null || val === undefined) return '—'
  if (!fmt) return formatInterpolatedValue(val)

  const key = String(fmt).trim().toLowerCase()
  if (!key) return formatInterpolatedValue(val)
  if (key === 'raw') return String(val)

  if (key === 'date') {
    if (val instanceof Date) {
      return Number.isNaN(val.getTime())
        ? String(val)
        : val.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    }
    const str = String(val).trim()
    const dateOnly = DATE_ONLY_RE.exec(str)
    if (dateOnly) {
      const d = new Date(Date.UTC(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3])))
      if (!Number.isNaN(d.getTime())) {
        return d.toLocaleDateString('en-US', {
          month: 'short',
          day: 'numeric',
          year: 'numeric',
          timeZone: 'UTC',
        })
      }
      return str
    }
    const parsed = new Date(str)
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    }
    return str
  }

  const num = toFiniteNumber(val)
  if (!Number.isFinite(num)) return String(val)

  if (key === 'currency') {
    const decimals = Number.isInteger(num) || Math.abs(num) >= 100 ? 0 : 2
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(num)
  }

  if (key === 'currency_whole' || key === 'currency-whole') {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    }).format(Math.round(num))
  }

  if (key === 'currency_compact' || key === 'currency-compact') {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      notation: 'compact',
      maximumFractionDigits: 1,
    }).format(num)
  }

  if (key === 'compact') {
    return new Intl.NumberFormat('en-US', {
      notation: 'compact',
      maximumFractionDigits: 1,
    }).format(num)
  }

  if (key === 'percent') {
    return `${new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(num)}%`
  }

  if (key === 'percent_ratio' || key === 'percent-ratio') {
    const pct = Number((num * 100).toPrecision(12))
    return `${new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(pct)}%`
  }

  if (key === 'integer' || key === 'int') {
    return new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(Math.round(num))
  }

  if (key === 'number' || key === 'num') {
    return new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(num)
  }

  const decMatch = DECIMAL_FMT_RE.exec(key)
  if (decMatch) {
    const digits = Math.min(20, Math.max(0, decMatch[1] !== undefined ? Number(decMatch[1]) : 2))
    return new Intl.NumberFormat('en-US', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(num)
  }

  return formatInterpolatedValue(val)
}

// Three-state interpolation for `{{query_name.column_name}}` and
// `{{query_name.column_name | fmt}}`:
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
  const re = /\{\{(\w+)\.(\w+)(?:\s*\|\s*([a-zA-Z0-9_:-]+))?\}\}/g
  let last = 0
  let m
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) segments.push({ text: text.slice(last, m.index) })
    const [match, queryName, columnName, pipeFmt] = m
    const ds = (datasets || {})[queryName]
    if (!ds) {
      segments.push({ text: declaredNames && declaredNames.has(queryName) ? '—' : match })
    } else if (!ds.rows?.length || ds.rows[0][columnName] === undefined || ds.rows[0][columnName] === null) {
      segments.push({ text: '—' })
    } else {
      segments.push({
        text: pipeFmt ? formatPipeValue(ds.rows[0][columnName], pipeFmt) : formatInterpolatedValue(ds.rows[0][columnName]),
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
