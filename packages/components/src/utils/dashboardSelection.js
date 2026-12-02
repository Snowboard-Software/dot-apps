// Builds the `data-dot-*` metadata that DashboardSelectionOverlay reads to make
// dashboard elements individually selectable for chat context.
//
// The identifier is the node's structural-path `id` (e.g. "body/0/1:kpi"), which
// is unique per element — so sibling KPIs that share one `source` still select
// independently. The label is a human-readable descriptor sent to the agent.

const TYPE_WORD = {
  chart: 'Chart',
  kpi: 'KPI',
  'data-table': 'Table',
  'filter-bar': 'Filters',
  tabs: 'Tabs',
  tab: 'Tab',
  alert: 'Alert',
}

const LEGACY_ALIASES = {
  'dot-chart-card': 'chart',
  'dot-table-card': 'data-table',
  'dot-filter-bar': 'filter-bar',
  'dot-tabs': 'tabs',
  'dot-tab': 'tab',
  'dot-alert': 'alert',
}

function truncate(text, n = 48) {
  const t = (text || '').trim()
  return t.length > n ? `${t.slice(0, n)}…` : t
}

export function nodeSelectionLabel(node) {
  const attrs = node?.attrs || {}
  const tag = LEGACY_ALIASES[node?.tag] || node?.tag
  const word = TYPE_WORD[tag]
  if (word) {
    const name = attrs.title || attrs.source || attrs.col
    return name ? `${word}: ${name}` : word
  }
  // Generic / text nodes (headings, paragraphs) — the text is the best label.
  return truncate(node?.text) || attrs.title || tag || 'element'
}

export function nodeSelectionAttrs(node) {
  if (!node?.id) return {}
  return {
    'data-dot-id': node.id,
    // Canonical: author CSS reaches the element by this name (scopeAppCss).
    'data-dot-tag': LEGACY_ALIASES[node.tag] || node.tag,
    'data-dot-label': nodeSelectionLabel(node),
  }
}
