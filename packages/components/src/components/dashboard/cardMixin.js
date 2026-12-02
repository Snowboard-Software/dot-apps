/**
 * Shared logic for dashboard card components (DotChartCard, DotTableCard).
 *
 * Provides common props, data, computed properties, lifecycle hooks, and methods
 * that are identical across all card types.
 */

/**
 * Convert snake_case to Title Case (e.g. "total_revenue" -> "Total Revenue").
 */
export function formatColumnName(name) {
  return name
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, c => c.toUpperCase())
}

/**
 * Convert snake_case param name to Title Case (e.g. "date_range" -> "Date Range").
 */
export function formatParamName(name) {
  return name.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
}

export function cardHeightStyle(node) {
  const height = node.attrs?.height || node.attrs?.['chart-height']
  // A metric's height is its trend's (KpiMetric draws it): its number stays above it.
  const metric = node.tag === 'kpi' || node.attrs?.type === 'kpi' || node.attrs?.['chart-type'] === 'kpi'
  if (!height || metric) return {}
  const value = String(height).trim()
  return { height: /^\d+(?:\.\d+)?$/.test(value) ? `${value}px` : value, overflow: 'auto' }
}

/**
 * Parse a comma-separated string into a trimmed, non-empty array.
 * Returns the fallback array if the input is falsy.
 */
function parseCommaSeparated(str, fallback) {
  if (!str) return fallback
  return str
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
}

/** DataTable re-parses this string, so a value holding `</td>` would splice cells. */
function escapeHtml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * Build an HTML table string from a dataset (columns + rows).
 * Capped at `maxRows` (200 by default). Uses formatColumnName for header display.
 */
export function buildTableHtml(dataset, useFormattedHeaders = true, maxRows = 200) {
  if (!dataset?.rows?.length) return ''
  const cols = dataset.columns?.map(c => c.name) || Object.keys(dataset.rows[0])
  const formatHeader = useFormattedHeaders ? formatColumnName : name => name
  const header = cols.map(c => `<th>${escapeHtml(formatHeader(c))}</th>`).join('')
  const rows = dataset.rows
    .slice(0, maxRows)
    .map(row => '<tr>' + cols.map(c => `<td>${escapeHtml(row[c] ?? '')}</td>`).join('') + '</tr>')
    .join('')
  return `<table><thead><tr>${header}</tr></thead><tbody>${rows}</tbody></table>`
}

export const cardMixin = {
  props: {
    node: { type: Object, required: true },
    dataset: { type: Object, default: null },
    artifact: { type: Object, default: null },
    appParams: { type: Object, default: () => ({}) },
    paramValues: { type: Object, default: () => ({}) },
  },
  emits: ['update:paramValues'],
  data() {
    return { activePane: null }
  },
  computed: {
    showTitle() {
      return this.node.attrs?.['show-title'] !== 'false' && !!this.node.attrs?.title
    },
    showTabs() {
      return this.node.attrs?.['show-tabs'] !== 'false' && (this.availablePanes?.length ?? 0) > 1
    },
    contentStyle() {
      return cardHeightStyle(this.node)
    },
    titleClasses() {
      return this.node.attrs?.['title-class'] || ''
    },
    tabClasses() {
      return this.node.attrs?.['tab-class'] || ''
    },
    contentClasses() {
      return this.node.attrs?.['content-class'] || ''
    },
    tableWrapperClasses() {
      return this.node.attrs?.['table-class'] || ''
    },
    tableWrapperStyle() {
      const font = this.node.attrs?.['table-font']
      return font ? { fontFamily: font } : {}
    },
    cardFilters() {
      return parseCommaSeparated(this.node.attrs?.filters, [])
    },
  },
  created() {
    // Only initialize pane state if this component manages its own panes.
    // When wrapped by CardWrapper, the wrapper handles pane management.
    if (this.availablePanes || this.defaultPane) {
      const panes = this.availablePanes
      this.activePane = this.node.attrs?.['default-pane'] || (panes && panes[0]) || this.defaultPane
    }
  },
  methods: {
    paneLabel(pane) {
      return this.paneLabels?.[pane] || pane
    },
    paramDef(name) {
      return this.appParams?.[name]
    },
    currentParamValue(name) {
      return this.paramValues?.[name] ?? this.appParams?.[name]?.default ?? ''
    },
    updateParam(name, value) {
      this.$emit('update:paramValues', { ...this.paramValues, [name]: value })
    },
    formatParamName,
    formatColumnName,
    parseCommaSeparated,
    buildTableHtml(useFormattedHeaders = true, maxRows = 200) {
      // Primary: use the dataset (from query execution)
      if (this.dataset?.rows?.length) {
        return buildTableHtml(this.dataset, useFormattedHeaders, maxRows)
      }
      // Fallback: use artifact output (rows array from disk cache or fast compile)
      if (this.artifact?.output && Array.isArray(this.artifact.output) && this.artifact.output.length) {
        return buildTableHtml({ rows: this.artifact.output }, useFormattedHeaders, maxRows)
      }
      return ''
    },
    /** How many rows the pane's table was built from, for a card that caps it. */
    tableRowCount() {
      if (this.dataset?.rows?.length) return this.dataset.rows.length
      return Array.isArray(this.artifact?.output) ? this.artifact.output.length : 0
    },
  },
}
