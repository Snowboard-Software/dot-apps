// @getdot/app-components — main dashboard/app/component library entry.
import './index.css'

// Shell
export { default as DotApp } from './shell/DotApp.vue'
export { default as AppShell } from './shell/AppShell.vue'
export { default as GalleryHome } from './shell/GalleryHome.vue'
export { default as DevErrorOverlay } from './shell/DevErrorOverlay.vue'
export { default as ToastStack } from './shell/ToastStack.vue'
export { useStandaloneRuntime } from './shell/useStandaloneRuntime'

// Dashboard components
export { default as DashboardRenderer } from './components/dashboard/DashboardRenderer.vue'
export { default as CardWrapper } from './components/dashboard/CardWrapper.vue'
export { default as DotChartCard } from './components/dashboard/DotChartCard.vue'
export { default as DotTableCard } from './components/dashboard/DotTableCard.vue'
export { default as DotFilterBar } from './components/dashboard/DotFilterBar.vue'
export { default as DotTreeFilter } from './components/dashboard/DotTreeFilter.vue'
export { default as DotTabs } from './components/dashboard/DotTabs.vue'
export { default as DotTab } from './components/dashboard/DotTab.vue'
export { default as DotAlert } from './components/dashboard/DotAlert.vue'
export { default as DotIf } from './components/dashboard/DotIf.vue'
export { default as DotMarkdown } from './components/dashboard/DotMarkdown.vue'
export {
  default as DotHtmlAsset,
  beginAppInlineScript,
  endAppInlineScript,
  isInjectingAppInlineScript,
} from './components/dashboard/DotHtmlAsset.vue'
export { default as CitedText } from './components/dashboard/CitedText.vue'
export { default as AppNoticeLine } from './components/dashboard/AppNoticeLine.vue'
export { default as SourceModal } from './components/dashboard/SourceModal.vue'
export { default as TableCardSkeleton } from './components/dashboard/TableCardSkeleton.vue'
export { default as CardLayoutHandles } from './components/dashboard/layout/CardLayoutHandles.vue'
export { default as EditableText } from './components/dashboard/layout/EditableText.vue'

// Core charts & tables
export { default as NativeChart } from './components/charts/NativeChart.vue'
export { default as NativeTable } from './components/table/NativeTable.vue'
export { default as PlotlyChart } from './components/PlotlyChart.vue'
export { default as AnswerChart } from './components/AnswerChart.vue'
export { default as asyncAnswerChart, ChartPlaceholder } from './components/asyncAnswerChart.js'
export { default as DataTable } from './components/DataTable.vue'
export { default as DataTableActions } from './components/DataTableActions.vue'
export { default as TruncatedTableNotice } from './components/TruncatedTableNotice.vue'
export { default as KpiMetric } from './components/charts/KpiMetric.vue'
export { default as ChartFrame } from './components/charts/ChartFrame.vue'

// Host seam & plugin
export {
  configureDotAppsHost,
  getDotAppsHost,
  resetDotAppsHost,
  hasDotAppsHostOverride,
} from './host'
export { APP_LAYOUT_EDITOR, CARD_EDIT } from './components/dashboard/layout/editorKey'
export { DotAppsPlugin, installDotApps, DOMPURIFY_OPTIONS } from './plugin'

// Stores & HTTP client
export { useUserStore } from './stores/userStore'
export { useAppStore } from './stores/appStore'
export { useOrgStore, workspaceNumberStyle, setWorkspaceNumberStyle } from './stores/orgStore'
export { useGlobalStore } from './stores/globalStore'
export { default as apiClient, setApiBaseUrl, getApiBaseUrl } from './axiosInstance'

// View transforms & context
export {
  applyViewTransforms,
  applyNativeViewTransforms,
  resolveNativeViewState,
  boundViewControls,
  windowCutoffMs,
} from './utils/viewTransforms'
export { provideAppContext, APP_CONTEXT_KEY } from './composables/appContext'
export { hasAuthorScript, useDatasetFreshness } from './stores/appFreshness/datasetFreshness'
