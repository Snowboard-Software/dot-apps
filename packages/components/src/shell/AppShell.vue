<template>
  <div class="dot-shell-root" :class="{ dark: userStore.isDarkMode }">
    <!-- Mobile backdrop -->
    <div
      v-if="!hideSidebar && isMobile && !sidebarCollapsed"
      class="dot-shell-backdrop"
      aria-hidden="true"
      @click="sidebarCollapsed = true"
    />

    <!-- Minimal collapsible sidebar (hidden for single-app static snapshots) -->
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

      <div v-if="hasGallery" class="dot-shell-gallery-nav">
        <button
          type="button"
          class="dot-shell-gallery-btn"
          :class="{ 'dot-shell-gallery-btn--active': showGallery }"
          data-test="nav-gallery"
          :aria-current="showGallery ? 'page' : undefined"
          @click="openGallery()"
        >
          <span class="truncate">Apps</span>
        </button>
      </div>

      <nav class="dot-shell-nav" aria-label="Apps">
        <div v-if="loadingApps && !apps.length" class="dot-shell-nav-empty">Loading apps…</div>
        <div v-else-if="appsLoadError && !apps.length" class="dot-shell-nav-empty" role="alert">
          <span>Failed to load apps</span>
          <button type="button" class="dot-shell-nav-retry" @click="fetchApps">Retry</button>
        </div>
        <div v-else-if="!groupedApps.length" class="dot-shell-nav-empty">No .app files found</div>

        <template v-else>
          <div v-if="hasGallery" class="dot-shell-nav-divider" aria-hidden="true" />
          <div v-for="group in groupedApps" :key="group.folder" class="dot-shell-folder-group">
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
        </template>
      </nav>
    </aside>

    <!-- Main area -->
    <div class="dot-shell-main">
      <!-- Borderless Dot-prod top row -->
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

          <div v-if="!showGallery" class="dot-shell-breadcrumb" aria-label="Current app">
            <template v-if="hasGallery">
              <button
                type="button"
                class="dot-shell-breadcrumb-link dot-shell-hide-mobile"
                @click="openGallery()"
              >
                Apps
              </button>
              <span class="dot-shell-breadcrumb-sep dot-shell-hide-mobile" aria-hidden="true">·</span>
            </template>
            <template v-if="activeAppFolder">
              <span class="dot-shell-breadcrumb-folder dot-shell-hide-mobile">{{ activeAppFolder }}</span>
              <span class="dot-shell-breadcrumb-sep dot-shell-hide-mobile" aria-hidden="true">·</span>
            </template>
            <div
              v-if="activeAppId && canOpenTitleMenu"
              ref="titleMenuWrapRef"
              class="dot-shell-title-menu-wrap"
              @mouseenter="openTitleMenuHover"
              @mouseleave="scheduleCloseTitleMenu"
            >
              <button
                ref="titleMenuBtnRef"
                type="button"
                class="dot-shell-title-btn"
                data-test="app-title-menu-btn"
                aria-haspopup="menu"
                :aria-expanded="titleMenuOpen ? 'true' : 'false'"
                @click="toggleTitleMenu"
              >
                <span class="dot-shell-app-title">{{ activeAppTitle || 'Dot Apps' }}</span>
                <span class="dot-shell-title-caret" aria-hidden="true">▾</span>
              </button>

              <div
                v-if="titleMenuOpen"
                class="dot-shell-title-menu"
                role="menu"
                data-test="app-title-menu"
                @mouseenter="cancelCloseTitleMenu"
                @mouseleave="scheduleCloseTitleMenu"
              >
                <button
                  v-if="showSourceMenuItem"
                  type="button"
                  role="menuitem"
                  class="dot-shell-title-menu-item"
                  data-test="title-menu-source"
                  @click="openSourceModal('source')"
                >
                  <span class="dot-shell-title-menu-label">Source code</span>
                  <span class="dot-shell-title-menu-ext">.app</span>
                </button>
                <button
                  v-if="showSqlMenuItem"
                  type="button"
                  role="menuitem"
                  class="dot-shell-title-menu-item"
                  data-test="title-menu-sql"
                  @click="openSourceModal('sql')"
                >
                  <span class="dot-shell-title-menu-label">Compiled SQL</span>
                  <span class="dot-shell-title-menu-ext">{{ sqlMenuItemExt }}</span>
                </button>
              </div>
            </div>
            <span v-else class="dot-shell-app-title">{{ activeAppTitle || 'Dot Apps' }}</span>
          </div>

          <span
            v-if="isStaticMode && !showGallery"
            class="dot-shell-meta-pill"
            data-test="static-snapshot-pill"
            :title="staticExportedTooltip"
          >
            Static snapshot
          </span>

          <!-- Dot-prod data freshness pill & hover/click Refresh popover -->
          <div
            v-else-if="activeAppId && !isStaticMode"
            ref="freshnessMenuWrapRef"
            class="dot-shell-freshness-wrap"
            @mouseenter="openFreshnessMenuHover"
            @mouseleave="scheduleCloseFreshnessMenu"
          >
            <button
              type="button"
              class="dot-shell-freshness-btn"
              data-test="app-data-age-btn"
              aria-haspopup="menu"
              :aria-expanded="freshnessMenuOpen ? 'true' : 'false'"
              :title="activeState.dataAsOf || 'Refresh data'"
              @click="toggleFreshnessMenu"
            >
              {{ activeState.streaming ? 'Updating…' : freshnessLabel || 'Live' }}
            </button>

            <div
              v-if="freshnessMenuOpen"
              class="dot-shell-freshness-menu"
              role="menu"
              data-test="app-data-age-popover"
              @mouseenter="cancelCloseFreshnessMenu"
              @mouseleave="scheduleCloseFreshnessMenu"
            >
              <div class="dot-shell-freshness-actions">
                <button
                  type="button"
                  role="menuitem"
                  class="dot-shell-title-menu-item"
                  data-test="app-refresh-now-btn"
                  aria-label="Refresh data"
                  :disabled="activeState.streaming"
                  @click="onRefreshFromMenu"
                >
                  <span class="dot-shell-title-menu-label">{{ activeState.streaming ? 'Refreshing…' : 'Refresh now' }}</span>
                  <span class="dot-shell-title-menu-ext">R</span>
                </button>
              </div>
              <div v-if="freshnessDetailLabel" class="dot-shell-freshness-footer">
                {{ freshnessDetailLabel }}
              </div>
            </div>
          </div>

          <span v-if="justReloaded" class="dot-shell-reloaded-label">Reloaded</span>
        </div>

        <div class="dot-shell-topbar-right">
          <a
            v-if="serverConfig.dot_url && !isStaticMode"
            :href="askDotHref"
            target="_blank"
            rel="noopener noreferrer"
            class="dot-shell-toolbar-btn dot-shell-toolbar-btn--strong"
            data-test="ask-dot-link"
            title="Ask Dot about this view"
            aria-label="Ask Dot"
          >
            Ask Dot
          </a>

          <button
            type="button"
            class="dot-shell-toolbar-btn"
            :aria-label="userStore.isDarkMode ? 'Switch to light mode' : 'Switch to dark mode'"
            :title="userStore.isDarkMode ? 'Switch to light mode' : 'Switch to dark mode'"
            @click="userStore.toggleDarkMode()"
          >
            {{ userStore.isDarkMode ? 'Light' : 'Dark' }}
          </button>

          <span v-if="viewerEmail" class="dot-shell-viewer-label" :title="viewerEmail">
            {{ viewerEmail }}
          </span>
        </div>

        <div
          v-if="activeState.streaming || activeState.loadingShell"
          class="dot-shell-progress-bar dot-progress-bar"
          aria-hidden="true"
        />
      </header>

      <!-- Active app canvas -->
      <main class="dot-shell-canvas">
        <div v-if="activeAppId" class="dot-shell-canvas-inner" data-test="shell-canvas-inner">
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
          :title="galleryHeading"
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
              <p class="dot-shell-empty-desc">{{ appsLoadError }}</p>
              <button
                type="button"
                class="dot-shell-btn mt-2"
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

    <Teleport to="body">
      <div
        v-if="sourceModalOpen"
        class="dot-source-modal-backdrop"
        :class="{ dark: userStore.isDarkMode }"
        role="dialog"
        aria-modal="true"
        :aria-label="sourceModalHeading"
        data-test="source-code-modal"
        @click.self="closeSourceModal"
        @keydown.esc.stop.prevent="closeSourceModal"
      >
        <div ref="sourceModalPanelRef" class="dot-source-modal-panel" tabindex="-1">
          <div class="dot-source-modal-header">
            <div class="dot-source-modal-heading">
              <span class="dot-source-modal-title">{{ sourceModalHeading }}</span>
              <span v-if="sourceModalSubtitle" class="dot-source-modal-subtitle">{{ sourceModalSubtitle }}</span>
            </div>
            <div class="dot-source-modal-actions">
              <button
                type="button"
                class="dot-source-modal-btn"
                data-test="source-modal-copy"
                :disabled="sourceModalLoading || !sourceModalContent"
                @click="copySourceModal"
              >
                {{ sourceCopied ? 'Copied' : 'Copy' }}
              </button>
              <button
                type="button"
                class="dot-source-modal-btn"
                data-test="source-modal-close"
                @click="closeSourceModal"
              >
                Close
              </button>
            </div>
          </div>

          <div class="dot-source-modal-body">
            <p v-if="sourceModalLoading" class="dot-source-modal-status">Loading…</p>
            <p v-else-if="sourceModalError" class="dot-source-modal-status dot-source-modal-status--error" role="alert">
              {{ sourceModalError }}
            </p>
            <pre
              v-else-if="sourceModalContent"
              class="dot-source-modal-pre"
              data-test="source-modal-code"
            ><code>{{ sourceModalContent }}</code></pre>
            <p v-else class="dot-source-modal-status">
              {{ sourceModalMode === 'sql' ? 'No compiled SQL available.' : 'No source code available.' }}
            </p>
          </div>
        </div>
      </div>
    </Teleport>

    <ToastStack />
  </div>
