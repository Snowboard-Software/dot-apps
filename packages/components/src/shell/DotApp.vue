<template>
  <div
    class="dot-app-scope dot-dashboard-canvas"
    :class="[cardStyleClass, { dark: userStore.isDarkMode }]"
    :style="dashboardThemeStyle"
    :data-dot-app-id="appId"
    :data-dot-title-size="theme?.title_size || theme?.['title-size'] || 'sm'"
  >
    <!-- Runtime error banner (network / stream error) -->
    <div v-if="runtimeError" class="dot-app-error-banner" role="alert">
      <Icon icon="lucide:alert-triangle" class="h-4 w-4 shrink-0" />
      <span class="flex-1">{{ runtimeError }}</span>
      <button type="button" class="dot-app-error-retry" @click="refresh({ forceRefresh: true })">Retry</button>
    </div>

    <!-- Loading shell state -->
    <div v-if="loadingShell && !documentAst" class="dot-app-loading-shell">
      <div class="dot-app-loading-bar" />
      <div class="dot-app-loading-grid">
        <div class="dot-app-loading-card" />
        <div class="dot-app-loading-card" />
      </div>
    </div>

    <!-- Main rendered dashboard body (never mount a nested <body> tag; iterate children like EmbedAppPage) -->
    <div
      v-else-if="documentAst?.body"
      class="dot-app-body dot-themed"
      :class="documentAst.body.attrs?.class || ''"
      :style="documentAst.body.attrs?.style || ''"
    >
      <DashboardRenderer
        v-for="(child, index) in documentAst.body.children || []"
        :key="child.id || index"
        :node="child"
        :datasets="datasets"
        :artifacts="artifacts"
        :queries="queries"
        :app-params="appParams"
        :param-values="paramValues"
        :theme="theme"
        @update:param-values="updateParamValues"
        @action-completed="onActionCompleted"
      />
    </div>

    <!-- Parse error empty fallback when overlay is dismissed -->
    <div v-else-if="parseErrors.length" class="dot-app-parse-fallback">
      <Icon icon="lucide:alert-triangle" class="h-5 w-5 text-red-500" />
      <div>
        <p class="font-medium">Unable to render {{ filePath || appId }}</p>
        <p class="text-xs opacity-70">
          {{ parseErrors.length }} parse {{ parseErrors.length === 1 ? 'error' : 'errors' }} found in the .app source.
        </p>
      </div>
      <button v-if="showDevOverlay" type="button" class="dot-app-error-retry" @click="overlayDismissed = false">
        Show details
      </button>
    </div>

    <DevErrorOverlay
      v-if="showDevOverlay"
      :errors="parseErrors"
      :source-lines="sourceLines"
      :file-path="filePath"
      :dismissed="overlayDismissed"
      @dismiss="overlayDismissed = true"
    />

    <ToastStack v-if="showToasts" />
  </div>
</template>

