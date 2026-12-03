import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, nextTick } from 'vue'
import fs from 'node:fs'
import path from 'node:path'

vi.mock('@iconify/vue', () => ({
  Icon: { name: 'Icon', props: ['icon'], template: '<span class="mock-icon" :data-icon="icon" />' },
}))

import DotApp from '@/shell/DotApp.vue'
import AppShell from '@/shell/AppShell.vue'
import GalleryHome from '@/shell/GalleryHome.vue'
import QueryInspectorDrawer from '@/shell/QueryInspectorDrawer.vue'
import DevErrorOverlay from '@/shell/DevErrorOverlay.vue'
import DashboardRenderer from '@/components/dashboard/DashboardRenderer.vue'
import DotFilterBar from '@/components/dashboard/DotFilterBar.vue'
import DotMarkdown from '@/components/dashboard/DotMarkdown.vue'
import CitedText from '@/components/dashboard/CitedText.vue'
import { useStandaloneRuntime } from '@/shell/useStandaloneRuntime'
import { APP_CONTEXT_KEY } from '@/composables/appContext'
import { useAppStore } from '@/stores/appStore'
import {
  REGISTERED_TRACE_TYPES,
  ensureTraces,
  ensureTraceModules,
} from '@/utils/staticPlotlyBundle'

const STUB_DIRECTIVES = {
  tooltip: {},
  'dompurify-html': {},
  'scroll-fade': {},
}

function makeSimpleDoc(title, bodyText, { params = {}, queries = [] } = {}) {
  return {
    title,
    config: { params, theme: {} },
    queries,
    body: {
      tag: 'body',
      attrs: {},
      children: [
        {
          id: 'p-1',
          tag: 'p',
          attrs: {},
          text: bodyText,
        },
      ],
    },
  }
}

function makeJsonResponse(body, { status = 200 } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: k => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
    json: async () => body,
  }
}