</template>

<script setup>
  import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
  import DotApp from './DotApp.vue'
  import GalleryHome from './GalleryHome.vue'
  import ToastStack from './ToastStack.vue'
  import { useModalFocus } from '@/composables/useModalFocus'
  import { useUserStore } from '@/stores/userStore'
  import { useGlobalStore } from '@/stores/globalStore'
  import { encodeAppPath } from '@/utils/appAssetUrl'
  import {
    getStaticBundle,
    isStaticGalleryBundle,
    resolveStaticAppEntry,
    resolveStaticAppsList,
    resolveStaticConfig,
  } from '@/utils/staticBundle'

  const props = defineProps({
    baseUrl: { type: String, default: '' },
  })

  const userStore = useUserStore()
  const globalStore = useGlobalStore()
  const dotAppRef = ref(null)

  function decodePathSegments(raw) {
    return String(raw || '')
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

  function parseAppIdFromUrl({ preferHash = false } = {}) {
    if (typeof window === 'undefined') return null
    const hashMatch = window.location.hash.match(/^#\/?app\/(.+?)\/?$/)
    if (preferHash && hashMatch) {
      return decodePathSegments(hashMatch[1])
    }
    const path = window.location.pathname
    const pathMatch = path.match(/^\/app\/(.+?)\/?$/)
    if (!preferHash && pathMatch) {
      return decodePathSegments(pathMatch[1])
    }
    const sp = new URLSearchParams(window.location.search)
    if (sp.get('app')) return sp.get('app')
    if (hashMatch) return decodePathSegments(hashMatch[1])
    if (preferHash && pathMatch) return decodePathSegments(pathMatch[1])
    return null
  }

  function resolveInitialStaticAppId(bundle, appsList) {
    if (!bundle) return null
    const fromUrl = parseAppIdFromUrl({ preferHash: true })
    if (fromUrl) {
      if (!appsList.length || appsList.some(a => a.id === fromUrl)) {
        return fromUrl
      }
    }
    if (isStaticGalleryBundle(bundle)) {
      return null
    }
    return bundle.active_app_id || bundle.activeAppId || appsList[0]?.id || null
  }

  const mobileMql =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 768px)')
      : null
  const isMobile = ref(Boolean(mobileMql?.matches))
  const sidebarCollapsed = ref(isMobile.value)
  const collapsedFolders = ref({})
  const initialStaticBundle = getStaticBundle()
  const isStaticMode = ref(Boolean(initialStaticBundle))
  const apps = ref(initialStaticBundle ? resolveStaticAppsList(initialStaticBundle) : [])
  const loadingApps = ref(!initialStaticBundle)
  const appsLoadError = ref(null)
  const serverConfig = ref(initialStaticBundle ? resolveStaticConfig(initialStaticBundle) : {})
  const activeAppId = ref(
    initialStaticBundle ? resolveInitialStaticAppId(initialStaticBundle, apps.value) : null
  )
  const hideSidebar = computed(() => isStaticMode.value && apps.value.length <= 1)
  const hasGallery = computed(() => apps.value.length > 1 && !hideSidebar.value)
  const showGallery = computed(() => hasGallery.value && !activeAppId.value)
  const galleryTitle = computed(() => {
    const t = String(serverConfig.value?.title || '').trim()
    return t || 'Dot Apps'
  })
  const galleryHeading = computed(() => {
    const t = String(serverConfig.value?.title || '').trim()
    return t || 'Apps'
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
      datasets: {},
    }
  }
  const activeState = ref(createEmptyActiveState())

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
      /* clipboard may be unavailable */
    }
  }

  const justReloaded = ref(false)
  let reloadTimer = null
  let ws = null
  let wsReconnectTimer = null
  let wsDisposed = false

  const trimmedBase = computed(() => (props.baseUrl || '').replace(/\/+$/, ''))
  const viewerEmail = computed(() => serverConfig.value?.viewer?.email || '')

  const activeApp = computed(() => apps.value.find(a => a.id === activeAppId.value) || null)

  const activeAppTitle = computed(() => {
    const stateMatches = !activeState.value.appId || activeState.value.appId === activeAppId.value
    if (stateMatches && activeState.value.title) return activeState.value.title
    return activeApp.value?.title || activeAppId.value || ''
  })

  const activeAppFolder = computed(() => (activeApp.value ? folderOf(activeApp.value) : ''))

  // ── Quiet App Title Menu & Read-Only Source / Compiled SQL Modal ──
  const titleMenuOpen = ref(false)
  const titleMenuWrapRef = ref(null)
  const titleMenuBtnRef = ref(null)
  let titleMenuCloseTimer = null
  let titleMenuOpenedByHoverAt = 0
  const freshnessMenuOpen = ref(false)
  const freshnessMenuWrapRef = ref(null)
  let freshnessMenuCloseTimer = null
  let freshnessMenuOpenedByHoverAt = 0
  const sourceModalMode = ref(null) // 'source' | 'sql' | null
  const sourceModalPanelRef = ref(null)
  const sourceCache = ref({})
  const sourceLoadingAppId = ref(null)
  const sourceErrorByApp = ref({})
  const sourceCopied = ref(false)
  let sourceCopiedTimer = null
  const inFlightSourceFetches = new Map()

  const sourceModalOpen = computed(() => Boolean(sourceModalMode.value))
  useModalFocus(sourceModalOpen, sourceModalPanelRef)

  function formatCompiledSqlValue(val) {
    if (!val) return ''
    if (typeof val === 'string') return val.trim() ? val : ''
    if (typeof val === 'object') {
      if (typeof val.sql === 'string') return val.sql
      if (typeof val.content === 'string') return val.content
      if (typeof val.compiled_sql === 'string') return val.compiled_sql
      const entries = val.queries && typeof val.queries === 'object' ? val.queries : val
      const sections = []
      for (const [k, v] of Object.entries(entries)) {
        const sqlText =
          typeof v === 'string'
            ? v
            : v && typeof v === 'object'
              ? v.sql || v.compiled_sql || v.compiled_query || ''
              : ''
        if (sqlText && String(sqlText).trim()) {
          sections.push(`-- ${k}\n${String(sqlText).trim()}`)
        }
      }
      if (sections.length) return sections.join('\n\n')
      try {
        return JSON.stringify(val, null, 2)
      } catch {
        return ''
      }
    }
    return ''
  }

  function normalizeSourcePayload(payload) {
    if (!payload || typeof payload !== 'object') {
      return { source: '', compiledSql: '', relPath: '', lockPath: '', hasLock: false }
    }
    let source = ''
    if (typeof payload.source === 'string') {
      source = payload.source
    } else if (typeof payload.raw_source === 'string') {
      source = payload.raw_source
    } else if (typeof payload.content === 'string') {
      source = payload.content
    } else if (Array.isArray(payload.source_lines)) {
      source = payload.source_lines.join('\n')
    }
    const compiledSql = formatCompiledSqlValue(
      payload.compiled_sql ??
        payload.compiledSql ??
        payload.lock_source ??
        payload.lock_content ??
        payload.lockfile ??
        payload.lock_sql ??
        payload.lock ??
        null
    )
    const relPath = String(payload.rel_path || payload.path || payload.filename || '')
    const explicitLock = payload.lock_path ?? payload.lock_filename
    const hasExplicitLockField =
      Object.prototype.hasOwnProperty.call(payload, 'lock_path') ||
      Object.prototype.hasOwnProperty.call(payload, 'lock_filename')
    const hasLock = typeof payload.has_lock === 'boolean' ? payload.has_lock : Boolean(explicitLock)
    const lockPath =
      typeof explicitLock === 'string' && explicitLock.trim()
        ? explicitLock.trim()
        : !hasExplicitLockField && hasLock && relPath
          ? `${relPath}.lock`
          : ''
    return { source, compiledSql, relPath, lockPath, hasLock }
  }

  function invalidateSourceCache(appId = null) {
    if (!appId) {
      sourceCache.value = {}
      sourceErrorByApp.value = {}
      inFlightSourceFetches.clear()
      return
    }
    if (Object.prototype.hasOwnProperty.call(sourceCache.value, appId)) {
      const next = { ...sourceCache.value }
      delete next[appId]
      sourceCache.value = next
    }
    if (Object.prototype.hasOwnProperty.call(sourceErrorByApp.value, appId)) {
      const nextErr = { ...sourceErrorByApp.value }
      delete nextErr[appId]
      sourceErrorByApp.value = nextErr
    }
    inFlightSourceFetches.delete(appId)
  }

  async function ensureAppSource(appId, { force = false } = {}) {
    if (!appId || isStaticMode.value) return null
    if (!force && sourceCache.value[appId]) return sourceCache.value[appId]
    if (!force && inFlightSourceFetches.has(appId)) {
      return inFlightSourceFetches.get(appId)
    }

    const promise = (async () => {
      sourceLoadingAppId.value = appId
      if (sourceErrorByApp.value[appId]) {
        const nextErr = { ...sourceErrorByApp.value }
        delete nextErr[appId]
        sourceErrorByApp.value = nextErr
      }
      try {
        const res = await fetch(`${trimmedBase.value}/api/apps/${encodeAppPath(appId)}/source`, {
          credentials: 'same-origin',
        })
        const payload = await res.json().catch(() => null)
        if (!res.ok) {
          throw new Error(payload?.detail || payload?.error || `Failed to load source (HTTP ${res.status})`)
        }
        const normalized = normalizeSourcePayload(payload)
        sourceCache.value = { ...sourceCache.value, [appId]: normalized }
        return normalized
      } catch (err) {
        sourceErrorByApp.value = {
          ...sourceErrorByApp.value,
          [appId]: err?.message || 'Unable to load source code.',
        }
        return null
      } finally {
        if (inFlightSourceFetches.get(appId) === promise) {
          inFlightSourceFetches.delete(appId)
        }
        if (sourceLoadingAppId.value === appId) {
          sourceLoadingAppId.value = null
        }
      }
    })()

    inFlightSourceFetches.set(appId, promise)
    return promise
  }

  const activeStaticSource = computed(() => {
    if (!isStaticMode.value || !activeAppId.value) return null
    const bundle = getStaticBundle()
    if (!bundle) return null
    const entry = resolveStaticAppEntry(bundle, activeAppId.value)
    if (!entry) return null
    const hasLock = Boolean(entry.hasLock)
    const lockPath = entry.lockPath || (hasLock && entry.relPath ? `${entry.relPath}.lock` : '')
    return {
      source: entry.source || '',
      compiledSql: entry.compiledSql || '',
      relPath: entry.relPath || '',
      lockPath,
      hasLock,
    }
  })

  const activeLiveSource = computed(() => {
    if (isStaticMode.value || !activeAppId.value) return null
    return sourceCache.value[activeAppId.value] || null
  })

  const activeHasLock = computed(() => {
    if (!activeAppId.value) return false
    if (isStaticMode.value) return Boolean(activeStaticSource.value?.hasLock)
    if (activeLiveSource.value) return Boolean(activeLiveSource.value.hasLock)
    const stateMatches = !activeState.value.appId || activeState.value.appId === activeAppId.value
    if (stateMatches && activeState.value.hasLock) return true
    return Boolean(activeApp.value?.has_lock)
  })

  const hasKnownSqlQueries = computed(() => {
    const kinds = Array.isArray(activeApp.value?.query_kinds) ? activeApp.value.query_kinds : []
    if (kinds.includes('raw-sql') || kinds.includes('sql')) return true
    const stateMatches = !activeState.value.appId || activeState.value.appId === activeAppId.value
    if (stateMatches && Array.isArray(activeState.value.queries)) {
      return activeState.value.queries.some(
        q =>
          q &&
          !String(q.name || '').startsWith('_opts_') &&
          (q.kind === 'sql' || q.type === 'raw-sql' || q.type === 'sql')
      )
    }
    return false
  })

  const showSourceMenuItem = computed(() => {
    if (!activeAppId.value) return false
    if (isStaticMode.value) return Boolean(activeStaticSource.value?.source)
    return true
  })

  const showSqlMenuItem = computed(() => {
    if (!activeAppId.value) return false
    if (isStaticMode.value) return Boolean(activeStaticSource.value?.compiledSql)
    if (activeLiveSource.value) return Boolean(activeLiveSource.value.compiledSql)
    return Boolean(activeHasLock.value || hasKnownSqlQueries.value)
  })

  const sqlMenuItemExt = computed(() => {
    const info = isStaticMode.value ? activeStaticSource.value : activeLiveSource.value
    if (info?.lockPath || activeHasLock.value) return '.app.lock'
    return '.sql'
  })

  const canOpenTitleMenu = computed(() => Boolean(showSourceMenuItem.value || showSqlMenuItem.value))

  const sourceModalHeading = computed(() => (sourceModalMode.value === 'sql' ? 'Compiled SQL' : 'Source code'))

  const sourceModalSubtitle = computed(() => {
    const info = isStaticMode.value ? activeStaticSource.value : activeLiveSource.value
    const rel = info?.relPath || activeState.value.relPath || activeApp.value?.rel_path || ''
    if (sourceModalMode.value === 'sql') {
      if (info?.lockPath) return info.lockPath
      if (activeHasLock.value) return rel ? `${rel}.lock` : '.app.lock'
      return '.sql'
    }
    return rel || '.app'
  })

  const sourceModalLoading = computed(
    () => !isStaticMode.value && Boolean(activeAppId.value) && sourceLoadingAppId.value === activeAppId.value && !activeLiveSource.value
  )

  const sourceModalError = computed(() => {
    if (isStaticMode.value || !activeAppId.value) return ''
    return sourceErrorByApp.value[activeAppId.value] || ''
  })

  const sourceModalContent = computed(() => {
    const info = isStaticMode.value ? activeStaticSource.value : activeLiveSource.value
    if (!info) return ''
    return sourceModalMode.value === 'sql' ? info.compiledSql || '' : info.source || ''
  })

  function cancelCloseTitleMenu() {
    clearTimeout(titleMenuCloseTimer)
  }

  function openTitleMenuHover() {
    if (!canOpenTitleMenu.value || !activeAppId.value) return
    clearTimeout(titleMenuCloseTimer)
    freshnessMenuOpen.value = false
    if (!titleMenuOpen.value) {
      titleMenuOpen.value = true
      titleMenuOpenedByHoverAt = Date.now()
      if (!isStaticMode.value) {
        ensureAppSource(activeAppId.value)
      }
    }
  }

  function scheduleCloseTitleMenu() {
    clearTimeout(titleMenuCloseTimer)
    titleMenuCloseTimer = window.setTimeout(() => {
      titleMenuOpen.value = false
    }, 260)
  }

  function closeTitleMenu({ restoreFocus = false } = {}) {
    clearTimeout(titleMenuCloseTimer)
    if (!titleMenuOpen.value) return
    titleMenuOpen.value = false
    titleMenuOpenedByHoverAt = 0
    if (restoreFocus) {
      titleMenuBtnRef.value?.focus?.()
    }
  }

  function toggleTitleMenu() {
    if (!canOpenTitleMenu.value || !activeAppId.value) return
    clearTimeout(titleMenuCloseTimer)
    freshnessMenuOpen.value = false
    // If hover just opened the menu right before this click, keep it open instead of toggling shut
    if (titleMenuOpen.value && Date.now() - titleMenuOpenedByHoverAt < 500) {
      titleMenuOpenedByHoverAt = 0
      return
    }
    const next = !titleMenuOpen.value
    titleMenuOpen.value = next
    titleMenuOpenedByHoverAt = 0
    if (next && !isStaticMode.value) {
      ensureAppSource(activeAppId.value)
    }
  }

  function cancelCloseFreshnessMenu() {
    clearTimeout(freshnessMenuCloseTimer)
  }

  function openFreshnessMenuHover() {
    if (!activeAppId.value || isStaticMode.value) return
    clearTimeout(freshnessMenuCloseTimer)
    titleMenuOpen.value = false
    if (!freshnessMenuOpen.value) {
      freshnessMenuOpen.value = true
      freshnessMenuOpenedByHoverAt = Date.now()
    }
  }

  function scheduleCloseFreshnessMenu() {
    clearTimeout(freshnessMenuCloseTimer)
    freshnessMenuCloseTimer = window.setTimeout(() => {
      freshnessMenuOpen.value = false
    }, 260)
  }

  function toggleFreshnessMenu() {
    if (!activeAppId.value || isStaticMode.value) return
    clearTimeout(freshnessMenuCloseTimer)
    titleMenuOpen.value = false
    if (freshnessMenuOpen.value && Date.now() - freshnessMenuOpenedByHoverAt < 500) {
      freshnessMenuOpenedByHoverAt = 0
      return
    }
    freshnessMenuOpen.value = !freshnessMenuOpen.value
    freshnessMenuOpenedByHoverAt = 0
  }

  function closeFreshnessMenu() {
    clearTimeout(freshnessMenuCloseTimer)
    freshnessMenuOpen.value = false
    freshnessMenuOpenedByHoverAt = 0
  }

  function onRefreshFromMenu() {
    closeFreshnessMenu()
    onManualRefresh()
  }

  function openSourceModal(mode) {
    const appId = activeAppId.value
    if (!appId) return
    clearTimeout(titleMenuCloseTimer)
    titleMenuOpen.value = false
    freshnessMenuOpen.value = false
    titleMenuBtnRef.value?.focus?.()
    sourceCopied.value = false
    clearTimeout(sourceCopiedTimer)
    sourceModalMode.value = mode
    if (!isStaticMode.value) {
      ensureAppSource(appId)
    }
  }

  function closeSourceModal() {
    if (!sourceModalMode.value) return
    sourceModalMode.value = null
    sourceCopied.value = false
    clearTimeout(sourceCopiedTimer)
  }

  async function copySourceModal() {
    const text = sourceModalContent.value
    if (!text) return
    try {
      await navigator.clipboard?.writeText(text)
      sourceCopied.value = true
      clearTimeout(sourceCopiedTimer)
      sourceCopiedTimer = window.setTimeout(() => {
        sourceCopied.value = false
      }, 1800)
    } catch {
      /* clipboard may be unavailable */
    }
  }

  function onDocumentPointerDown(e) {
    if (titleMenuOpen.value) {
      const wrap = titleMenuWrapRef.value
      if (!wrap || !e.target || !wrap.contains(e.target)) {
        closeTitleMenu()
      }
    }
    if (freshnessMenuOpen.value) {
      const fWrap = freshnessMenuWrapRef.value
      if (!fWrap || !e.target || !fWrap.contains(e.target)) {
        closeFreshnessMenu()
      }
    }
  }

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

  const freshnessDetailLabel = computed(() => {
    const ts = activeState.value.dataAsOf
    if (!ts) return 'Click to recompute queries'
    const d = new Date(ts)
    if (Number.isNaN(d.getTime())) return `Data fetched ${ts}`
    return `Data fetched ${d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`
  })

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

  const groupedApps = computed(() => {
    const map = new Map()
    for (const app of apps.value) {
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
    const encoded = encodeAppPath(id)
    return isStaticMode.value ? `#/app/${encoded}` : `/app/${encoded}`
  }

  function openGallery({ pushHistory = true } = {}) {
    if (!hasGallery.value) return
    closeTitleMenu()
    closeFreshnessMenu()
    closeSourceModal()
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
    if (isStaticMode.value) {
      if (pushHistory && typeof window !== 'undefined') {
        if (window.location.hash && window.location.hash !== '#/' && window.location.hash !== '#') {
          try {
            window.location.hash = '#/'
          } catch {
            /* ignore restricted origins */
          }
        }
      }
      return
    }
    if (pushHistory && typeof window !== 'undefined' && window.history?.pushState) {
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
      closeTitleMenu()
      closeSourceModal()
    }
    activeAppId.value = id
    if (isMobile.value) {
      sidebarCollapsed.value = true
    }
    if (isStaticMode.value) {
      if (pushHistory && typeof window !== 'undefined') {
        const targetHash = hrefForApp(id)
        if (window.location.hash !== targetHash) {
          try {
            window.location.hash = targetHash
          } catch {
            /* ignore restricted origins */
          }
        }
      }
      return
    }
    if (pushHistory && typeof window !== 'undefined' && window.history?.pushState) {
      const target = hrefForApp(id)
      if (window.location.pathname !== target) {
        try {
          window.history.pushState({ appId: id }, '', target)
        } catch {
          /* ignore restricted origins */
        }
      }
    }
    if (!changed) {
      invalidateSourceCache(id)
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
    if (activeAppId.value) {
      invalidateSourceCache(activeAppId.value)
    }
    dotAppRef.value?.refresh({ forceRefresh: true })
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
        const firstId = groupedApps.value[0]?.items?.[0]?.id || list[0].id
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
      ws.onmessage = async evt => {
        let msg = null
        try {
          msg = JSON.parse(evt.data)
        } catch {
          return
        }
        if (msg?.type === 'reload') {
          invalidateSourceCache()
          await fetchApps()
          if (activeAppId.value) {
            await dotAppRef.value?.reloadFromDisk()
            if (sourceModalOpen.value) {
              ensureAppSource(activeAppId.value, { force: true })
            }
          }
          flashReloaded()
        }
      }
      ws.onclose = () => {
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
      /* reload socket is optional */
    }
  }

  function onPopState() {
    const id = parseAppIdFromUrl({ preferHash: isStaticMode.value })
    if (id) {
      if (isStaticMode.value && apps.value.length && !apps.value.some(a => a.id === id)) {
        if (hasGallery.value) {
          openGallery({ pushHistory: false })
        }
        return
      }
      if (id !== activeAppId.value) {
        globalStore.clearToasts()
        closeTitleMenu()
        closeFreshnessMenu()
        closeSourceModal()
        activeAppId.value = id
      } else if (!isStaticMode.value) {
        dotAppRef.value?.syncParamsFromUrl?.()
      }
    } else if (hasGallery.value) {
      if (activeAppId.value) {
        globalStore.clearToasts()
        closeTitleMenu()
        closeFreshnessMenu()
        closeSourceModal()
        activeState.value = createEmptyActiveState()
        activeAppId.value = null
      }
      if (typeof document !== 'undefined') {
        document.title = galleryTitle.value
      }
    } else if (activeAppId.value && !isStaticMode.value) {
      dotAppRef.value?.syncParamsFromUrl?.()
    }
  }

  function onMobileChange(e) {
    isMobile.value = e.matches
    if (e.matches) {
      sidebarCollapsed.value = true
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
    if (e.key === 'Escape') {
      if (sourceModalOpen.value) {
        e.preventDefault()
        closeSourceModal()
        return
      }
      if (titleMenuOpen.value) {
        e.preventDefault()
        closeTitleMenu({ restoreFocus: true })
        return
      }
      if (freshnessMenuOpen.value) {
        e.preventDefault()
        closeFreshnessMenu()
        return
      }
    }
    if (sourceModalOpen.value) return
    if (isEditableElement(e.target) || isEditableElement(document.activeElement)) return
    if (e.metaKey || e.ctrlKey || e.altKey) return

    if (e.key === '[') {
      if (hideSidebar.value) return
      e.preventDefault()
      sidebarCollapsed.value = !sidebarCollapsed.value
    } else if (e.key === 'r' || e.key === 'R') {
      if (!isStaticMode.value && activeAppId.value && !activeState.value.streaming) {
        e.preventDefault()
        onManualRefresh()
      }
    }
  }

  onMounted(async () => {
    window.addEventListener('popstate', onPopState)
    window.addEventListener('hashchange', onPopState)
    window.addEventListener('keydown', onGlobalKeydown)
    document.addEventListener('pointerdown', onDocumentPointerDown)
    mobileMql?.addEventListener?.('change', onMobileChange)

    const bundle = getStaticBundle()
    if (bundle) {
      isStaticMode.value = true
      serverConfig.value = resolveStaticConfig(bundle)
      apps.value = resolveStaticAppsList(bundle)
      loadingApps.value = false
      const initialStaticId = resolveInitialStaticAppId(bundle, apps.value)
      activeAppId.value = initialStaticId
      if (!initialStaticId && typeof document !== 'undefined') {
        document.title = galleryTitle.value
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
    clearTimeout(sourceCopiedTimer)
    clearTimeout(titleMenuCloseTimer)
    clearTimeout(freshnessMenuCloseTimer)
    clearTimeout(wsReconnectTimer)
    try {
      ws?.close()
    } catch {
      /* ignore */
    }
    mobileMql?.removeEventListener?.('change', onMobileChange)
    window.removeEventListener('popstate', onPopState)
    window.removeEventListener('hashchange', onPopState)
    window.removeEventListener('keydown', onGlobalKeydown)
    document.removeEventListener('pointerdown', onDocumentPointerDown)
  })
</script>

<style scoped>
  .dot-shell-root {
    --dot-ease-out: cubic-bezier(0.23, 1, 0.32, 1);
    --dot-ease-drawer: cubic-bezier(0.32, 0.72, 0, 1);
    display: flex;
    width: 100vw;
    height: 100vh;
    overflow: hidden;
    background: #ffffff;
    color: #1c1917;
    font-family: Inter, system-ui, -apple-system, sans-serif;
    font-size: 14px;
    -webkit-font-smoothing: antialiased;
    -moz-osx-font-smoothing: grayscale;
  }

  .dot-shell-root.dark {
    background: #0c0a09;
    color: #fafaf9;
  }

  .dot-shell-backdrop {
    position: fixed;
    inset: 0;
    z-index: 40;
    background: rgba(12, 10, 9, 0.45);
    backdrop-filter: blur(2px);
  }

  /* ── Borderless Warm-Stone Sidebar (matches Dot prod SideNavigation.vue) ── */
  .dot-shell-sidebar {
    width: 260px;
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    background: #f5f4f2;
    transition:
      width 200ms var(--dot-ease-drawer),
      transform 200ms var(--dot-ease-drawer),
      opacity 160ms var(--dot-ease-out);
    overflow: hidden;
  }

  .dot-shell-root.dark .dot-shell-sidebar {
    background: #1c1917;
  }

  .dot-shell-sidebar--collapsed {
    width: 0;
    opacity: 0;
    pointer-events: none;
  }

  .dot-shell-sidebar--mobile {
    position: fixed;
    top: 0;
    left: 0;
    bottom: 0;
    z-index: 50;
    width: 260px;
    box-shadow: 0 20px 50px rgba(0, 0, 0, 0.28);
  }

  .dot-shell-sidebar--mobile.dot-shell-sidebar--collapsed {
    width: 260px;
    transform: translateX(-100%);
    opacity: 0;
  }

  .dot-shell-brand {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    height: 48px;
    padding: 0 0.75rem 0 1.15rem;
    flex-shrink: 0;
  }

  .dot-shell-brand-name {
    font-size: 0.9rem;
    font-weight: 600;
    letter-spacing: -0.015em;
    color: #1c1917;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .dot-shell-root.dark .dot-shell-brand-name {
    color: #fafaf9;
  }

  .dot-shell-glyph-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 2rem;
    height: 2rem;
    border: none;
    border-radius: 9999px;
    background: transparent;
    color: #78716c;
    font-size: 1.15rem;
    line-height: 1;
    opacity: 0.72;
    cursor: pointer;
    flex-shrink: 0;
    transition:
      background-color 150ms var(--dot-ease-out),
      color 150ms var(--dot-ease-out),
      opacity 150ms var(--dot-ease-out),
      transform 120ms var(--dot-ease-out);
  }

  .dot-shell-glyph-btn:hover {
    background: #e7e5e4;
    color: #1c1917;
    opacity: 1;
  }

  .dot-shell-glyph-btn:active {
    transform: scale(0.95);
  }

  .dot-shell-root.dark .dot-shell-glyph-btn {
    color: #a8a29e;
  }

  .dot-shell-root.dark .dot-shell-glyph-btn:hover {
    background: #292524;
    color: #fafaf9;
  }

  .dot-shell-gallery-nav {
    padding: 0.15rem 0.625rem 0.35rem;
    flex-shrink: 0;
  }

  .dot-shell-gallery-btn {
    width: 100%;
    display: flex;
    align-items: center;
    padding: 0.5rem 0.75rem;
    border: none;
    border-radius: 0.75rem;
    background: transparent;
    color: #292524;
    font-size: 0.875rem;
    font-weight: 400;
    text-align: left;
    cursor: pointer;
    transition:
      background-color 150ms var(--dot-ease-out),
      color 150ms var(--dot-ease-out);
  }

  .dot-shell-gallery-btn:hover {
    background: #e7e5e4;
    color: #1c1917;
  }

  .dot-shell-root.dark .dot-shell-gallery-btn {
    color: #e7e5e4;
  }

  .dot-shell-root.dark .dot-shell-gallery-btn:hover {
    background: #292524;
    color: #ffffff;
  }

  .dot-shell-gallery-btn--active {
    background: #e7e5e4;
    color: #1c1917;
    font-weight: 600;
  }

  .dot-shell-root.dark .dot-shell-gallery-btn--active {
    background: #292524;
    color: #ffffff;
    font-weight: 600;
  }

  .dot-shell-nav {
    flex: 1;
    overflow-y: auto;
    padding: 0 0.625rem 1.25rem;
  }

  .dot-shell-nav-divider {
    height: 1px;
    margin: 0.25rem 0.65rem 0.6rem;
    background: rgba(28, 25, 23, 0.07);
  }

  .dot-shell-root.dark .dot-shell-nav-divider {
    background: rgba(255, 255, 255, 0.07);
  }

  .dot-shell-nav-empty {
    padding: 1.5rem 0.75rem;
    text-align: center;
    font-size: 0.8125rem;
    color: #78716c;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.5rem;
  }

  .dot-shell-nav-retry {
    padding: 0.28rem 0.75rem;
    border-radius: 9999px;
    border: 1px solid #d6d3d1;
    background: transparent;
    color: inherit;
    font-size: 0.75rem;
    cursor: pointer;
  }

  .dot-shell-folder-group {
    margin-bottom: 0.5rem;
  }

  .dot-shell-folder-header {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 0.35rem;
    padding: 0.38rem 0.75rem;
    border: none;
    border-radius: 0.5rem;
    background: transparent;
    color: #a8a29e;
    font-size: 0.75rem;
    font-weight: 500;
    cursor: pointer;
    text-align: left;
  }

  .dot-shell-folder-header:hover {
    color: #57534e;
  }

  .dot-shell-root.dark .dot-shell-folder-header {
    color: #78716c;
  }

  .dot-shell-root.dark .dot-shell-folder-header:hover {
    color: #d6d3d1;
  }

  .dot-shell-folder-caret {
    font-size: 0.65rem;
    opacity: 0.75;
  }

  .dot-shell-app-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .dot-shell-app-item {
    display: flex;
    align-items: center;
    padding: 0.48rem 0.75rem;
    border-radius: 0.75rem;
    color: #44403c;
    text-decoration: none;
    font-size: 0.875rem;
    font-weight: 400;
    line-height: 1.35;
    transition:
      background-color 150ms var(--dot-ease-out),
      color 150ms var(--dot-ease-out);
  }

  .dot-shell-app-item:hover {
    background: #e7e5e4;
    color: #1c1917;
  }

  .dot-shell-root.dark .dot-shell-app-item {
    color: #d6d3d1;
  }

  .dot-shell-root.dark .dot-shell-app-item:hover {
    background: #292524;
    color: #ffffff;
  }

  .dot-shell-app-item--active {
    background: #e7e5e4;
    color: #1c1917;
    font-weight: 600;
  }

  .dot-shell-root.dark .dot-shell-app-item--active {
    background: #292524;
    color: #ffffff;
    font-weight: 600;
  }

  /* ── Main & Borderless Top Row (matches Dot prod AppPage.vue) ── */
  .dot-shell-main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    background: #ffffff;
  }

  .dot-shell-root.dark .dot-shell-main {
    background: #0c0a09;
  }

  .dot-shell-topbar {
    position: relative;
    z-index: 30;
    height: 48px;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    padding: 0 1.25rem;
    background: transparent;
  }

  .dot-shell-topbar-left,
  .dot-shell-topbar-right {
    display: flex;
    align-items: center;
    gap: 0.35rem;
    min-width: 0;
  }

  .dot-shell-topbar-right {
    flex-shrink: 0;
  }

  .dot-shell-breadcrumb {
    display: flex;
    align-items: center;
    gap: 0.45rem;
    min-width: 0;
    padding-left: 0.25rem;
    font-size: 0.875rem;
  }

  .dot-shell-breadcrumb-link {
    border: none;
    background: transparent;
    padding: 0;
    color: #a8a29e;
    font-size: inherit;
    font-weight: 400;
    cursor: pointer;
    transition: color 140ms var(--dot-ease-out);
  }

  .dot-shell-breadcrumb-link:hover {
    color: #57534e;
  }

  .dot-shell-root.dark .dot-shell-breadcrumb-link {
    color: #78716c;
  }

  .dot-shell-root.dark .dot-shell-breadcrumb-link:hover {
    color: #d6d3d1;
  }

  .dot-shell-breadcrumb-folder {
    color: #a8a29e;
    white-space: nowrap;
  }

  .dot-shell-root.dark .dot-shell-breadcrumb-folder {
    color: #78716c;
  }

  .dot-shell-breadcrumb-sep {
    color: #a8a29e;
  }

  .dot-shell-root.dark .dot-shell-breadcrumb-sep {
    color: #57534e;
  }

  .dot-shell-app-title {
    font-weight: 500;
    letter-spacing: -0.01em;
    color: #292524;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .dot-shell-root.dark .dot-shell-app-title {
    color: #e7e5e4;
  }

  .dot-shell-title-menu-wrap,
  .dot-shell-freshness-wrap {
    position: relative;
    display: inline-flex;
    align-items: center;
    min-width: 0;
  }

  .dot-shell-title-btn {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    max-width: 55vw;
    min-width: 0;
    margin: 0 -0.375rem;
    padding: 0.2rem 0.45rem;
    border: none;
    border-radius: 0.5rem;
    background: transparent;
    color: inherit;
    font: inherit;
    cursor: pointer;
    transition: background-color 140ms var(--dot-ease-out);
  }

  .dot-shell-title-btn:hover,
  .dot-shell-title-btn[aria-expanded='true'] {
    background: #f5f4f2;
  }

  .dot-shell-root.dark .dot-shell-title-btn:hover,
  .dot-shell-root.dark .dot-shell-title-btn[aria-expanded='true'] {
    background: #292524;
  }

  .dot-shell-title-btn:focus-visible {
    outline: none;
    box-shadow: 0 0 0 2px rgba(232, 150, 10, 0.35);
  }

  .dot-shell-title-caret {
    flex-shrink: 0;
    font-size: 0.7rem;
    line-height: 1;
    color: #a8a29e;
  }

  .dot-shell-root.dark .dot-shell-title-caret {
    color: #78716c;
  }

  /* ── Shared Dot-Prod Popover Family (Title Menu & Freshness Popover) ── */
  @keyframes dot-popover-in {
    from {
      opacity: 0;
      transform: translateY(-3px) scale(0.985);
    }
    to {
      opacity: 1;
      transform: translateY(0) scale(1);
    }
  }

  @keyframes dot-modal-in {
    from {
      opacity: 0;
      transform: translateY(4px) scale(0.985);
    }
    to {
      opacity: 1;
      transform: translateY(0) scale(1);
    }
  }

  .dot-shell-title-menu,
  .dot-shell-freshness-menu {
    position: absolute;
    top: calc(100% + 4px);
    left: 0;
    z-index: 60;
    width: 15rem;
    border-radius: 0.75rem;
    border: 1px solid #e7e5e4;
    background: #ffffff;
    box-shadow: 0 4px 20px rgba(28, 25, 23, 0.08);
    overflow: hidden;
    animation: dot-popover-in 140ms var(--dot-ease-out);
    transform-origin: top left;
  }

  .dot-shell-title-menu {
    left: -0.375rem;
    padding: 0.375rem;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }

  .dot-shell-root.dark .dot-shell-title-menu,
  .dot-shell-root.dark .dot-shell-freshness-menu {
    border-color: #292524;
    background: #1c1917;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.48);
  }

  .dot-shell-freshness-actions {
    padding: 0.375rem;
  }

  .dot-shell-freshness-footer {
    border-top: 1px solid #e7e5e4;
    padding: 0.5rem 0.875rem;
    font-size: 0.6875rem;
    line-height: 1.5;
    color: #78716c;
  }

  .dot-shell-root.dark .dot-shell-freshness-footer {
    border-top-color: #292524;
    color: #a8a29e;
  }

  .dot-shell-title-menu-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    width: 100%;
    padding: 0.42rem 0.55rem;
    border: none;
    border-radius: 0.5rem;
    background: transparent;
    color: #57534e;
    font-size: 0.75rem;
    font-weight: 500;
    text-align: left;
    cursor: pointer;
    transition:
      background-color 140ms var(--dot-ease-out),
      color 140ms var(--dot-ease-out);
  }

  .dot-shell-title-menu-item:hover:not(:disabled),
  .dot-shell-title-menu-item:focus-visible {
    outline: none;
    background: #f5f4f2;
    color: #1c1917;
  }

  .dot-shell-title-menu-item:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .dot-shell-root.dark .dot-shell-title-menu-item {
    color: #d6d3d1;
  }

  .dot-shell-root.dark .dot-shell-title-menu-item:hover:not(:disabled),
  .dot-shell-root.dark .dot-shell-title-menu-item:focus-visible {
    background: #292524;
    color: #ffffff;
  }

  .dot-shell-title-menu-label {
    flex: 1;
    white-space: nowrap;
  }

  .dot-shell-title-menu-ext {
    flex-shrink: 0;
    font-family: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.65rem;
    font-weight: 400;
    color: #a8a29e;
  }

  .dot-shell-root.dark .dot-shell-title-menu-ext {
    color: #78716c;
  }

  /* ── Freshness Pill (matches Dot prod AppPage.vue) ── */
  .dot-shell-freshness-btn,
  .dot-shell-meta-pill {
    margin-left: 0.25rem;
    padding: 0.18rem 0.55rem;
    border: none;
    border-radius: 9999px;
    background: transparent;
    color: #a8a29e;
    font-size: 0.6875rem;
    font-weight: 400;
    line-height: 1.4;
    white-space: nowrap;
    transition:
      background-color 140ms var(--dot-ease-out),
      color 140ms var(--dot-ease-out);
  }

  .dot-shell-freshness-btn {
    cursor: pointer;
  }

  .dot-shell-freshness-btn:hover,
  .dot-shell-freshness-btn[aria-expanded='true'] {
    background: #f5f4f2;
    color: #57534e;
  }

  .dot-shell-root.dark .dot-shell-freshness-btn,
  .dot-shell-root.dark .dot-shell-meta-pill {
    color: #78716c;
  }

  .dot-shell-root.dark .dot-shell-freshness-btn:hover,
  .dot-shell-root.dark .dot-shell-freshness-btn[aria-expanded='true'] {
    background: #292524;
    color: #d6d3d1;
  }

  .dot-shell-reloaded-label {
    font-size: 0.6875rem;
    color: #059669;
    white-space: nowrap;
    margin-left: 0.15rem;
  }

  .dot-shell-root.dark .dot-shell-reloaded-label {
    color: #34d399;
  }

  /* ── Dot-Prod Pill Toolbar Buttons (.toolbar-btn) ── */
  .dot-shell-toolbar-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 2rem;
    padding: 0 0.75rem;
    border: none;
    border-radius: 9999px;
    background: transparent;
    color: #78716c;
    font-size: 0.875rem;
    font-weight: 400;
    text-decoration: none;
    cursor: pointer;
    white-space: nowrap;
    transition:
      background-color 140ms var(--dot-ease-out),
      color 140ms var(--dot-ease-out),
      transform 120ms var(--dot-ease-out);
  }

  .dot-shell-toolbar-btn:active:not(:disabled) {
    transform: scale(0.97);
  }

  .dot-shell-toolbar-btn:hover:not(:disabled) {
    background: #f5f4f2;
    color: #292524;
  }

  .dot-shell-toolbar-btn:focus-visible {
    outline: none;
    box-shadow: 0 0 0 2px rgba(232, 150, 10, 0.35);
  }

  .dot-shell-root.dark .dot-shell-toolbar-btn {
    color: #a8a29e;
  }

  .dot-shell-root.dark .dot-shell-toolbar-btn:hover:not(:disabled) {
    background: #292524;
    color: #e7e5e4;
  }

  .dot-shell-toolbar-btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .dot-shell-toolbar-btn--strong {
    color: #292524;
    font-weight: 500;
  }

  .dot-shell-root.dark .dot-shell-toolbar-btn--strong {
    color: #e7e5e4;
  }

  .dot-shell-viewer-label {
    max-width: 11rem;
    padding-right: 0.35rem;
    font-size: 0.75rem;
    color: #a8a29e;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .dot-shell-progress-bar {
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    height: 2px;
  }

  /* ── Quiet Read-Only Source / Compiled SQL Modal ── */
  .dot-source-modal-backdrop {
    position: fixed;
    inset: 0;
    z-index: 9000;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 1.5rem;
    background: rgba(12, 10, 9, 0.42);
    backdrop-filter: blur(2px);
    font-family: Inter, system-ui, -apple-system, sans-serif;
    -webkit-font-smoothing: antialiased;
  }

  .dot-source-modal-backdrop.dark {
    background: rgba(0, 0, 0, 0.65);
  }

  .dot-source-modal-panel {
    width: 100%;
    max-width: 52rem;
    max-height: 82vh;
    display: flex;
    flex-direction: column;
    border-radius: 1rem;
    border: 1px solid #e7e5e4;
    background: #ffffff;
    color: #1c1917;
    box-shadow: 0 24px 64px rgba(28, 25, 23, 0.16);
    overflow: hidden;
    outline: none;
    animation: dot-modal-in 160ms cubic-bezier(0.23, 1, 0.32, 1);
  }

  .dot-source-modal-backdrop.dark .dot-source-modal-panel {
    border-color: #292524;
    background: #1c1917;
    color: #fafaf9;
    box-shadow: 0 24px 64px rgba(0, 0, 0, 0.58);
  }

  .dot-source-modal-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    padding: 0.85rem 1.25rem;
    border-bottom: 1px solid #e7e5e4;
    flex-shrink: 0;
  }

  .dot-source-modal-backdrop.dark .dot-source-modal-header {
    border-bottom-color: #292524;
  }

  .dot-source-modal-heading {
    display: flex;
    align-items: baseline;
    gap: 0.55rem;
    min-width: 0;
  }

  .dot-source-modal-title {
    font-size: 0.9rem;
    font-weight: 600;
    letter-spacing: -0.01em;
    white-space: nowrap;
  }

  .dot-source-modal-subtitle {
    font-family: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.72rem;
    color: #78716c;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .dot-source-modal-backdrop.dark .dot-source-modal-subtitle {
    color: #a8a29e;
  }

  .dot-source-modal-actions {
    display: flex;
    align-items: center;
    gap: 0.25rem;
    flex-shrink: 0;
  }

  .dot-source-modal-btn {
    display: inline-flex;
    align-items: center;
    height: 1.85rem;
    padding: 0 0.7rem;
    border: none;
    border-radius: 9999px;
    background: transparent;
    color: #78716c;
    font-size: 0.8rem;
    font-weight: 500;
    cursor: pointer;
    transition:
      background-color 140ms cubic-bezier(0.23, 1, 0.32, 1),
      color 140ms cubic-bezier(0.23, 1, 0.32, 1);
  }

  .dot-source-modal-btn:hover:not(:disabled) {
    background: #f5f4f2;
    color: #1c1917;
  }

  .dot-source-modal-backdrop.dark .dot-source-modal-btn {
    color: #a8a29e;
  }

  .dot-source-modal-backdrop.dark .dot-source-modal-btn:hover:not(:disabled) {
    background: #292524;
    color: #fafaf9;
  }

  .dot-source-modal-btn:disabled {
    opacity: 0.42;
    cursor: not-allowed;
  }

  .dot-source-modal-body {
    flex: 1;
    overflow: auto;
    min-height: 0;
    background: #faf9f7;
  }

  .dot-source-modal-backdrop.dark .dot-source-modal-body {
    background: #141210;
  }

  .dot-source-modal-pre {
    margin: 0;
    padding: 1.1rem 1.25rem;
    font-family: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.76rem;
    line-height: 1.65;
    white-space: pre;
    color: #292524;
  }

  .dot-source-modal-backdrop.dark .dot-source-modal-pre {
    color: #e7e5e4;
  }

  .dot-source-modal-status {
    margin: 0;
    padding: 1.25rem;
    font-size: 0.8125rem;
    color: #78716c;
  }

  .dot-source-modal-backdrop.dark .dot-source-modal-status {
    color: #a8a29e;
  }

  .dot-source-modal-status--error {
    color: #b91c1c;
  }

  .dot-source-modal-backdrop.dark .dot-source-modal-status--error {
    color: #fca5a5;
  }

  /* ── Canvas & Dot-Prod Scrollbars ── */
  .dot-shell-canvas {
    flex: 1;
    overflow-y: auto;
    min-width: 0;
  }

  .dot-shell-nav::-webkit-scrollbar,
  .dot-shell-canvas::-webkit-scrollbar,
  .dot-source-modal-body::-webkit-scrollbar {
    width: 8px;
    height: 8px;
  }

  .dot-shell-nav::-webkit-scrollbar-track,
  .dot-shell-canvas::-webkit-scrollbar-track,
  .dot-source-modal-body::-webkit-scrollbar-track {
    background: transparent;
  }

  .dot-shell-nav::-webkit-scrollbar-thumb,
  .dot-shell-canvas::-webkit-scrollbar-thumb,
  .dot-source-modal-body::-webkit-scrollbar-thumb {
    background: rgba(115, 112, 112, 0.2);
    border-radius: 6px;
  }

  .dot-shell-nav::-webkit-scrollbar-thumb:hover,
  .dot-shell-canvas::-webkit-scrollbar-thumb:hover,
  .dot-source-modal-body::-webkit-scrollbar-thumb:hover {
    background: rgba(115, 112, 112, 0.4);
  }

  @media (prefers-reduced-motion: reduce) {
    .dot-shell-title-menu,
    .dot-shell-freshness-menu,
    .dot-source-modal-panel {
      animation: none;
    }
  }

  .dot-shell-canvas-inner {
    width: 100%;
    max-width: 1280px;
    margin: 0 auto;
    padding: 0.25rem 0.5rem 0;
  }

  /* ── Empty / Error Starter States ── */
  .dot-shell-empty-state {
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 70%;
    padding: 2rem;
  }

  .dot-shell-starter-card {
    width: 100%;
    max-width: 34rem;
    display: flex;
    flex-direction: column;
    gap: 1rem;
    padding: 1.5rem;
    border-radius: 0.75rem;
    border: 1px solid #e7e5e4;
    background: #ffffff;
  }

  .dot-shell-root.dark .dot-shell-starter-card {
    border-color: #292524;
    background: #1c1917;
  }

  .dot-shell-starter-head {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
  }

  .dot-shell-empty-title {
    margin: 0;
    font-size: 1rem;
    font-weight: 600;
  }

  .dot-shell-empty-desc {
    margin: 0;
    font-size: 0.84rem;
    line-height: 1.5;
    color: #78716c;
  }

  .dot-shell-btn {
    align-self: flex-start;
    height: 2rem;
    padding: 0 0.9rem;
    border-radius: 9999px;
    border: 1px solid #e7e5e4;
    background: transparent;
    color: inherit;
    font-size: 0.8rem;
    font-weight: 500;
    cursor: pointer;
  }

  .dot-shell-snippet-block {
    border-radius: 0.75rem;
    border: 1px solid #e7e5e4;
    overflow: hidden;
  }

  .dot-shell-root.dark .dot-shell-snippet-block {
    border-color: #292524;
  }

  .dot-shell-snippet-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0.4rem 0.75rem;
    font-size: 0.72rem;
    color: #78716c;
    border-bottom: 1px solid #e7e5e4;
  }

  .dot-shell-root.dark .dot-shell-snippet-header {
    border-bottom-color: #292524;
  }

  .dot-shell-copy-btn {
    border: none;
    background: transparent;
    color: inherit;
    font-size: 0.72rem;
    cursor: pointer;
    padding: 0.1rem 0.35rem;
  }

  .dot-shell-snippet-code {
    margin: 0;
    padding: 0.7rem 0.85rem;
    font-family: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.74rem;
    line-height: 1.5;
    overflow-x: auto;
  }

  @media (max-width: 640px) {
    .dot-shell-hide-mobile,
    .dot-shell-meta-pill,
    .dot-shell-freshness-wrap,
    .dot-shell-viewer-label {
      display: none;
    }
  }

  @media print {
    .dot-shell-sidebar,
    .dot-shell-topbar,
    .dot-shell-title-menu,
    .dot-shell-freshness-menu,
    .dot-source-modal-backdrop,
    .dot-toast-stack {
      display: none !important;
    }

    .dot-shell-root,
    .dot-shell-main,
    .dot-shell-canvas {
      height: auto !important;
      overflow: visible !important;
    }
  }
</style>
