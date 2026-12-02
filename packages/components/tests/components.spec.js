import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, nextTick } from 'vue'

vi.mock('@iconify/vue', () => ({
  Icon: { name: 'Icon', props: ['icon'], template: '<span class="mock-icon" />' },
}))

import NativeChart from '@/components/charts/NativeChart.vue'
import HeatmapChart from '@/components/charts/HeatmapChart.vue'
import DotChartCard from '@/components/dashboard/DotChartCard.vue'
import DotFilterBar from '@/components/dashboard/DotFilterBar.vue'
import DevErrorOverlay from '@/shell/DevErrorOverlay.vue'
import AppShell from '@/shell/AppShell.vue'
import { useStandaloneRuntime } from '@/shell/useStandaloneRuntime'
import { readParamValuesFromQuery } from '@/utils/appParamUrl'
import { ensureAppUtilitiesLoaded } from '@/composables/useAppUtilities'
import { useUserStore } from '@/stores/userStore'
import { useAppStore } from '@/stores/appStore'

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

      // Open the single-select popover
      wrapper.vm.openState.region = true
      await nextTick()
      expect(wrapper.vm.openState.region).toBe(true)

      const emeaBtn = wrapper.find('[data-test="option-region-EMEA"]')
      expect(emeaBtn.exists()).toBe(true)
      await emeaBtn.trigger('click')
      await nextTick()

      expect(wrapper.emitted('update:paramValues')?.[0]?.[0]).toEqual({ region: 'EMEA' })
      expect(wrapper.vm.openState.region).toBe(false)

      // Re-open and click "All"
      wrapper.vm.openState.region = true
      await nextTick()
      expect(wrapper.vm.openState.region).toBe(true)

      const allBtn = wrapper.find('[data-test="option-region-all"]')
      expect(allBtn.exists()).toBe(true)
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

  describe('AppShell Lockfile badge, DevErrorOverlay gating, and mobile header attributes (P1)', () => {
    it('renders Lockfile badge for locked apps and passes showDevOverlay=false in production', async () => {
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

      // Active app is 01_locked -> Lockfile badge is rendered
      const lockBadge = wrapper.find('.dot-shell-lock-pill')
      expect(lockBadge.exists()).toBe(true)
      expect(lockBadge.text()).toContain('Lockfile')
      expect(lockBadge.attributes('title')).toContain('.app.lock')

      // Sidebar shows subtle lock icon only for locked app
      expect(wrapper.findAll('.dot-shell-app-lock').length).toBe(1)

      // Production config (dev: false) gates DevErrorOverlay off
      const dotApp = wrapper.findComponent(DotAppStub)
      expect(dotApp.exists()).toBe(true)
      expect(dotApp.props('showDevOverlay')).toBe(false)

      // Ask Dot button exposes accessible title/aria-label and hides text on mobile via class
      const askDot = wrapper.find('a.dot-shell-btn--primary')
      expect(askDot.exists()).toBe(true)
      expect(askDot.attributes('title')).toBe('Ask Dot')
      expect(askDot.attributes('aria-label')).toBe('Ask Dot')
      expect(askDot.find('.dot-shell-hide-mobile').text()).toBe('Ask Dot')

      // Switching to unlocked app removes the Lockfile badge
      const items = wrapper.findAll('.dot-shell-app-item')
      await items[1].trigger('click')
      await nextTick()
      expect(wrapper.find('.dot-shell-lock-pill').exists()).toBe(false)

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
