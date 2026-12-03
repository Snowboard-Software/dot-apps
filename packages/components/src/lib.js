// @getdot/app-components — standalone Dot Apps Vue component library entry.
import './index.css'

export { default as DotApp } from './shell/DotApp.vue'
export { default as AppShell } from './shell/AppShell.vue'
export { default as GalleryHome } from './shell/GalleryHome.vue'
export { default as DevErrorOverlay } from './shell/DevErrorOverlay.vue'
export { default as QueryInspectorDrawer } from './shell/QueryInspectorDrawer.vue'
export { default as ToastStack } from './shell/ToastStack.vue'
export { useStandaloneRuntime } from './shell/useStandaloneRuntime'

export { default as DashboardRenderer } from './components/dashboard/DashboardRenderer.vue'
export { default as DotChartCard } from './components/dashboard/DotChartCard.vue'
export { default as DotTableCard } from './components/dashboard/DotTableCard.vue'
export { default as DotFilterBar } from './components/dashboard/DotFilterBar.vue'
export { default as DotTreeFilter } from './components/dashboard/DotTreeFilter.vue'
export { default as DotTabs } from './components/dashboard/DotTabs.vue'
export { default as DotTab } from './components/dashboard/DotTab.vue'
export { default as DotAlert } from './components/dashboard/DotAlert.vue'
export { default as DotIf } from './components/dashboard/DotIf.vue'
export { default as DotMarkdown } from './components/dashboard/DotMarkdown.vue'
export { default as NativeChart } from './components/charts/NativeChart.vue'
export { default as NativeTable } from './components/table/NativeTable.vue'
export { default as PlotlyChart } from './components/PlotlyChart.vue'

export { DotAppsPlugin, installDotApps } from './plugin'
export { useUserStore } from './stores/userStore'
export { useAppStore } from './stores/appStore'
export { useOrgStore, workspaceNumberStyle, setWorkspaceNumberStyle } from './stores/orgStore'
export { useGlobalStore } from './stores/globalStore'
export { default as apiClient, setApiBaseUrl, getApiBaseUrl } from './axiosInstance'
export {
  applyViewTransforms,
  applyNativeViewTransforms,
  resolveNativeViewState,
  boundViewControls,
  windowCutoffMs,
} from './utils/viewTransforms'
export { provideAppContext, APP_CONTEXT_KEY } from './composables/appContext'
