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
      </nav>
    </aside>

    <!-- Main area -->
    <div class="dot-shell-main">
      <!-- Calm Dot-style top bar -->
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

          <div class="dot-shell-breadcrumb" :aria-label="showGallery ? 'Apps' : 'Current app'">
            <template v-if="showGallery">
              <span class="dot-shell-app-title">Apps</span>
            </template>
            <template v-else>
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
              <span class="dot-shell-app-title">{{ activeAppTitle || 'Dot Apps' }}</span>
            </template>
          </div>

          <span
            v-if="isStaticMode"
            class="dot-shell-meta-label"
            data-test="static-snapshot-pill"
            :title="staticExportedTooltip"
          >
            Static snapshot
          </span>
          <span v-else-if="freshnessLabel" class="dot-shell-meta-label" :title="activeState.dataAsOf || ''">
            {{ freshnessLabel }}
          </span>
          <span v-if="justReloaded" class="dot-shell-reloaded-label">Reloaded</span>
        </div>

        <div class="dot-shell-topbar-right">
          <button
            v-if="activeAppId && !isStaticMode"
            type="button"
            class="dot-shell-text-btn"
            :disabled="activeState.streaming"
            title="Refresh data (R)"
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
            class="dot-shell-text-btn dot-shell-text-btn--strong"
            data-test="ask-dot-link"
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
          :title="galleryTitle"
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

    <ToastStack />
  </div>
</template>

<script setup>
  import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
  import DotApp from './DotApp.vue'
  import GalleryHome from './GalleryHome.vue'
  import ToastStack from './ToastStack.vue'
  import { useUserStore } from '@/stores/userStore'
  import { useGlobalStore } from '@/stores/globalStore'
  import { getStaticBundle, resolveStaticAppsList, resolveStaticConfig } from '@/utils/staticBundle'

  const props = defineProps({
    baseUrl: { type: String, default: '' },
  })

  const userStore = useUserStore()
  const globalStore = useGlobalStore()
  const dotAppRef = ref(null)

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
          await fetchApps()
          if (activeAppId.value) {
            await dotAppRef.value?.reloadFromDisk()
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

  function isEditableElement(el) {
    if (!el || typeof el !== 'object') return false
    const tag = el.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
    if (el.isContentEditable) return true
    if (el.getAttribute?.('contenteditable') === 'true') return true
    return false
  }

  function onGlobalKeydown(e) {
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
    window.addEventListener('keydown', onGlobalKeydown)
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
  })
</script>

