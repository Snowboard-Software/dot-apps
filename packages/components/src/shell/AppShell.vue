<template>
  <div class="dot-shell-root" :class="{ dark: userStore.isDarkMode }">
    <!-- Mobile backdrop -->
    <div
      v-if="!hideSidebar && isMobile && !sidebarCollapsed"
      class="dot-shell-backdrop"
      aria-hidden="true"
      @click="sidebarCollapsed = true"
    />

    <!-- Collapsible sidebar (fixed slide-over drawer on mobile; hidden for single-app static snapshots) -->
    <aside
      v-if="!hideSidebar"
      class="dot-shell-sidebar"
      :class="{
        'dot-shell-sidebar--collapsed': sidebarCollapsed,
        'dot-shell-sidebar--mobile': isMobile,
      }"
    >
      <div class="dot-shell-brand">
        <span class="dot-shell-brand-name">{{ serverConfig.title || 'Dot Apps' }}</span>
        <button
          type="button"
          class="dot-shell-glyph-btn"
          aria-label="Collapse sidebar"
          title="Collapse sidebar ([)"
          @click="sidebarCollapsed = true"
        >
          ‹
        </button>
      </div>

      <!-- Gallery Home navigation button (multi-app workspaces) -->
      <div v-if="hasGallery" class="dot-shell-gallery-nav">
        <button
          type="button"
          class="dot-shell-gallery-btn"
          :class="{ 'dot-shell-gallery-btn--active': showGallery }"
          data-test="nav-gallery"
          :aria-current="showGallery ? 'page' : undefined"
          @click="openGallery()"
        >
          <span class="truncate">Gallery</span>
        </button>
      </div>

      <!-- Fuzzy search -->
      <div class="dot-shell-search-wrap">
        <input
          ref="searchInputRef"
          v-model="searchQuery"
          type="text"
          class="dot-shell-search-input"
          placeholder="Search…"
          aria-label="Search apps"
          @input="onSearchInput"
        />
        <button
          v-if="searchQuery"
          type="button"
          class="dot-shell-search-clear"
          aria-label="Clear search"
          @click="searchQuery = ''"
        >
          ×
        </button>
      </div>

      <!-- Grouped folder & app tree -->
      <nav class="dot-shell-nav" aria-label="Apps">
        <div v-if="loadingApps && !apps.length" class="dot-shell-nav-empty">Loading apps…</div>
        <div v-else-if="appsLoadError && !apps.length" class="dot-shell-nav-empty" role="alert">
          <span>Failed to load apps</span>
          <button type="button" class="dot-shell-nav-retry" @click="fetchApps">Retry</button>
        </div>
        <div v-else-if="!filteredGroups.length" class="dot-shell-nav-empty">
          {{ apps.length ? 'No matching apps' : 'No .app files found' }}
        </div>

        <div v-for="group in filteredGroups" :key="group.folder" class="dot-shell-folder-group">
          <button
            v-if="group.folder"
            type="button"
            class="dot-shell-folder-header"
            @click="toggleFolder(group.folder)"
          >
            <span class="dot-shell-folder-caret" aria-hidden="true">{{ collapsedFolders[group.folder] ? '▸' : '▾' }}</span>
            <span class="truncate">{{ group.folder }}</span>
          </button>

          <ul v-show="!group.folder || !collapsedFolders[group.folder]" class="dot-shell-app-list">
            <li v-for="app in group.items" :key="app.id">
              <a
                :href="hrefForApp(app.id)"
                class="dot-shell-app-item"
                :class="{ 'dot-shell-app-item--active': app.id === activeAppId }"
                :data-app-id="app.id"
                @click.prevent="selectApp(app.id)"
              >
                <span class="truncate">{{ app.title || app.id }}</span>
              </a>
            </li>
          </ul>
        </div>
      </nav>

      <!-- Sidebar footer (quiet single status line) -->
      <div class="dot-shell-sidebar-footer">
        <span v-if="isStaticMode" class="dot-shell-status-line">Static</span>
        <span
          v-else-if="serverConfig.dev === true"
          class="dot-shell-status-line"
          :class="{ 'dot-shell-status-line--live': wsConnected }"
        >
          <span class="dot-shell-ws-dot" aria-hidden="true" />
          <span class="truncate">{{ wsConnected ? 'Live' : 'Reconnecting…' }}</span>
        </span>
        <span v-else class="dot-shell-status-line">v{{ serverConfig.version || '0.1.0' }}</span>
      </div>
    </aside>

    <!-- Main area -->
    <div class="dot-shell-main">
      <!-- Top bar -->
      <header class="dot-shell-topbar">
        <div class="dot-shell-topbar-left">
          <button
            v-if="!hideSidebar && sidebarCollapsed"
            type="button"
            class="dot-shell-glyph-btn"
            aria-label="Open sidebar"
            title="Open sidebar ([)"
            @click="sidebarCollapsed = false"
          >
            ›
          </button>

          <div class="dot-shell-breadcrumb" :aria-label="showGallery ? 'Gallery' : 'Current app'">
            <template v-if="showGallery">
              <span class="dot-shell-app-title">Gallery</span>
            </template>
            <template v-else>
              <template v-if="activeAppFolder">
                <span class="dot-shell-breadcrumb-folder dot-shell-hide-mobile">{{ activeAppFolder }}</span>
                <span class="dot-shell-breadcrumb-sep dot-shell-hide-mobile" aria-hidden="true">/</span>
              </template>
              <span class="dot-shell-app-title">{{ activeAppTitle || 'Dot Apps' }}</span>
            </template>
          </div>

          <span
            v-if="isStaticMode"
            class="dot-shell-static-label"
            data-test="static-snapshot-pill"
            :title="staticExportedTooltip"
          >
            Static snapshot
          </span>

          <span v-if="justReloaded" class="dot-shell-reloaded-label">Reloaded</span>
        </div>

        <div class="dot-shell-topbar-right">
          <!-- Quiet plain-text Query Telemetry trigger -->
          <button
            v-if="telemetryPill"
            type="button"
            class="dot-shell-telemetry-trigger"
            :class="{ 'dot-shell-telemetry-trigger--error': telemetryPill.isError }"
            data-test="query-telemetry-pill"
            title="Open Query Inspector (I)"
            aria-label="Open Query Inspector"
            @click="inspectorOpen = true"
          >
            {{ telemetryPill.label }}
          </button>

          <span v-if="freshnessLabel" class="dot-shell-freshness-label" :title="activeState.dataAsOf || ''">
            {{ freshnessLabel }}
          </span>

          <button
            v-if="activeAppId && !isStaticMode"
            type="button"
            class="dot-shell-text-btn"
            :disabled="activeState.streaming"
            title="Rerun app (R)"
            aria-label="Refresh data"
            @click="onManualRefresh"
          >
            Refresh
          </button>

          <a
            v-if="serverConfig.dot_url && !isStaticMode"
            :href="askDotHref"
            target="_blank"
            rel="noopener noreferrer"
            class="dot-shell-btn dot-shell-btn--primary"
            title="Ask Dot about this view"
            aria-label="Ask Dot"
          >
            Ask Dot
          </a>

          <button
            type="button"
            class="dot-shell-text-btn"
            :aria-label="userStore.isDarkMode ? 'Switch to light mode' : 'Switch to dark mode'"
            :title="userStore.isDarkMode ? 'Switch to light mode' : 'Switch to dark mode'"
            @click="userStore.toggleDarkMode()"
          >
            {{ userStore.isDarkMode ? 'Light' : 'Dark' }}
          </button>

          <!-- Essential ··· App Menu (text-only, 5 items) -->
          <div ref="appMenuWrapRef" class="dot-shell-menu-wrap">
            <button
              type="button"
              class="dot-shell-text-btn dot-shell-menu-trigger"
              data-test="app-menu-btn"
              aria-label="App menu"
              aria-haspopup="menu"
              :aria-expanded="String(appMenuOpen)"
              title="App menu"
              @click="appMenuOpen = !appMenuOpen"
            >
              ···
            </button>

            <div v-if="appMenuOpen" class="dot-shell-menu-dropdown" role="menu" data-test="app-menu-dropdown">
              <template v-if="!isStaticMode">
                <button
                  type="button"
                  class="dot-shell-menu-item"
                  role="menuitem"
                  data-test="menu-clear-cache"
                  @click="runMenuAction(onClearCacheAndRerun)"
                >
                  <span class="flex-1">Clear cache &amp; rerun</span>
                  <span class="dot-shell-menu-meta">C</span>
                </button>

                <button
                  type="button"
                  class="dot-shell-menu-item"
                  role="menuitem"
                  data-test="menu-copy-link"
                  @click="runMenuAction(onCopyShareLink)"
                >
                  <span class="flex-1">Copy link</span>
                </button>

                <div class="dot-shell-menu-sep" role="separator" />
              </template>

              <button
                type="button"
                class="dot-shell-menu-item"
                role="menuitemcheckbox"
                :aria-checked="String(wideMode)"
                data-test="menu-wide-mode"
                @click="toggleWideMode"
              >
                <span class="flex-1">Wide layout</span>
                <span class="dot-shell-menu-meta">{{ wideMode ? 'On' : 'Off' }}</span>
              </button>

              <button
                type="button"
                class="dot-shell-menu-item"
                role="menuitem"
                data-test="menu-query-inspector"
                @click="runMenuAction(() => (inspectorOpen = true))"
              >
                <span class="flex-1">Query inspector</span>
                <span class="dot-shell-menu-meta">I</span>
              </button>

              <button
                type="button"
                class="dot-shell-menu-item"
                role="menuitem"
                data-test="menu-print"
                @click="runMenuAction(onPrintPdf)"
              >
                <span class="flex-1">Print / PDF</span>
              </button>
            </div>
          </div>

          <span v-if="viewerEmail" class="dot-shell-viewer-label" :title="viewerEmail">
            {{ viewerEmail }}
          </span>
        </div>

        <!-- Top indeterminate running progress bar -->
        <div
          v-if="activeState.streaming || activeState.loadingShell"
          class="dot-shell-progress-bar dot-progress-bar"
          aria-hidden="true"
        />
      </header>

      <!-- Active app canvas -->
      <main class="dot-shell-canvas">
        <div
          v-if="activeAppId"
          class="dot-shell-canvas-inner"
          :class="{ 'dot-shell-canvas-inner--wide': wideMode }"
          data-test="shell-canvas-inner"
        >
          <DotApp
            ref="dotAppRef"
            :app-id="activeAppId"
            :base-url="baseUrl"
            :sync-url="!isStaticMode"
            :show-dev-overlay="!isStaticMode && serverConfig.dev === true"
            :show-toasts="false"
            @state-change="onAppStateChange"
          />
        </div>

        <GalleryHome
          v-else-if="showGallery"
          :apps="sortedApps"
          :title="galleryTitle"
          :wide="wideMode"
          :dark="userStore.isDarkMode"
          :href-for-app="hrefForApp"
          @select="selectApp"
        />

        <div
          v-else-if="!loadingApps && appsLoadError"
          class="dot-shell-empty-state"
          role="alert"
          data-test="apps-load-error"
        >
          <div class="dot-shell-starter-card">
            <div class="dot-shell-starter-head">
              <h2 class="dot-shell-empty-title">Unable to load apps</h2>
              <p class="dot-shell-empty-desc">
                {{ appsLoadError }}
              </p>
              <button
                type="button"
                class="dot-shell-btn dot-shell-btn--primary mt-2"
                data-test="apps-retry-btn"
                @click="fetchApps"
              >
                Retry
              </button>
            </div>
          </div>
        </div>

        <div v-else-if="!loadingApps" class="dot-shell-empty-state">
          <div class="dot-shell-starter-card">
            <div class="dot-shell-starter-head">
              <h2 class="dot-shell-empty-title">No apps yet</h2>
              <p class="dot-shell-empty-desc">
                Scaffold a starter project or drop a <code>.app</code> file into your directory — it will appear here
                automatically.
              </p>
            </div>

            <div class="dot-shell-snippet-block">
              <div class="dot-shell-snippet-header">
                <span>Quick start CLI</span>
                <button
                  type="button"
                  class="dot-shell-copy-btn"
                  @click="copySnippet('cli', starterCliCommand)"
                >
                  {{ copiedKey === 'cli' ? 'Copied' : 'Copy' }}
                </button>
              </div>
              <pre class="dot-shell-snippet-code"><code>{{ starterCliCommand }}</code></pre>
            </div>

            <div class="dot-shell-snippet-block">
              <div class="dot-shell-snippet-header">
                <span>hello.app</span>
                <button
                  type="button"
                  class="dot-shell-copy-btn"
                  @click="copySnippet('app', starterAppSnippet)"
                >
                  {{ copiedKey === 'app' ? 'Copied' : 'Copy' }}
                </button>
              </div>
              <pre class="dot-shell-snippet-code"><code>{{ starterAppSnippet }}</code></pre>
            </div>
          </div>
        </div>
      </main>
    </div>

    <!-- Query Execution Waterfall & Python stdout Inspector Drawer -->
    <QueryInspectorDrawer
      :open="inspectorOpen"
      :queries="activeState.queries || []"
      :telemetry="activeState.queryTelemetry || {}"
      :datasets="activeState.datasets || {}"
      :wall-time-ms="activeState.runWallTimeMs || 0"
      :streaming="Boolean(activeState.streaming)"
      :app-title="activeAppTitle"
      :dark="userStore.isDarkMode"
      @close="inspectorOpen = false"
      @rerun="onManualRefresh"
    />

    <!-- ⌘K Command Palette Modal (pure typography) -->
    <Teleport to="body">
      <div
        v-if="commandPaletteOpen"
        class="dot-shell-modal-backdrop"
        :class="{ dark: userStore.isDarkMode }"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        data-test="command-palette"
        @click.self="closeCommandPalette"
      >
        <div class="dot-shell-palette-panel" @keydown="onPaletteKeydown">
          <div class="dot-shell-palette-input-row">
            <input
              ref="paletteInputRef"
              v-model="paletteQuery"
              type="text"
              class="dot-shell-palette-input"
              placeholder="Jump to app or run a command…"
              aria-label="Search apps and commands"
              data-test="command-palette-input"
            />
            <span class="dot-shell-menu-meta">Esc</span>
          </div>

          <div class="dot-shell-palette-list" role="listbox">
            <div v-if="!paletteItems.length" class="dot-shell-palette-empty">No matching apps or commands</div>

            <template v-for="(section, sIdx) in paletteSections" :key="section.label">
              <div v-if="section.items.length" class="dot-shell-palette-group">
                <div class="dot-shell-palette-group-label">{{ section.label }}</div>
                <button
                  v-for="item in section.items"
                  :key="item.key"
                  type="button"
                  role="option"
                  :aria-selected="String(item.flatIndex === paletteIndex)"
                  class="dot-shell-palette-item"
                  :class="{ 'dot-shell-palette-item--active': item.flatIndex === paletteIndex }"
                  :data-test="`palette-item-${item.key}`"
                  @mouseenter="paletteIndex = item.flatIndex"
                  @click="executePaletteItem(item)"
                >
                  <span class="dot-shell-palette-item-label">{{ item.label }}</span>
                  <span v-if="item.hint" class="dot-shell-palette-item-hint">{{ item.hint }}</span>
                  <span v-if="item.shortcut" class="dot-shell-menu-meta">{{ item.shortcut }}</span>
                </button>
              </div>
              <div v-if="sIdx === 0 && section.items.length && paletteSections[1]?.items.length" class="dot-shell-menu-sep" />
            </template>
          </div>
        </div>
      </div>
    </Teleport>

    <ToastStack />
  </div>
