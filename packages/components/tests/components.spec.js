import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, nextTick } from 'vue'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

vi.mock('@iconify/vue', () => ({
  Icon: { name: 'Icon', props: ['icon'], template: '<span class="mock-icon" />' },
}))

import NativeChart from '@/components/charts/NativeChart.vue'
import HeatmapChart from '@/components/charts/HeatmapChart.vue'
import DotChartCard from '@/components/dashboard/DotChartCard.vue'
import DotFilterBar from '@/components/dashboard/DotFilterBar.vue'
import DevErrorOverlay from '@/shell/DevErrorOverlay.vue'
import QueryInspectorDrawer from '@/shell/QueryInspectorDrawer.vue'
import AppShell from '@/shell/AppShell.vue'
import { useStandaloneRuntime } from '@/shell/useStandaloneRuntime'
import { readParamValuesFromQuery } from '@/utils/appParamUrl'
import { ensureAppUtilitiesLoaded } from '@/composables/useAppUtilities'
import { formatKpi, preciseValueLabel } from '@/utils/kpiFormat'
import { contrastTextColor } from '@/composables/useTheme'
import { inkOn } from '@/components/charts/seriesColors'
import { useUserStore } from '@/stores/userStore'
import { useAppStore } from '@/stores/appStore'
import { useGlobalStore } from '@/stores/globalStore'

// ResizeObserver mock that reports a realistic 640x320 card box so ChartFrame's
// useElementSize() renders the full CartesianChart SVG in happy-dom.
globalThis.ResizeObserver = class MockResizeObserver {
  constructor(cb) {
    this.cb = cb
  }
  observe(target) {
    this.cb(
      [
        {
          target,
          contentRect: { width: 640, height: 320, top: 0, left: 0, right: 640, bottom: 320 },
          contentBoxSize: [{ inlineSize: 640, blockSize: 320 }],
          borderBoxSize: [{ inlineSize: 640, blockSize: 320 }],
        },
      ],
      this
    )
  }
  unobserve() {}
  disconnect() {}
}

const STUB_DIRECTIVES = {
  tooltip: {},
  'dompurify-html': {},
}

const ICON_STUB = { Icon: true }