<style scoped>
  .dot-shell-root {
    display: flex;
    width: 100vw;
    height: 100vh;
    overflow: hidden;
    background: hsl(var(--background, 0 0% 100%));
    color: hsl(var(--foreground, 24 10% 10%));
    font-family: Inter, system-ui, -apple-system, sans-serif;
  }

  .dot-shell-backdrop {
    position: fixed;
    inset: 0;
    z-index: 40;
    background: rgba(12, 10, 9, 0.42);
    backdrop-filter: blur(2px);
  }

  .dot-shell-sidebar {
    width: 224px;
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    border-right: 1px solid hsl(var(--border, 20 5.9% 90%));
    background: hsl(var(--sidebar, 40 20% 98%));
    transition: width 0.16s ease, transform 0.2s ease, opacity 0.14s ease;
    overflow: hidden;
  }

  .dot-shell-root.dark .dot-shell-sidebar {
    background: #141210;
    border-right-color: rgba(255, 255, 255, 0.08);
  }

  .dot-shell-sidebar--collapsed {
    width: 0;
    border-right-color: transparent;
    opacity: 0;
    pointer-events: none;
  }

  .dot-shell-sidebar--mobile {
    position: fixed;
    top: 0;
    left: 0;
    bottom: 0;
    z-index: 50;
    width: 248px;
    box-shadow: 0 20px 50px rgba(0, 0, 0, 0.28);
  }

  .dot-shell-sidebar--mobile.dot-shell-sidebar--collapsed {
    width: 248px;
    transform: translateX(-100%);
    opacity: 0;
  }

  .dot-shell-brand {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    height: 48px;
    padding: 0 0.75rem 0 0.9rem;
    flex-shrink: 0;
  }

  .dot-shell-brand-name {
    font-size: 0.875rem;
    font-weight: 600;
    letter-spacing: -0.012em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .dot-shell-glyph-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 1.65rem;
    height: 1.65rem;
    border: none;
    border-radius: 0.35rem;
    background: transparent;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    font-size: 1rem;
    line-height: 1;
    cursor: pointer;
    flex-shrink: 0;
    transition: background 0.12s ease, color 0.12s ease;
  }

  .dot-shell-glyph-btn:hover {
    background: hsl(var(--accent, 60 4.8% 95.9%));
    color: hsl(var(--foreground, 24 10% 10%));
  }

  .dot-shell-root.dark .dot-shell-glyph-btn:hover {
    background: rgba(255, 255, 255, 0.08);
    color: #fafaf9;
  }

  .dot-shell-gallery-nav {
    padding: 0.25rem 0.6rem 0.25rem;
    flex-shrink: 0;
  }

  .dot-shell-gallery-btn {
    width: 100%;
    display: flex;
    align-items: center;
    padding: 0.42rem 0.6rem;
    border: none;
    border-radius: 0.4rem;
    background: transparent;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    font-size: 0.8125rem;
    font-weight: 500;
    text-align: left;
    cursor: pointer;
    transition: background 0.12s ease, color 0.12s ease;
  }

  .dot-shell-gallery-btn:hover {
    background: hsl(var(--accent, 60 4.8% 95.9%));
    color: hsl(var(--foreground, 24 10% 10%));
  }

  .dot-shell-root.dark .dot-shell-gallery-btn:hover {
    background: rgba(255, 255, 255, 0.06);
    color: #fafaf9;
  }

  .dot-shell-gallery-btn--active {
    background: hsl(var(--accent, 60 4.8% 95.9%));
    color: hsl(var(--foreground, 24 10% 10%));
    font-weight: 560;
  }

  .dot-shell-root.dark .dot-shell-gallery-btn--active {
    background: rgba(255, 255, 255, 0.09);
    color: #fafaf9;
  }

  .dot-shell-nav {
    flex: 1;
    overflow-y: auto;
    padding: 0.25rem 0.6rem 1rem;
  }

  .dot-shell-nav-empty {
    padding: 1.5rem 0.6rem;
    text-align: center;
    font-size: 0.78rem;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.5rem;
  }

  .dot-shell-nav-retry {
    padding: 0.22rem 0.6rem;
    border-radius: 0.35rem;
    border: 1px solid hsl(var(--border, 20 5.9% 90%));
    background: transparent;
    color: inherit;
    font-size: 0.74rem;
    cursor: pointer;
  }

  .dot-shell-folder-group {
    margin-bottom: 0.45rem;
  }

  .dot-shell-folder-header {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 0.35rem;
    padding: 0.32rem 0.5rem;
    border: none;
    border-radius: 0.35rem;
    background: transparent;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    font-size: 0.72rem;
    font-weight: 550;
    cursor: pointer;
    text-align: left;
  }

  .dot-shell-folder-header:hover {
    color: hsl(var(--foreground, 24 10% 10%));
  }

  .dot-shell-folder-caret {
    font-size: 0.65rem;
    opacity: 0.7;
  }

  .dot-shell-app-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }

  .dot-shell-app-item {
    display: flex;
    align-items: center;
    padding: 0.4rem 0.6rem;
    border-radius: 0.4rem;
    color: hsl(var(--foreground, 24 10% 10%) / 0.78);
    text-decoration: none;
    font-size: 0.8125rem;
    font-weight: 450;
    transition: background 0.12s ease, color 0.12s ease;
  }

  .dot-shell-app-item:hover {
    background: hsl(var(--accent, 60 4.8% 95.9%));
    color: hsl(var(--foreground, 24 10% 10%));
  }

  .dot-shell-root.dark .dot-shell-app-item {
    color: rgba(250, 250, 249, 0.76);
  }

  .dot-shell-root.dark .dot-shell-app-item:hover {
    background: rgba(255, 255, 255, 0.06);
    color: #fafaf9;
  }

  .dot-shell-app-item--active {
    background: hsl(var(--accent, 60 4.8% 95.9%));
    color: hsl(var(--foreground, 24 10% 10%));
    font-weight: 560;
  }

  .dot-shell-root.dark .dot-shell-app-item--active {
    background: rgba(255, 255, 255, 0.09);
    color: #fafaf9;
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
    height: 48px;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    padding: 0 1rem;
    border-bottom: 1px solid hsl(var(--border, 20 5.9% 90%));
    background: hsl(var(--background, 0 0% 100%));
  }

  .dot-shell-root.dark .dot-shell-topbar {
    border-bottom-color: rgba(255, 255, 255, 0.08);
    background: #11100f;
  }

  .dot-shell-topbar-left,
  .dot-shell-topbar-right {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-width: 0;
  }

  .dot-shell-topbar-right {
    flex-shrink: 0;
  }

  .dot-shell-breadcrumb {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    min-width: 0;
    font-size: 0.85rem;
  }

  .dot-shell-breadcrumb-link {
    border: none;
    background: transparent;
    padding: 0;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    font-size: inherit;
    font-weight: 450;
    cursor: pointer;
    transition: color 0.12s ease;
  }

  .dot-shell-breadcrumb-link:hover {
    color: hsl(var(--foreground, 24 10% 10%));
  }

  .dot-shell-root.dark .dot-shell-breadcrumb-link:hover {
    color: #fafaf9;
  }

  .dot-shell-breadcrumb-folder {
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    white-space: nowrap;
  }

  .dot-shell-breadcrumb-sep {
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    opacity: 0.5;
  }

  .dot-shell-app-title {
    font-weight: 560;
    letter-spacing: -0.01em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .dot-shell-meta-label {
    font-size: 0.74rem;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    opacity: 0.78;
    white-space: nowrap;
    margin-left: 0.25rem;
  }

  .dot-shell-reloaded-label {
    font-size: 0.72rem;
    color: #059669;
    white-space: nowrap;
  }

  .dot-shell-root.dark .dot-shell-reloaded-label {
    color: #34d399;
  }

  .dot-shell-text-btn {
    display: inline-flex;
    align-items: center;
    height: 1.85rem;
    padding: 0 0.55rem;
    border: none;
    border-radius: 0.375rem;
    background: transparent;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    font-size: 0.8rem;
    font-weight: 500;
    text-decoration: none;
    cursor: pointer;
    white-space: nowrap;
    transition: background 0.12s ease, color 0.12s ease;
  }

  .dot-shell-text-btn:hover:not(:disabled) {
    background: hsl(var(--accent, 60 4.8% 95.9%));
    color: hsl(var(--foreground, 24 10% 10%));
  }

  .dot-shell-root.dark .dot-shell-text-btn:hover:not(:disabled) {
    background: rgba(255, 255, 255, 0.08);
    color: #fafaf9;
  }

  .dot-shell-text-btn:disabled {
    opacity: 0.42;
    cursor: not-allowed;
  }

  .dot-shell-text-btn--strong {
    color: hsl(var(--foreground, 24 10% 10%));
  }

  .dot-shell-root.dark .dot-shell-text-btn--strong {
    color: #fafaf9;
  }

  .dot-shell-viewer-label {
    max-width: 11rem;
    font-size: 0.74rem;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .dot-shell-progress-bar {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    height: 2px;
  }

  /* ── Canvas ── */
  .dot-shell-canvas {
    flex: 1;
    overflow-y: auto;
    min-width: 0;
  }

  .dot-shell-canvas-inner {
    width: 100%;
    max-width: 1280px;
    margin: 0 auto;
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
    border-radius: 0.5rem;
    border: 1px solid hsl(var(--border, 20 5.9% 90%));
    background: hsl(var(--card, 0 0% 100%));
  }

  .dot-shell-root.dark .dot-shell-starter-card {
    border-color: rgba(255, 255, 255, 0.1);
    background: #171513;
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
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
  }

  .dot-shell-btn {
    align-self: flex-start;
    height: 1.95rem;
    padding: 0 0.8rem;
    border-radius: 0.375rem;
    border: 1px solid hsl(var(--border, 20 5.9% 90%));
    background: transparent;
    color: inherit;
    font-size: 0.8rem;
    font-weight: 500;
    cursor: pointer;
  }

  .dot-shell-snippet-block {
    border-radius: 0.45rem;
    border: 1px solid hsl(var(--border, 20 5.9% 90%));
    overflow: hidden;
  }

  .dot-shell-root.dark .dot-shell-snippet-block {
    border-color: rgba(255, 255, 255, 0.1);
  }

  .dot-shell-snippet-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0.35rem 0.65rem;
    font-size: 0.72rem;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    border-bottom: 1px solid hsl(var(--border, 20 5.9% 90%));
  }

  .dot-shell-root.dark .dot-shell-snippet-header {
    border-bottom-color: rgba(255, 255, 255, 0.08);
  }

  .dot-shell-copy-btn {
    border: none;
    background: transparent;
    color: inherit;
    font-size: 0.72rem;
    cursor: pointer;
    padding: 0.1rem 0.3rem;
  }

  .dot-shell-snippet-code {
    margin: 0;
    padding: 0.65rem 0.75rem;
    font-family: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.74rem;
    line-height: 1.5;
    overflow-x: auto;
  }

  @media (max-width: 640px) {
    .dot-shell-hide-mobile,
    .dot-shell-meta-label,
    .dot-shell-viewer-label {
      display: none;
    }
  }

  @media print {
    .dot-shell-sidebar,
    .dot-shell-topbar,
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
