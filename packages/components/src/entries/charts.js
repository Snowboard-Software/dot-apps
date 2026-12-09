// @getdot/app-components/charts — native chart kit, answer charts, and SVG/PNG export utilities.

// Native chart components
export { default as NativeChart } from '../components/charts/NativeChart.vue'
export { default as BarChart } from '../components/charts/BarChart.vue'
export { default as BarMarks } from '../components/charts/BarMarks.vue'
export { default as CartesianChart } from '../components/charts/CartesianChart.vue'
export { default as ChartCategoryLabels } from '../components/charts/ChartCategoryLabels.vue'
export { default as ChartDelta } from '../components/charts/ChartDelta.vue'
export { default as ChartFrame } from '../components/charts/ChartFrame.vue'
export { default as ChartHighlight } from '../components/charts/ChartHighlight.vue'
export { default as ChartInlinePreview } from '../components/charts/ChartInlinePreview.vue'
export { default as ChartInterval } from '../components/charts/ChartInterval.vue'
export { default as ChartLegend } from '../components/charts/ChartLegend.vue'
export { default as ChartLegendSwatch } from '../components/charts/ChartLegendSwatch.vue'
export { default as ChartMarkers } from '../components/charts/ChartMarkers.vue'
export { default as ChartNote } from '../components/charts/ChartNote.vue'
export { default as ChartScope } from '../components/charts/ChartScope.vue'
export { default as ChartSeriesExplorer } from '../components/charts/ChartSeriesExplorer.vue'
export { default as ChartSeriesReadings } from '../components/charts/ChartSeriesReadings.vue'
export { default as ChartShedCount } from '../components/charts/ChartShedCount.vue'
export { default as ChartTooltip } from '../components/charts/ChartTooltip.vue'
export { default as ChartTooltipDetail } from '../components/charts/ChartTooltipDetail.vue'
export { default as ChartTrend } from '../components/charts/ChartTrend.vue'
export { default as ColorRuler } from '../components/charts/ColorRuler.vue'
export { default as ComboChart } from '../components/charts/ComboChart.vue'
export { default as FacetChart } from '../components/charts/FacetChart.vue'
export { default as HeatmapCells } from '../components/charts/HeatmapCells.vue'
export { default as HeatmapChart } from '../components/charts/HeatmapChart.vue'
export { default as HeatmapPrintTable } from '../components/charts/HeatmapPrintTable.vue'
export { default as KpiMetric } from '../components/charts/KpiMetric.vue'
export { default as KpiReading } from '../components/charts/KpiReading.vue'
export { default as LineChart } from '../components/charts/LineChart.vue'
export { default as LineMarks } from '../components/charts/LineMarks.vue'
export { default as MetricChart } from '../components/charts/MetricChart.vue'
export { default as NumericChart } from '../components/charts/NumericChart.vue'
export { default as PieChart } from '../components/charts/PieChart.vue'
export { default as PieSlices } from '../components/charts/PieSlices.vue'
export { default as RefBand } from '../components/charts/RefBand.vue'
export { default as RefLine } from '../components/charts/RefLine.vue'
export { default as ScatterChart } from '../components/charts/ScatterChart.vue'
export { default as ScatterPoints } from '../components/charts/ScatterPoints.vue'
export { default as TreemapChart } from '../components/charts/TreemapChart.vue'
export { default as WaterfallChart } from '../components/charts/WaterfallChart.vue'

// Answer chart wrappers
export { default as AnswerChart } from '../components/AnswerChart.vue'
export { default as asyncAnswerChart, ChartPlaceholder } from '../components/asyncAnswerChart.js'

// Compiler & chart utilities
export * from '../utils/nativeAnswerChart'
export * from '../utils/nativeAnswerDecisions'
export { nativeChart, chartAnnotations } from '../components/charts/appChart'
export * from '../components/charts/exportComposition'
export * from '../components/charts/svgToPng'
export * from '../components/charts/chartTypography'
export * from '../components/charts/chartContext'
export * from '../components/charts/chartToolbar'
export * from '../components/charts/seriesColors'
export * from '../components/charts/messageExport'
export * from '../components/charts/drawnFacts'
export * from '../components/charts/textMeasure'
export * from '../components/charts/chartTooltipRegistry'
export * from '../components/charts/chartShape'
export * from '../components/charts/cartesianLayout'
export * from '../components/charts/chartProps'
export * from '../components/charts/heatmapLayout'
export {
  shareTexts,
  fixedShareText,
  shareText,
  preciseShareText,
  repeatsShare,
  BLANK,
  categoryName,
  formatTick,
  resolvePercentFmt,
  formatPeriod,
  DAY_MS,
  periodInstant,
  periodTickLabels,
} from '../components/charts/format'
export * from '../components/charts/scales'
export * from '../components/charts/annotationWeight'
export * from '../components/charts/annotationPlacement'
export * from '../components/charts/annotationData'
export * from '../components/charts/useElementSize'
export * from '../utils/chartCardHeight'
export * from '../utils/chartBudget'
