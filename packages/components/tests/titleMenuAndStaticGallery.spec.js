import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'

vi.mock('@iconify/vue', () => ({
  Icon: { name: 'Icon', props: ['icon'], template: '<span class="mock-icon" :data-icon="icon" />' },
}))

import AppShell from '@/shell/AppShell.vue'
import {
  isStaticGalleryBundle,
  resolveStaticAppEntry,
  resolveStaticAppsList,
  resolveStaticConfig,
} from '@/utils/staticBundle'

const STUB_DIRECTIVES = {
  tooltip: {},
  'dompurify-html': {},
  'scroll-fade': {},
}

const DotAppStub = {
  name: 'DotApp',
  props: ['appId', 'baseUrl', 'syncUrl', 'showDevOverlay', 'showToasts'],
  emits: ['state-change', 'loaded', 'action-completed'],
  methods: {
    refresh: vi.fn(),
    reloadFromDisk: vi.fn(),
    syncParamsFromUrl: vi.fn(),
  },
  template: '<div class="dot-app-stub" :data-active-app-id="appId" />',
}

function makeSimpleDoc(title, queryName, markdownText) {
  return {
    title,
    config: { params: {}, theme: {} },
    queries: [{ name: queryName, type: 'sql', body: `SELECT 1 AS val` }],
    body: {
      tag: 'body',
      attrs: {},
      children: [{ tag: 'md', attrs: {}, text: markdownText }],
    },
  }
}

function makeV2GalleryBundle() {
  return {
    version: 2,
    mode: 'gallery',
    config: {
      title: 'Dot Demo Gallery',
      dev: false,
      static: true,
      exported_at: '2026-03-10T15:00:00Z',
    },
    apps: [
      {
        id: '01_malloy_revenue',
        rel_path: '01_malloy_revenue.app',
        title: 'Malloy Revenue Pulse',
        description: 'ARR and NRR overview powered by Malloy.',
        query_kinds: ['malloy'],
        query_count: 1,
        has_lock: true,
      },
      {
        id: '02_sql_duckdb_analytics',
        rel_path: '02_sql_duckdb_analytics.app',
        title: 'DuckDB SQL Explorer',
        description: 'Funnel analysis over local Parquet.',
        query_kinds: ['raw-sql'],
        query_count: 1,
        has_lock: false,
      },
    ],
    apps_data: {
      '01_malloy_revenue': {
        shell: {
          id: '01_malloy_revenue',
          title: 'Malloy Revenue Pulse',
          rel_path: '01_malloy_revenue.app',
          has_lock: true,
          document: makeSimpleDoc('Malloy Revenue Pulse', 'kpi', 'Static ARR: **{{kpi.arr | currency}}**'),
          parse_errors: [],
        },
        datasets: {
          kpi: {
            status: 'completed',
            columns: [{ name: 'arr', type: 'number' }],
            rows: [{ arr: 1250000 }],
          },
        },
        artifacts: {},
        source: '<!doctype html>\n<html><head><title>Malloy Revenue Pulse</title></head></html>',
        compiled_sql: '-- kpi\nSELECT 1250000 AS arr;',
      },
      '02_sql_duckdb_analytics': {
        shell: {
          id: '02_sql_duckdb_analytics',
          title: 'DuckDB SQL Explorer',
          rel_path: '02_sql_duckdb_analytics.app',
          has_lock: false,
          document: makeSimpleDoc('DuckDB SQL Explorer', 'funnel', 'Conversion count: **{{funnel.users | integer}}**'),
          parse_errors: [],
        },
        datasets: {
          funnel: {
            status: 'completed',
            columns: [{ name: 'users', type: 'number' }],
            rows: [{ users: 4820 }],
          },
        },
        artifacts: {},
        source: '<!doctype html>\n<html><head><title>DuckDB SQL Explorer</title></head></html>',
        compiled_sql: null,
      },
    },
  }
}

