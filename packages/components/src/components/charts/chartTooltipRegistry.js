import { shallowReactive } from 'vue'

// An app script can register before its chart's async boundary has loaded.
// The SDK owns registrations and removes them on script edits and teardown.
export const chartTooltipExtensions = shallowReactive(new Map())

// Registration and rendering must agree about which charts consume extensions.
// A `kpi` is an app's KPI tile: a click opens its records (DotChartCard).
export const CHART_DETAIL_KINDS = new Set(['bar', 'line', 'combo', 'heatmap', 'treemap', 'kpi'])