describe('Cycle 1 Frontend Component Tests', () => {
  let pinia

  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
    document.querySelectorAll('link[data-dot-app-utilities]').forEach(el => el.remove())
  })

  describe('NativeChart / CartesianChart log scale currency formatting (P0-6)', () => {
    it('preserves $ currency formatting on y-axis ticks when view-scale switches to Log', async () => {
      const appStore = useAppStore()
      appStore.resetViewValues({ scale_ctrl: 'Log' })

      const dataset = {
        columns: [
          { name: 'month', type: 'string' },
          { name: 'revenue', type: 'number' },
        ],
        rows: [
          { month: '2025-01-01', revenue: 1000 },
          { month: '2025-02-01', revenue: 10000 },
          { month: '2025-03-01', revenue: 100000 },
          { month: '2025-04-01', revenue: 1000000 },
        ],
      }

      const wrapper = mount(NativeChart, {
        global: {
          plugins: [pinia],
          directives: STUB_DIRECTIVES,
          stubs: ICON_STUB,
        },
        props: {
          attrs: {
            id: 'rev-chart',
            type: 'line',
            x: 'month',
            y: 'revenue',
            fmt: 'currency',
            currency: 'USD',
            'view-scale': 'scale_ctrl',
          },
          dataset,
        },
      })

      await flushPromises()
      await nextTick()

      // Read SVG y-axis tick labels rendered by CartesianChart
      const texts = wrapper
        .findAll('svg text')
        .map(el => el.text().trim())
        .filter(Boolean)

      const currencyTicks = texts.filter(t => t.startsWith('$'))
      expect(currencyTicks.length).toBeGreaterThan(0)
      expect(currencyTicks.some(t => /^\$\d/.test(t))).toBe(true)

      wrapper.unmount()
    })
  })

  describe('DotChartCard deterministic Plotly Dark Mode (P0-5)', () => {
    it('applies dark gridlines to all axes, scrubs template.layout, and preserves author fillcolor & line.color', () => {
      const userStore = useUserStore()
      userStore.setDarkMode(true)

      const rawFigure = {
        data: [
          {
            type: 'scatter',
            mode: 'lines',
            name: 'Forecast',
            x: ['2025-01', '2025-02', '2025-03'],
            y: [100, 140, 180],
            line: { color: '#ff5500', width: 2.5 },
            fillcolor: 'rgba(255, 85, 0, 0.25)',
            fill: 'tozeroy',
          },
          {
            type: 'scatter',
            mode: 'markers',
            name: 'Actual',
            x: ['2025-01', '2025-02', '2025-03'],
            y: [95, 145, 175],
            marker: { color: '#00cc88' },
          },
        ],
        layout: {
          // Deliberately omit layout.xaxis and layout.yaxis to verify initialization,
          // and include yaxis2 + Plotly Python's default white template!
          yaxis2: { overlaying: 'y', side: 'right' },
          template: {
            layout: {
              plot_bgcolor: 'white',
              paper_bgcolor: 'white',
              font: { color: '#2a3f5f' },
              xaxis: { gridcolor: '#EBF0F8', linecolor: '#EBF0F8', zerolinecolor: '#EBF0F8' },
              yaxis: { gridcolor: '#EBF0F8', linecolor: '#EBF0F8', zerolinecolor: '#EBF0F8' },
            },
          },
        },
      }

      const wrapper = mount(DotChartCard, {
        global: {
          plugins: [pinia],
          directives: STUB_DIRECTIVES,
          stubs: {
            ...ICON_STUB,
            PlotlyChart: true,
            NativeChart: true,
            AnswerChart: true,
          },
        },
        props: {
          node: {
            tag: 'chart',
            attrs: {
              id: 'py-fig',
              type: 'plotly',
              source: 'forecast_py',
              title: 'Forecast',
            },
          },
          dataset: {
            status: 'completed',
            figure: rawFigure,
            rows: [],
            columns: [],
          },
        },
      })

      const cfg = wrapper.vm.responsiveChartConfig
      expect(cfg).toBeTruthy()

      // xaxis, yaxis, and yaxis2 all get dark mode gridlines and font colors
      for (const axisKey of ['xaxis', 'yaxis', 'yaxis2']) {
        expect(cfg.layout[axisKey]).toBeTruthy()
        expect(cfg.layout[axisKey].color).toBe('#e5e5e5')
        expect(cfg.layout[axisKey].gridcolor).toBe('rgba(255,255,255,0.08)')
        expect(cfg.layout[axisKey].zerolinecolor).toBe('rgba(255,255,255,0.08)')
        expect(cfg.layout[axisKey].linecolor).toBe('rgba(255,255,255,0.08)')
      }

      // template.layout is scrubbed so Plotly's default white theme never leaks through
      const tl = cfg.layout.template.layout
      expect(tl.plot_bgcolor).toBe('rgba(0,0,0,0)')
      expect(tl.paper_bgcolor).toBe('rgba(0,0,0,0)')
      expect(tl.font.color).toBe('#e5e5e5')
      expect(tl.xaxis.gridcolor).toBe('rgba(255,255,255,0.08)')
      expect(tl.xaxis.linecolor).toBe('rgba(255,255,255,0.08)')
      expect(tl.xaxis.zerolinecolor).toBe('rgba(255,255,255,0.08)')
      expect(tl.yaxis.gridcolor).toBe('rgba(255,255,255,0.08)')
      expect(tl.yaxis.linecolor).toBe('rgba(255,255,255,0.08)')
      expect(tl.yaxis.zerolinecolor).toBe('rgba(255,255,255,0.08)')

      // Author-specified trace colors & fills are NOT clobbered
      expect(cfg.data[0].line.color).toBe('#ff5500')
      expect(cfg.data[0].fillcolor).toBe('rgba(255, 85, 0, 0.25)')
      expect(cfg.data[1].marker.color).toBe('#00cc88')
      // Fallback colorway is still provided
      expect(Array.isArray(cfg.layout.colorway)).toBe(true)
      expect(cfg.layout.colorway.length).toBeGreaterThan(0)

      wrapper.unmount()
    })

    it('uses subtle light-mode gridlines (rgba(0,0,0,0.07)) in light mode', () => {
      const userStore = useUserStore()
      userStore.setDarkMode(false)

      const wrapper = mount(DotChartCard, {
        global: {
          plugins: [pinia],
          directives: STUB_DIRECTIVES,
          stubs: { ...ICON_STUB, PlotlyChart: true, NativeChart: true, AnswerChart: true },
        },
        props: {
          node: {
            tag: 'chart',
            attrs: { id: 'py-light', type: 'plotly', source: 'q1' },
          },
          dataset: {
            status: 'completed',
            figure: {
              data: [{ type: 'scatter', x: [1, 2], y: [3, 4] }],
              layout: {},
            },
          },
        },
      })

      const cfg = wrapper.vm.responsiveChartConfig
      expect(cfg.layout.xaxis.gridcolor).toBe('rgba(0,0,0,0.07)')
      expect(cfg.layout.yaxis.gridcolor).toBe('rgba(0,0,0,0.07)')

      wrapper.unmount()
    })
  })

  describe('DotFilterBar popover closing on selection (P1-1)', () => {
    it('closes single-select popover on selecting an option and on selecting "All"', async () => {
      const wrapper = mount(DotFilterBar, {
        global: {
          plugins: [pinia],
          directives: STUB_DIRECTIVES,
        },
        props: {
          params: {
            region: {
              type: 'select',
              label: 'Region',
              options: ['North America', 'EMEA', 'APAC'],
            },
          },
          paramValues: { region: 'North America' },
        },
      })

      // Open the single-select popover (reka-ui >=2.12 loads PopoverContentNonModal via defineAsyncComponent)
      wrapper.vm.openState.region = true
      await nextTick()
      expect(wrapper.vm.openState.region).toBe(true)

      await vi.waitFor(
        () => {
          expect(wrapper.find('[data-test="option-region-EMEA"]').exists()).toBe(true)
        },
        { timeout: 5000, interval: 10 }
      )
      const emeaBtn = wrapper.find('[data-test="option-region-EMEA"]')
      await emeaBtn.trigger('click')
      await nextTick()

      expect(wrapper.emitted('update:paramValues')?.[0]?.[0]).toEqual({ region: 'EMEA' })
      expect(wrapper.vm.openState.region).toBe(false)

      // Re-open and click "All"
      wrapper.vm.openState.region = true
      await nextTick()
      expect(wrapper.vm.openState.region).toBe(true)

      await vi.waitFor(
        () => {
          expect(wrapper.find('[data-test="option-region-all"]').exists()).toBe(true)
        },
        { timeout: 5000, interval: 10 }
      )
      const allBtn = wrapper.find('[data-test="option-region-all"]')
      await allBtn.trigger('click')
      await nextTick()

      expect(wrapper.emitted('update:paramValues')?.[1]?.[0]).toEqual({ region: '' })
      expect(wrapper.vm.openState.region).toBe(false)

      wrapper.unmount()
    })

    it('closes relative_date, date, month, and date_range popovers via openState', async () => {
      const wrapper = mount(DotFilterBar, {
        global: {
          plugins: [pinia],
          directives: STUB_DIRECTIVES,
        },
        props: {
          params: {
            period: { type: 'relative_date', options: ['last_7d', 'last_30d'] },
            day: { type: 'date' },
            month: { type: 'month' },
            span: { type: 'date_range' },
          },
          paramValues: {
            period: 'last_7d',
            day: '2025-01-15',
            month: '2025-01',
            span: { start: '2025-01-01', end: '2025-01-31' },
          },
        },
      })

      // relative_date preset
      wrapper.vm.openState.period = true
      wrapper.vm.handleChange('period', 'last_30d')
      expect(wrapper.vm.openState.period).toBe(false)

      // date selection
      wrapper.vm.openState.day = true
      wrapper.vm.handleChange('day', '2025-02-01')
      expect(wrapper.vm.openState.day).toBe(false)

      // month selection
      wrapper.vm.openState.month = true
      wrapper.vm.handleChange('month', '2025-03')
      expect(wrapper.vm.openState.month).toBe(false)

      // date_range apply & clear
      wrapper.vm.openState.span = true
      wrapper.vm.handleDateRangeCalendar('span', {
        start: { year: 2025, month: 2, day: 1 },
        end: { year: 2025, month: 2, day: 28 },
      })
      expect(wrapper.vm.openState.span).toBe(false)

      wrapper.vm.openState.span = true
      wrapper.vm.handleChange('span', { start: null, end: null })
      expect(wrapper.vm.openState.span).toBe(false)

      wrapper.unmount()
    })
  })

  describe('DevErrorOverlay source snippets and line badges', () => {
    it('renders source snippets and line badges when start_line is present', async () => {
      const sourceLines = [
        '<app title="Broken App">',
        '  <query name="sales" sql="SELECT 1" />',
        '  <chart type="bar" source="missing_query" x="a" y="b" />',
        '  <p>Footer</p>',
        '</app>',
      ]

      const wrapper = mount(DevErrorOverlay, {
        props: {
          filePath: 'apps/sales.app',
          sourceLines,
          dismissed: false,
          errors: [
            {
              start_line: 3,
              end_line: 3,
              element: 'chart',
              attr: 'source',
              message: 'Unknown query "missing_query"',
            },
          ],
        },
        global: {
          stubs: { Teleport: true },
        },
      })

      await nextTick()

      expect(wrapper.find('.dot-dev-overlay-badge').text()).toContain('1 Parse Error')
      expect(wrapper.find('.dot-dev-overlay-filepath').text()).toBe('apps/sales.app')
      expect(wrapper.find('.dot-dev-error-loc').text()).toContain('Line 3')
      expect(wrapper.find('.dot-dev-error-tag').text()).toBe('<chart>')
      expect(wrapper.find('.dot-dev-error-attr').text()).toBe('source')
      expect(wrapper.find('.dot-dev-error-message').text()).toContain('Unknown query "missing_query"')

      const highlighted = wrapper.find('.dot-dev-code-line--highlight')
      expect(highlighted.exists()).toBe(true)
      expect(highlighted.find('.dot-dev-code-lineno').text()).toBe('3')
      expect(highlighted.find('.dot-dev-code-text').text()).toContain('source="missing_query"')

      wrapper.unmount()
    })
  })

  describe('appParamUrl reserved keys (P1-10)', () => {
    it('ignores reserved "app" query param when reading filter values', () => {
      const parsed = readParamValuesFromQuery({
        app: 'sales_overview',
        region: 'EMEA',
        theme: 'dark',
        refresh: '1',
      })
      expect(parsed).toEqual({ region: 'EMEA' })
      expect(parsed).not.toHaveProperty('app')
    })
  })

  describe('useAppUtilities baseUrl support (P0-7)', () => {
    it('prefixes app-utilities.css with the provided baseUrl', () => {
      let appended = null
      vi.spyOn(document.head, 'appendChild').mockImplementation(node => {
        appended = node
        return node
      })
      ensureAppUtilitiesLoaded('http://localhost:8501/')
      expect(appended).toBeTruthy()
      expect(appended.getAttribute('href')).toBe('http://localhost:8501/app-utilities.css')
      expect(appended.hasAttribute('data-dot-app-utilities')).toBe(true)
    })
  })
})