describe('Quiet App Title Menu & Read-Only Source/SQL Modal', () => {
  let pinia

  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
    delete window.__DOT_APP_STATIC_BUNDLE__
    window.history.replaceState(null, '', '/')
    window.location.hash = ''
  })

  afterEach(() => {
    delete window.__DOT_APP_STATIC_BUNDLE__
    vi.restoreAllMocks()
    document.body.innerHTML = ''
    window.history.replaceState(null, '', '/')
    window.location.hash = ''
  })

  it('has ZERO @iconify/vue imports anywhere under src/shell/', () => {
    const __dirname = path.dirname(fileURLToPath(import.meta.url))
    const shellDir = path.resolve(__dirname, '../src/shell')
    const files = fs.readdirSync(shellDir)
    for (const file of files) {
      const full = path.join(shellDir, file)
      if (!fs.statSync(full).isFile()) continue
      const content = fs.readFileSync(full, 'utf8')
      expect(content, `${file} must not import @iconify/vue`).not.toContain('@iconify/vue')
    }
  })

  it('opens quiet title menu, fetches /api/apps/<id>/source on demand with caching, renders Source & Compiled SQL modals, copies, and restores focus on Esc', async () => {
    window.history.replaceState(null, '', '/app/01_malloy_revenue')

    const sourceBody = '<!doctype html>\n<html>\n<head><title>Malloy Revenue Pulse</title></head>\n</html>'
    const compiledSqlBody = '-- revenue\nSELECT region, SUM(arr) AS arr FROM orders GROUP BY 1;'
    let sourceFetchCount = 0

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
      const u = String(url)
      if (u.endsWith('/api/config')) {
        return { ok: true, json: async () => ({ dev: false, dot_url: 'https://app.getdot.ai' }) }
      }
      if (u.endsWith('/api/apps')) {
        return {
          ok: true,
          json: async () => ({
            apps: [
              {
                id: '01_malloy_revenue',
                rel_path: '01_malloy_revenue.app',
                title: 'Malloy Revenue Pulse',
                has_lock: true,
              },
              {
                id: '02_no_lock',
                rel_path: '02_no_lock.app',
                title: 'Unlocked App',
                has_lock: false,
              },
            ],
          }),
        }
      }
      if (u.endsWith('/api/apps/01_malloy_revenue/source')) {
        sourceFetchCount += 1
        return {
          ok: true,
          json: async () => ({
            rel_path: '01_malloy_revenue.app',
            source: sourceBody,
            compiled_sql: compiledSqlBody,
            has_lock: true,
          }),
        }
      }
      if (u.endsWith('/api/apps/02_no_lock/source')) {
        return {
          ok: true,
          json: async () => ({
            rel_path: '02_no_lock.app',
            source: '<html><body>Unlocked</body></html>',
            compiled_sql: null,
            has_lock: false,
          }),
        }
      }
      return { ok: false, status: 404, json: async () => ({}) }
    })

    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })

    const wrapper = mount(AppShell, {
      attachTo: document.body,
      global: {
        plugins: [pinia],
        directives: STUB_DIRECTIVES,
        stubs: { DotApp: DotAppStub, ToastStack: true, Teleport: true },
      },
    })

    await flushPromises()
    await nextTick()

    // Strictly zero icons, zero kebab menus, zero telemetry pills
    expect(wrapper.findAll('.mock-icon').length).toBe(0)
    expect(wrapper.find('[data-test="app-menu-btn"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="query-telemetry-pill"]').exists()).toBe(false)

    // Source endpoint is NOT fetched until menu is opened
    expect(sourceFetchCount).toBe(0)

    // Title button has quiet caret and opens popover menu
    const titleBtn = wrapper.find('[data-test="app-title-menu-btn"]')
    expect(titleBtn.exists()).toBe(true)
    expect(titleBtn.text()).toContain('Malloy Revenue Pulse')
    expect(titleBtn.text()).toContain('▾')
    expect(wrapper.find('[data-test="app-title-menu"]').exists()).toBe(false)

    // Hovering then immediately clicking keeps the menu open (no hover+click toggle-shut race)
    await wrapper.find('.dot-shell-title-menu-wrap').trigger('mouseenter')
    await nextTick()
    expect(wrapper.find('[data-test="app-title-menu"]').exists()).toBe(true)
    await titleBtn.trigger('click')
    await flushPromises()
    await nextTick()

    expect(sourceFetchCount).toBe(1)
    const menu = wrapper.find('[data-test="app-title-menu"]')
    expect(menu.exists()).toBe(true)

    const sourceItem = wrapper.find('[data-test="title-menu-source"]')
    const sqlItem = wrapper.find('[data-test="title-menu-sql"]')
    expect(sourceItem.exists()).toBe(true)
    expect(sourceItem.text()).toContain('Source code')
    expect(sourceItem.text()).toContain('.app')
    expect(sqlItem.exists()).toBe(true)
    expect(sqlItem.text()).toContain('Compiled SQL')
    expect(sqlItem.text()).toContain('.app.lock')
    expect(menu.findAll('.mock-icon').length).toBe(0)

    // Clicking "Source code" closes menu and opens clean read-only modal with cached content (no second fetch)
    await sourceItem.trigger('click')
    await flushPromises()
    await nextTick()
    await nextTick()

    expect(sourceFetchCount).toBe(1)
    expect(wrapper.find('[data-test="app-title-menu"]').exists()).toBe(false)

    const modal = wrapper.find('[data-test="source-code-modal"]')
    expect(modal.exists()).toBe(true)
    expect(modal.attributes('role')).toBe('dialog')
    expect(modal.attributes('aria-modal')).toBe('true')
    expect(modal.find('pre').text()).toBe(sourceBody)
    expect(modal.findAll('.mock-icon').length).toBe(0)

    // Focus moved inside modal via useModalFocus & Tab/Shift+Tab cycles cleanly between Copy and Close
    const panelEl = modal.find('.dot-source-modal-panel').element
    expect(panelEl.contains(document.activeElement)).toBe(true)

    const copyBtn = modal.find('[data-test="source-modal-copy"]')
    const closeBtn = modal.find('[data-test="source-modal-close"]')
    expect(copyBtn.text()).toBe('Copy')
    expect(closeBtn.text()).toBe('Close')
    expect(document.activeElement).toBe(copyBtn.element)

    // Shift+Tab from first button wraps to last button (Close)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }))
    expect(document.activeElement).toBe(closeBtn.element)
    // Tab from last button wraps back to first button (Copy)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    expect(document.activeElement).toBe(copyBtn.element)

    // Copy button copies source and switches label to "Copied"
    await copyBtn.trigger('click')
    await flushPromises()
    await nextTick()
    expect(writeText).toHaveBeenCalledWith(sourceBody)
    expect(wrapper.find('[data-test="source-modal-copy"]').text()).toBe('Copied')

    // Pressing Esc closes modal and restores focus back to the title menu button
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await nextTick()
    await nextTick()
    expect(wrapper.find('[data-test="source-code-modal"]').exists()).toBe(false)
    expect(document.activeElement).toBe(titleBtn.element)

    // Re-open menu and open "Compiled SQL" — still served from cache (no extra fetch)
    await titleBtn.trigger('click')
    await nextTick()
    await wrapper.find('[data-test="title-menu-sql"]').trigger('click')
    await flushPromises()
    await nextTick()

    expect(sourceFetchCount).toBe(1)
    const sqlModal = wrapper.find('[data-test="source-code-modal"]')
    expect(sqlModal.exists()).toBe(true)
    expect(sqlModal.find('pre').text()).toBe(compiledSqlBody)

    // Backdrop click closes modal
    await sqlModal.trigger('click')
    await nextTick()
    expect(wrapper.find('[data-test="source-code-modal"]').exists()).toBe(false)

    // Clicking Refresh now inside the freshness popover invalidates per-app source cache
    await wrapper.find('[data-test="app-data-age-btn"]').trigger('click')
    await nextTick()
    await wrapper.find('[data-test="app-refresh-now-btn"]').trigger('click')
    await nextTick()
    await titleBtn.trigger('click')
    await flushPromises()
    await nextTick()
    expect(sourceFetchCount).toBe(2)

    // Clicking outside closes the popover menu
    document.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    await nextTick()
    expect(wrapper.find('[data-test="app-title-menu"]').exists()).toBe(false)

    // Switching to an unlocked app hides Compiled SQL item
    await wrapper.findAll('.dot-shell-app-item')[1].trigger('click')
    await flushPromises()
    await nextTick()
    await wrapper.find('[data-test="app-title-menu-btn"]').trigger('click')
    await flushPromises()
    await nextTick()
    expect(wrapper.find('[data-test="title-menu-source"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="title-menu-sql"]').exists()).toBe(false)
    expect(fetchSpy).toHaveBeenCalledWith('/api/apps/02_no_lock/source', { credentials: 'same-origin' })

    wrapper.unmount()
  })

  it('shows .sql (never fabricated .app.lock) and avoids menu pop-in for unlocked raw-sql apps in live mode', async () => {
    window.history.replaceState(null, '', '/app/02_sql_duckdb_analytics')

    let resolveSourceFetch
    const sourceFetchPromise = new Promise(resolve => {
      resolveSourceFetch = resolve
    })

    vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
      const u = String(url)
      if (u.endsWith('/api/config')) {
        return { ok: true, json: async () => ({ dev: false }) }
      }
      if (u.endsWith('/api/apps')) {
        return {
          ok: true,
          json: async () => ({
            apps: [
              {
                id: '02_sql_duckdb_analytics',
                rel_path: '02_sql_duckdb_analytics.app',
                title: 'DuckDB SQL Explorer',
                has_lock: false,
                query_kinds: ['raw-sql'],
              },
            ],
          }),
        }
      }
      if (u.endsWith('/api/apps/02_sql_duckdb_analytics/source')) {
        return sourceFetchPromise
      }
      return { ok: false, status: 404, json: async () => ({}) }
    })

    const wrapper = mount(AppShell, {
      attachTo: document.body,
      global: {
        plugins: [pinia],
        directives: STUB_DIRECTIVES,
        stubs: { DotApp: DotAppStub, ToastStack: true, Teleport: true },
      },
    })

    await flushPromises()
    await nextTick()

    // Open title menu while /source is STILL IN FLIGHT -> Compiled SQL must already be visible (no async pop-in)
    await wrapper.find('[data-test="app-title-menu-btn"]').trigger('click')
    await nextTick()

    const sqlItemBeforeResolve = wrapper.find('[data-test="title-menu-sql"]')
    expect(sqlItemBeforeResolve.exists()).toBe(true)
    expect(sqlItemBeforeResolve.find('.dot-shell-title-menu-ext').text()).toBe('.sql')

    // Now resolve /source with lock_filename: null and compiled_sql present (exact backend contract)
    resolveSourceFetch({
      ok: true,
      json: async () => ({
        app_id: '02_sql_duckdb_analytics',
        filename: '02_sql_duckdb_analytics.app',
        source: '<!doctype html><html><head><title>DuckDB SQL Explorer</title></head></html>',
        lock_filename: null,
        compiled_sql: '-- query: summary\nSELECT 1 AS ok',
      }),
    })
    await flushPromises()
    await nextTick()

    const sqlItemAfterResolve = wrapper.find('[data-test="title-menu-sql"]')
    expect(sqlItemAfterResolve.exists()).toBe(true)
    expect(sqlItemAfterResolve.find('.dot-shell-title-menu-ext').text()).toBe('.sql')
    expect(sqlItemAfterResolve.text()).not.toContain('.app.lock')

    // Opening modal must show `.sql` subtitle and NEVER fabricate `02_sql_duckdb_analytics.app.lock`
    await sqlItemAfterResolve.trigger('click')
    await flushPromises()
    await nextTick()

    const modal = wrapper.find('[data-test="source-code-modal"]')
    expect(modal.exists()).toBe(true)
    expect(modal.find('.dot-source-modal-subtitle').text()).toBe('.sql')
    expect(modal.find('.dot-source-modal-subtitle').text()).not.toContain('.app.lock')
    expect(modal.find('pre').text()).toBe('-- query: summary\nSELECT 1 AS ok')

    wrapper.unmount()
  })
})