<script setup>
  import { computed, onBeforeUnmount, onMounted, provide, reactive, ref, watch } from 'vue'
  import { Icon } from '@iconify/vue'
  import DashboardRenderer from '@/components/dashboard/DashboardRenderer.vue'
  import DevErrorOverlay from './DevErrorOverlay.vue'
  import ToastStack from './ToastStack.vue'
  import { useStandaloneRuntime } from './useStandaloneRuntime'
  import { provideAppContext } from '@/composables/appContext'
  import { buildDashboardThemeStyle, derivePaletteFromPrimary } from '@/composables/useTheme'
  import { ensureAppUtilitiesLoaded } from '@/composables/useAppUtilities'
  import { BASE_COLORS, PALETTE_PRESETS, resolveTextLevel } from '@/config/themePresets'
  import { CHART_TEXT_KEY } from '@/components/charts/chartTypography'
  import { createSeriesSlotsProvider } from '@/utils/appSeriesColors'
  import { ensureFontLoaded, fontFamilyCSS } from '@/utils/fontLoader'
  import { installAppDataSdk, replayListenersSoon, uninstallAppDataSdk } from '@/utils/appDataSdk'
  import { isStaticBundleMode } from '@/utils/staticBundle'
  import { useUserStore } from '@/stores/userStore'

  const props = defineProps({
    appId: { type: String, required: true },
    baseUrl: { type: String, default: '' },
    syncUrl: { type: Boolean, default: false },
    showDevOverlay: { type: Boolean, default: true },
    showToasts: { type: Boolean, default: true },
  })

  const emit = defineEmits(['loaded', 'state-change', 'action-completed'])

  const userStore = useUserStore()
  const overlayDismissed = ref(false)

  const runtime = useStandaloneRuntime({
    baseUrl: () => props.baseUrl,
    syncUrl: props.syncUrl,
  })

  const {
    documentAst,
    datasets,
    artifacts,
    paramValues,
    appParams,
    queries,
    theme,
    appTitle,
    hasLock,
    parseErrors,
    sourceLines,
    filePath,
    loadingShell,
    streaming,
    runtimeError,
    dataAsOf,
    freshness,
    queryTelemetry,
    runWallTimeMs,
    loadApp,
    updateParamValues,
    refresh,
    reloadFromDisk,
    syncParamsFromUrl,
    requestDataset,
  } = runtime

  const trimmedBase = computed(() => String(props.baseUrl || '').replace(/\/+$/, ''))
  const encodeAppPath = id =>
    String(id || '')
      .split('/')
      .map(encodeURIComponent)
      .join('/')

  // Persistent per-viewer saved state (`window.dot.store`)
  const savedState = reactive({})
  const savedStateError = ref(null)
  const pendingStateWrites = new Map()
  let statePersistTimer = null
  let stateFlushPromise = null

  function resetSavedStateLocal() {
    clearTimeout(statePersistTimer)
    statePersistTimer = null
    pendingStateWrites.clear()
    savedStateError.value = null
    for (const key of Object.keys(savedState)) {
      delete savedState[key]
    }
  }

  async function hydrateSavedState(id) {
    resetSavedStateLocal()
    if (!id || isStaticBundleMode()) return
    try {
      const res = await fetch(`${trimmedBase.value}/api/apps/${encodeAppPath(id)}/state`, {
        credentials: 'same-origin',
      })
      if (!res.ok || props.appId !== id) return
      const payload = await res.json().catch(() => null)
      if (props.appId !== id) return
      const state = payload?.state && typeof payload.state === 'object' ? payload.state : {}
      for (const [key, val] of Object.entries(state)) {
        if (!pendingStateWrites.has(key)) {
          savedState[key] = val
        }
      }
    } catch {
      /* state hydration is best-effort */
    }
  }

  async function flushSavedState() {
    clearTimeout(statePersistTimer)
    statePersistTimer = null
    if (!pendingStateWrites.size || isStaticBundleMode()) {
      pendingStateWrites.clear()
      return stateFlushPromise || Promise.resolve()
    }
    const id = props.appId
    const base = trimmedBase.value
    const entries = [...pendingStateWrites.entries()]
    pendingStateWrites.clear()
    if (!id) return

    const run = async () => {
      try {
        for (const [key, { value, isDelete }] of entries) {
          const res = await fetch(`${base}/api/apps/${encodeAppPath(id)}/state`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ key, value: isDelete ? null : value, delete: !!isDelete }),
            credentials: 'same-origin',
          })
          if (!res.ok) {
            const errBody = await res.json().catch(() => null)
            throw new Error(errBody?.detail || errBody?.error || `Failed to persist state (HTTP ${res.status})`)
          }
        }
        savedStateError.value = null
      } catch (err) {
        savedStateError.value = err?.message || 'Failed to persist state'
      }
    }

    const previous = stateFlushPromise || Promise.resolve()
    const nextPromise = previous.then(run, run)
    stateFlushPromise = nextPromise
    await nextPromise
    if (stateFlushPromise === nextPromise) stateFlushPromise = null
  }

  function persistSavedState(key, isDelete = false) {
    pendingStateWrites.set(key, { value: isDelete ? null : savedState[key], isDelete: !!isDelete })
    clearTimeout(statePersistTimer)
    statePersistTimer = setTimeout(() => {
      flushSavedState()
    }, 250)
  }

  // Theme & chart color palette providers
  const dashboardThemeStyle = computed(() => {
    const t = theme.value || {}
    const style = buildDashboardThemeStyle(t, userStore.isDarkMode, BASE_COLORS)
    if (t.font) {
      style['--dot-font-family'] = fontFamilyCSS(t.font)
      style.fontFamily = fontFamilyCSS(t.font)
    }
    return style
  })

  const cardStyleClass = computed(() => {
    const cs = theme.value?.card_style || theme.value?.['card-style'] || 'filled'
    return `dot-card-style-${cs}`
  })

  const chartColorPalette = computed(() => {
    const t = theme.value || {}
    if (Array.isArray(t.viz?.colors) && t.viz.colors.length) return t.viz.colors
    if (t.preset && PALETTE_PRESETS[t.preset]) return PALETTE_PRESETS[t.preset]
    if (t.color) return derivePaletteFromPrimary(t.color)
    return PALETTE_PRESETS.Dot
  })

  const seriesSlotsFor = createSeriesSlotsProvider()
  provide('chartColorPalette', chartColorPalette)
  provide(
    CHART_TEXT_KEY,
    computed(() => ({ level: resolveTextLevel(theme.value), family: theme.value?.font }))
  )
  provide(
    'appSharedSeriesSlots',
    computed(() => seriesSlotsFor(documentAst.value, artifacts.value, props.appId, datasets.value))
  )

  function onActionCompleted(payload) {
    emit('action-completed', payload)
    if (payload?.refresh) {
      refresh({ forceRefresh: true })
    }
  }

  provideAppContext({
    get appId() {
      return props.appId
    },
    get baseUrl() {
      return props.baseUrl
    },
    refresh,
    onActionCompleted,
    requestDataset,
    freshnessOf: name => freshness.stateOf(name),
    get freshnessSlow() {
      return freshness.slow.value
    },
  })

  // Load web font when theme specifies one
  watch(
    () => theme.value?.font,
    font => {
      if (font) ensureFontLoaded(font)
    },
    { immediate: true }
  )

  // Install window.dot SDK so authored <script> tags work seamlessly
  let sdkHandle = null
  onMounted(() => {
    ensureAppUtilitiesLoaded(props.baseUrl)
    sdkHandle = installAppDataSdk(() => ({
      appIdentity: props.appId,
      queries: queries.value,
      datasets: datasets.value,
      artifacts: artifacts.value,
      document: documentAst.value,
      theme: theme.value,
      chartColorPalette: chartColorPalette.value,
      paramValues: paramValues.value,
      dataPending: streaming.value,
      dataError: runtimeError.value,
      setParam: (name, value) => updateParamValues({ ...paramValues.value, [name]: value }),
      requestDataset,
      savedState,
      savedStateWritable: true,
      savedStateError: savedStateError.value,
      persistSavedState,
      flushSavedState,
    }))
  })

  onBeforeUnmount(() => {
    clearTimeout(statePersistTimer)
    statePersistTimer = null
    if (sdkHandle) {
      uninstallAppDataSdk(sdkHandle)
      sdkHandle = null
    }
  })

  watch([datasets, paramValues], () => replayListenersSoon(), { deep: false })

  // Re-open dev error overlay whenever new parse errors arrive
  watch(parseErrors, errs => {
    if (errs.length) overlayDismissed.value = false
  })

  function snapshotDataParams(values, defs) {
    const out = {}
    for (const [k, v] of Object.entries(values || {})) {
      if (defs?.[k]?.scope === 'view') continue
      out[k] = v
    }
    return out
  }

  // Emit state updates for host shells (AppShell.vue or custom embeds)
  watch(
    [
      appTitle,
      hasLock,
      streaming,
      dataAsOf,
      loadingShell,
      parseErrors,
      filePath,
      paramValues,
      appParams,
      queries,
      queryTelemetry,
      runWallTimeMs,
      datasets,
    ],
    () => {
      emit('state-change', {
        appId: props.appId,
        title: appTitle.value,
        hasLock: hasLock.value,
        streaming: streaming.value,
        loadingShell: loadingShell.value,
        dataAsOf: dataAsOf.value,
        parseErrors: parseErrors.value,
        filePath: filePath.value,
        relPath: filePath.value,
        paramValues: snapshotDataParams(paramValues.value, appParams.value),
        queries: queries.value,
        queryTelemetry: queryTelemetry.value,
        runWallTimeMs: runWallTimeMs.value,
        datasets: datasets.value,
      })
    },
    { immediate: true }
  )

  watch(
    () => props.appId,
    async id => {
      if (!id) return
      overlayDismissed.value = false
      await Promise.all([hydrateSavedState(id), loadApp(id)])
      emit('loaded', { appId: id, title: appTitle.value, document: documentAst.value })
    },
    { immediate: true }
  )

  defineExpose({
    refresh,
    reloadFromDisk,
    syncParamsFromUrl,
    appTitle,
    hasLock,
    streaming,
    loadingShell,
    dataAsOf,
    parseErrors,
    datasets,
    artifacts,
    paramValues,
    queries,
    queryTelemetry,
    runWallTimeMs,
    freshness,
  })