describe('Cycle 2 Frontend Polish & Fixes Tests', () => {
  let pinia

  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
    window.history.replaceState(null, '', '/')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    document.body.innerHTML = ''
    window.history.replaceState(null, '', '/')
  })

  function mockAppShellFetch({ apps = [], config = { dev: false } } = {}) {
    return vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
      const u = String(url)
      if (u.endsWith('/api/config')) {
        return { ok: true, json: async () => config }
      }
      if (u.endsWith('/api/apps')) {
        return { ok: true, json: async () => ({ apps }) }
      }
      return { ok: false, status: 404, json: async () => ({}) }
    })
  }

  describe('AppShell empty-state starterAppSnippet (P0)', () => {
    it('renders a valid v2 HTML .app document with <!doctype html> and <query type="raw-sql">', async () => {
      mockAppShellFetch({ apps: [], config: { dev: false } })

      const wrapper = mount(AppShell, {
        global: {
          plugins: [pinia],
          directives: STUB_DIRECTIVES,
          stubs: { DotApp: true, ToastStack: true },
        },
      })

      await flushPromises()
      await nextTick()

      const codeBlocks = wrapper.findAll('.dot-shell-snippet-code').map(el => el.text())
      const appSnippet = codeBlocks[1] || ''
      expect(appSnippet).toContain('<!doctype html>')
      expect(appSnippet).toContain('<query name="monthly" type="raw-sql">')
      expect(appSnippet).toContain('<chart type="line" source="monthly" x="month" y="revenue" fmt="currency" />')
      expect(appSnippet).not.toContain('<app ')

      wrapper.unmount()
    })
  })

  describe('AppShell minimal chrome, DevErrorOverlay gating, and Ask Dot attributes (P1)', () => {
    it('renders icon-free minimal chrome and passes showDevOverlay=false in production', async () => {
      window.history.replaceState(null, '', '/app/01_locked')
      mockAppShellFetch({
        apps: [
          { id: '01_locked', title: 'Locked App', has_lock: true },
          { id: '02_unlocked', title: 'Unlocked App', has_lock: false },
        ],
        config: { dev: false, dot_url: 'https://app.getdot.ai' },
      })

      const DotAppStub = {
        name: 'DotApp',
        props: ['appId', 'baseUrl', 'syncUrl', 'showDevOverlay', 'showToasts'],
        template: '<div class="dot-app-stub" :data-show-dev-overlay="String(showDevOverlay)" />',
      }

      const wrapper = mount(AppShell, {
        global: {
          plugins: [pinia],
          directives: STUB_DIRECTIVES,
          stubs: { DotApp: DotAppStub, ToastStack: true },
        },
      })

      await flushPromises()
      await nextTick()

      // Minimalist shell omits Lockfile topbar/sidebar badges and renders zero decorative icons
      expect(wrapper.find('.dot-shell-lock-pill').exists()).toBe(false)
      expect(wrapper.findAll('.dot-shell-app-lock').length).toBe(0)
      expect(wrapper.findAll('.mock-icon').length).toBe(0)

      // Production config (dev: false) gates DevErrorOverlay off
      const dotApp = wrapper.findComponent(DotAppStub)
      expect(dotApp.exists()).toBe(true)
      expect(dotApp.props('showDevOverlay')).toBe(false)

      // Ask Dot button exposes accessible title/aria-label with crisp plain typography
      const askDot = wrapper.find('a.dot-shell-btn--primary')
      expect(askDot.exists()).toBe(true)
      expect(askDot.attributes('title')).toBe('Ask Dot about this view')
      expect(askDot.attributes('aria-label')).toBe('Ask Dot')
      expect(askDot.text()).toBe('Ask Dot')

      // Switching apps updates active sidebar state cleanly
      const items = wrapper.findAll('.dot-shell-app-item')
      await items[1].trigger('click')
      await nextTick()
      expect(wrapper.find('.dot-shell-app-item--active').attributes('data-app-id')).toBe('02_unlocked')

      wrapper.unmount()
    })

    it('passes showDevOverlay=true to DotApp when serverConfig.dev is true', async () => {
      mockAppShellFetch({
        apps: [{ id: 'demo', title: 'Demo App', has_lock: false }],
        config: { dev: true },
      })

      const DotAppStub = {
        name: 'DotApp',
        props: ['appId', 'showDevOverlay'],
        template: '<div class="dot-app-stub" />',
      }

      const wrapper = mount(AppShell, {
        global: {
          plugins: [pinia],
          directives: STUB_DIRECTIVES,
          stubs: { DotApp: DotAppStub, ToastStack: true },
        },
      })

      await flushPromises()
      await nextTick()

      const dotApp = wrapper.findComponent(DotAppStub)
      expect(dotApp.props('showDevOverlay')).toBe(true)

      wrapper.unmount()
    })
  })

  describe('useStandaloneRuntime browser history & JSON timestamp fallback (P1 / P2-1)', () => {
    it('uses pushState for user filter changes, coalesces rapid slider drags, and reads data_computed_at', async () => {
      const shellPayload = {
        title: 'Revenue Pulse',
        has_lock: true,
        document: {
          title: 'Revenue Pulse',
          config: {
            params: {
              region: { type: 'select', default: null },
              smooth: { type: 'number', default: 1 },
            },
          },
          queries: [],
          body: { tag: 'body', attrs: {}, children: [] },
        },
        parse_errors: [],
      }

      vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
        const u = String(url)
        if (u.includes('/shell')) {
          return { ok: true, json: async () => shellPayload }
        }
        return {
          ok: true,
          headers: { get: () => 'application/json' },
          json: async () => ({
            datasets: {},
            data_computed_at: '2026-01-15T10:30:00Z',
          }),
        }
      })

      const pushSpy = vi.spyOn(window.history, 'pushState')
      const replaceSpy = vi.spyOn(window.history, 'replaceState')

      window.history.replaceState(null, '', '/app/demo')
      pushSpy.mockClear()
      replaceSpy.mockClear()

      let runtime
      const Host = defineComponent({
        setup() {
          runtime = useStandaloneRuntime({ baseUrl: '', syncUrl: true })
          return () => null
        },
      })
      const hostWrapper = mount(Host, { global: { plugins: [pinia] } })
      await runtime.loadApp('demo')

      // Initial load never pushes a redundant history entry
      expect(pushSpy).not.toHaveBeenCalled()
      expect(runtime.hasLock.value).toBe(true)
      expect(runtime.dataAsOf.value).toBe('2026-01-15T10:30:00Z')

      // User filter selection pushes a browser history entry
      runtime.updateParamValues({ region: 'EMEA', smooth: 1 })
      expect(pushSpy).toHaveBeenCalledTimes(1)
      expect(pushSpy).toHaveBeenLastCalledWith(null, '', '/app/demo?region=EMEA')

      // Calling again with identical values does NOT push or replace
      runtime.updateParamValues({ region: 'EMEA', smooth: 1 })
      expect(pushSpy).toHaveBeenCalledTimes(1)

      // Rapid slider drags on the same param within 450ms push once then coalesce via replaceState
      let now = 10000
      vi.spyOn(Date, 'now').mockImplementation(() => now)

      runtime.updateParamValues({ region: 'EMEA', smooth: 2 })
      expect(pushSpy).toHaveBeenCalledTimes(2)
      expect(pushSpy).toHaveBeenLastCalledWith(null, '', '/app/demo?region=EMEA&smooth=2')

      now += 100
      runtime.updateParamValues({ region: 'EMEA', smooth: 3 })
      expect(pushSpy).toHaveBeenCalledTimes(2)
      expect(replaceSpy).toHaveBeenCalledWith(null, '', '/app/demo?region=EMEA&smooth=3')

      now += 100
      runtime.updateParamValues({ region: 'EMEA', smooth: 4 })
      expect(pushSpy).toHaveBeenCalledTimes(2)
      expect(replaceSpy).toHaveBeenCalledWith(null, '', '/app/demo?region=EMEA&smooth=4')

      // After >450ms pause, the next change pushes a new history entry
      now += 500
      runtime.updateParamValues({ region: 'EMEA', smooth: 5 })
      expect(pushSpy).toHaveBeenCalledTimes(3)
      expect(pushSpy).toHaveBeenLastCalledWith(null, '', '/app/demo?region=EMEA&smooth=5')

      // Back/Forward popstate calls syncParamsFromUrl without pushing history
      window.history.replaceState(null, '', '/app/demo?region=EMEA')
      pushSpy.mockClear()
      await runtime.syncParamsFromUrl()
      expect(pushSpy).not.toHaveBeenCalled()
      expect(runtime.paramValues.value.region).toBe('EMEA')
      expect(runtime.paramValues.value.smooth).toBe(1)

      runtime.cancelInFlight()
      hostWrapper.unmount()
    })
  })

  describe('HeatmapChart rotated column labels & cell contrast polish (P2)', () => {
    it('reserves right padding so top-right rotated column header "Semantic Engine" renders unclipped and marks medium-dark cells strong', async () => {
      // Narrower card box (~420px) triggers 45° rotated column headers
      const origRO = globalThis.ResizeObserver
      globalThis.ResizeObserver = class NarrowResizeObserver {
        constructor(cb) {
          this.cb = cb
        }
        observe(target) {
          this.cb(
            [
              {
                target,
                contentRect: { width: 420, height: 320, top: 0, left: 0, right: 420, bottom: 320 },
                contentBoxSize: [{ inlineSize: 420, blockSize: 320 }],
                borderBoxSize: [{ inlineSize: 420, blockSize: 320 }],
              },
            ],
            this
          )
        }
        unobserve() {}
        disconnect() {}
      }

      const rows = [
        { region: 'North America', product: 'Analytics Pro', margin_pct: 71.3 },
        { region: 'North America', product: 'Core Platform', margin_pct: 72.7 },
        { region: 'North America', product: 'Embedded SDK', margin_pct: 72.0 },
        { region: 'North America', product: 'Semantic Engine', margin_pct: 72.8 },
        { region: 'EMEA', product: 'Analytics Pro', margin_pct: 71.9 },
        { region: 'EMEA', product: 'Core Platform', margin_pct: 72.6 },
        { region: 'EMEA', product: 'Embedded SDK', margin_pct: 71.6 },
        { region: 'EMEA', product: 'Semantic Engine', margin_pct: 72.0 },
      ]

      try {
        const wrapper = mount(HeatmapChart, {
          global: {
            plugins: [pinia],
            directives: STUB_DIRECTIVES,
            stubs: ICON_STUB,
          },
          props: {
            rows,
            x: 'product',
            y: 'region',
            value: 'margin_pct',
            fmt: 'percent-unit',
            controls: false,
          },
        })

        await flushPromises()
        await nextTick()

        const geom = wrapper.vm.layout
        expect(geom.rotateX).toBe(true)
        const renderedLabels = geom.xLabels.map(l => l.text)
        expect(renderedLabels).toContain('Semantic Engine')

        // Medium-dark cell (72.0% -> opacity ~0.509 >= 0.48) uses strong contrast class
        const strongCells = wrapper.findAll('.dot-heat-value--strong')
        expect(strongCells.length).toBeGreaterThanOrEqual(5)

        wrapper.unmount()
      } finally {
        globalThis.ResizeObserver = origRO
      }
    })
  })
})