describe('Multi-App v2 Static Gallery Bundle & v1 Backwards Compatibility', () => {
  let pinia

  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
    delete window.__DOT_APP_STATIC_BUNDLE__
    window.history.replaceState(null, '', '/')
    window.location.hash = ''
  })

  afterEach(() => {
    delete window.__DOT_APP_STATIC_BUNDLE__
    vi.restoreAllMocks()
    document.body.innerHTML = ''
    window.history.replaceState(null, '', '/')
    window.location.hash = ''
  })

  it('resolves v2 multi-app gallery bundles and v1 single-app bundles accurately in staticBundle helpers', () => {
    const v2 = makeV2GalleryBundle()
    expect(isStaticGalleryBundle(v2)).toBe(true)
    expect(resolveStaticAppsList(v2).map(a => a.id)).toEqual(['01_malloy_revenue', '02_sql_duckdb_analytics'])
    expect(resolveStaticConfig(v2)).toMatchObject({
      title: 'Dot Demo Gallery',
      dev: false,
      static: true,
      static_snapshot: true,
      exported_at: '2026-03-10T15:00:00Z',
    })

    const e1 = resolveStaticAppEntry(v2, '01_malloy_revenue')
    expect(e1.title).toBe('Malloy Revenue Pulse')
    expect(e1.datasets.kpi.rows[0].arr).toBe(1250000)
    expect(e1.source).toContain('Malloy Revenue Pulse')
    expect(e1.compiledSql).toContain('SELECT 1250000 AS arr;')

    const e2 = resolveStaticAppEntry(v2, '02_sql_duckdb_analytics')
    expect(e2.compiledSql).toBeNull()
    expect(resolveStaticAppEntry(v2, 'missing_app')).toBeNull()

    // v1 { app, shell, datasets, artifacts } format
    const v1 = {
      app: { id: 'solo_v1', title: 'Solo V1 Report', rel_path: 'solo_v1.app' },
      shell: {
        id: 'solo_v1',
        title: 'Solo V1 Report',
        document: makeSimpleDoc('Solo V1 Report', 'q', 'Hello {{q.n}}'),
      },
      datasets: { q: { status: 'completed', rows: [{ n: 42 }] } },
      artifacts: {},
    }
    expect(isStaticGalleryBundle(v1)).toBe(false)
    expect(resolveStaticAppsList(v1)).toHaveLength(1)
    expect(resolveStaticAppsList(v1)[0].id).toBe('solo_v1')
    expect(resolveStaticAppEntry(v1, 'solo_v1').datasets.q.rows[0].n).toBe(42)
  })

  it('boots v2 multi-app static gallery on GalleryHome, renders pre-baked apps on click with zero network/WS calls, supports static title menu, hash navigation, and return to Apps', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const origWs = globalThis.WebSocket
    const wsSpy = vi.fn()
    globalThis.WebSocket = wsSpy

    window.__DOT_APP_STATIC_BUNDLE__ = makeV2GalleryBundle()

    try {
      const wrapper = mount(AppShell, {
        attachTo: document.body,
        global: {
          plugins: [pinia],
          directives: STUB_DIRECTIVES,
          stubs: { Teleport: true },
        },
      })

      await flushPromises()
      await nextTick()

      // Zero network or WebSocket calls
      expect(fetchSpy).not.toHaveBeenCalled()
      expect(wsSpy).not.toHaveBeenCalled()

      // Multi-app v2 gallery shows sidebar and starts on GalleryHome
      expect(wrapper.find('.dot-shell-sidebar').exists()).toBe(true)
      expect(wrapper.find('[data-test="gallery-home"]').exists()).toBe(true)
      expect(wrapper.find('[data-test="nav-gallery"]').classes()).toContain('dot-shell-gallery-btn--active')
      expect(wrapper.find('[data-test="gallery-card-01_malloy_revenue"]').attributes('href')).toBe(
        '#/app/01_malloy_revenue'
      )

      // Clicking card 1 opens app 1 from bundle.apps_data and updates hash
      await wrapper.find('[data-test="gallery-card-01_malloy_revenue"]').trigger('click', { button: 0 })
      await flushPromises()
      await nextTick()

      expect(window.location.hash).toBe('#/app/01_malloy_revenue')
      expect(wrapper.find('[data-test="gallery-home"]').exists()).toBe(false)
      expect(wrapper.text()).toContain('Static ARR: $1,250,000')
      expect(fetchSpy).not.toHaveBeenCalled()

      // Static mode title menu shows Source code and Compiled SQL directly from apps_data with zero fetch
      await wrapper.find('[data-test="app-title-menu-btn"]').trigger('click')
      await nextTick()
      expect(wrapper.find('[data-test="title-menu-source"]').exists()).toBe(true)
      expect(wrapper.find('[data-test="title-menu-sql"]').exists()).toBe(true)

      await wrapper.find('[data-test="title-menu-sql"]').trigger('click')
      await nextTick()
      expect(wrapper.find('[data-test="source-code-modal"] pre').text()).toBe('-- kpi\nSELECT 1250000 AS arr;')
      expect(fetchSpy).not.toHaveBeenCalled()

      // Close modal and switch to app 2 via sidebar link
      await wrapper.find('[data-test="source-modal-close"]').trigger('click')
      await nextTick()
      await wrapper.find('a[data-app-id="02_sql_duckdb_analytics"]').trigger('click')
      await flushPromises()
      await nextTick()

      expect(window.location.hash).toBe('#/app/02_sql_duckdb_analytics')
      expect(wrapper.text()).toContain('Conversion count: 4,820')
      expect(fetchSpy).not.toHaveBeenCalled()

      // App 2 has no compiled_sql -> title menu gracefully hides Compiled SQL while keeping Source code
      await wrapper.find('[data-test="app-title-menu-btn"]').trigger('click')
      await nextTick()
      expect(wrapper.find('[data-test="title-menu-source"]').exists()).toBe(true)
      expect(wrapper.find('[data-test="title-menu-sql"]').exists()).toBe(false)

      // Returning via breadcrumb "Apps" shows GalleryHome
      await wrapper.find('.dot-shell-breadcrumb-link').trigger('click')
      await nextTick()
      expect(wrapper.find('[data-test="gallery-home"]').exists()).toBe(true)
      expect(window.location.hash).not.toContain('/app/')

      // Browser Back / hashchange to app 1 restores app 1 cleanly
      window.location.hash = '#/app/01_malloy_revenue'
      window.dispatchEvent(new Event('hashchange'))
      await flushPromises()
      await nextTick()
      expect(wrapper.find('[data-test="gallery-home"]').exists()).toBe(false)
      expect(wrapper.text()).toContain('Static ARR: $1,250,000')

      // Returning via sidebar "Apps" button returns to GalleryHome
      await wrapper.find('[data-test="nav-gallery"]').trigger('click')
      await nextTick()
      expect(wrapper.find('[data-test="gallery-home"]').exists()).toBe(true)
      expect(fetchSpy).not.toHaveBeenCalled()
      expect(wsSpy).not.toHaveBeenCalled()

      wrapper.unmount()
    } finally {
      globalThis.WebSocket = origWs
    }
  })

  it('deep-links directly to an app when v2 static gallery loads with #/app/<id> hash', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    window.location.hash = '#/app/02_sql_duckdb_analytics'
    window.__DOT_APP_STATIC_BUNDLE__ = makeV2GalleryBundle()

    const wrapper = mount(AppShell, {
      global: {
        plugins: [pinia],
        directives: STUB_DIRECTIVES,
        stubs: { Teleport: true },
      },
    })

    await flushPromises()
    await nextTick()

    expect(fetchSpy).not.toHaveBeenCalled()
    expect(wrapper.find('.dot-shell-sidebar').exists()).toBe(true)
    expect(wrapper.find('[data-test="gallery-home"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('Conversion count: 4,820')

    wrapper.unmount()
  })

  it('keeps single-app v1 { app, shell, datasets, artifacts } bundle hiding sidebar and opening directly to the app', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    window.__DOT_APP_STATIC_BUNDLE__ = {
      app: { id: 'v1_exec', title: 'V1 Executive Pulse', rel_path: 'v1_exec.app' },
      shell: {
        id: 'v1_exec',
        title: 'V1 Executive Pulse',
        rel_path: 'v1_exec.app',
        document: makeSimpleDoc('V1 Executive Pulse', 'kpi', 'Total Bookings: **{{kpi.bookings | currency}}**'),
      },
      datasets: {
        kpi: {
          status: 'completed',
          columns: [{ name: 'bookings', type: 'number' }],
          rows: [{ bookings: 750000 }],
        },
      },
      artifacts: {},
    }

    const wrapper = mount(AppShell, {
      global: {
        plugins: [pinia],
        directives: STUB_DIRECTIVES,
        stubs: { Teleport: true },
      },
    })

    await flushPromises()
    await nextTick()

    expect(fetchSpy).not.toHaveBeenCalled()
    expect(wrapper.find('.dot-shell-sidebar').exists()).toBe(false)
    expect(wrapper.find('[data-test="gallery-home"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('Total Bookings: $750,000')
    // No source / compiled_sql in v1 bundle -> gracefully renders plain title span with no empty menu button
    expect(wrapper.find('[data-test="app-title-menu-btn"]').exists()).toBe(false)
    expect(wrapper.find('.dot-shell-app-title').text()).toBe('V1 Executive Pulse')

    wrapper.unmount()
  })

  it('keeps has_lock strictly false and shows .sql (never fabricated .app.lock) for unlocked raw-sql apps in static mode', async () => {
    const unlockedBundle = {
      version: '0.1.0',
      appId: '02_sql_duckdb_analytics',
      title: 'DuckDB SQL Explorer',
      shell: {
        id: '02_sql_duckdb_analytics',
        title: 'DuckDB SQL Explorer',
        rel_path: '02_sql_duckdb_analytics.app',
        has_lock: false,
        document: makeSimpleDoc('DuckDB SQL Explorer', 'summary', 'Rows: **{{summary.val | integer}}**'),
        parse_errors: [],
      },
      datasets: {
        summary: {
          status: 'completed',
          columns: [{ name: 'val', type: 'number' }],
          rows: [{ val: 7 }],
        },
      },
      artifacts: {},
      source: '<!doctype html><html><head><title>DuckDB SQL Explorer</title></head></html>',
      compiled_sql: '-- query: summary\nSELECT 7 AS val',
    }

    const resolvedEntry = resolveStaticAppEntry(unlockedBundle, '02_sql_duckdb_analytics')
    expect(resolvedEntry.hasLock).toBe(false)
    expect(resolvedEntry.shell.has_lock).toBe(false)
    expect(resolvedEntry.lockPath).toBeNull()
    expect(resolvedEntry.compiledSql).toBe('-- query: summary\nSELECT 7 AS val')

    const appsList = resolveStaticAppsList(unlockedBundle)
    expect(appsList).toHaveLength(1)
    expect(appsList[0].has_lock).toBe(false)

    window.__DOT_APP_STATIC_BUNDLE__ = unlockedBundle
    const wrapper = mount(AppShell, {
      attachTo: document.body,
      global: {
        plugins: [pinia],
        directives: STUB_DIRECTIVES,
        stubs: { Teleport: true },
      },
    })

    await flushPromises()
    await nextTick()

    await wrapper.find('[data-test="app-title-menu-btn"]').trigger('click')
    await nextTick()

    const sqlItem = wrapper.find('[data-test="title-menu-sql"]')
    expect(sqlItem.exists()).toBe(true)
    expect(sqlItem.find('.dot-shell-title-menu-ext').text()).toBe('.sql')
    expect(sqlItem.text()).not.toContain('.app.lock')

    await sqlItem.trigger('click')
    await nextTick()

    const modal = wrapper.find('[data-test="source-code-modal"]')
    expect(modal.exists()).toBe(true)
    expect(modal.find('.dot-source-modal-subtitle').text()).toBe('.sql')
    expect(modal.find('.dot-source-modal-subtitle').text()).not.toContain('.app.lock')
    expect(modal.find('pre').text()).toBe('-- query: summary\nSELECT 7 AS val')

    wrapper.unmount()
  })
})