</template>

<script setup>
  import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
  import DotApp from './DotApp.vue'
  import GalleryHome from './GalleryHome.vue'
  import ToastStack from './ToastStack.vue'
  import QueryInspectorDrawer from './QueryInspectorDrawer.vue'
  import { useUserStore } from '@/stores/userStore'
  import { useGlobalStore } from '@/stores/globalStore'
  import { getStaticBundle, resolveStaticAppsList, resolveStaticConfig } from '@/utils/staticBundle'

  const WIDE_MODE_STORAGE_KEY = 'dot-apps:wide-mode'

  const props = defineProps({
    baseUrl: { type: String, default: '' },
  })

  const userStore = useUserStore()
  const globalStore = useGlobalStore()
  const dotAppRef = ref(null)
  const searchInputRef = ref(null)
  const appMenuWrapRef = ref(null)
  const paletteInputRef = ref(null)

  const mobileMql =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 768px)')
      : null
  const isMobile = ref(Boolean(mobileMql?.matches))
  const sidebarCollapsed = ref(isMobile.value)
  const searchQuery = ref('')
  const collapsedFolders = ref({})
  const initialStaticBundle = getStaticBundle()
  const isStaticMode = ref(Boolean(initialStaticBundle))
  const apps = ref(initialStaticBundle ? resolveStaticAppsList(initialStaticBundle) : [])
  const loadingApps = ref(!initialStaticBundle)
  const appsLoadError = ref(null)
  const serverConfig = ref(initialStaticBundle ? resolveStaticConfig(initialStaticBundle) : {})
  const activeAppId = ref(
    initialStaticBundle
      ? initialStaticBundle.active_app_id || initialStaticBundle.activeAppId || apps.value[0]?.id || null
      : null
  )
  const hideSidebar = computed(() => isStaticMode.value && apps.value.length <= 1)
  const hasGallery = computed(() => apps.value.length > 1 && !hideSidebar.value)
  const showGallery = computed(() => hasGallery.value && !activeAppId.value)
  const galleryTitle = computed(() => {
    const t = String(serverConfig.value?.title || '').trim()
    return t || 'Dot Apps'
  })
  if (hideSidebar.value) {
    sidebarCollapsed.value = true
  }
  function createEmptyActiveState() {
    return {
      title: '',
      hasLock: false,
      streaming: false,
      loadingShell: false,
      dataAsOf: null,
      parseErrors: [],
      relPath: '',
      paramValues: {},
      queries: [],
      queryTelemetry: {},
      runWallTimeMs: 0,
      datasets: {},
    }
  }
  const activeState = ref(createEmptyActiveState())

  function readStoredWideMode() {
    try {
      return typeof localStorage !== 'undefined' && localStorage.getItem(WIDE_MODE_STORAGE_KEY) === 'true'
    } catch {
      return false
    }
  }

  function persistWideMode(val) {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(WIDE_MODE_STORAGE_KEY, val ? 'true' : 'false')
      }
    } catch {
      /* storage may be unavailable */
    }
  }

  const wideMode = ref(readStoredWideMode())
  const appMenuOpen = ref(false)
  const inspectorOpen = ref(false)
  const commandPaletteOpen = ref(false)
  const paletteQuery = ref('')
  const paletteIndex = ref(0)

  const copiedKey = ref('')
  let copiedTimer = null
  const starterCliCommand = 'dot-app init my-analytics && cd my-analytics && dot-app dev'
  const starterAppSnippet = `<!doctype html>
<html>
<head>
  <title>Revenue Overview</title>
  <query name="monthly" type="raw-sql">
    SELECT '2025-01' AS month, 142000 AS revenue
    UNION ALL SELECT '2025-02', 168000
    UNION ALL SELECT '2025-03', 195000
  </query>
</head>
<body>
  <chart type="line" source="monthly" x="month" y="revenue" fmt="currency" />
</body>
</html>`

  async function copySnippet(key, text) {
    try {
      await navigator.clipboard?.writeText(text)
      copiedKey.value = key
      clearTimeout(copiedTimer)
      copiedTimer = window.setTimeout(() => {
        if (copiedKey.value === key) copiedKey.value = ''
      }, 1800)
    } catch {
      /* clipboard may be unavailable in non-secure contexts */
    }
  }

  const wsConnected = ref(false)
  const justReloaded = ref(false)
  let reloadTimer = null
  let ws = null
  let wsReconnectTimer = null
  let wsDisposed = false

  const trimmedBase = computed(() => (props.baseUrl || '').replace(/\/+$/, ''))
  const viewerEmail = computed(() => serverConfig.value?.viewer?.email || '')

  const activeApp = computed(() => apps.value.find(a => a.id === activeAppId.value) || null)

  const activeAppTitle = computed(() => {
    if (activeState.value.title) return activeState.value.title
    return activeApp.value?.title || activeAppId.value || ''
  })

  const activeAppFolder = computed(() => (activeApp.value ? folderOf(activeApp.value) : ''))

  const staticExportedTooltip = computed(() => {
    const raw = serverConfig.value?.exported_at || activeState.value.dataAsOf || ''
    if (!raw) return 'Offline static snapshot'
    const d = new Date(raw)
    if (Number.isNaN(d.getTime())) return `Exported ${raw}`
    return `Exported ${d.toLocaleString()}`
  })

  function formatFilterValue(val) {
    if (val === null || val === undefined || val === '') return null
    let raw = ''
    if (Array.isArray(val)) {
      const items = val
        .map(v => (v === null || v === undefined ? '' : String(v).trim()))
        .filter(Boolean)
      if (!items.length) return null
      raw = items.join(', ')
    } else if (typeof val === 'object') {
      if ('start' in val || 'end' in val) {
        const start = val.start != null ? String(val.start).trim() : ''
        const end = val.end != null ? String(val.end).trim() : ''
        if (!start && !end) return null
        raw = start && end ? `${start}..${end}` : start ? `${start}..` : `..${end}`
      } else {
        const json = JSON.stringify(val)
        if (!json || json === '{}') return null
        raw = json
      }
    } else {
      raw = String(val).trim()
      if (!raw) return null
    }
    if (raw.length > 60) {
      return `${raw.slice(0, 59).trimEnd()}…`
    }
    return raw
  }

  const askDotHref = computed(() => {
    const rawUrl = serverConfig.value?.dot_url
    if (!rawUrl) return ''
    const base = String(rawUrl).replace(/\/+$/, '')
    if (!activeAppId.value) return base

    const stateForActive =
      !activeState.value.appId || activeState.value.appId === activeAppId.value ? activeState.value : null
    const relPath = stateForActive?.relPath || stateForActive?.filePath || activeApp.value?.rel_path || ''
    const params = stateForActive?.paramValues || {}

    const parts = []
    for (const [key, val] of Object.entries(params)) {
      const formatted = formatFilterValue(val)
      if (formatted !== null) {
        parts.push(`${key}=${formatted}`)
      }
    }

    let body = `I'm looking at the "${activeAppTitle.value}" app`
    if (relPath) {
      body += ` (${relPath})`
    }
    if (parts.length) {
      body += ` with filters: ${parts.join(', ')}`
    }

    const MAX_PROMPT_LEN = 400
    const prompt =
      body.length + 2 <= MAX_PROMPT_LEN
        ? `${body}. `
        : `${body.slice(0, MAX_PROMPT_LEN - 3).trimEnd()}…. `

    return `${base}/new?p=${encodeURIComponent(prompt)}`
  })

  const freshnessLabel = computed(() => {
    const ts = activeState.value.dataAsOf
    if (!ts) return ''
    const d = new Date(ts)
    if (Number.isNaN(d.getTime())) return `Data as of ${ts}`
    const timeStr = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    const sameDay = d.toDateString() === new Date().toDateString()
    if (sameDay) return `Data as of ${timeStr}`
    const dateStr = d.toLocaleDateString([], { month: 'short', day: 'numeric' })
    return `Data as of ${dateStr}, ${timeStr}`
  })

  function formatTelemetryMs(ms) {
    const n = Number(ms) || 0
    if (n < 1000) return `${Math.round(n)}ms`
    return `${(n / 1000).toFixed(1)}s`
  }

  const telemetryPill = computed(() => {
    if (!activeAppId.value || activeState.value.streaming) return null
    const tel = activeState.value.queryTelemetry || {}
    const entries = Object.values(tel)
    if (!entries.length) return null
    const failed = entries.filter(e => e?.status === 'failed').length
    if (failed > 0) {
      return {
        isError: true,
        label: `${failed} ${failed === 1 ? 'error' : 'errors'}`,
      }
    }
    const completed = entries.filter(e => e?.status === 'completed')
    const count = completed.length || entries.length
    let wallMs = Number(activeState.value.runWallTimeMs) || 0
    if (!wallMs) {
      for (const e of entries) {
        const end = (Number(e?.started_offset_ms) || 0) + (Number(e?.execution_time_ms) || 0)
        if (end > wallMs) wallMs = end
      }
    }
    return {
      isError: false,
      label: `${count} ${count === 1 ? 'query' : 'queries'} · ${formatTelemetryMs(wallMs)}`,
    }
  })

  // Fuzzy match: every query token must appear in order (subsequence or substring)
  function fuzzyMatch(query, target) {
    const q = query.trim().toLowerCase()
    if (!q) return true
    const text = target.toLowerCase()
    if (text.includes(q)) return true
    let qi = 0
    for (let i = 0; i < text.length && qi < q.length; i++) {
      if (text[i] === q[qi]) qi++
    }
    return qi === q.length
  }

  function folderOf(app) {
    if (app.folder) return String(app.folder)
    const p = String(app.rel_path || app.path || app.id || '')
    const parts = p.split('/').filter(Boolean)
    return parts.length > 1 ? parts.slice(0, -1).join('/') : ''
  }

  function basenameOf(app) {
    const raw = String(app?.rel_path || app?.path || app?.id || '')
    const parts = raw.split('/').filter(Boolean)
    return parts.length ? parts[parts.length - 1] : raw
  }

  function numericPrefixOf(app) {
    const base = basenameOf(app)
    const m = base.match(/^(\d+)(?:[_\-\s.]|$)/)
    return m ? Number(m[1]) : null
  }

  function compareApps(a, b) {
    const numA = numericPrefixOf(a)
    const numB = numericPrefixOf(b)
    if (numA !== null && numB !== null) {
      if (numA !== numB) return numA - numB
      const byBase = basenameOf(a).localeCompare(basenameOf(b), undefined, { numeric: true, sensitivity: 'base' })
      if (byBase !== 0) return byBase
    } else if (numA !== null) {
      return -1
    } else if (numB !== null) {
      return 1
    }
    return String(a.title || a.id || '').localeCompare(String(b.title || b.id || ''), undefined, {
      numeric: true,
      sensitivity: 'base',
    })
  }

  const sortedApps = computed(() => [...apps.value].sort(compareApps))

  const filteredGroups = computed(() => {
    const q = searchQuery.value
    const matched = apps.value.filter(app => {
      const hay = `${app.title || ''} ${app.id || ''} ${app.rel_path || ''} ${app.path || ''} ${app.description || ''}`
      return fuzzyMatch(q, hay)
    })
    const map = new Map()
    for (const app of matched) {
      const folder = folderOf(app)
      if (!map.has(folder)) map.set(folder, [])
      map.get(folder).push(app)
    }
    return [...map.entries()]
      .sort(([a], [b]) => {
        if (!a && b) return -1
        if (a && !b) return 1
        return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
      })
      .map(([folder, items]) => ({
        folder,
        items: items.sort(compareApps),
      }))
  })

  function toggleFolder(folder) {
    collapsedFolders.value = {
      ...collapsedFolders.value,
      [folder]: !collapsedFolders.value[folder],
    }
  }

  function hrefForApp(id) {
    const encoded = id
      .split('/')
      .map(seg => encodeURIComponent(seg))
      .join('/')
    return `/app/${encoded}`
  }

  function parseAppIdFromUrl() {
    if (typeof window === 'undefined') return null
    const path = window.location.pathname
    const pathMatch = path.match(/^\/app\/(.+?)\/?$/)
    if (pathMatch) {
      return pathMatch[1]
        .split('/')
        .map(seg => {
          try {
            return decodeURIComponent(seg)
          } catch {
            return seg
          }
        })
        .join('/')
    }
    const sp = new URLSearchParams(window.location.search)
    if (sp.get('app')) return sp.get('app')
    const hashMatch = window.location.hash.match(/^#\/?app\/(.+?)\/?$/)
    if (hashMatch) return decodeURIComponent(hashMatch[1])
    return null
  }

  function openGallery({ pushHistory = true } = {}) {
    if (!hasGallery.value) return
    if (activeAppId.value) {
      globalStore.clearToasts()
      activeState.value = createEmptyActiveState()
      activeAppId.value = null
    }
    if (isMobile.value) {
      sidebarCollapsed.value = true
    }
    if (typeof document !== 'undefined') {
      document.title = galleryTitle.value
    }
    if (!isStaticMode.value && pushHistory && typeof window !== 'undefined' && window.history?.pushState) {
      if (window.location.pathname !== '/' || window.location.search) {
        try {
          window.history.pushState({ view: 'gallery' }, '', '/')
        } catch {
          /* ignore restricted origins */
        }
      }
    }
  }

  function selectApp(id, { pushHistory = true } = {}) {
    if (!id) return
    const changed = activeAppId.value !== id
    if (changed) {
      globalStore.clearToasts()
    }
    activeAppId.value = id
    if (isMobile.value) {
      sidebarCollapsed.value = true
    }
    if (!isStaticMode.value && pushHistory && typeof window !== 'undefined' && window.history?.pushState) {
      const target = hrefForApp(id)
      if (window.location.pathname !== target) {
        try {
          window.history.pushState({ appId: id }, '', target)
        } catch {
          /* ignore restricted origins */
        }
      }
    }
    if (!changed && !isStaticMode.value) {
      dotAppRef.value?.refresh({ forceRefresh: true })
    }
  }

  function onAppStateChange(next) {
    activeState.value = next
    if (typeof document !== 'undefined' && next.title) {
      document.title = `${next.title} — Dot Apps`
    }
  }

  function onManualRefresh() {
    if (isStaticMode.value) return
    dotAppRef.value?.refresh({ forceRefresh: true })
  }

  async function onClearCacheAndRerun() {
    if (isStaticMode.value) return
    try {
      await fetch(`${trimmedBase.value}/api/cache/clear`, {
        method: 'POST',
        credentials: 'same-origin',
      })
    } catch {
      /* best-effort if server doesn't expose cache clear */
    }
    globalStore.notify.info('Cache cleared — rerunning…')
    dotAppRef.value?.refresh({ forceRefresh: true })
  }

  async function onCopyShareLink() {
    if (typeof window === 'undefined') return
    try {
      await navigator.clipboard?.writeText(window.location.href)
      globalStore.notify.success('Link copied')
    } catch {
      globalStore.notify.error('Could not copy link')
    }
  }

  function toggleWideMode() {
    wideMode.value = !wideMode.value
    persistWideMode(wideMode.value)
  }

  function onPrintPdf() {
    appMenuOpen.value = false
    if (typeof window !== 'undefined' && typeof window.print === 'function') {
      window.print()
    }
  }

  function runMenuAction(fn) {
    appMenuOpen.value = false
    fn?.()
  }

  // Command Palette items (pure typography)
  const commandDefinitions = computed(() => [
    ...(hasGallery.value
      ? [
          {
            key: 'cmd-open-gallery',
            label: 'Open Gallery',
            run: () => openGallery(),
          },
        ]
      : []),
    ...(!isStaticMode.value
      ? [
          {
            key: 'cmd-rerun',
            label: 'Refresh data',
            shortcut: 'R',
            run: onManualRefresh,
          },
          {
            key: 'cmd-clear-cache',
            label: 'Clear cache & rerun',
            shortcut: 'C',
            run: onClearCacheAndRerun,
          },
          {
            key: 'cmd-copy-link',
            label: 'Copy link',
            run: onCopyShareLink,
          },
        ]
      : []),
    {
      key: 'cmd-dark-mode',
      label: userStore.isDarkMode ? 'Switch to light mode' : 'Switch to dark mode',
      run: () => userStore.toggleDarkMode(),
    },
    {
      key: 'cmd-wide-mode',
      label: wideMode.value ? 'Disable wide layout' : 'Enable wide layout',
      run: toggleWideMode,
    },
    {
      key: 'cmd-inspector',
      label: 'Open Query Inspector',
      shortcut: 'I',
      run: () => {
        inspectorOpen.value = true
      },
    },
    {
      key: 'cmd-print',
      label: 'Print / PDF',
      run: onPrintPdf,
    },
  ])

  const paletteSections = computed(() => {
    const q = paletteQuery.value
    const matchedApps = sortedApps.value
      .filter(app => fuzzyMatch(q, `${app.title || ''} ${app.id || ''} ${app.rel_path || ''}`))
      .map(app => ({
        key: `app-${app.id}`,
        label: app.title || app.id,
        hint: folderOf(app) || app.id,
        run: () => selectApp(app.id),
      }))
    const matchedCmds = commandDefinitions.value.filter(cmd => fuzzyMatch(q, cmd.label))

    let idx = 0
    const appItems = matchedApps.map(item => ({ ...item, flatIndex: idx++ }))
    const cmdItems = matchedCmds.map(item => ({ ...item, flatIndex: idx++ }))
    return [
      { label: 'Apps', items: appItems },
      { label: 'Commands', items: cmdItems },
    ]
  })

  const paletteItems = computed(() => paletteSections.value.flatMap(s => s.items))

  watch(paletteQuery, () => {
    paletteIndex.value = 0
  })

  function openCommandPalette() {
    appMenuOpen.value = false
    paletteQuery.value = ''
    paletteIndex.value = 0
    commandPaletteOpen.value = true
    nextTick(() => paletteInputRef.value?.focus())
  }

  function closeCommandPalette() {
    commandPaletteOpen.value = false
  }

  function executePaletteItem(item) {
    if (!item) return
    commandPaletteOpen.value = false
    item.run?.()
  }

  function onPaletteKeydown(e) {
    const list = paletteItems.value
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (list.length) paletteIndex.value = (paletteIndex.value + 1) % list.length
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (list.length) paletteIndex.value = (paletteIndex.value - 1 + list.length) % list.length
    } else if (e.key === 'Enter') {
      e.preventDefault()
      executePaletteItem(list[paletteIndex.value])
    } else if (e.key === 'Escape') {
      e.preventDefault()
      closeCommandPalette()
    }
  }

  async function fetchApps() {
    loadingApps.value = true
    appsLoadError.value = null
    try {
      const res = await fetch(`${trimmedBase.value}/api/apps`, { credentials: 'same-origin' })
      if (!res.ok) {
        const errBody = await res.json().catch(() => null)
        appsLoadError.value =
          errBody?.detail || errBody?.error || `Failed to load apps (HTTP ${res.status})`
        return
      }
      const payload = await res.json()
      const list = Array.isArray(payload) ? payload : Array.isArray(payload?.apps) ? payload.apps : []
      apps.value = list
      appsLoadError.value = null
      const fromUrl = parseAppIdFromUrl()
      if (fromUrl) {
        activeAppId.value = fromUrl
      } else if (!activeAppId.value && list.length === 1) {
        const firstId = filteredGroups.value[0]?.items?.[0]?.id || list[0].id
        selectApp(firstId, { pushHistory: true })
      } else if (!activeAppId.value && list.length > 1) {
        if (typeof document !== 'undefined') {
          document.title = galleryTitle.value
        }
      }
    } catch (err) {
      appsLoadError.value = err?.message || 'Unable to reach the Dot Apps server.'
    } finally {
      loadingApps.value = false
    }
  }

  async function fetchConfig() {
    try {
      const res = await fetch(`${trimmedBase.value}/api/config`, { credentials: 'same-origin' })
      if (!res.ok) return
      const cfg = await res.json()
      if (cfg && typeof cfg === 'object') serverConfig.value = cfg
    } catch {
      /* /api/config is optional */
    }
  }

  function flashReloaded() {
    justReloaded.value = true
    clearTimeout(reloadTimer)
    reloadTimer = window.setTimeout(() => {
      justReloaded.value = false
    }, 2200)
  }

  function connectReloadSocket(attempt = 0) {
    if (wsDisposed || typeof window === 'undefined' || typeof WebSocket === 'undefined') return
    try {
      let wsUrl
      if (trimmedBase.value && /^https?:\/\//i.test(trimmedBase.value)) {
        wsUrl = trimmedBase.value.replace(/^http/i, 'ws') + '/ws/reload'
      } else {
        const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
        wsUrl = `${proto}//${window.location.host}/ws/reload`
      }
      ws = new WebSocket(wsUrl)
      ws.onopen = () => {
        wsConnected.value = true
        attempt = 0
      }
      ws.onmessage = async evt => {
        let msg = null
        try {
          msg = JSON.parse(evt.data)
        } catch {
          return
        }
        if (msg?.type === 'reload') {
          await fetchApps()
          if (activeAppId.value) {
            await dotAppRef.value?.reloadFromDisk()
          }
          flashReloaded()
        }
      }
      ws.onclose = () => {
        wsConnected.value = false
        if (wsDisposed) return
        const delay = Math.min(1000 * 2 ** Math.min(attempt, 4), 15000)
        wsReconnectTimer = window.setTimeout(() => connectReloadSocket(attempt + 1), delay)
      }
      ws.onerror = () => {
        try {
          ws?.close()
        } catch {
          /* ignore */
        }
      }
    } catch {
      wsConnected.value = false
    }
  }

  function onPopState() {
    const id = parseAppIdFromUrl()
    if (id) {
      if (id !== activeAppId.value) {
        globalStore.clearToasts()
        activeAppId.value = id
      } else {
        dotAppRef.value?.syncParamsFromUrl?.()
      }
    } else if (hasGallery.value) {
      if (activeAppId.value) {
        globalStore.clearToasts()
        activeState.value = createEmptyActiveState()
        activeAppId.value = null
      }
      if (typeof document !== 'undefined') {
        document.title = galleryTitle.value
      }
    } else if (activeAppId.value) {
      dotAppRef.value?.syncParamsFromUrl?.()
    }
  }

  function onMobileChange(e) {
    isMobile.value = e.matches
    if (e.matches) {
      sidebarCollapsed.value = true
    }
  }

  function onDocumentClick(e) {
    if (appMenuOpen.value && appMenuWrapRef.value && !appMenuWrapRef.value.contains(e.target)) {
      appMenuOpen.value = false
    }
  }

  let suppressLeadingSlash = false
  let suppressSlashTimer = null

  function onSearchInput() {
    if (suppressLeadingSlash && searchQuery.value === '/') {
      searchQuery.value = ''
      suppressLeadingSlash = false
      clearTimeout(suppressSlashTimer)
    }
  }

  function isEditableElement(el) {
    if (!el || typeof el !== 'object') return false
    const tag = el.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
    if (el.isContentEditable) return true
    if (el.getAttribute?.('contenteditable') === 'true') return true
    return false
  }

  function onGlobalKeydown(e) {
    // ⌘K / Ctrl+K toggles Command Palette
    if ((e.metaKey || e.ctrlKey) && !e.altKey && String(e.key).toLowerCase() === 'k') {
      e.preventDefault()
      if (commandPaletteOpen.value) closeCommandPalette()
      else openCommandPalette()
      return
    }

    // Escape closes active modal / menu / drawer
    if (e.key === 'Escape') {
      if (commandPaletteOpen.value) {
        e.preventDefault()
        closeCommandPalette()
      } else if (appMenuOpen.value) {
        e.preventDefault()
        appMenuOpen.value = false
      } else if (inspectorOpen.value) {
        e.preventDefault()
        inspectorOpen.value = false
      } else if (document.activeElement === searchInputRef.value) {
        e.preventDefault()
        searchQuery.value = ''
        searchInputRef.value?.blur()
      }
      return
    }

    // Guard single-key shortcuts when typing in inputs/textareas/selects/contentEditable
    if (isEditableElement(e.target) || isEditableElement(document.activeElement)) return
    if (e.metaKey || e.ctrlKey || e.altKey) return

    if (commandPaletteOpen.value) return

    if (e.key === '/') {
      if (hideSidebar.value) return
      e.preventDefault()
      e.stopPropagation()
      sidebarCollapsed.value = false
      suppressLeadingSlash = true
      clearTimeout(suppressSlashTimer)
      suppressSlashTimer = window.setTimeout(() => {
        suppressLeadingSlash = false
      }, 150)
      window.setTimeout(() => {
        if (searchInputRef.value) {
          searchInputRef.value.focus()
          if (searchQuery.value === '/') {
            searchQuery.value = ''
            searchInputRef.value.value = ''
          }
          searchInputRef.value.select?.()
        }
      }, 0)
    } else if (e.key === '[') {
      if (hideSidebar.value) return
      e.preventDefault()
      sidebarCollapsed.value = !sidebarCollapsed.value
    } else if (e.key === 'r' || e.key === 'R') {
      if (!isStaticMode.value && activeAppId.value && !activeState.value.streaming) {
        e.preventDefault()
        onManualRefresh()
      }
    } else if (e.key === 'c' || e.key === 'C') {
      if (!isStaticMode.value) {
        e.preventDefault()
        onClearCacheAndRerun()
      }
    } else if (e.key === 'i' || e.key === 'I') {
      e.preventDefault()
      inspectorOpen.value = !inspectorOpen.value
    }
  }

  onMounted(async () => {
    window.addEventListener('popstate', onPopState)
    window.addEventListener('keydown', onGlobalKeydown)
    document.addEventListener('click', onDocumentClick)
    mobileMql?.addEventListener?.('change', onMobileChange)

    const bundle = getStaticBundle()
    if (bundle) {
      isStaticMode.value = true
      serverConfig.value = resolveStaticConfig(bundle)
      apps.value = resolveStaticAppsList(bundle)
      loadingApps.value = false
      if (!activeAppId.value && apps.value.length > 0) {
        activeAppId.value = bundle.active_app_id || bundle.activeAppId || apps.value[0].id
      }
      if (hideSidebar.value) {
        sidebarCollapsed.value = true
      }
      return
    }

    const initialFromUrl = parseAppIdFromUrl()
    if (initialFromUrl) activeAppId.value = initialFromUrl
    await Promise.all([fetchConfig(), fetchApps()])
    if (serverConfig.value.dev === true) {
      connectReloadSocket()
    }
  })

  onBeforeUnmount(() => {
    wsDisposed = true
    clearTimeout(reloadTimer)
    clearTimeout(copiedTimer)
    clearTimeout(wsReconnectTimer)
    try {
      ws?.close()
    } catch {
      /* ignore */
    }
    mobileMql?.removeEventListener?.('change', onMobileChange)
    window.removeEventListener('popstate', onPopState)
    window.removeEventListener('keydown', onGlobalKeydown)
    document.removeEventListener('click', onDocumentClick)
  })