describe('Craft & Polish Wave Tests', () => {
  let pinia

  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
    window.history.replaceState(null, '', '/')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    document.body.innerHTML = ''
    window.history.replaceState(null, '', '/')
  })

  function mockShellApi({ apps = [], config = { dev: true, version: '0.2.0', python_sandbox: 'subprocess' } } = {}) {
    return vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, opts) => {
      const u = String(url)
      if (u.endsWith('/api/config')) {
        return { ok: true, json: async () => config }
      }
      if (u.endsWith('/api/apps')) {
        return { ok: true, json: async () => ({ apps }) }
      }
      if (u.endsWith('/api/cache/clear') && opts?.method === 'POST') {
        return { ok: true, json: async () => ({ cleared: true }) }
      }
      return { ok: false, status: 404, json: async () => ({}) }
    })
  }

  describe('Sidebar natural numeric prefix ordering (P0)', () => {
    it('sorts numbered apps 01_ < 02_ < 03_ < 04_ before unnumbered apps instead of alphabetically by title', async () => {
      mockShellApi({
        apps: [
          { id: '03_interactive_python_simulator', rel_path: '03_interactive_python_simulator.app', title: 'ARR Growth Simulator' },
          { id: '02_sql_duckdb_analytics', rel_path: '02_sql_duckdb_analytics.app', title: 'DuckDB SQL Explorer' },
          { id: '04_locked_dot_cloud', rel_path: '04_locked_dot_cloud.app', title: 'Locked Dot Cloud Report' },
          { id: '01_malloy_revenue', rel_path: '01_malloy_revenue.app', title: 'Malloy Revenue Pulse' },
          { id: 'alpha_unnumbered', rel_path: 'alpha_unnumbered.app', title: 'Alpha Unnumbered' },
        ],
        config: { dev: false },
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

      const ids = wrapper.findAll('.dot-shell-app-item').map(el => el.attributes('data-app-id'))
      expect(ids).toEqual([
        '01_malloy_revenue',
        '02_sql_duckdb_analytics',
        '03_interactive_python_simulator',
        '04_locked_dot_cloud',
        'alpha_unnumbered',
      ])
      // On "/" multi-app workspaces land on Gallery Home; clicking the first app activates it
      expect(wrapper.find('[data-test="gallery-home"]').exists()).toBe(true)
      await wrapper.findAll('.dot-shell-app-item')[0].trigger('click')
      await nextTick()
      expect(wrapper.find('.dot-shell-app-item--active').attributes('data-app-id')).toBe('01_malloy_revenue')

      wrapper.unmount()
    })
  })

  describe('Global / search shortcut (P0)', () => {
    it('calls preventDefault() and focuses search input without typing "/" into it', async () => {
      mockShellApi({
        apps: [{ id: '01_malloy_revenue', title: 'Malloy Revenue Pulse' }],
        config: { dev: false },
      })

      const wrapper = mount(AppShell, {
        attachTo: document.body,
        global: {
          plugins: [pinia],
          directives: STUB_DIRECTIVES,
          stubs: { DotApp: true, ToastStack: true, Teleport: true },
        },
      })

      await flushPromises()
      await nextTick()

      const input = wrapper.find('.dot-shell-search-input').element
      expect(document.activeElement).not.toBe(input)

      const event = new KeyboardEvent('keydown', { key: '/', cancelable: true, bubbles: true })
      window.dispatchEvent(event)
      await new Promise(r => setTimeout(r, 10))
      await nextTick()

      expect(event.defaultPrevented).toBe(true)
      expect(document.activeElement).toBe(input)
      expect(input.value).toBe('')

      // Pressing Escape blurs the search input cleanly
      const esc = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true })
      window.dispatchEvent(esc)
      await nextTick()
      expect(document.activeElement).not.toBe(input)

      wrapper.unmount()
    })
  })

  describe('KPI prefix, suffix, and percent-unit formatting (P0)', () => {
    it('formats prefix, suffix, and percent-unit in kpiFormat and DotChartCard', () => {
      expect(formatKpi(2.92, { fmt: 'decimal', suffix: '×' })).toBe('2.9×')
      expect(formatKpi(24, { fmt: 'integer', suffix: ' mo' })).toBe('24 mo')
      expect(formatKpi(83.4, { fmt: 'percent-unit' })).toBe('83.4%')
      expect(formatKpi(42, { fmt: 'integer', prefix: '#' })).toBe('#42')
      expect(preciseValueLabel(2.92, { fmt: 'decimal', suffix: '×' })).toBe('2.92×')

      const wrapper = mount(DotChartCard, {
        global: {
          plugins: [pinia],
          directives: STUB_DIRECTIVES,
          stubs: { ...ICON_STUB, PlotlyChart: true, NativeChart: true, AnswerChart: true },
        },
        props: {
          node: {
            tag: 'kpi',
            attrs: {
              col: 'growth_multiple',
              title: 'ARR Multiple',
              fmt: 'decimal',
              suffix: '×',
              source: 'forecast_kpis',
            },
          },
          dataset: {
            status: 'completed',
            rows: [{ growth_multiple: 2.92 }],
            columns: [{ name: 'growth_multiple', type: 'number' }],
          },
        },
      })

      expect(wrapper.vm.kpiDisplayValue).toBe('2.9×')
      expect(wrapper.text()).toContain('2.9×')

      wrapper.unmount()
    })
  })

  describe('Dark-bar inside value-label contrast (P0)', () => {
    it('picks crisp white ink on saturated blue/teal/emerald bars and dark ink on light gold bars', () => {
      // #0284C7 (sky-600, App 4 Revenue by Region) -> white, never muddy black
      expect(contrastTextColor('2 132 199')).toBe('#ffffff')
      expect(inkOn('#0284C7')).toBe('#ffffff')
      // #2563EB (blue-600) & #059669 (emerald-600) -> white
      expect(contrastTextColor('37 99 235')).toBe('#ffffff')
      expect(inkOn('#059669')).toBe('#ffffff')
      // #E8960A (bright Dot gold) -> dark ink
      expect(contrastTextColor('232 150 10')).toBe('#2D2319')
      expect(inkOn('#E8960A')).toBe('#2d2319')
      // Primary CSS variable fallback defaults to crisp white
      expect(inkOn('hsl(var(--primary, 36 92% 47%))')).toBe('hsl(var(--primary-foreground, 0 0% 100%))')
    })
  })

  describe('DevErrorOverlay Copy error for AI & backdrop dismiss', () => {
    it('copies a formatted Markdown diagnostic block and shows Copied! confirmation', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined)
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText },
        configurable: true,
      })

      const wrapper = mount(DevErrorOverlay, {
        props: {
          filePath: 'apps/revenue.app',
          sourceLines: [
            '<head>',
            '  <query name="sales" type="raw-sql">SELECT 1</query>',
            '  <chart source="missing" type="bar" />',
            '</head>',
          ],
          dismissed: false,
          errors: [
            {
              start_line: 3,
              end_line: 3,
              element: 'chart',
              attr: 'source',
              message: 'Unknown query "missing"',
            },
          ],
        },
        global: {
          stubs: { Teleport: true },
        },
      })

      const copyBtn = wrapper.find('[data-test="dev-copy-error-ai"]')
      expect(copyBtn.exists()).toBe(true)
      expect(copyBtn.text()).toBe('Copy error for AI')

      await copyBtn.trigger('click')
      await flushPromises()
      await nextTick()

      expect(writeText).toHaveBeenCalledTimes(1)
      const md = writeText.mock.calls[0][0]
      expect(md).toContain('apps/revenue.app')
      expect(md).toContain('Line 3')
      expect(md).toContain('`<chart>`')
      expect(md).toContain('attr `source`')
      expect(md).toContain('Unknown query "missing"')
      expect(md).toContain('> 3 |   <chart source="missing" type="bar" />')
      expect(wrapper.find('[data-test="dev-copy-error-ai"]').text()).toBe('Copied!')

      // Clicking backdrop dismisses overlay
      await wrapper.find('.dot-dev-overlay-backdrop').trigger('click')
      expect(wrapper.emitted('dismiss')).toHaveLength(1)

      wrapper.unmount()
    })
  })

  describe('QueryInspectorDrawer waterfall, cached badge, stdout, and error copy', () => {
    it('renders summary stats, waterfall bars, cached pill, Python stdout, and AI error copy', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined)
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText },
        configurable: true,
      })

      const wrapper = mount(QueryInspectorDrawer, {
        props: {
          open: true,
          appTitle: 'ARR Growth Simulator',
          wallTimeMs: 145,
          queries: [
            { name: 'forecast_table', type: 'python', inputs: [], body: 'print("simulating...")' },
            { name: 'forecast_kpis', type: 'python', inputs: ['forecast_table'], body: 'save_df(df)' },
            { name: 'broken_sql', type: 'raw-sql', inputs: [], body: 'SELECT * FROM nope' },
          ],
          telemetry: {
            forecast_table: {
              name: 'forecast_table',
              language: 'python',
              status: 'completed',
              started_offset_ms: 0,
              execution_time_ms: 95,
              served_from: 'memo',
              row_count: 24,
              stdout: 'Simulated 24 months cleanly\nARR: $4.2M',
              compiled_query: 'print("simulating...")',
            },
            forecast_kpis: {
              name: 'forecast_kpis',
              language: 'python',
              status: 'completed',
              started_offset_ms: 95,
              execution_time_ms: 40,
              row_count: 1,
              compiled_query: 'save_df(df)',
            },
            broken_sql: {
              name: 'broken_sql',
              language: 'raw-sql',
              status: 'failed',
              started_offset_ms: 10,
              execution_time_ms: 15,
              error: 'Catalog Error: Table "nope" does not exist',
              compiled_query: 'SELECT * FROM nope',
            },
          },
        },
        global: {
          stubs: { Teleport: true },
        },
      })

      await nextTick()

      const summary = wrapper.find('[data-test="inspector-summary"]').text()
      expect(summary).toContain('3')
      expect(summary).toContain('145ms')
      expect(wrapper.find('[data-test="inspector-cached-pill"]').text()).toContain('cached')
      expect(wrapper.find('[data-test="inspector-stdout"]').text()).toContain('Simulated 24 months cleanly')
      expect(wrapper.find('[data-test="inspector-query-forecast_kpis"]').text()).toContain('← forecast_table')
      expect(wrapper.find('[data-test="inspector-error-box"]').text()).toContain('Table "nope" does not exist')

      await wrapper.find('[data-test="inspector-copy-error-ai"]').trigger('click')
      await flushPromises()
      expect(writeText).toHaveBeenCalledTimes(1)
      expect(writeText.mock.calls[0][0]).toContain('broken_sql')
      expect(writeText.mock.calls[0][0]).toContain('SELECT * FROM nope')

      wrapper.unmount()
    })
  })

  describe('AppShell ··· menu, Wide layout, ⌘K Command Palette, toasts, and @media print', () => {
    it('supports ··· menu actions, Wide layout toggle, ⌘K palette, and toast clearing on switch', async () => {
      window.history.replaceState(null, '', '/app/01_malloy_revenue')
      const fetchSpy = mockShellApi({
        apps: [
          { id: '01_malloy_revenue', rel_path: '01_malloy_revenue.app', title: 'Malloy Revenue Pulse' },
          { id: '02_sql_duckdb_analytics', rel_path: '02_sql_duckdb_analytics.app', title: 'DuckDB SQL Explorer' },
        ],
        config: { dev: true, version: '0.2.0', python_sandbox: 'subprocess' },
      })

      const refreshSpy = vi.fn()
      const DotAppStub = {
        name: 'DotApp',
        props: ['appId', 'baseUrl', 'syncUrl', 'showDevOverlay', 'showToasts'],
        methods: { refresh: refreshSpy },
        template: '<div class="dot-app-stub" />',
      }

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

      // Emit state-change with telemetry so the topbar pill appears
      const dotApp = wrapper.findComponent(DotAppStub)
      dotApp.vm.$emit('state-change', {
        appId: '01_malloy_revenue',
        title: 'Malloy Revenue Pulse',
        hasLock: false,
        streaming: false,
        loadingShell: false,
        dataAsOf: null,
        parseErrors: [],
        queries: [{ name: 'q1', type: 'malloy', inputs: [] }],
        queryTelemetry: {
          q1: { name: 'q1', language: 'malloy', status: 'completed', started_offset_ms: 0, execution_time_ms: 38, row_count: 10 },
        },
        runWallTimeMs: 38,
        datasets: {},
      })
      await nextTick()

      const pill = wrapper.find('[data-test="query-telemetry-pill"]')
      expect(pill.exists()).toBe(true)
      expect(pill.text()).toContain('1 query · 38ms')

      // Open ··· menu & toggle Wide layout (lean 5-item text-only menu)
      await wrapper.find('[data-test="app-menu-btn"]').trigger('click')
      await nextTick()
      expect(wrapper.find('[data-test="app-menu-dropdown"]').exists()).toBe(true)
      expect(wrapper.findAll('[data-test="app-menu-dropdown"] .dot-shell-menu-item').length).toBe(5)

      const canvasInner = wrapper.find('[data-test="shell-canvas-inner"]')
      expect(canvasInner.classes()).not.toContain('dot-shell-canvas-inner--wide')
      expect(wrapper.find('[data-test="menu-wide-mode"]').text()).toContain('Off')
      await wrapper.find('[data-test="menu-wide-mode"]').trigger('click')
      await nextTick()
      expect(canvasInner.classes()).toContain('dot-shell-canvas-inner--wide')
      expect(wrapper.find('[data-test="menu-wide-mode"]').text()).toContain('On')

      // Clear cache & rerun calls POST /api/cache/clear and refreshes
      await wrapper.find('[data-test="menu-clear-cache"]').trigger('click')
      await flushPromises()
      expect(fetchSpy).toHaveBeenCalledWith('/api/cache/clear', expect.objectContaining({ method: 'POST' }))
      expect(refreshSpy).toHaveBeenCalledWith({ forceRefresh: true })

      // Switching apps clears lingering toasts
      const globalStore = useGlobalStore()
      globalStore.notify.success('Scenario logged!')
      expect(globalStore.toasts.length).toBeGreaterThan(0)
      await wrapper.findAll('.dot-shell-app-item')[1].trigger('click')
      await nextTick()
      expect(globalStore.toasts.length).toBe(0)

      // ⌘K opens Command Palette & ArrowDown/Enter runs an item
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, cancelable: true }))
      await nextTick()
      expect(wrapper.find('[data-test="command-palette"]').exists()).toBe(true)

      const paletteInput = wrapper.find('[data-test="command-palette-input"]')
      await paletteInput.setValue('Query Inspector')
      await nextTick()
      await wrapper.find('.dot-shell-palette-panel').trigger('keydown', { key: 'Enter' })
      await nextTick()
      expect(wrapper.find('[data-test="command-palette"]').exists()).toBe(false)
      expect(wrapper.find('[data-test="query-inspector-drawer"]').exists()).toBe(true)

      // Escape closes Query Inspector drawer
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
      await nextTick()
      expect(wrapper.find('[data-test="query-inspector-drawer"]').exists()).toBe(false)

      // Zero decorative icons across shell, menu, palette, and inspector
      expect(wrapper.findAll('.mock-icon').length).toBe(0)

      wrapper.unmount()
    })

    it('wires useDatasetFreshness and captures query_start + dataset telemetry from SSE stream', async () => {
      const encoder = new TextEncoder()
      const sseFrames = [
        'data: ' + JSON.stringify({ type: 'query_start', query_name: 'sim_py', offset_ms: 4 }) + '\n\n',
        'data: ' +
          JSON.stringify({
            type: 'dataset',
            query_name: 'sim_py',
            dataset: {
              query_name: 'sim_py',
              status: 'completed',
              rows: [{ x: 1 }, { x: 2 }],
              row_count: 2,
              execution_time_ms: 42,
              served_from: 'memo',
              stdout: 'hello from python\n',
              compiled_query: 'print("hello from python")',
              computed_at: '2026-02-01T12:00:00Z',
            },
          }) +
          '\n\n',
        'data: ' + JSON.stringify({ type: 'done', data_computed_at: '2026-02-01T12:00:00Z', wall_time_ms: 46 }) + '\n\n',
      ]

      vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
        const u = String(url)
        if (u.includes('/shell')) {
          return {
            ok: true,
            json: async () => ({
              title: 'Sim App',
              document: {
                title: 'Sim App',
                config: { params: {} },
                queries: [{ name: 'sim_py', type: 'python', inputs: [], body: 'print("hello from python")' }],
                body: { tag: 'body', attrs: {}, children: [] },
              },
              parse_errors: [],
            }),
          }
        }
        const stream = new ReadableStream({
          start(controller) {
            for (const frame of sseFrames) controller.enqueue(encoder.encode(frame))
            controller.close()
          },
        })
        return {
          ok: true,
          headers: { get: () => 'text/event-stream' },
          body: stream,
        }
      })

      let runtime
      const Host = defineComponent({
        setup() {
          runtime = useStandaloneRuntime({ baseUrl: '', syncUrl: false })
          return () => null
        },
      })
      const hostWrapper = mount(Host, { global: { plugins: [pinia] } })
      await runtime.loadApp('sim')

      expect(runtime.freshness.stateOf('sim_py')?.state).toBe('current')
      expect(runtime.runWallTimeMs.value).toBe(46)
      expect(runtime.queryTelemetry.value.sim_py).toMatchObject({
        name: 'sim_py',
        language: 'python',
        status: 'completed',
        started_offset_ms: 4,
        execution_time_ms: 42,
        served_from: 'memo',
        row_count: 2,
        stdout: 'hello from python\n',
      })

      runtime.cancelInFlight()
      hostWrapper.unmount()
    })

    it('includes @media print rules in AppShell.vue hiding shell chrome and resetting layout', () => {
      const __dirname = path.dirname(fileURLToPath(import.meta.url))
      const appShellSrc = fs.readFileSync(path.resolve(__dirname, '../src/shell/AppShell.vue'), 'utf8')
      expect(appShellSrc).toContain('@media print')
      expect(appShellSrc).toContain('.dot-shell-sidebar')
      expect(appShellSrc).toContain('.dot-shell-topbar')
      expect(appShellSrc).toContain('.dot-toast-stack')
      expect(appShellSrc).toContain('overflow: visible !important')
    })
  })

  describe('Context-Aware Ask Dot Handoff (askDotHref)', () => {
    it('formats ${dot_url}/new?p=... with app title, relPath, and active non-empty filters while ignoring empty/null filters', async () => {
      mockShellApi({
        apps: [
          { id: '01_revenue', rel_path: 'finance/01_revenue.app', title: 'Revenue Pulse' },
        ],
        config: { dev: false, dot_url: 'https://app.getdot.ai///' },
      })

      const DotAppStub = {
        name: 'DotApp',
        props: ['appId', 'baseUrl', 'syncUrl', 'showDevOverlay', 'showToasts'],
        template: '<div class="dot-app-stub" />',
      }

      const wrapper = mount(AppShell, {
        global: {
          plugins: [pinia],
          directives: STUB_DIRECTIVES,
          stubs: { DotApp: DotAppStub, ToastStack: true, Teleport: true },
        },
      })

      await flushPromises()
      await nextTick()

      const dotApp = wrapper.findComponent(DotAppStub)
      dotApp.vm.$emit('state-change', {
        appId: '01_revenue',
        title: 'Revenue Pulse',
        relPath: 'finance/01_revenue.app',
        paramValues: {
          region: 'EMEA',
          products: ['Analytics Pro', 'Core Platform'],
          period: { start: '2025-01-01', end: '2025-03-31' },
          empty_str: '',
          null_val: null,
          undef_val: undefined,
          empty_arr: [],
          cleared_range: { start: null, end: null },
        },
        hasLock: false,
        streaming: false,
        loadingShell: false,
        dataAsOf: null,
        parseErrors: [],
        queries: [],
        queryTelemetry: {},
        runWallTimeMs: 0,
        datasets: {},
      })
      await nextTick()

      const askDot = wrapper.find('a.dot-shell-btn--primary')
      expect(askDot.exists()).toBe(true)
      expect(askDot.attributes('title')).toBe('Ask Dot about this view')

      const href = askDot.attributes('href')
      expect(href).toMatch(/^https:\/\/app\.getdot\.ai\/new\?p=/)
      const decoded = decodeURIComponent(href.slice('https://app.getdot.ai/new?p='.length))
      expect(decoded).toBe(
        'I\'m looking at the "Revenue Pulse" app (finance/01_revenue.app) with filters: region=EMEA, products=Analytics Pro, Core Platform, period=2025-01-01..2025-03-31. '
      )
      expect(decoded).not.toContain('empty_str')
      expect(decoded).not.toContain('null_val')
      expect(decoded).not.toContain('undef_val')
      expect(decoded).not.toContain('empty_arr')
      expect(decoded).not.toContain('cleared_range')
      expect(decoded.endsWith('. ')).toBe(true)
      expect(decoded.length).toBeLessThanOrEqual(400)

      // Long filter values are truncated to <= 60 chars and total prompt is capped at <= 400 chars
      const longVal = 'x'.repeat(90)
      dotApp.vm.$emit('state-change', {
        appId: '01_revenue',
        title: 'Revenue Pulse',
        relPath: 'finance/01_revenue.app',
        paramValues: {
          a: longVal,
          b: longVal,
          c: longVal,
          d: longVal,
          e: longVal,
          f: longVal,
          g: longVal,
        },
        hasLock: false,
        streaming: false,
        loadingShell: false,
        dataAsOf: null,
        parseErrors: [],
        queries: [],
        queryTelemetry: {},
        runWallTimeMs: 0,
        datasets: {},
      })
      await nextTick()

      const cappedHref = askDot.attributes('href')
      const cappedPrompt = decodeURIComponent(cappedHref.slice('https://app.getdot.ai/new?p='.length))
      expect(cappedPrompt.length).toBeLessThanOrEqual(400)
      expect(cappedPrompt.endsWith('. ')).toBe(true)
      // Individual value truncated cleanly (59 chars + ellipsis = 60 chars)
      expect(cappedPrompt).toContain(`a=${'x'.repeat(59)}…`)

      wrapper.unmount()
    })

    it('falls back to bare dot_url when no app is active', async () => {
      mockShellApi({
        apps: [],
        config: { dev: false, dot_url: 'https://app.getdot.ai/' },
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

      const askDot = wrapper.find('a.dot-shell-btn--primary')
      expect(askDot.exists()).toBe(true)
      expect(askDot.attributes('href')).toBe('https://app.getdot.ai')

      wrapper.unmount()
    })
  })
})