</script>

<style>
  @import '@/components/dashboard/dashboard-shared.css';
</style>

<style scoped>
  .dot-dashboard-canvas {
    width: 100%;
    min-height: 100%;
    padding: 0.5rem 0.75rem 2rem;
    --dot-sticky-top: 0px;
    color: hsl(var(--foreground));
    background: hsl(var(--background));
    font-family: var(--dot-font-family, Inter, system-ui, -apple-system, sans-serif);
  }

  .dot-app-error-banner {
    display: flex;
    align-items: center;
    gap: 0.625rem;
    margin-bottom: 1rem;
    padding: 0.625rem 0.875rem;
    border-radius: 0.5rem;
    border: 1px solid rgba(239, 68, 68, 0.35);
    background: rgba(239, 68, 68, 0.08);
    color: #b91c1c;
    font-size: 0.8125rem;
  }

  :global(.dark) .dot-app-error-banner {
    color: #fca5a5;
  }

  .dot-app-error-retry {
    flex-shrink: 0;
    padding: 0.25rem 0.65rem;
    border-radius: 0.375rem;
    border: 1px solid currentColor;
    background: transparent;
    color: inherit;
    font-size: 0.75rem;
    font-weight: 500;
    cursor: pointer;
  }

  .dot-app-error-retry:hover {
    opacity: 0.8;
  }

  .dot-app-loading-shell {
    display: flex;
    flex-direction: column;
    gap: 1rem;
    padding: 0.5rem 0;
  }

  .dot-app-loading-bar {
    height: 2.25rem;
    width: 40%;
    border-radius: 0.5rem;
    background: hsl(var(--muted));
    animation: dot-pulse 1.5s ease-in-out infinite;
  }

  .dot-app-loading-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(18rem, 1fr));
    gap: 1rem;
  }

  .dot-app-loading-card {
    height: 16rem;
    border-radius: 0.75rem;
    background: hsl(var(--muted));
    animation: dot-pulse 1.5s ease-in-out infinite;
  }

  .dot-app-parse-fallback {
    display: flex;
    align-items: center;
    gap: 0.875rem;
    padding: 1rem 1.25rem;
    border-radius: 0.75rem;
    border: 1px solid rgba(239, 68, 68, 0.3);
    background: rgba(239, 68, 68, 0.06);
  }

  @keyframes dot-pulse {
    0%,
    100% {
      opacity: 0.45;
    }
    50% {
      opacity: 0.85;
    }
  }
</style>
