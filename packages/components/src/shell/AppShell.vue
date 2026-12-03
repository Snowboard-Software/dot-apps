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
        <div class="dot-shell-brand-mark">
          <Icon icon="lucide:layout-dashboard" class="h-4 w-4" />
          <span class="dot-shell-brand-name">{{ serverConfig.title || 'Dot Apps' }}</span>
        </div>
        <button
          type="button"
          class="dot-shell-icon-btn"
          aria-label="Collapse sidebar"
          title="Collapse sidebar ([)"
          @click="sidebarCollapsed = true"
        >
          <Icon icon="lucide:panel-left-close" class="h-4 w-4" />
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
          <Icon icon="lucide:layout-grid" class="h-3.5 w-3.5 shrink-0 opacity-75" />
          <span class="truncate">Gallery</span>
          <span class="dot-shell-folder-count">{{ apps.length }}</span>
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
          @input="onSearchInput"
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
                :data-app-id="app.id"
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

      <!-- Sidebar footer (status + shortcut hints) -->
      <div class="dot-shell-sidebar-footer">
        <span v-if="isStaticMode" class="dot-shell-ws-pill">
          <span class="truncate">Static snapshot</span>
        </span>
        <span
          v-else-if="serverConfig.dev === true"
          class="dot-shell-ws-pill"
          :class="{ 'dot-shell-ws-pill--live': wsConnected }"
        >
          <span class="dot-shell-ws-dot" />
          <span class="truncate">{{ wsConnected ? 'Hot reload ready' : 'Reconnecting…' }}</span>
        </span>
        <span v-else class="dot-shell-ws-pill">
          <span class="truncate">
            Self-hosted<template v-if="serverConfig.version"> · v{{ serverConfig.version }}</template>
          </span>
        </span>

        <div class="dot-shell-footer-hints">
          <button
            type="button"
            class="dot-shell-kbd-btn"
            title="Command palette (⌘K)"
            aria-label="Open command palette"
            @click="openCommandPalette"
          >
            ⌘K
          </button>
          <button
            type="button"
            class="dot-shell-kbd-btn"
            title="Keyboard shortcuts (?)"
            aria-label="Show keyboard shortcuts"
            @click="shortcutsModalOpen = true"
          >
            ?
          </button>
        </div>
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
            class="dot-shell-icon-btn"
            aria-label="Open sidebar"
            title="Open sidebar ([)"
            @click="sidebarCollapsed = false"
          >
            <Icon icon="lucide:panel-left-open" class="h-4 w-4" />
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
            class="dot-shell-static-pill"
            data-test="static-snapshot-pill"
            :title="staticExportedTooltip"
          >
            <Icon icon="lucide:archive" class="h-3 w-3 shrink-0" />
            <span>Static snapshot</span>
          </span>

          <span
            v-if="!isStaticMode && activeAppHasLock"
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
          <!-- Clickable Query Telemetry pill -->
          <button
            v-if="telemetryPill"
            type="button"
            class="dot-shell-telemetry-pill"
            :class="{ 'dot-shell-telemetry-pill--error': telemetryPill.isError }"
            data-test="query-telemetry-pill"
            title="Open Query Inspector (I)"
            aria-label="Open Query Inspector"
            @click="inspectorOpen = true"
          >
            <Icon
              :icon="telemetryPill.isError ? 'lucide:alert-circle' : 'lucide:activity'"
              class="h-3 w-3 shrink-0"
            />
            <span>{{ telemetryPill.label }}</span>
          </button>

          <span v-if="freshnessLabel" class="dot-shell-freshness-pill" :title="activeState.dataAsOf || ''">
            {{ freshnessLabel }}
          </span>

          <button
            v-if="activeAppId && !isStaticMode"
            type="button"
            class="dot-shell-btn"
            :disabled="activeState.streaming"
            title="Rerun app (R)"
            aria-label="Refresh data"
            @click="onManualRefresh"
          >
            <Icon
              icon="lucide:refresh-cw"
              class="h-3.5 w-3.5 shrink-0"
              :class="{ 'animate-spin': activeState.streaming }"
            />
            <span class="dot-shell-hide-mobile hidden sm:inline">Refresh</span>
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
            <Icon icon="lucide:sparkles" class="dot-shell-ask-icon h-3.5 w-3.5 shrink-0" />
            <span class="dot-shell-hide-mobile">Ask Dot</span>
            <Icon icon="lucide:external-link" class="dot-shell-hide-mobile h-3 w-3 opacity-60" />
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

          <!-- Streamlit-style ⋮ App Menu -->
          <div ref="appMenuWrapRef" class="dot-shell-menu-wrap">
            <button
              type="button"
              class="dot-shell-icon-btn"
              data-test="app-menu-btn"
              aria-label="App menu"
              aria-haspopup="menu"
              :aria-expanded="String(appMenuOpen)"
              title="App menu"
              @click="appMenuOpen = !appMenuOpen"
            >
              <Icon icon="lucide:more-vertical" class="h-4 w-4" />
            </button>

            <div v-if="appMenuOpen" class="dot-shell-menu-dropdown" role="menu" data-test="app-menu-dropdown">
              <template v-if="!isStaticMode">
                <button
                  type="button"
                  class="dot-shell-menu-item"
                  role="menuitem"
                  data-test="menu-rerun"
                  :disabled="!activeAppId || activeState.streaming"
                  @click="runMenuAction(onManualRefresh)"
                >
                  <Icon icon="lucide:refresh-cw" class="h-3.5 w-3.5 shrink-0 opacity-75" />
                  <span class="flex-1">Rerun app</span>
                  <kbd class="dot-shell-menu-kbd">R</kbd>
                </button>

                <button
                  type="button"
                  class="dot-shell-menu-item"
                  role="menuitem"
                  data-test="menu-clear-cache"
                  @click="runMenuAction(onClearCacheAndRerun)"
                >
                  <Icon icon="lucide:trash-2" class="h-3.5 w-3.5 shrink-0 opacity-75" />
                  <span class="flex-1">Clear cache &amp; rerun</span>
                  <kbd class="dot-shell-menu-kbd">C</kbd>
                </button>

                <button
                  type="button"
                  class="dot-shell-menu-item"
                  role="menuitem"
                  data-test="menu-copy-link"
                  @click="runMenuAction(onCopyShareLink)"
                >
                  <Icon icon="lucide:link" class="h-3.5 w-3.5 shrink-0 opacity-75" />
                  <span class="flex-1">Copy share link</span>
                </button>

                <a
                  v-if="serverConfig.dot_url"
                  :href="deployDotHref"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="dot-shell-menu-item"
                  role="menuitem"
                  data-test="menu-deploy-dot"
                  @click="appMenuOpen = false"
                >
                  <Icon icon="lucide:cloud-upload" class="h-3.5 w-3.5 shrink-0 opacity-75" />
                  <span class="flex-1">Deploy to Dot Cloud</span>
                  <Icon icon="lucide:external-link" class="h-3 w-3 shrink-0 opacity-50" />
                </a>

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
                <Icon
                  :icon="wideMode ? 'lucide:minimize-2' : 'lucide:maximize-2'"
                  class="h-3.5 w-3.5 shrink-0 opacity-75"
                />
                <span class="flex-1">Wide mode</span>
                <span class="dot-shell-switch" :class="{ 'dot-shell-switch--on': wideMode }" aria-hidden="true">
                  <span class="dot-shell-switch-thumb" />
                </span>
              </button>

              <button
                type="button"
                class="dot-shell-menu-item"
                role="menuitem"
                data-test="menu-query-inspector"
                @click="runMenuAction(() => (inspectorOpen = true))"
              >
                <Icon icon="lucide:activity" class="h-3.5 w-3.5 shrink-0 opacity-75" />
                <span class="flex-1">Query Inspector</span>
                <kbd class="dot-shell-menu-kbd">I</kbd>
              </button>

              <button
                type="button"
                class="dot-shell-menu-item"
                role="menuitem"
                data-test="menu-print"
                @click="runMenuAction(onPrintPdf)"
              >
                <Icon icon="lucide:printer" class="h-3.5 w-3.5 shrink-0 opacity-75" />
                <span class="flex-1">Print / Save PDF</span>
              </button>

              <div class="dot-shell-menu-sep" role="separator" />

              <button
                type="button"
                class="dot-shell-menu-item"
                role="menuitem"
                data-test="menu-shortcuts"
                @click="runMenuAction(() => (shortcutsModalOpen = true))"
              >
                <Icon icon="lucide:keyboard" class="h-3.5 w-3.5 shrink-0 opacity-75" />
                <span class="flex-1">Keyboard shortcuts</span>
                <kbd class="dot-shell-menu-kbd">?</kbd>
              </button>

              <button
                type="button"
                class="dot-shell-menu-item"
                role="menuitem"
                data-test="menu-about"
                @click="runMenuAction(() => (aboutModalOpen = true))"
              >
                <Icon icon="lucide:info" class="h-3.5 w-3.5 shrink-0 opacity-75" />
                <span class="flex-1">About Dot Apps</span>
              </button>
            </div>
          </div>

          <span v-if="viewerEmail" class="dot-shell-viewer-badge" :title="viewerEmail">
            <Icon icon="lucide:user" class="h-3.5 w-3.5 shrink-0 opacity-70" />
            <span class="truncate">{{ viewerEmail }}</span>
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
              <Icon icon="lucide:alert-triangle" class="h-8 w-8 text-red-500" />
              <h2 class="text-base font-semibold">Unable to load apps</h2>
              <p class="max-w-md text-center text-sm opacity-75">
                {{ appsLoadError }}
              </p>
              <button
                type="button"
                class="dot-shell-btn dot-shell-btn--primary mt-2"
                data-test="apps-retry-btn"
                @click="fetchApps"
              >
                <Icon icon="lucide:refresh-cw" class="h-3.5 w-3.5 shrink-0" />
                <span>Retry</span>
              </button>
            </div>
          </div>
        </div>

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

    <!-- ⌘K Command Palette Modal -->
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
            <Icon icon="lucide:search" class="h-4 w-4 shrink-0 opacity-55" />
            <input
              ref="paletteInputRef"
              v-model="paletteQuery"
              type="text"
              class="dot-shell-palette-input"
              placeholder="Jump to app or run a command…"
              aria-label="Search apps and commands"
              data-test="command-palette-input"
            />
            <kbd class="dot-shell-menu-kbd">Esc</kbd>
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
                  <Icon :icon="item.icon" class="h-3.5 w-3.5 shrink-0 opacity-70" />
                  <span class="dot-shell-palette-item-label">{{ item.label }}</span>
                  <span v-if="item.hint" class="dot-shell-palette-item-hint">{{ item.hint }}</span>
                  <kbd v-if="item.shortcut" class="dot-shell-menu-kbd">{{ item.shortcut }}</kbd>
                </button>
              </div>
              <div v-if="sIdx === 0 && section.items.length && paletteSections[1]?.items.length" class="dot-shell-menu-sep" />
            </template>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- Keyboard Shortcuts Modal -->
    <Teleport to="body">
      <div
        v-if="shortcutsModalOpen"
        class="dot-shell-modal-backdrop"
        :class="{ dark: userStore.isDarkMode }"
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcuts"
        data-test="shortcuts-modal"
        @click.self="shortcutsModalOpen = false"
      >
        <div class="dot-shell-dialog-panel">
          <div class="dot-shell-dialog-header">
            <div class="dot-shell-dialog-title-row">
              <Icon icon="lucide:keyboard" class="h-4 w-4 opacity-75" />
              <h2 class="dot-shell-dialog-title">Keyboard shortcuts</h2>
            </div>
            <button
              type="button"
              class="dot-shell-icon-btn"
              aria-label="Close shortcuts"
              @click="shortcutsModalOpen = false"
            >
              <Icon icon="lucide:x" class="h-4 w-4" />
            </button>
          </div>
          <div class="dot-shell-shortcuts-grid">
            <div v-for="sc in shortcutList" :key="sc.keys" class="dot-shell-shortcut-row">
              <span class="dot-shell-shortcut-desc">{{ sc.label }}</span>
              <kbd class="dot-shell-shortcut-kbd">{{ sc.keys }}</kbd>
            </div>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- About Dot Apps Modal -->
    <Teleport to="body">
      <div
        v-if="aboutModalOpen"
        class="dot-shell-modal-backdrop"
        :class="{ dark: userStore.isDarkMode }"
        role="dialog"
        aria-modal="true"
        aria-label="About Dot Apps"
        data-test="about-modal"
        @click.self="aboutModalOpen = false"
      >
        <div class="dot-shell-dialog-panel">
          <div class="dot-shell-dialog-header">
            <div class="dot-shell-dialog-title-row">
              <Icon icon="lucide:layout-dashboard" class="h-4 w-4 opacity-75" />
              <h2 class="dot-shell-dialog-title">About Dot Apps</h2>
            </div>
            <button
              type="button"
              class="dot-shell-icon-btn"
              aria-label="Close About dialog"
              @click="aboutModalOpen = false"
            >
              <Icon icon="lucide:x" class="h-4 w-4" />
            </button>
          </div>
          <div class="dot-shell-about-body">
            <p class="dot-shell-about-lead">
              Single-file <code>.app</code> analytics apps powered by Malloy, SQL, and sandboxed Python.
            </p>
            <dl class="dot-shell-about-meta">
              <div class="dot-shell-about-row">
                <dt>Version</dt>
                <dd>{{ serverConfig.version ? `v${serverConfig.version}` : 'dev' }}</dd>
              </div>
              <div class="dot-shell-about-row">
                <dt>Runtime mode</dt>
                <dd>
                  {{
                    isStaticMode
                      ? 'Static snapshot (offline)'
                      : serverConfig.dev === true
                        ? 'Development (hot reload)'
                        : 'Production (self-hosted)'
                  }}
                </dd>
              </div>
              <div class="dot-shell-about-row">
                <dt>Python sandbox</dt>
                <dd>{{ serverConfig.python_sandbox || 'subprocess' }}</dd>
              </div>
              <div class="dot-shell-about-row">
                <dt>License</dt>
                <dd>Apache 2.0 Open Source</dd>
              </div>
            </dl>
          </div>
        </div>
      </div>
    </Teleport>

    <ToastStack />
  </div>