describe('Codex Round 2 Frontend Fixes', () => {
  let pinia
  let utilitiesStubLink

  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
    delete window.__DOT_APP_STATIC_BUNDLE__
    window.history.replaceState(null, '', '/')
    utilitiesStubLink = document.createElement('link')
    utilitiesStubLink.setAttribute('data-dot-app-utilities', '')
    document.head.appendChild(utilitiesStubLink)
  })

  afterEach(() => {
    delete window.__DOT_APP_STATIC_BUNDLE__
    vi.restoreAllMocks()
    utilitiesStubLink?.remove()
    document.body.innerHTML = ''
    window.history.replaceState(null, '', '/')
  })

  // ── 1. Failed App Switch Leaves Previous Report Under New URL ──
  describe('1. Failed app switch clears previous document and Retry reloads shell', () => {
    it('clears previous app canvas immediately on appId change when /shell returns 503, and Retry calls loadApp', async () => {
      let memoShellAvailable = false
      const requestedUrls = []

      vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
        const u = String(url)
        requestedUrls.push(u)
        if (u.endsWith('/state')) {
          return makeJsonResponse({ state: {} })
        }
        if (u.endsWith('/api/apps/locked_report/shell')) {
          return makeJsonResponse({
            title: 'Locked Dot Cloud Report',
            rel_path: 'locked_report.app',
            parse_errors: [],
            document: makeSimpleDoc('Locked Dot Cloud Report', 'Locked report body content'),
          })
        }
        if (u.endsWith('/api/apps/locked_report/runtime/stream')) {
          return makeJsonResponse({ datasets: {}, artifacts: {} })
        }
        if (u.endsWith('/api/apps/board_memo/shell')) {
          if (!memoShellAvailable) {
            return makeJsonResponse({ detail: 'Temporary 503 outage' }, { status: 503 })
          }
          return makeJsonResponse({
            title: 'Executive Board Memo',
            rel_path: 'board_memo.app',
            parse_errors: [],
            document: makeSimpleDoc('Executive Board Memo', 'Board memo narrative content'),
          })
        }
        if (u.endsWith('/api/apps/board_memo/runtime/stream')) {
          return makeJsonResponse({ datasets: {}, artifacts: {} })
        }
        return makeJsonResponse({}, { status: 404 })
      })

      const wrapper = mount(DotApp, {
        props: { appId: 'locked_report', syncUrl: false, showDevOverlay: false, showToasts: false },
        global: { plugins: [pinia], directives: STUB_DIRECTIVES, stubs: { Teleport: true } },
      })

      await flushPromises()
      await nextTick()
      expect(wrapper.text()).toContain('Locked report body content')

      // Switch to board_memo while its /shell returns HTTP 503
      await wrapper.setProps({ appId: 'board_memo' })
      await flushPromises()
      await nextTick()

      // Previous report must NOT remain visible under the new appId
      expect(wrapper.text()).not.toContain('Locked report body content')
      expect(wrapper.find('.dot-app-body').exists()).toBe(false)
      expect(wrapper.find('[data-test="app-runtime-error"]').text()).toContain('Temporary 503 outage')

      // Restore endpoint and click Retry — must retry /shell (loadApp), NOT only /runtime/stream
      memoShellAvailable = true
      const callsBeforeRetry = requestedUrls.length
      await wrapper.find('[data-test="app-error-retry"]').trigger('click')
      await flushPromises()
      await nextTick()

      const callsAfterRetry = requestedUrls.slice(callsBeforeRetry)
      expect(callsAfterRetry.some(u => u.endsWith('/api/apps/board_memo/shell'))).toBe(true)
      expect(wrapper.find('[data-test="app-runtime-error"]').exists()).toBe(false)
      expect(wrapper.text()).toContain('Board memo narrative content')

      wrapper.unmount()
    })

    it('recovers from an initial deep-link shell 503 when Retry is clicked', async () => {
      let attempt = 0
      vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
        const u = String(url)
        if (u.endsWith('/state')) return makeJsonResponse({ state: {} })
        if (u.endsWith('/api/apps/deep_app/shell')) {
          attempt += 1
          if (attempt === 1) return makeJsonResponse({ detail: 'Booting' }, { status: 503 })
          return makeJsonResponse({
            title: 'Deep Linked App',
            parse_errors: [],
            document: makeSimpleDoc('Deep Linked App', 'Deep link recovered!'),
          })
        }
        if (u.endsWith('/api/apps/deep_app/runtime/stream')) {
          return makeJsonResponse({ datasets: {}, artifacts: {} })
        }
        return makeJsonResponse({}, { status: 404 })
      })

      const wrapper = mount(DotApp, {
        props: { appId: 'deep_app', syncUrl: false, showDevOverlay: false, showToasts: false },
        global: { plugins: [pinia], directives: STUB_DIRECTIVES, stubs: { Teleport: true } },
      })

      await flushPromises()
      await nextTick()
      expect(wrapper.find('[data-test="app-runtime-error"]').exists()).toBe(true)
      expect(wrapper.find('.dot-app-body').exists()).toBe(false)

      await wrapper.find('[data-test="app-error-retry"]').trigger('click')
      await flushPromises()
      await nextTick()

      expect(wrapper.find('[data-test="app-runtime-error"]').exists()).toBe(false)
      expect(wrapper.text()).toContain('Deep link recovered!')

      wrapper.unmount()
    })
  })

  // ── 2. Static Exports: Freeze Data Filters, Keep View Controls Live, Disable Actions & Uploads ──
  describe('2. Static export freezes data filters, keeps view controls live, and disables actions & uploads', () => {
    it('disables data-scoped filters & file uploads while keeping scope="view" controls interactive in DotFilterBar', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch')
      const appStore = useAppStore()
      appStore.resetViewValues({ scale: 'Linear', smoothing: 3 })

      const params = {
        qa_buffer: { type: 'number', widget: 'slider', min: 0, max: 10, default: 5, label: 'QA Buffer' },
        region: { type: 'select', options: ['EMEA', 'NA'], default: 'EMEA', label: 'Region' },
        csv_upload: { type: 'file', label: 'Upload CSV' },
        scale: { type: 'select', widget: 'segmented', scope: 'view', options: ['Linear', 'Log'], default: 'Linear' },
        smoothing: { type: 'number', widget: 'slider', scope: 'view', min: 1, max: 14, default: 3 },
      }

      const wrapper = mount(DotFilterBar, {
        props: {
          params,
          paramValues: { qa_buffer: 5, region: 'EMEA', csv_upload: null },
        },
        global: {
          plugins: [pinia],
          directives: STUB_DIRECTIVES,
          provide: {
            [APP_CONTEXT_KEY]: { appId: 'launch_control', staticMode: true, baseUrl: '' },
          },
        },
      })

      await nextTick()

      // Data-scoped slider is disabled in DOM with muted class & frozen title
      const qaWrapper = wrapper.find('[data-test="filter-qa_buffer"]')
      const qaSlider = wrapper.find('[data-test="slider-qa_buffer"]')
      expect(qaWrapper.classes()).toContain('dot-control-disabled')
      expect(qaWrapper.attributes('title')).toBe('Frozen in static snapshot')
      expect(qaSlider.element.disabled).toBe(true)

      // Data-scoped select trigger is disabled
      const regionBtn = wrapper.find('[data-test="filter-region"]')
      expect(regionBtn.element.disabled).toBe(true)
      expect(regionBtn.attributes('title')).toBe('Frozen in static snapshot')

      // File upload filter is disabled in DOM and handler refuses fetch
      const fileWrapper = wrapper.find('[data-test="filter-csv_upload"]')
      expect(fileWrapper.classes()).toContain('dot-control-disabled')
      expect(fileWrapper.attributes('title')).toBe('Frozen in static snapshot')
      expect(fileWrapper.find('input[type="file"]').element.disabled).toBe(true)
      expect(fileWrapper.find('.dot-file-pick-btn').element.disabled).toBe(true)

      await wrapper.vm.uploadFile('csv_upload', params.csv_upload, new File(['a,b\n1,2'], 'test.csv'))
      expect(fetchSpy).not.toHaveBeenCalled()

      // Data-scoped mutations emit nothing
      wrapper.vm.handleContinuousChange('qa_buffer', 0)
      wrapper.vm.handleChange('region', 'NA')
      expect(wrapper.emitted('update:paramValues')).toBeUndefined()

      // View-scoped controls remain 100% live and interactive
      const logBtn = wrapper.find('[data-test="segment-scale-Log"]')
      expect(logBtn.element.disabled).toBe(false)
      await logBtn.trigger('click')
      expect(appStore.viewValues.scale).toBe('Log')

      const smoothSlider = wrapper.find('[data-test="slider-smoothing"]')
      expect(smoothSlider.element.disabled).toBe(false)
      await smoothSlider.setValue(7)
      await smoothSlider.trigger('input')
      expect(appStore.viewValues.smoothing).toBe(7)

      wrapper.unmount()
    })

    it('ignores data-scoped param updates in useStandaloneRuntime.updateParamValues in static mode', async () => {
      window.__DOT_APP_STATIC_BUNDLE__ = {
        active_app_id: 'snap_app',
        document: makeSimpleDoc('Snapshot', 'Static body', {
          params: {
            qa_buffer: { type: 'number', default: 5 },
            scale: { type: 'select', scope: 'view', default: 'Linear' },
          },
        }),
        param_values: { qa_buffer: 5, scale: 'Linear' },
        datasets: {},
        artifacts: {},
      }

      let rt
      const Harness = defineComponent({
        setup() {
          rt = useStandaloneRuntime({ syncUrl: false })
          return () => null
        },
      })
      const wrapper = mount(Harness, { global: { plugins: [pinia] } })
      await rt.loadApp('snap_app')

      expect(rt.paramValues.value.qa_buffer).toBe(5)
      // Attempt to mutate both data-scoped and view-scoped params
      rt.updateParamValues({ qa_buffer: 0, scale: 'Log' })
      expect(rt.paramValues.value.qa_buffer).toBe(5)
      expect(rt.paramValues.value.scale).toBe('Log')
      expect(useAppStore().viewValues.scale).toBe('Log')

      wrapper.unmount()
    })

    it('disables action buttons in static mode both in DOM and inside handleActionClick', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch')
      const wrapper = mount(DashboardRenderer, {
        props: {
          node: { tag: 'button', attrs: { action: 'record_signoff' }, text: 'Record Launch Sign-off' },
        },
        global: {
          plugins: [pinia],
          directives: STUB_DIRECTIVES,
          provide: {
            [APP_CONTEXT_KEY]: { appId: 'launch_control', staticMode: true, baseUrl: '' },
          },
        },
      })

      const btn = wrapper.find('button')
      expect(btn.element.disabled).toBe(true)
      await wrapper.vm.handleActionClick()
      expect(fetchSpy).not.toHaveBeenCalled()

      wrapper.unmount()
    })
  })

  // ── 3. Static Plotly Bundle Registers 3D/Geo/Financial/Statistical Traces & Rejects Unknown ──
  describe('3. staticPlotlyBundle registers required trace types and rejects unregistered ones', () => {
    it('registers all required 2D, 3D, geo, financial, and statistical trace types', async () => {
      const required = [
        'scatter3d',
        'surface',
        'choropleth',
        'scattergeo',
        'sankey',
        'box',
        'violin',
        'heatmap',
        'histogram',
        'pie',
        'bar',
        'scatter',
        'table',
        'indicator',
        'candlestick',
        'waterfall',
        'funnel',
      ]
      for (const t of required) {
        expect(REGISTERED_TRACE_TYPES.has(t)).toBe(true)
      }

      await expect(
        ensureTraces([{ type: 'scatter3d' }, { type: 'choropleth' }, { type: 'surface' }, { type: 'sankey' }])
      ).resolves.toBeUndefined()
    })

    it('rejects unregistered trace types with a clear error instead of silently downgrading to scatter', async () => {
      await expect(ensureTraces([{ type: 'mesh3d' }])).rejects.toThrow(/Unsupported Plotly trace type.*mesh3d/i)
      await expect(ensureTraceModules([{ type: 'totally_unknown_trace' }])).rejects.toThrow(
        /totally_unknown_trace/i
      )
    })
  })

  // ── 4. Disabled Action Button (<button action="confirm" disabled>) ──
  describe('4. Disabled action button parses HTML boolean disabled="" correctly', () => {
    it('renders disabled=true and blocks handleActionClick when disabled attribute is empty string', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch')
      const wrapper = mount(DashboardRenderer, {
        props: {
          node: { tag: 'button', attrs: { action: 'confirm', disabled: '' }, text: 'Confirm' },
        },
        global: {
          plugins: [pinia],
          directives: STUB_DIRECTIVES,
          provide: {
            [APP_CONTEXT_KEY]: { appId: 'my_app', staticMode: false, baseUrl: '' },
          },
        },
      })

      expect(wrapper.find('button').element.disabled).toBe(true)
      await wrapper.vm.handleActionClick()
      expect(fetchSpy).not.toHaveBeenCalled()

      // Explicit disabled="false" remains enabled
      await wrapper.setProps({
        node: { tag: 'button', attrs: { action: 'confirm', disabled: 'false' }, text: 'Confirm' },
      })
      expect(wrapper.find('button').element.disabled).toBe(false)

      wrapper.unmount()
    })
  })

  // ── 5. Production Broken App Shows Error Card Instead of Empty Business Result ──
  describe('5. Production broken app shows error card instead of empty business canvas', () => {
    it('renders production-safe parse error alert BEFORE document body when parseErrors exist', async () => {
      vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
        const u = String(url)
        if (u.endsWith('/state')) return makeJsonResponse({ state: {} })
        if (u.endsWith('/api/apps/broken_app/shell')) {
          return makeJsonResponse({
            title: 'Broken App',
            rel_path: 'broken_app.app',
            parse_errors: [{ message: 'Unknown query type "raw-sqll"', start_line: 5 }],
            source_lines: ['<query name="bad" type="raw-sqll">SELECT 1</query>'],
            document: makeSimpleDoc('Broken App', 'Booked {{good.val}}', {
              queries: [{ name: 'good', body: 'SELECT 42 AS val' }],
            }),
          })
        }
        return makeJsonResponse({}, { status: 404 })
      })

      // Production mode: showDevOverlay = false
      const prodWrapper = mount(DotApp, {
        props: { appId: 'broken_app', syncUrl: false, showDevOverlay: false, showToasts: false },
        global: { plugins: [pinia], directives: STUB_DIRECTIVES, stubs: { Teleport: true } },
      })

      await flushPromises()
      await nextTick()

      // Must NOT silently display "Booked —"
      expect(prodWrapper.find('.dot-app-body').exists()).toBe(false)
      expect(prodWrapper.text()).not.toContain('Booked')
      // Must show clean production-safe parse error alert
      const errCard = prodWrapper.find('[data-test="app-parse-error"]')
      expect(errCard.exists()).toBe(true)
      expect(errCard.attributes('role')).toBe('alert')
      expect(errCard.text()).toContain('Unable to load this app')
      expect(prodWrapper.find('.dot-dev-overlay-backdrop').exists()).toBe(false)
      prodWrapper.unmount()

      // Dev mode: showDevOverlay = true still renders DevErrorOverlay AND hides partial empty canvas
      const devWrapper = mount(DotApp, {
        props: { appId: 'broken_app', syncUrl: false, showDevOverlay: true, showToasts: false },
        global: { plugins: [pinia], directives: STUB_DIRECTIVES, stubs: { Teleport: true } },
      })

      await flushPromises()
      await nextTick()

      expect(devWrapper.find('.dot-app-body').exists()).toBe(false)
      expect(devWrapper.find('.dot-dev-overlay-backdrop').exists()).toBe(true)
      devWrapper.unmount()
    })
  })

  // ── 6. Navigating Within 250ms Preserves Saved State ──
  describe('6. Navigating within 250ms flushes pending dot.store writes for outgoing app', () => {
    it('drains debounced writes to the originating appId on fast app switch and on unmount', async () => {
      const statePosts = []
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, opts = {}) => {
        const u = String(url)
        if (u.endsWith('/state') && opts.method === 'POST') {
          statePosts.push({ url: u, body: JSON.parse(opts.body) })
          return makeJsonResponse({ ok: true })
        }
        if (u.endsWith('/state')) {
          return makeJsonResponse({ state: {} })
        }
        if (u.includes('/shell')) {
          const id = u.includes('app_b') ? 'app_b' : 'app_a'
          return makeJsonResponse({
            title: id,
            parse_errors: [],
            document: makeSimpleDoc(id, `Body of ${id}`),
          })
        }
        if (u.includes('/runtime/stream')) {
          return makeJsonResponse({ datasets: {}, artifacts: {} })
        }
        return makeJsonResponse({}, { status: 404 })
      })

      const wrapper = mount(DotApp, {
        props: { appId: 'app_a', syncUrl: false, showDevOverlay: false, showToasts: false },
        global: { plugins: [pinia], directives: STUB_DIRECTIVES, stubs: { Teleport: true } },
      })

      await flushPromises()
      await nextTick()

      // Write state on app_a and switch to app_b immediately (within 250ms debounce)
      window.dot.store.set('selected_tab', 'forecast')
      await wrapper.setProps({ appId: 'app_b' })
      await flushPromises()
      await nextTick()

      expect(statePosts).toContainEqual({
        url: '/api/apps/app_a/state',
        body: { key: 'selected_tab', value: 'forecast', delete: false },
      })

      // Write state on app_b and immediately unmount (within 250ms debounce)
      window.dot.store.set('note', 'keep-me')
      wrapper.unmount()
      await flushPromises()

      expect(statePosts).toContainEqual({
        url: '/api/apps/app_b/state',
        body: { key: 'note', value: 'keep-me', delete: false },
      })
    })
  })

  // ── 7. Markdown Citations Do Not Corrupt Image alt Attributes ──
  describe('7. DotMarkdown resolves citations via markdown-it tokens without corrupting image alt attributes', () => {
    it('renders image alt & title citations as escaped plain text while keeping prose & table citations as buttons', async () => {
      const datasets = {
        q: {
          rows: [
            {
              quarter: 'Q4',
              rev: 9208268,
              tricky: 'Q4 "quoted" <script>alert(1)</script>',
            },
          ],
        },
      }
      const queries = [{ name: 'q', body: 'SELECT 1' }]

      const wrapper = mount(DotMarkdown, {
        props: {
          node: {
            tag: 'md',
            attrs: {},
            text: `
              ![Quarterly {{q.quarter}} trend](assets/trend.png "Report {{q.quarter}}")

              ![Tricky {{q.tricky}}](assets/safe.png)

              Revenue reached **{{q.rev | currency}}** in {{q.quarter}}.

              | Metric | Value |
              | --- | --- |
              | Revenue | {{q.rev | currency}} |
            `,
          },
          datasets,
          queries,
        },
        global: {
          plugins: [pinia],
          directives: STUB_DIRECTIVES,
          stubs: { Teleport: true },
        },
      })

      await nextTick()

      const imgs = wrapper.findAll('img')
      expect(imgs.length).toBe(2)
      expect(imgs[0].attributes('alt')).toBe('Quarterly Q4 trend')
      expect(imgs[0].attributes('title')).toBe('Report Q4')
      expect(imgs[0].attributes('data-cite-q')).toBeUndefined()

      // Tricky quotes/tags in alt stay safely inside alt without DOM corruption or scripts
      expect(imgs[1].attributes('alt')).toBe('Tricky Q4 "quoted" <script>alert(1)</script>')
      expect(wrapper.find('script').exists()).toBe(false)
      expect(wrapper.text()).not.toContain('Q4">')
      expect(wrapper.html()).not.toContain('DOTCITE')

      // Normal prose and Markdown table cells still emit native citation buttons
      const cites = wrapper.findAll('button.dot-cite')
      expect(cites.map(c => c.text())).toEqual(['$9,208,268', 'Q4', '$9,208,268'])
      expect(wrapper.find('td button.dot-cite').text()).toBe('$9,208,268')

      wrapper.unmount()
    })
  })

  // ── 8. Static Export Bundles Layout Utilities ──
  describe('8. static-main.js imports app-utilities.css for offline layout utilities', () => {
    it('imports ../public/app-utilities.css directly in static-main.js and bundles .max-w-6xl into static-viewer.css', () => {
      const staticMainPath = path.resolve(__dirname, '../src/static-main.js')
      const content = fs.readFileSync(staticMainPath, 'utf-8')
      expect(content).toContain("import '../public/app-utilities.css'")

      const builtStaticCssPath = path.resolve(__dirname, '../../../python/dot_apps/static/standalone/static-viewer.css')
      if (fs.existsSync(builtStaticCssPath)) {
        const css = fs.readFileSync(builtStaticCssPath, 'utf-8')
        expect(css).toMatch(/\.dot-app-scope\s+\.max-w-6xl\{max-width:72rem\}/)
      }
    })
  })

  // ── 9. Gallery Startup HTTP 503 Reports Error + Retry Instead of "No apps yet" ──
  describe('9. AppShell shows error + Retry on /api/apps HTTP 503 instead of "No apps yet"', () => {
    it('renders apps-load-error with apps-retry-btn on 503 and recovers on retry', async () => {
      let failOnce = true
      vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
        const u = String(url)
        if (u.endsWith('/api/config')) return makeJsonResponse({ dev: false })
        if (u.endsWith('/api/apps')) {
          if (failOnce) {
            failOnce = false
            return makeJsonResponse({ detail: 'Backend warming up' }, { status: 503 })
          }
          return makeJsonResponse({
            apps: [
              { id: 'app_one', title: 'App One', rel_path: 'app_one.app' },
              { id: 'app_two', title: 'App Two', rel_path: 'app_two.app' },
            ],
          })
        }
        return makeJsonResponse({}, { status: 404 })
      })

      const wrapper = mount(AppShell, {
        global: {
          plugins: [pinia],
          directives: STUB_DIRECTIVES,
          stubs: { DotApp: true, ToastStack: true, Teleport: true },
        },
      })

      await flushPromises()
      await nextTick()

      expect(wrapper.find('[data-test="apps-load-error"]').exists()).toBe(true)
      expect(wrapper.text()).toContain('Unable to load apps')
      expect(wrapper.text()).toContain('Backend warming up')
      expect(wrapper.text()).not.toContain('No apps yet')

      const retryBtn = wrapper.find('[data-test="apps-retry-btn"]')
      expect(retryBtn.exists()).toBe(true)
      await retryBtn.trigger('click')
      await flushPromises()
      await nextTick()

      expect(wrapper.find('[data-test="apps-load-error"]').exists()).toBe(false)
      expect(wrapper.find('[data-test="gallery-home"]').exists()).toBe(true)
      expect(wrapper.findAll('.dot-gallery-card').length).toBe(2)

      wrapper.unmount()
    })

    it('still shows "No apps yet" onboarding for a successful 200 with 0 apps', async () => {
      vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
        const u = String(url)
        if (u.endsWith('/api/config')) return makeJsonResponse({ dev: false })
        if (u.endsWith('/api/apps')) return makeJsonResponse({ apps: [] })
        return makeJsonResponse({}, { status: 404 })
      })

      const wrapper = mount(AppShell, {
        global: {
          plugins: [pinia],
          directives: STUB_DIRECTIVES,
          stubs: { DotApp: true, ToastStack: true, Teleport: true },
        },
      })

      await flushPromises()
      await nextTick()

      expect(wrapper.find('[data-test="apps-load-error"]').exists()).toBe(false)
      expect(wrapper.text()).toContain('No apps yet')

      wrapper.unmount()
    })
  })

  // ── 10. Gallery Dark-Mode CSS Scoped to .dot-gallery.dark ──
  describe('10. Dark-mode scoped CSS has zero :global(.dark) leaks', () => {
    it('binds .dark on .dot-gallery via dark prop and has no :global(.dark) selectors in shell SFCs', () => {
      const wrapper = mount(GalleryHome, {
        props: {
          apps: [{ id: 'a1', title: 'Alpha' }],
          dark: true,
        },
      })
      expect(wrapper.find('.dot-gallery').classes()).toContain('dark')
      wrapper.unmount()

      for (const rel of [
        '../src/shell/GalleryHome.vue',
        '../src/shell/AppShell.vue',
        '../src/shell/DotApp.vue',
        '../src/shell/ToastStack.vue',
      ]) {
        const content = fs.readFileSync(path.resolve(__dirname, rel), 'utf-8')
        expect(content).not.toMatch(/:global\(\.dark\)/)
      }

      // Verify compiled standalone CSS has no leaked bare .dark rules with non-variable properties
      const builtStaticCssPath = path.resolve(__dirname, '../../../python/dot_apps/static/standalone/static-viewer.css')
      if (fs.existsSync(builtStaticCssPath)) {
        const css = fs.readFileSync(builtStaticCssPath, 'utf-8')
        const leakedBareDark =
          /(^|[},])\s*\.dark(?:\[data-v-[^\]]+\])?\s*\{[^}]*(?:^|[;{]\s*)(?:background|box-shadow|border-color)\s*:/g
        expect(css.match(leakedBareDark)).toBeNull()
      }
    })
  })

  // ── 11. Modal Focus Management & Native Citation Buttons ──
  describe('11. Modal focus management (QueryInspectorDrawer, DevErrorOverlay) & native CitedText buttons', () => {
    it('moves focus into QueryInspectorDrawer, traps Tab/Shift+Tab, and restores focus to opener on close', async () => {
      const opener = document.createElement('button')
      opener.textContent = 'Open Inspector'
      document.body.appendChild(opener)
      opener.focus()
      expect(document.activeElement).toBe(opener)

      const wrapper = mount(QueryInspectorDrawer, {
        attachTo: document.body,
        props: {
          open: false,
          queries: [{ name: 'q1', type: 'sql', body: 'SELECT 1' }],
          telemetry: { q1: { status: 'completed', execution_time_ms: 12, row_count: 1 } },
        },
        global: { stubs: { Teleport: true } },
      })

      await wrapper.setProps({ open: true })
      await nextTick()
      await nextTick()

      const drawer = wrapper.find('.dot-inspector-drawer').element
      expect(drawer.contains(document.activeElement)).toBe(true)

      const buttons = [...drawer.querySelectorAll('button:not([disabled])')]
      expect(buttons.length).toBeGreaterThanOrEqual(2)
      const first = buttons[0]
      const last = buttons[buttons.length - 1]

      // Tab from last wraps to first
      last.focus()
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
      expect(document.activeElement).toBe(first)

      // Shift+Tab from first wraps to last
      first.focus()
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })
      )
      expect(document.activeElement).toBe(last)

      // Closing restores focus to opener
      await wrapper.setProps({ open: false })
      await nextTick()
      await nextTick()
      expect(document.activeElement).toBe(opener)

      wrapper.unmount()
      opener.remove()
    })

    it('moves focus into DevErrorOverlay, traps Tab/Shift+Tab, and restores focus to opener on dismiss', async () => {
      const opener = document.createElement('button')
      opener.textContent = 'Trigger'
      document.body.appendChild(opener)
      opener.focus()
      expect(document.activeElement).toBe(opener)

      const wrapper = mount(DevErrorOverlay, {
        attachTo: document.body,
        props: {
          errors: [{ message: 'Bad syntax', start_line: 2 }],
          sourceLines: ['<html>', '<bad>', '</html>'],
          filePath: 'broken.app',
          dismissed: false,
        },
        global: { stubs: { Teleport: true } },
      })

      await nextTick()
      await nextTick()

      const panel = wrapper.find('.dot-dev-overlay-panel').element
      expect(panel.contains(document.activeElement)).toBe(true)

      const buttons = [...panel.querySelectorAll('button:not([disabled])')]
      expect(buttons.length).toBeGreaterThanOrEqual(2)
      const first = buttons[0]
      const last = buttons[buttons.length - 1]

      last.focus()
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
      expect(document.activeElement).toBe(first)

      first.focus()
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })
      )
      expect(document.activeElement).toBe(last)

      await wrapper.setProps({ dismissed: true })
      await nextTick()
      await nextTick()
      expect(document.activeElement).toBe(opener)

      wrapper.unmount()
      opener.remove()
    })

    it('renders CitedText citations as real native <button type="button" class="dot-cite">', async () => {
      const wrapper = mount(CitedText, {
        props: {
          text: 'Total revenue is {{kpi.rev | currency}}.',
          datasets: { kpi: { rows: [{ rev: 42000 }], compiled_query: 'SELECT 42000 AS rev' } },
          queries: [{ name: 'kpi', body: 'SELECT 42000 AS rev' }],
        },
        global: {
          plugins: [pinia],
          directives: STUB_DIRECTIVES,
          stubs: { Teleport: true },
        },
      })

      const cite = wrapper.find('.dot-cite')
      expect(cite.exists()).toBe(true)
      expect(cite.element.tagName).toBe('BUTTON')
      expect(cite.attributes('type')).toBe('button')
      expect(cite.attributes('role')).toBeUndefined()
      expect(cite.text()).toBe('$42,000')

      await cite.trigger('click')
      await nextTick()
      expect(wrapper.vm.citeTarget).toEqual({ q: 'kpi', col: 'rev' })

      wrapper.unmount()
    })
  })
})