</script>

<style scoped>
  .dot-shell-root {
    display: flex;
    height: 100vh;
    width: 100vw;
    overflow: hidden;
    background: hsl(var(--background, 0 0% 100%));
    color: hsl(var(--foreground, 20 14.3% 4.1%));
    font-family: Inter, system-ui, -apple-system, sans-serif;
  }

  .dot-shell-backdrop {
    position: fixed;
    inset: 0;
    z-index: 35;
    background: rgba(12, 10, 9, 0.36);
  }

  /* ── Sidebar ── */
  .dot-shell-sidebar {
    width: 15rem;
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    border-right: 1px solid hsl(var(--border, 20 5.9% 90%));
    background: hsl(var(--muted, 60 4.8% 95.9%) / 0.32);
    transition: width 0.16s ease, transform 0.16s ease, opacity 0.16s ease;
    overflow: hidden;
  }

  .dot-shell-sidebar--collapsed {
    width: 0;
    border-right-width: 0;
    opacity: 0;
    pointer-events: none;
  }

  .dot-shell-sidebar--mobile {
    position: fixed;
    top: 0;
    bottom: 0;
    left: 0;
    z-index: 40;
    width: min(16.5rem, 84vw);
    background: hsl(var(--background, 0 0% 100%));
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.16);
    transform: translateX(0);
  }

  .dot-shell-sidebar--mobile.dot-shell-sidebar--collapsed {
    width: min(16.5rem, 84vw);
    transform: translateX(-100%);
    opacity: 0;
    pointer-events: none;
  }

  @media (max-width: 768px) {
    .dot-shell-sidebar {
      position: fixed;
      top: 0;
      bottom: 0;
      left: 0;
      z-index: 40;
      width: min(16.5rem, 84vw);
      background: hsl(var(--background, 0 0% 100%));
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.16);
    }

    .dot-shell-sidebar--collapsed {
      width: min(16.5rem, 84vw);
      transform: translateX(-100%);
      opacity: 0;
      pointer-events: none;
    }
  }

  .dot-shell-brand {
    display: flex;
    align-items: center;
    justify-content: space-between;
    height: 3rem;
    padding: 0 0.65rem 0 0.95rem;
    border-bottom: 1px solid hsl(var(--border, 20 5.9% 90%));
    flex-shrink: 0;
  }

  .dot-shell-brand-name {
    font-size: 0.875rem;
    font-weight: 600;
    letter-spacing: -0.015em;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .dot-shell-glyph-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 1.75rem;
    height: 1.75rem;
    border-radius: 0.375rem;
    border: none;
    background: transparent;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    font-size: 1.1rem;
    line-height: 1;
    cursor: pointer;
    flex-shrink: 0;
    transition: background 0.12s ease, color 0.12s ease;
  }

  .dot-shell-glyph-btn:hover {
    background: hsl(var(--accent, 60 4.8% 95.9%));
    color: hsl(var(--foreground, 24 10% 10%));
  }

  .dot-shell-glyph-btn:focus-visible {
    outline: none;
    box-shadow: 0 0 0 2px hsl(var(--foreground, 24 10% 10%) / 0.2);
  }

  .dot-shell-gallery-nav {
    padding: 0.5rem 0.55rem 0;
    flex-shrink: 0;
  }

  .dot-shell-gallery-btn {
    width: 100%;
    display: flex;
    align-items: center;
    padding: 0.42rem 0.55rem;
    border-radius: 0.375rem;
    border: none;
    background: transparent;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    font-size: 0.8125rem;
    font-weight: 500;
    text-align: left;
    cursor: pointer;
    transition: background 0.12s ease, color 0.12s ease;
    outline: none;
  }

  .dot-shell-gallery-btn:hover {
    background: hsl(var(--accent, 60 4.8% 95.9%));
    color: hsl(var(--foreground, 24 10% 10%));
  }

  .dot-shell-gallery-btn:focus-visible {
    outline: none;
    box-shadow: inset 0 0 0 1.5px hsl(var(--foreground, 24 10% 10%) / 0.24);
  }

  .dot-shell-gallery-btn--active {
    background: hsl(var(--accent, 60 4.8% 95.9%));
    color: hsl(var(--foreground, 24 10% 10%));
    font-weight: 600;
  }

  .dot-shell-search-wrap {
    position: relative;
    padding: 0.55rem 0.7rem;
    flex-shrink: 0;
  }

  .dot-shell-search-input {
    width: 100%;
    height: 1.9rem;
    padding: 0 1.6rem 0 0.6rem;
    border-radius: 0.375rem;
    border: 1px solid hsl(var(--border, 20 5.9% 90%));
    background: hsl(var(--background, 0 0% 100%));
    color: inherit;
    font-size: 0.78rem;
    outline: none;
    transition: border-color 0.14s ease;
  }

  .dot-shell-search-input::placeholder {
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    opacity: 0.75;
  }

  .dot-shell-search-input:focus {
    border-color: hsl(var(--foreground, 24 10% 10%) / 0.35) !important;
    box-shadow: none !important;
  }

  .dot-shell-search-clear {
    position: absolute;
    right: 0.95rem;
    top: 50%;
    transform: translateY(-50%);
    border: none;
    background: transparent;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    font-size: 0.95rem;
    line-height: 1;
    cursor: pointer;
    padding: 0.1rem 0.25rem;
  }

  .dot-shell-search-clear:hover {
    color: hsl(var(--foreground, 24 10% 10%));
  }

  .dot-shell-nav {
    flex: 1;
    overflow-y: auto;
    padding: 0.2rem 0.55rem 0.75rem;
  }

  .dot-shell-nav-empty {
    padding: 1.5rem 0.6rem;
    text-align: center;
    font-size: 0.78rem;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
  }

  .dot-shell-folder-group {
    margin-bottom: 0.4rem;
  }

  .dot-shell-folder-header {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 0.3rem;
    padding: 0.32rem 0.45rem;
    border-radius: 0.35rem;
    border: none;
    background: transparent;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    font-size: 0.75rem;
    font-weight: 500;
    cursor: pointer;
    text-align: left;
    transition: color 0.12s ease, background 0.12s ease;
  }

  .dot-shell-folder-header:hover {
    background: hsl(var(--accent, 60 4.8% 95.9%));
    color: hsl(var(--foreground, 24 10% 10%));
  }

  .dot-shell-folder-header:focus-visible {
    outline: none;
    box-shadow: 0 0 0 2px hsl(var(--foreground, 24 10% 10%) / 0.2);
  }

  .dot-shell-folder-caret {
    font-size: 0.68rem;
    opacity: 0.65;
    width: 0.75rem;
    text-align: center;
    flex-shrink: 0;
  }

  .dot-shell-app-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
  }

  .dot-shell-app-item {
    position: relative;
    display: flex;
    align-items: center;
    padding: 0.4rem 0.55rem;
    border-radius: 0.375rem;
    font-size: 0.8125rem;
    color: hsl(var(--foreground, 24 10% 10%) / 0.8);
    text-decoration: none;
    transition: background 0.12s ease, color 0.12s ease;
    outline: none;
  }

  .dot-shell-app-item:hover {
    background: hsl(var(--accent, 60 4.8% 95.9%));
    color: hsl(var(--foreground, 24 10% 10%));
  }

  .dot-shell-app-item:focus-visible {
    outline: none;
    box-shadow: inset 0 0 0 1.5px hsl(var(--foreground, 24 10% 10%) / 0.24);
  }

  .dot-shell-app-item--active {
    background: hsl(var(--accent, 60 4.8% 95.9%));
    color: hsl(var(--foreground, 24 10% 10%));
    font-weight: 600;
  }

  .dot-shell-sidebar-footer {
    display: flex;
    align-items: center;
    padding: 0.55rem 0.9rem;
    border-top: 1px solid hsl(var(--border, 20 5.9% 90%));
    flex-shrink: 0;
  }

  .dot-shell-status-line {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    min-width: 0;
    font-size: 0.72rem;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
  }

  .dot-shell-ws-dot {
    width: 6px;
    height: 6px;
    border-radius: 9999px;
    flex-shrink: 0;
    background: #a8a29e;
  }

  .dot-shell-status-line--live .dot-shell-ws-dot {
    background: #10b981;
  }

  /* ── Main & Top Bar ── */
  .dot-shell-main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .dot-shell-topbar {
    position: relative;
    height: 3rem;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    padding: 0 1rem;
    border-bottom: 1px solid hsl(var(--border, 20 5.9% 90%));
    background: hsl(var(--background, 0 0% 100%));
  }

  .dot-shell-progress-bar {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    height: 2px;
    z-index: 5;
    pointer-events: none;
    background: linear-gradient(90deg, transparent, hsl(var(--foreground, 24 10% 10%) / 0.45), transparent);
    background-size: 200% 100%;
    animation: dot-shell-progress-slide 1.5s ease-in-out infinite;
  }

  @keyframes dot-shell-progress-slide {
    0% {
      background-position: -200% 0;
    }
    100% {
      background-position: 200% 0;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .dot-shell-progress-bar {
      animation: none;
      background: hsl(var(--foreground, 24 10% 10%) / 0.25);
    }
  }

  .dot-shell-topbar-left {
    display: flex;
    align-items: center;
    gap: 0.65rem;
    min-width: 0;
    flex: 1;
    overflow: hidden;
  }

  .dot-shell-topbar-right {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    flex-shrink: 0;
  }

  .dot-shell-breadcrumb {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    min-width: 0;
    overflow: hidden;
  }

  .dot-shell-breadcrumb-folder {
    font-size: 0.8125rem;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    white-space: nowrap;
  }

  .dot-shell-breadcrumb-sep {
    font-size: 0.8125rem;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    opacity: 0.45;
  }

  .dot-shell-app-title {
    margin: 0;
    min-width: 0;
    font-size: 0.875rem;
    font-weight: 500;
    color: hsl(var(--foreground, 24 10% 10%));
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .dot-shell-static-label {
    font-size: 0.75rem;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    white-space: nowrap;
    flex-shrink: 0;
  }

  .dot-shell-reloaded-label {
    font-size: 0.75rem;
    color: #059669;
    white-space: nowrap;
    flex-shrink: 0;
  }

  .dot-shell-root.dark .dot-shell-reloaded-label {
    color: #34d399;
  }

  /* Quiet plain-text telemetry trigger — no border, no pill box */
  .dot-shell-telemetry-trigger {
    border: none;
    background: transparent;
    padding: 0.25rem 0.35rem;
    border-radius: 0.3rem;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    font-size: 0.75rem;
    font-weight: 400;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    cursor: pointer;
    transition: color 0.12s ease, background 0.12s ease;
  }

  .dot-shell-telemetry-trigger:hover {
    color: hsl(var(--foreground, 24 10% 10%));
    background: hsl(var(--accent, 60 4.8% 95.9%));
  }

  .dot-shell-telemetry-trigger:focus-visible {
    outline: none;
    box-shadow: 0 0 0 2px hsl(var(--foreground, 24 10% 10%) / 0.2);
  }

  .dot-shell-telemetry-trigger--error {
    color: #dc2626;
    font-weight: 500;
  }

  .dot-shell-root.dark .dot-shell-telemetry-trigger--error {
    color: #f87171;
  }

  .dot-shell-freshness-label {
    font-size: 0.75rem;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    white-space: nowrap;
  }

  .dot-shell-text-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 1.85rem;
    padding: 0 0.45rem;
    border-radius: 0.35rem;
    border: none;
    background: transparent;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    font-size: 0.78rem;
    font-weight: 500;
    white-space: nowrap;
    cursor: pointer;
    transition: background 0.12s ease, color 0.12s ease;
  }

  .dot-shell-text-btn:hover:not(:disabled) {
    background: hsl(var(--accent, 60 4.8% 95.9%));
    color: hsl(var(--foreground, 24 10% 10%));
  }

  .dot-shell-text-btn:focus-visible {
    outline: none;
    box-shadow: 0 0 0 2px hsl(var(--foreground, 24 10% 10%) / 0.2);
  }

  .dot-shell-text-btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .dot-shell-menu-trigger {
    letter-spacing: 0.08em;
    font-weight: 600;
    padding: 0 0.4rem;
  }

  .dot-shell-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 1.85rem;
    padding: 0 0.65rem;
    border-radius: 0.375rem;
    border: 1px solid hsl(var(--border, 20 5.9% 90%));
    background: transparent;
    color: hsl(var(--foreground, 24 10% 10%));
    font-size: 0.78rem;
    font-weight: 500;
    text-decoration: none;
    cursor: pointer;
    transition: background 0.12s ease, border-color 0.12s ease;
    white-space: nowrap;
  }

  .dot-shell-btn:hover:not(:disabled) {
    background: hsl(var(--accent, 60 4.8% 95.9%));
    border-color: hsl(var(--foreground, 24 10% 10%) / 0.22);
  }

  .dot-shell-btn:focus-visible {
    outline: none;
    box-shadow: 0 0 0 2px hsl(var(--foreground, 24 10% 10%) / 0.2);
  }

  .dot-shell-btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  /* Calm editorial hairline button for Ask Dot */
  .dot-shell-btn--primary {
    border-color: hsl(var(--border, 20 5.9% 90%));
    background: transparent;
    color: hsl(var(--foreground, 24 10% 10%));
  }

  .dot-shell-btn--primary:hover {
    background: hsl(var(--accent, 60 4.8% 95.9%));
    border-color: hsl(var(--foreground, 24 10% 10%) / 0.25);
  }

  .dot-shell-menu-wrap {
    position: relative;
  }

  .dot-shell-menu-dropdown {
    position: absolute;
    top: calc(100% + 0.35rem);
    right: 0;
    z-index: 60;
    min-width: 13.5rem;
    padding: 0.3rem;
    border-radius: 0.5rem;
    border: 1px solid hsl(var(--border, 20 5.9% 90%));
    background: hsl(var(--popover, 0 0% 100%));
    color: hsl(var(--popover-foreground, 24 10% 10%));
    box-shadow: 0 10px 28px rgba(0, 0, 0, 0.1);
    display: flex;
    flex-direction: column;
    gap: 0.08rem;
  }

  .dot-shell-root.dark .dot-shell-menu-dropdown {
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5);
  }

  .dot-shell-nav-retry {
    display: inline-block;
    margin-left: 0.4rem;
    padding: 0.1rem 0.45rem;
    border-radius: 0.3rem;
    border: 1px solid currentColor;
    background: transparent;
    color: inherit;
    font-size: 0.7rem;
    cursor: pointer;
  }

  .dot-shell-menu-item {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0.4rem 0.55rem;
    border-radius: 0.35rem;
    border: none;
    background: transparent;
    color: inherit;
    font-size: 0.78rem;
    font-weight: 450;
    text-align: left;
    text-decoration: none;
    cursor: pointer;
  }

  .dot-shell-menu-item:hover:not(:disabled) {
    background: hsl(var(--accent, 60 4.8% 95.9%));
  }

  .dot-shell-menu-item:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .dot-shell-menu-sep {
    height: 1px;
    margin: 0.25rem 0.3rem;
    background: hsl(var(--border, 20 5.9% 90%));
  }

  .dot-shell-menu-meta {
    font-size: 0.72rem;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    font-variant-numeric: tabular-nums;
  }

  .dot-shell-viewer-label {
    max-width: 11rem;
    font-size: 0.75rem;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* ── Canvas & Empty States ── */
  .dot-shell-canvas {
    flex: 1;
    overflow-y: auto;
    padding: 0;
    background: hsl(var(--background, 0 0% 100%));
  }

  .dot-shell-canvas-inner {
    width: 100%;
    max-width: 900px;
    margin: 0 auto;
    min-height: 100%;
    transition: max-width 0.16s ease;
  }

  .dot-shell-canvas-inner--wide {
    max-width: 100%;
  }

  .dot-shell-empty-state {
    min-height: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 2rem 1rem;
  }

  .dot-shell-starter-card {
    width: 100%;
    max-width: 34rem;
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  .dot-shell-starter-head {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.35rem;
  }

  .dot-shell-empty-title {
    margin: 0;
    font-size: 1rem;
    font-weight: 600;
    letter-spacing: -0.015em;
  }

  .dot-shell-empty-desc {
    margin: 0;
    max-width: 28rem;
    text-align: center;
    font-size: 0.84rem;
    line-height: 1.5;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
  }

  .dot-shell-snippet-block {
    border-radius: 0.5rem;
    border: 1px solid hsl(var(--border, 20 5.9% 90%));
    background: hsl(var(--muted, 60 4.8% 95.9%) / 0.45);
    overflow: hidden;
  }

  .dot-shell-snippet-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0.42rem 0.75rem;
    border-bottom: 1px solid hsl(var(--border, 20 5.9% 90%));
    font-size: 0.72rem;
    font-weight: 500;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
  }

  .dot-shell-copy-btn {
    border: none;
    background: transparent;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    font-size: 0.72rem;
    font-weight: 500;
    cursor: pointer;
    padding: 0.1rem 0.3rem;
    border-radius: 0.25rem;
  }

  .dot-shell-copy-btn:hover {
    color: hsl(var(--foreground, 24 10% 10%));
    background: hsl(var(--accent, 60 4.8% 95.9%));
  }

  .dot-shell-snippet-code {
    margin: 0;
    padding: 0.75rem 0.875rem;
    overflow-x: auto;
    font-family: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.76rem;
    line-height: 1.55;
  }

  /* ── Command Palette (pure typography) ── */
  .dot-shell-modal-backdrop {
    position: fixed;
    inset: 0;
    z-index: 9975;
    background: rgba(12, 10, 9, 0.4);
    backdrop-filter: blur(2px);
    display: flex;
    align-items: flex-start;
    justify-content: center;
    padding: min(14vh, 6rem) 1rem 2rem;
    font-family: Inter, system-ui, -apple-system, sans-serif;
  }

  .dot-shell-palette-panel {
    width: 100%;
    max-width: 32rem;
    border-radius: 0.625rem;
    border: 1px solid hsl(var(--border, 24 6% 90%));
    background: hsl(var(--background, 0 0% 100%));
    color: hsl(var(--foreground, 24 10% 10%));
    box-shadow: 0 20px 52px rgba(0, 0, 0, 0.18);
    overflow: hidden;
  }

  .dot-shell-modal-backdrop.dark .dot-shell-palette-panel {
    background: #171412;
    color: #f5f5f4;
    border-color: rgba(255, 255, 255, 0.12);
    box-shadow: 0 24px 64px rgba(0, 0, 0, 0.62);
  }

  .dot-shell-palette-input-row {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    padding: 0.75rem 0.95rem;
    border-bottom: 1px solid hsl(var(--border, 24 6% 90%));
  }

  .dot-shell-modal-backdrop.dark .dot-shell-palette-input-row {
    border-bottom-color: rgba(255, 255, 255, 0.09);
  }

  .dot-shell-palette-input {
    flex: 1;
    border: none !important;
    background: transparent;
    color: inherit;
    font-size: 0.875rem;
    outline: none !important;
    box-shadow: none !important;
  }

  .dot-shell-palette-list {
    max-height: min(55vh, 24rem);
    overflow-y: auto;
    padding: 0.4rem;
  }

  .dot-shell-palette-empty {
    padding: 2rem 1rem;
    text-align: center;
    font-size: 0.8rem;
    opacity: 0.55;
  }

  .dot-shell-palette-group {
    display: flex;
    flex-direction: column;
    gap: 0.08rem;
  }

  .dot-shell-palette-group-label {
    padding: 0.35rem 0.55rem 0.2rem;
    font-size: 0.7rem;
    font-weight: 500;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
  }

  .dot-shell-palette-item {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 0.55rem;
    padding: 0.46rem 0.6rem;
    border-radius: 0.375rem;
    border: none;
    background: transparent;
    color: inherit;
    font-size: 0.8125rem;
    text-align: left;
    cursor: pointer;
  }

  .dot-shell-palette-item--active {
    background: hsl(var(--accent, 30 15% 93%));
  }

  .dot-shell-modal-backdrop.dark .dot-shell-palette-item--active {
    background: rgba(255, 255, 255, 0.09);
  }

  .dot-shell-palette-item-label {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 500;
  }

  .dot-shell-palette-item-hint {
    font-size: 0.72rem;
    opacity: 0.55;
    max-width: 10rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  @media (max-width: 640px) {
    .dot-shell-topbar {
      gap: 6px;
      padding: 0 10px;
    }

    .dot-shell-topbar-left,
    .dot-shell-topbar-right {
      gap: 0.35rem;
    }

    .dot-shell-freshness-label,
    .dot-shell-telemetry-trigger,
    .dot-shell-hide-mobile,
    .dot-shell-viewer-label {
      display: none;
    }

    .dot-shell-btn {
      padding: 0 0.5rem;
    }
  }

  @media print {
    .dot-shell-sidebar,
    .dot-shell-topbar,
    .dot-shell-backdrop,
    .dot-shell-progress-bar,
    .dot-shell-menu-dropdown,
    .dot-shell-modal-backdrop {
      display: none !important;
    }

    .dot-shell-root,
    .dot-shell-main,
    .dot-shell-canvas,
    .dot-shell-canvas-inner {
      display: block !important;
      height: auto !important;
      width: auto !important;
      max-width: none !important;
      overflow: visible !important;
      padding: 0 !important;
    }
  }
</style>

<style>
  @media print {
    .dot-shell-sidebar,
    .dot-shell-topbar,
    .dot-shell-backdrop,
    .dot-shell-progress-bar,
    .dot-toast-stack,
    .dot-shell-modal-backdrop,
    .dot-inspector-backdrop,
    .dot-dev-overlay-backdrop {
      display: none !important;
    }

    .dot-shell-root,
    .dot-shell-main,
    .dot-shell-canvas,
    .dot-shell-canvas-inner {
      display: block !important;
      height: auto !important;
      width: auto !important;
      max-width: none !important;
      overflow: visible !important;
      padding: 0 !important;
    }
  }
</style>
