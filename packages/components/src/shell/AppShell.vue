<template>
  <div class="dot-shell-root" :class="{ dark: userStore.isDarkMode }">
    <!-- Mobile backdrop -->
    <div
      v-if="isMobile && !sidebarCollapsed"
      class="dot-shell-backdrop"
      aria-hidden="true"
      @click="sidebarCollapsed = true"
    />

    <!-- Collapsible sidebar (fixed slide-over drawer on mobile) -->
    <aside
      class="dot-shell-sidebar"
      :class="{
        'dot-shell-sidebar--collapsed': sidebarCollapsed,
        'dot-shell-sidebar--mobile': isMobile,
      }"
    >
      <div class="dot-shell-brand">
        <div class="dot-shell-brand-mark">
          <Icon icon="lucide:layout-dashboard" class="h-4 w-4" />
          <span class="dot-shell-brand-name">{{ serverConfig.title || 'Dot Apps' }}</span>
        </div>
        <button
          type="button"
          class="dot-shell-icon-btn"
          aria-label="Collapse sidebar"
          title="Collapse sidebar"
          @click="sidebarCollapsed = true"
        >
          <Icon icon="lucide:panel-left-close" class="h-4 w-4" />
        </button>
      </div>

      <!-- Fuzzy search -->
      <div class="dot-shell-search-wrap">
        <Icon icon="lucide:search" class="dot-shell-search-icon h-3.5 w-3.5" />
        <input
          ref="searchInputRef"
          v-model="searchQuery"
          type="text"
          class="dot-shell-search-input"
          placeholder="Search apps… (/)"
          aria-label="Search apps"
        />
        <button
          v-if="searchQuery"
          type="button"
          class="dot-shell-search-clear"
          aria-label="Clear search"
          @click="searchQuery = ''"
        >
          <Icon icon="lucide:x" class="h-3 w-3" />
        </button>
      </div>

      <!-- Grouped folder & app tree -->
      <nav class="dot-shell-nav" aria-label="Apps">
        <div v-if="loadingApps && !apps.length" class="dot-shell-nav-empty">Loading apps…</div>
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
            <Icon
              :icon="collapsedFolders[group.folder] ? 'lucide:chevron-right' : 'lucide:chevron-down'"
              class="h-3.5 w-3.5 shrink-0 opacity-60"
            />
            <Icon icon="lucide:folder" class="h-3.5 w-3.5 shrink-0 opacity-70" />
            <span class="truncate">{{ group.folder }}</span>
            <span class="dot-shell-folder-count">{{ group.items.length }}</span>
          </button>

          <ul v-show="!group.folder || !collapsedFolders[group.folder]" class="dot-shell-app-list">
            <li v-for="app in group.items" :key="app.id">
              <a
                :href="hrefForApp(app.id)"
                class="dot-shell-app-item"
                :class="{ 'dot-shell-app-item--active': app.id === activeAppId }"
                @click.prevent="selectApp(app.id)"
              >
                <Icon icon="lucide:file-code" class="h-3.5 w-3.5 shrink-0 opacity-60" />
                <span class="truncate">{{ app.title || app.id }}</span>
                <Icon
                  v-if="app.has_lock"
                  icon="lucide:lock"
                  class="dot-shell-app-lock h-3 w-3 shrink-0"
                  title="Zero-LLM replay from sibling .app.lock"
                />
              </a>
            </li>
          </ul>
        </div>
      </nav>

      <!-- Sidebar footer (dev hot-reload status or self-hosted version) -->
      <div class="dot-shell-sidebar-footer">
        <span v-if="serverConfig.dev === true" class="dot-shell-ws-pill" :class="{ 'dot-shell-ws-pill--live': wsConnected }">
          <span class="dot-shell-ws-dot" />
          {{ wsConnected ? 'Hot reload ready' : 'Reconnecting…' }}
        </span>
        <span v-else class="dot-shell-ws-pill">
          Self-hosted<template v-if="serverConfig.version"> · v{{ serverConfig.version }}</template>
        </span>
      </div>
    </aside>

    <!-- Main area -->
    <div class="dot-shell-main">
      <!-- Top bar -->
      <header class="dot-shell-topbar">
        <div class="dot-shell-topbar-left">
          <button
            v-if="sidebarCollapsed"
            type="button"
            class="dot-shell-icon-btn"
            aria-label="Open sidebar"
            title="Open sidebar"
            @click="sidebarCollapsed = false"
          >
            <Icon icon="lucide:panel-left-open" class="h-4 w-4" />
          </button>
          <h1 class="dot-shell-app-title">{{ activeAppTitle || 'Dot Apps' }}</h1>

          <span
            v-if="activeAppHasLock"
            class="dot-shell-lock-pill"
            title="Zero-LLM replay from sibling .app.lock"
          >
            <Icon icon="lucide:lock" class="h-3 w-3 shrink-0" />
            <span class="dot-shell-hide-mobile">Lockfile</span>
          </span>

          <span v-if="justReloaded" class="dot-shell-reloaded-pill">
            <Icon icon="lucide:check" class="h-3 w-3" />
            <span class="dot-shell-hide-mobile">Reloaded</span>
          </span>
        </div>

        <div class="dot-shell-topbar-right">
          <span v-if="freshnessLabel" class="dot-shell-freshness-pill" :title="activeState.dataAsOf || ''">
            {{ freshnessLabel }}
          </span>

          <button
            v-if="activeAppId"
            type="button"
            class="dot-shell-btn"
            :disabled="activeState.streaming"
            title="Refresh data"
            aria-label="Refresh data"
            @click="onManualRefresh"
          >
            <Icon icon="lucide:refresh-cw" class="h-3.5 w-3.5 shrink-0" :class="{ 'animate-spin': activeState.streaming }" />
            <span class="dot-shell-hide-mobile hidden sm:inline">Refresh</span>
          </button>

          <a
            v-if="serverConfig.dot_url"
            :href="serverConfig.dot_url"
            target="_blank"
            rel="noopener noreferrer"
            class="dot-shell-btn dot-shell-btn--primary"
            title="Ask Dot"
            aria-label="Ask Dot"
          >
            <Icon icon="lucide:sparkles" class="h-3.5 w-3.5 shrink-0" />
            <span class="dot-shell-hide-mobile">Ask Dot</span>
            <Icon icon="lucide:external-link" class="dot-shell-hide-mobile h-3 w-3 opacity-75" />
          </a>

          <button
            type="button"
            class="dot-shell-icon-btn"
            :aria-label="userStore.isDarkMode ? 'Switch to light mode' : 'Switch to dark mode'"
            :title="userStore.isDarkMode ? 'Light mode' : 'Dark mode'"
            @click="userStore.toggleDarkMode()"
          >
            <Icon :icon="userStore.isDarkMode ? 'lucide:sun' : 'lucide:moon'" class="h-4 w-4" />
          </button>

          <span v-if="viewerEmail" class="dot-shell-viewer-badge" :title="viewerEmail">
            <Icon icon="lucide:user" class="h-3.5 w-3.5 shrink-0 opacity-70" />
            <span class="truncate">{{ viewerEmail }}</span>
          </span>
        </div>
      </header>

      <!-- Active app canvas -->
      <main class="dot-shell-canvas">
        <DotApp
          v-if="activeAppId"
          ref="dotAppRef"
          :app-id="activeAppId"
          :base-url="baseUrl"
          :sync-url="true"
          :show-dev-overlay="serverConfig.dev === true"
          :show-toasts="false"
          @state-change="onAppStateChange"
        />

        <div v-else-if="!loadingApps" class="dot-shell-empty-state">
          <div class="dot-shell-starter-card">
            <div class="dot-shell-starter-head">
              <Icon icon="lucide:layout-dashboard" class="h-8 w-8 opacity-40" />
              <h2 class="text-base font-semibold">No apps yet</h2>
              <p class="max-w-md text-center text-sm opacity-65">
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
                  <Icon :icon="copiedKey === 'cli' ? 'lucide:check' : 'lucide:copy'" class="h-3.5 w-3.5" />
                  <span>{{ copiedKey === 'cli' ? 'Copied' : 'Copy' }}</span>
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
                  <Icon :icon="copiedKey === 'app' ? 'lucide:check' : 'lucide:copy'" class="h-3.5 w-3.5" />
                  <span>{{ copiedKey === 'app' ? 'Copied' : 'Copy' }}</span>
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
  import { Icon } from '@iconify/vue'
  import DotApp from './DotApp.vue'
  import ToastStack from './ToastStack.vue'
  import { useUserStore } from '@/stores/userStore'

  const props = defineProps({
    baseUrl: { type: String, default: '' },
  })

  const userStore = useUserStore()
  const dotAppRef = ref(null)
  const searchInputRef = ref(null)

  const mobileMql =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 768px)')
      : null
  const isMobile = ref(Boolean(mobileMql?.matches))
  const sidebarCollapsed = ref(isMobile.value)
  const searchQuery = ref('')
  const collapsedFolders = ref({})
  const apps = ref([])
  const loadingApps = ref(true)
  const serverConfig = ref({})
  const activeAppId = ref(null)
  const activeState = ref({
    title: '',
    hasLock: false,
    streaming: false,
    loadingShell: false,
    dataAsOf: null,
    parseErrors: [],
  })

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

  const activeAppHasLock = computed(() => Boolean(activeApp.value?.has_lock || activeState.value.hasLock))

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
    const p = String(app.path || app.id || '')
    const parts = p.split('/').filter(Boolean)
    return parts.length > 1 ? parts.slice(0, -1).join('/') : ''
  }

  const filteredGroups = computed(() => {
    const q = searchQuery.value
    const matched = apps.value.filter(app => {
      const hay = `${app.title || ''} ${app.id || ''} ${app.path || ''} ${app.description || ''}`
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
        return a.localeCompare(b)
      })
      .map(([folder, items]) => ({
        folder,
        items: items.sort((a, b) => (a.title || a.id).localeCompare(b.title || b.id)),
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

  function selectApp(id, { pushHistory = true } = {}) {
    if (!id) return
    const changed = activeAppId.value !== id
    activeAppId.value = id
    if (isMobile.value) {
      sidebarCollapsed.value = true
    }
    if (pushHistory && typeof window !== 'undefined' && window.history?.pushState) {
      const target = hrefForApp(id)
      if (window.location.pathname !== target) {
        window.history.pushState({ appId: id }, '', target)
      }
    }
    if (!changed) {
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
    dotAppRef.value?.refresh({ forceRefresh: true })
  }

  async function fetchApps() {
    loadingApps.value = true
    try {
      const res = await fetch(`${trimmedBase.value}/api/apps`, { credentials: 'same-origin' })
      if (!res.ok) return
      const payload = await res.json()
      const list = Array.isArray(payload) ? payload : Array.isArray(payload?.apps) ? payload.apps : []
      apps.value = list
      const fromUrl = parseAppIdFromUrl()
      if (fromUrl) {
        activeAppId.value = fromUrl
      } else if (!activeAppId.value && list.length > 0) {
        selectApp(list[0].id, { pushHistory: true })
      }
    } catch {
      /* ignore network hiccups on startup */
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
    if (id && id !== activeAppId.value) {
      activeAppId.value = id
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

  function onGlobalKeydown(e) {
    if (
      e.key === '/' &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)
    ) {
      e.preventDefault()
      sidebarCollapsed.value = false
      searchInputRef.value?.focus()
    }
  }

  onMounted(async () => {
    window.addEventListener('popstate', onPopState)
    window.addEventListener('keydown', onGlobalKeydown)
    mobileMql?.addEventListener?.('change', onMobileChange)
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
    background: rgba(0, 0, 0, 0.45);
    backdrop-filter: blur(2px);
  }

  .dot-shell-sidebar {
    width: 15.5rem;
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    border-right: 1px solid hsl(var(--border, 20 5.9% 90%));
    background: hsl(var(--muted, 60 4.8% 95.9%) / 0.45);
    transition: width 0.18s ease, transform 0.18s ease, opacity 0.18s ease;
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
    width: min(17rem, 85vw);
    background: hsl(var(--background, 0 0% 100%));
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.22);
    transform: translateX(0);
  }

  .dot-shell-sidebar--mobile.dot-shell-sidebar--collapsed {
    width: min(17rem, 85vw);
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
      width: min(17rem, 85vw);
      background: hsl(var(--background, 0 0% 100%));
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.22);
    }

    .dot-shell-sidebar--collapsed {
      width: min(17rem, 85vw);
      transform: translateX(-100%);
      opacity: 0;
      pointer-events: none;
    }
  }

  .dot-shell-brand {
    display: flex;
    align-items: center;
    justify-content: space-between;
    height: 3.25rem;
    padding: 0 0.75rem 0 1rem;
    border-bottom: 1px solid hsl(var(--border, 20 5.9% 90%));
    flex-shrink: 0;
  }

  .dot-shell-brand-mark {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-width: 0;
    font-weight: 600;
    font-size: 0.875rem;
  }

  .dot-shell-brand-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .dot-shell-search-wrap {
    position: relative;
    padding: 0.625rem 0.75rem;
    flex-shrink: 0;
  }

  .dot-shell-search-icon {
    position: absolute;
    left: 1.3rem;
    top: 50%;
    transform: translateY(-50%);
    opacity: 0.5;
    pointer-events: none;
  }

  .dot-shell-search-input {
    width: 100%;
    height: 2rem;
    padding: 0 1.75rem 0 2rem;
    border-radius: 0.45rem;
    border: 1px solid hsl(var(--border, 20 5.9% 90%));
    background: hsl(var(--background, 0 0% 100%));
    color: inherit;
    font-size: 0.78rem;
    outline: none;
  }

  .dot-shell-search-input:focus {
    border-color: hsl(var(--primary, 38 92% 50%));
  }

  .dot-shell-search-clear {
    position: absolute;
    right: 1.15rem;
    top: 50%;
    transform: translateY(-50%);
    border: none;
    background: transparent;
    color: inherit;
    opacity: 0.5;
    cursor: pointer;
    padding: 0.15rem;
  }

  .dot-shell-nav {
    flex: 1;
    overflow-y: auto;
    padding: 0.25rem 0.5rem 0.75rem;
  }

  .dot-shell-nav-empty {
    padding: 1.5rem 0.75rem;
    text-align: center;
    font-size: 0.78rem;
    opacity: 0.55;
  }

  .dot-shell-folder-group {
    margin-bottom: 0.35rem;
  }

  .dot-shell-folder-header {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 0.4rem;
    padding: 0.35rem 0.5rem;
    border-radius: 0.375rem;
    border: none;
    background: transparent;
    color: inherit;
    font-size: 0.75rem;
    font-weight: 600;
    opacity: 0.75;
    cursor: pointer;
    text-align: left;
  }

  .dot-shell-folder-header:hover {
    background: hsl(var(--accent, 60 4.8% 95.9%));
    opacity: 1;
  }

  .dot-shell-folder-count {
    margin-left: auto;
    font-size: 0.68rem;
    opacity: 0.6;
  }

  .dot-shell-app-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.125rem;
  }

  .dot-shell-app-item {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.42rem 0.6rem;
    border-radius: 0.425rem;
    font-size: 0.8125rem;
    color: inherit;
    text-decoration: none;
    transition: background 0.12s ease;
  }

  .dot-shell-app-item:hover {
    background: hsl(var(--accent, 60 4.8% 95.9%));
  }

  .dot-shell-app-item--active {
    background: hsl(var(--accent, 60 4.8% 95.9%));
    font-weight: 600;
  }

  .dot-shell-app-lock {
    margin-left: auto;
    opacity: 0.55;
  }

  .dot-shell-sidebar-footer {
    padding: 0.6rem 0.875rem;
    border-top: 1px solid hsl(var(--border, 20 5.9% 90%));
    flex-shrink: 0;
  }

  .dot-shell-ws-pill {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    font-size: 0.7rem;
    opacity: 0.6;
  }

  .dot-shell-ws-dot {
    width: 0.45rem;
    height: 0.45rem;
    border-radius: 9999px;
    background: #a8a29e;
  }

  .dot-shell-ws-pill--live .dot-shell-ws-dot {
    background: #10b981;
  }

  .dot-shell-main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .dot-shell-topbar {
    height: 3.25rem;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    padding: 0 1rem;
    border-bottom: 1px solid hsl(var(--border, 20 5.9% 90%));
    background: hsl(var(--background, 0 0% 100%));
  }

  .dot-shell-topbar-left {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-width: 0;
    flex: 1;
    overflow: hidden;
  }

  .dot-shell-topbar-right {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    flex-shrink: 0;
  }

  .dot-shell-app-title {
    margin: 0;
    min-width: 0;
    font-size: 0.9375rem;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .dot-shell-lock-pill {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    padding: 0.15rem 0.5rem;
    border-radius: 9999px;
    border: 1px solid hsl(var(--border, 20 5.9% 90%));
    background: hsl(var(--muted, 60 4.8% 95.9%));
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    font-size: 0.7rem;
    font-weight: 600;
    white-space: nowrap;
    flex-shrink: 0;
  }

  .dot-shell-reloaded-pill {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    padding: 0.15rem 0.5rem;
    border-radius: 9999px;
    background: rgba(16, 185, 129, 0.14);
    color: #059669;
    font-size: 0.7rem;
    font-weight: 600;
    flex-shrink: 0;
  }

  :global(.dark) .dot-shell-reloaded-pill {
    color: #34d399;
  }

  .dot-shell-freshness-pill {
    font-size: 0.72rem;
    padding: 0.2rem 0.55rem;
    border-radius: 9999px;
    background: hsl(var(--muted, 60 4.8% 95.9%));
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    white-space: nowrap;
  }

  .dot-shell-btn {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    height: 2rem;
    padding: 0 0.65rem;
    border-radius: 0.425rem;
    border: 1px solid hsl(var(--border, 20 5.9% 90%));
    background: transparent;
    color: inherit;
    font-size: 0.78rem;
    font-weight: 500;
    text-decoration: none;
    cursor: pointer;
    transition: background 0.12s ease;
    white-space: nowrap;
  }

  .dot-shell-btn:hover:not(:disabled) {
    background: hsl(var(--accent, 60 4.8% 95.9%));
  }

  .dot-shell-btn:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }

  .dot-shell-btn--primary {
    border-color: transparent;
    background: hsl(var(--primary, 38 92% 50%));
    color: hsl(var(--primary-foreground, 0 0% 100%));
  }

  .dot-shell-btn--primary:hover {
    opacity: 0.92;
    background: hsl(var(--primary, 38 92% 50%));
  }

  .dot-shell-icon-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 2rem;
    height: 2rem;
    border-radius: 0.425rem;
    border: none;
    background: transparent;
    color: inherit;
    cursor: pointer;
    flex-shrink: 0;
  }

  .dot-shell-icon-btn:hover {
    background: hsl(var(--accent, 60 4.8% 95.9%));
  }

  .dot-shell-viewer-badge {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    max-width: 12rem;
    height: 2rem;
    padding: 0 0.6rem;
    border-radius: 9999px;
    border: 1px solid hsl(var(--border, 20 5.9% 90%));
    font-size: 0.72rem;
    opacity: 0.85;
  }

  .dot-shell-canvas {
    flex: 1;
    overflow-y: auto;
    padding: 0;
    background: hsl(var(--background, 0 0% 100%));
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
    gap: 0.4rem;
  }

  .dot-shell-snippet-block {
    border-radius: 0.625rem;
    border: 1px solid hsl(var(--border, 20 5.9% 90%));
    background: hsl(var(--muted, 60 4.8% 95.9%) / 0.55);
    overflow: hidden;
  }

  .dot-shell-snippet-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0.45rem 0.75rem;
    border-bottom: 1px solid hsl(var(--border, 20 5.9% 90%));
    font-size: 0.72rem;
    font-weight: 600;
    opacity: 0.75;
  }

  .dot-shell-copy-btn {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    padding: 0.2rem 0.5rem;
    border-radius: 0.35rem;
    border: 1px solid hsl(var(--border, 20 5.9% 90%));
    background: hsl(var(--background, 0 0% 100%));
    color: inherit;
    font-size: 0.7rem;
    font-weight: 500;
    cursor: pointer;
  }

  .dot-shell-copy-btn:hover {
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

  @media (max-width: 640px) {
    .dot-shell-topbar {
      gap: 6px;
      padding: 0 10px;
    }

    .dot-shell-topbar-left,
    .dot-shell-topbar-right {
      gap: 0.35rem;
    }

    .dot-shell-freshness-pill,
    .dot-shell-hide-mobile,
    .dot-shell-viewer-badge {
      display: none;
    }

    .dot-shell-btn {
      padding: 0 0.5rem;
    }

    .dot-shell-lock-pill {
      padding: 0.2rem 0.35rem;
    }
  }
</style>