</template>

<script setup>
  import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
  import { Icon } from '@iconify/vue'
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
    if (!t || t.toLowerCase() === 'dot apps') return 'Dot Apps Gallery'
    return t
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
  const shortcutsModalOpen = ref(false)
  const aboutModalOpen = ref(false)
  const paletteQuery = ref('')
  const paletteIndex = ref(0)

  const shortcutList = [
    { keys: '⌘K / Ctrl+K', label: 'Open command palette' },
    { keys: '/', label: 'Focus sidebar app search' },
    { keys: '[', label: 'Toggle sidebar' },
    { keys: 'R', label: 'Rerun active app' },
    { keys: 'C', label: 'Clear cache & rerun' },
    { keys: 'I', label: 'Toggle Query Inspector' },
    { keys: '?', label: 'Show keyboard shortcuts' },
    { keys: 'Esc', label: 'Close dialog, drawer, or menu' },
  ]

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

  const activeAppHasLock = computed(() => Boolean(activeApp.value?.has_lock || activeState.value.hasLock))

  const deployDotHref = computed(() => {
    const rawUrl = serverConfig.value?.dot_url
    return rawUrl ? String(rawUrl).replace(/\/+$/, '') : ''
  })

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
      globalStore.notify.success('Share link copied')
    } catch {
      globalStore.notify.error('Could not copy share link')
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

  // Command Palette items
  const commandDefinitions = computed(() => [
    ...(hasGallery.value
      ? [
          {
            key: 'cmd-open-gallery',
            label: 'Open Gallery',
            icon: 'lucide:layout-grid',
            run: () => openGallery(),
          },
        ]
      : []),
    ...(!isStaticMode.value
      ? [
          {
            key: 'cmd-rerun',
            label: 'Rerun app',
            icon: 'lucide:refresh-cw',
            shortcut: 'R',
            run: onManualRefresh,
          },
          {
            key: 'cmd-clear-cache',
            label: 'Clear cache & rerun',
            icon: 'lucide:trash-2',
            shortcut: 'C',
            run: onClearCacheAndRerun,
          },
          ...(serverConfig.value?.dot_url
            ? [
                {
                  key: 'cmd-deploy-dot',
                  label: 'Deploy to Dot Cloud',
                  icon: 'lucide:cloud-upload',
                  run: () => {
                    if (typeof window !== 'undefined' && deployDotHref.value) {
                      window.open(deployDotHref.value, '_blank', 'noopener,noreferrer')
                    }
                  },
                },
              ]
            : []),
        ]
      : []),
    {
      key: 'cmd-dark-mode',
      label: userStore.isDarkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode',
      icon: userStore.isDarkMode ? 'lucide:sun' : 'lucide:moon',
      run: () => userStore.toggleDarkMode(),
    },
    {
      key: 'cmd-wide-mode',
      label: wideMode.value ? 'Disable Wide Mode' : 'Enable Wide Mode',
      icon: wideMode.value ? 'lucide:minimize-2' : 'lucide:maximize-2',
      run: toggleWideMode,
    },
    {
      key: 'cmd-copy-link',
      label: 'Copy share link',
      icon: 'lucide:link',
      run: onCopyShareLink,
    },
    {
      key: 'cmd-inspector',
      label: 'Open Query Inspector',
      icon: 'lucide:activity',
      shortcut: 'I',
      run: () => {
        inspectorOpen.value = true
      },
    },
    {
      key: 'cmd-print',
      label: 'Print / Save PDF',
      icon: 'lucide:printer',
      run: onPrintPdf,
    },
    {
      key: 'cmd-shortcuts',
      label: 'Show Keyboard Shortcuts',
      icon: 'lucide:keyboard',
      shortcut: '?',
      run: () => {
        shortcutsModalOpen.value = true
      },
    },
    {
      key: 'cmd-about',
      label: 'About Dot Apps',
      icon: 'lucide:info',
      run: () => {
        aboutModalOpen.value = true
      },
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
        icon: app.has_lock ? 'lucide:lock' : 'lucide:file-code',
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
    shortcutsModalOpen.value = false
    aboutModalOpen.value = false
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
    // ⌘K / Ctrl+K always toggles Command Palette
    if ((e.metaKey || e.ctrlKey) && !e.altKey && String(e.key).toLowerCase() === 'k') {
      e.preventDefault()
      if (commandPaletteOpen.value) closeCommandPalette()
      else openCommandPalette()
      return
    }

    // Escape always closes active modal / menu / drawer
    if (e.key === 'Escape') {
      if (commandPaletteOpen.value) {
        e.preventDefault()
        closeCommandPalette()
      } else if (shortcutsModalOpen.value) {
        e.preventDefault()
        shortcutsModalOpen.value = false
      } else if (aboutModalOpen.value) {
        e.preventDefault()
        aboutModalOpen.value = false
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

    if (e.key === '?') {
      e.preventDefault()
      commandPaletteOpen.value = false
      aboutModalOpen.value = false
      appMenuOpen.value = false
      shortcutsModalOpen.value = !shortcutsModalOpen.value
      return
    }

    if (commandPaletteOpen.value || shortcutsModalOpen.value || aboutModalOpen.value) return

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

  .dot-shell-gallery-nav {
    padding: 0.55rem 0.5rem 0;
    flex-shrink: 0;
  }

  .dot-shell-gallery-btn {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.44rem 0.6rem;
    border-radius: 0.425rem;
    border: none;
    background: transparent;
    color: inherit;
    font-size: 0.8125rem;
    font-weight: 500;
    text-align: left;
    cursor: pointer;
    transition: background 0.12s ease, color 0.12s ease;
    outline: none;
  }

  .dot-shell-gallery-btn:hover {
    background: hsl(var(--accent, 60 4.8% 95.9%));
  }

  .dot-shell-gallery-btn:focus-visible {
    outline: none;
    box-shadow: inset 0 0 0 1.5px hsl(var(--foreground, 24 10% 10%) / 0.28);
  }

  .dot-shell-gallery-btn--active {
    background: hsl(var(--accent, 60 4.8% 95.9%));
    font-weight: 600;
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
    transition: border-color 0.14s ease, box-shadow 0.14s ease;
  }

  .dot-shell-search-input:focus {
    border-color: hsl(var(--foreground, 24 10% 10%) / 0.35) !important;
    box-shadow: 0 0 0 2px hsl(var(--foreground, 24 10% 10%) / 0.08) !important;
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

  .dot-shell-folder-header:focus-visible {
    outline: none;
    box-shadow: 0 0 0 2px hsl(var(--foreground, 24 10% 10%) / 0.22);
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
    position: relative;
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.42rem 0.6rem;
    border-radius: 0.425rem;
    font-size: 0.8125rem;
    color: inherit;
    text-decoration: none;
    transition: background 0.12s ease, color 0.12s ease;
    outline: none;
  }

  .dot-shell-app-item:hover {
    background: hsl(var(--accent, 60 4.8% 95.9%));
  }

  .dot-shell-app-item:focus-visible {
    outline: none;
    box-shadow: inset 0 0 0 1.5px hsl(var(--foreground, 24 10% 10%) / 0.28);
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
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    padding: 0.55rem 0.75rem;
    border-top: 1px solid hsl(var(--border, 20 5.9% 90%));
    flex-shrink: 0;
  }

  .dot-shell-ws-pill {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    min-width: 0;
    font-size: 0.7rem;
    opacity: 0.65;
  }

  .dot-shell-ws-dot {
    width: 0.45rem;
    height: 0.45rem;
    border-radius: 9999px;
    flex-shrink: 0;
    background: #a8a29e;
  }

  .dot-shell-ws-pill--live .dot-shell-ws-dot {
    background: #10b981;
  }

  .dot-shell-footer-hints {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    flex-shrink: 0;
  }

  .dot-shell-kbd-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 1.45rem;
    height: 1.35rem;
    padding: 0 0.32rem;
    border-radius: 0.3rem;
    border: 1px solid hsl(var(--border, 20 5.9% 90%));
    background: hsl(var(--background, 0 0% 100%));
    color: inherit;
    font-family: 'JetBrains Mono', ui-monospace, monospace;
    font-size: 0.65rem;
    font-weight: 500;
    opacity: 0.72;
    cursor: pointer;
    transition: opacity 0.12s ease, background 0.12s ease;
  }

  .dot-shell-kbd-btn:hover {
    opacity: 1;
    background: hsl(var(--accent, 60 4.8% 95.9%));
  }

  .dot-shell-kbd-btn:focus-visible {
    outline: none;
    box-shadow: 0 0 0 2px hsl(var(--foreground, 24 10% 10%) / 0.22);
  }

  .dot-shell-main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .dot-shell-topbar {
    position: relative;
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

  .dot-shell-progress-bar {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    height: 2px;
    z-index: 5;
    pointer-events: none;
    background: linear-gradient(90deg, transparent, hsl(var(--primary, 36 92% 47%)), transparent);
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
      background: hsl(var(--primary, 36 92% 47%) / 0.4);
    }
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
    gap: 0.45rem;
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
    font-size: 0.8rem;
    opacity: 0.55;
    white-space: nowrap;
  }

  .dot-shell-breadcrumb-sep {
    font-size: 0.8rem;
    opacity: 0.35;
  }

  .dot-shell-app-title {
    margin: 0;
    min-width: 0;
    font-size: 0.875rem;
    font-weight: 500;
    opacity: 0.88;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .dot-shell-lock-pill,
  .dot-shell-static-pill {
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

  .dot-shell-root.dark .dot-shell-reloaded-pill {
    color: #34d399;
  }

  .dot-shell-telemetry-pill {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    height: 1.75rem;
    padding: 0 0.55rem;
    border-radius: 9999px;
    border: 1px solid hsl(var(--border, 20 5.9% 90%));
    background: hsl(var(--muted, 60 4.8% 95.9%) / 0.65);
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    font-size: 0.71rem;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    cursor: pointer;
    transition: background 0.12s ease, color 0.12s ease, border-color 0.12s ease;
  }

  .dot-shell-telemetry-pill:hover {
    background: hsl(var(--accent, 60 4.8% 95.9%));
    color: hsl(var(--foreground, 24 10% 10%));
  }

  .dot-shell-telemetry-pill:focus-visible {
    outline: none;
    box-shadow: 0 0 0 2px hsl(var(--foreground, 24 10% 10%) / 0.22);
  }

  .dot-shell-telemetry-pill--error {
    border-color: rgba(239, 68, 68, 0.35);
    background: rgba(239, 68, 68, 0.1);
    color: #dc2626;
    font-weight: 600;
  }

  .dot-shell-root.dark .dot-shell-telemetry-pill--error {
    color: #f87171;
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
    transition: background 0.12s ease, border-color 0.12s ease;
    white-space: nowrap;
  }

  .dot-shell-btn:hover:not(:disabled) {
    background: hsl(var(--accent, 60 4.8% 95.9%));
  }

  .dot-shell-btn:focus-visible {
    outline: none;
    box-shadow: 0 0 0 2px hsl(var(--foreground, 24 10% 10%) / 0.22);
  }

  .dot-shell-btn:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }

  /* Tasteful ghost-outline accent pill for "Ask Dot" so it harmonizes with every app theme */
  .dot-shell-btn--primary {
    border-radius: 9999px;
    border-color: hsl(var(--border, 20 5.9% 90%));
    background: hsl(var(--muted, 60 4.8% 95.9%) / 0.55);
    color: hsl(var(--foreground, 24 10% 10%));
  }

  .dot-shell-btn--primary:hover {
    background: hsl(var(--accent, 60 4.8% 95.9%));
    border-color: hsl(var(--foreground, 24 10% 10%) / 0.22);
  }

  .dot-shell-ask-icon {
    color: hsl(var(--primary, 36 92% 47%));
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

  .dot-shell-icon-btn:focus-visible {
    outline: none;
    box-shadow: 0 0 0 2px hsl(var(--foreground, 24 10% 10%) / 0.22);
  }

  .dot-shell-menu-wrap {
    position: relative;
  }

  .dot-shell-menu-dropdown {
    position: absolute;
    top: calc(100% + 0.35rem);
    right: 0;
    z-index: 60;
    min-width: 14.25rem;
    padding: 0.35rem;
    border-radius: 0.6rem;
    border: 1px solid hsl(var(--border, 20 5.9% 90%));
    background: hsl(var(--popover, 0 0% 100%));
    color: hsl(var(--popover-foreground, 24 10% 10%));
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.14);
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
  }

  .dot-shell-root.dark .dot-shell-menu-dropdown {
    box-shadow: 0 14px 36px rgba(0, 0, 0, 0.55);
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
    gap: 0.55rem;
    padding: 0.42rem 0.55rem;
    border-radius: 0.4rem;
    border: none;
    background: transparent;
    color: inherit;
    font-size: 0.78rem;
    font-weight: 500;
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

  .dot-shell-menu-kbd {
    font-family: 'JetBrains Mono', ui-monospace, monospace;
    font-size: 0.66rem;
    padding: 0.08rem 0.34rem;
    border-radius: 0.28rem;
    border: 1px solid hsl(var(--border, 20 5.9% 90%));
    background: hsl(var(--muted, 60 4.8% 95.9%));
    opacity: 0.7;
  }

  .dot-shell-switch {
    width: 1.85rem;
    height: 1.05rem;
    border-radius: 9999px;
    background: hsl(var(--muted-foreground, 24 5% 45%) / 0.35);
    padding: 2px;
    display: inline-flex;
    align-items: center;
    transition: background 0.15s ease;
  }

  .dot-shell-switch--on {
    background: hsl(var(--primary, 36 92% 47%));
  }

  .dot-shell-switch-thumb {
    width: 0.8rem;
    height: 0.8rem;
    border-radius: 9999px;
    background: #ffffff;
    transform: translateX(0);
    transition: transform 0.15s ease;
  }

  .dot-shell-switch--on .dot-shell-switch-thumb {
    transform: translateX(0.8rem);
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

  /* Modals & Command Palette */
  .dot-shell-modal-backdrop {
    position: fixed;
    inset: 0;
    z-index: 9975;
    background: rgba(12, 10, 9, 0.48);
    backdrop-filter: blur(3px);
    display: flex;
    align-items: flex-start;
    justify-content: center;
    padding: min(14vh, 6rem) 1rem 2rem;
    font-family: Inter, system-ui, -apple-system, sans-serif;
  }

  .dot-shell-palette-panel,
  .dot-shell-dialog-panel {
    width: 100%;
    max-width: 34rem;
    border-radius: 0.75rem;
    border: 1px solid hsl(var(--border, 24 6% 90%));
    background: hsl(var(--background, 0 0% 100%));
    color: hsl(var(--foreground, 24 10% 10%));
    box-shadow: 0 24px 64px rgba(0, 0, 0, 0.24);
    overflow: hidden;
  }

  .dark .dot-shell-palette-panel,
  .dark .dot-shell-dialog-panel {
    background: #171412;
    color: #f5f5f4;
    border-color: rgba(255, 255, 255, 0.12);
    box-shadow: 0 24px 64px rgba(0, 0, 0, 0.65);
  }

  .dot-shell-palette-input-row {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    padding: 0.75rem 0.9rem;
    border-bottom: 1px solid hsl(var(--border, 24 6% 90%));
  }

  .dark .dot-shell-palette-input-row {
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
    gap: 0.1rem;
  }

  .dot-shell-palette-group-label {
    padding: 0.35rem 0.55rem 0.2rem;
    font-size: 0.68rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    opacity: 0.52;
  }

  .dot-shell-palette-item {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 0.55rem;
    padding: 0.48rem 0.6rem;
    border-radius: 0.45rem;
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

  .dark .dot-shell-palette-item--active {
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

  .dot-shell-dialog-panel {
    max-width: 28rem;
  }

  .dot-shell-dialog-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0.8rem 1rem;
    border-bottom: 1px solid hsl(var(--border, 24 6% 90%));
  }

  .dark .dot-shell-dialog-header {
    border-bottom-color: rgba(255, 255, 255, 0.09);
  }

  .dot-shell-dialog-title-row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .dot-shell-dialog-title {
    margin: 0;
    font-size: 0.9rem;
    font-weight: 600;
  }

  .dot-shell-shortcuts-grid {
    padding: 0.75rem 1rem 1rem;
    display: flex;
    flex-direction: column;
    gap: 0.45rem;
  }

  .dot-shell-shortcut-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    padding: 0.3rem 0;
    font-size: 0.8125rem;
  }

  .dot-shell-shortcut-desc {
    opacity: 0.85;
  }

  .dot-shell-shortcut-kbd {
    font-family: 'JetBrains Mono', ui-monospace, monospace;
    font-size: 0.72rem;
    padding: 0.14rem 0.45rem;
    border-radius: 0.32rem;
    border: 1px solid hsl(var(--border, 24 6% 90%));
    background: hsl(var(--muted, 30 10% 96%));
  }

  .dark .dot-shell-shortcut-kbd {
    border-color: rgba(255, 255, 255, 0.14);
    background: rgba(255, 255, 255, 0.06);
  }

  .dot-shell-about-body {
    padding: 0.9rem 1rem 1.1rem;
    display: flex;
    flex-direction: column;
    gap: 0.85rem;
    font-size: 0.8125rem;
  }

  .dot-shell-about-lead {
    margin: 0;
    opacity: 0.78;
    line-height: 1.5;
  }

  .dot-shell-about-meta {
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 0.45rem;
    border-top: 1px solid hsl(var(--border, 24 6% 90%));
    padding-top: 0.75rem;
  }

  .dark .dot-shell-about-meta {
    border-top-color: rgba(255, 255, 255, 0.09);
  }

  .dot-shell-about-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
  }

  .dot-shell-about-row dt {
    opacity: 0.6;
  }

  .dot-shell-about-row dd {
    margin: 0;
    font-weight: 500;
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
    .dot-shell-telemetry-pill,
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
