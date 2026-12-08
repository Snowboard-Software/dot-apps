import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, nextTick } from 'vue'

vi.mock('@iconify/vue', () => ({
  Icon: { name: 'Icon', props: ['icon'], template: '<span class="mock-icon" :data-icon="icon" />' },
}))

import { formatPipeValue, segmentText } from '@/utils/appLineage'
import {
  parseClickFilter,
  extractChartFilterValue,
  extractTableFilterValue,
  toggleClickFilterValue,
  clearClickFilterValue,
  activeClickFilterLabel,
} from '@/utils/clickFilter'
import DotMarkdown from '@/components/dashboard/DotMarkdown.vue'
import DashboardRenderer from '@/components/dashboard/DashboardRenderer.vue'
import DotChartCard from '@/components/dashboard/DotChartCard.vue'
import DotTableCard from '@/components/dashboard/DotTableCard.vue'
import NativeTable from '@/components/table/NativeTable.vue'
import AppShell from '@/shell/AppShell.vue'
import DotApp from '@/shell/DotApp.vue'
import { useStandaloneRuntime } from '@/shell/useStandaloneRuntime'
import { APP_CONTEXT_KEY } from '@/composables/appContext'
import {
  rewriteRelativeAssetUrl,
  rewriteCssAssetUrls,
  rewriteSrcsetAssetUrls,
} from '@/utils/appAssetUrl'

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
  'scroll-fade': {},
}

const ICON_STUB = { Icon: true }

describe('Smart Inline Format Pipes (appLineage.js)', () => {
  it('formats currency, currency_whole, currency_compact, compact, percent, percent_ratio, integer, number, decimal:N, date, and raw', () => {
    expect(formatPipeValue(9208268, 'currency')).toBe('$9,208,268')
    expect(formatPipeValue(42.5, 'currency')).toBe('$42.50')
    expect(formatPipeValue(1234.56, 'currency')).toBe('$1,235')
    expect(formatPipeValue(42.5, 'currency_whole')).toBe('$43')
    expect(formatPipeValue(9208268, 'currency_compact')).toBe('$9.2M')
    expect(formatPipeValue(9208268, 'compact')).toBe('9.2M')
    expect(formatPipeValue(72.1, 'percent')).toBe('72.1%')
    expect(formatPipeValue(0.721, 'percent_ratio')).toBe('72.1%')
    expect(formatPipeValue(0.721, 'percent-ratio')).toBe('72.1%')
    expect(formatPipeValue(4156.4, 'integer')).toBe('4,156')
    expect(formatPipeValue(1234.567, 'number')).toBe('1,234.57')
    expect(formatPipeValue(1234.5, 'decimal:2')).toBe('1,234.50')
    expect(formatPipeValue(1234.56, 'decimal:1')).toBe('1,234.6')
    expect(formatPipeValue('2026-01-15', 'date')).toBe('Jan 15, 2026')
    expect(formatPipeValue('not-a-date', 'date')).toBe('not-a-date')
    expect(formatPipeValue('00123', 'raw')).toBe('00123')
    expect(formatPipeValue(null, 'currency')).toBe('—')
  })

  it('parses piped tokens in segmentText while preserving cite metadata and 3-state fallbacks', () => {
    const datasets = {
      kpi: { rows: [{ rev: 9208268, margin: 0.721, orders: 4156, avg: 12.345, empty_col: null }] },
    }
    const declared = new Set(['kpi', 'pending_q'])

    const segments = segmentText(
      'Revenue {{kpi.rev | currency}} ({{kpi.rev | compact}}), margin {{kpi.margin | percent_ratio}}, ' +
        'orders {{kpi.orders | integer}}, avg {{kpi.avg | decimal:2}}, pending {{pending_q.x | currency}}, ' +
        'typo {{missing_q.x | currency}}, empty {{kpi.empty_col | currency}}.',
      datasets,
      declared
    )

    const cited = segments.filter(s => s.cite)
    expect(cited).toEqual([
      { text: '$9,208,268', cite: { q: 'kpi', col: 'rev' } },
      { text: '9.2M', cite: { q: 'kpi', col: 'rev' } },
      { text: '72.1%', cite: { q: 'kpi', col: 'margin' } },
      { text: '4,156', cite: { q: 'kpi', col: 'orders' } },
      { text: '12.35', cite: { q: 'kpi', col: 'avg' } },
    ])

    const fullText = segments.map(s => s.text).join('')
    expect(fullText).toContain('pending —')
    expect(fullText).toContain('typo {{missing_q.x | currency}}')
    expect(fullText).toContain('empty —')
  })
})

describe('DotMarkdown (<md> / <markdown>) Component', () => {
  let pinia

  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('renders Markdown prose with live piped citations, opens SourceModal on click, and escapes XSS safely', async () => {
    const datasets = {
      summary: {
        rows: [
          {
            rev: 9208268,
            margin: 0.721,
            evil: '<img src=x onerror="alert(1)">',
          },
        ],
        compiled_query: 'SELECT sum(rev) AS rev, avg(margin) AS margin FROM sales',
      },
    }
    const queries = [
      { name: 'summary', body: 'SELECT sum(rev) AS rev FROM sales' },
      { name: 'loading_q', body: 'SELECT 1' },
    ]

    const wrapper = mount(DotMarkdown, {
      global: {
        plugins: [pinia],
        directives: STUB_DIRECTIVES,
        stubs: { ...ICON_STUB, Teleport: true },
        provide: {
          [APP_CONTEXT_KEY]: {
            freshnessOf: name => (name === 'summary' ? { state: 'outdated' } : null),
          },
        },
      },
      props: {
        node: {
          tag: 'md',
          attrs: {},
          text: `
            ## Executive Summary

            Revenue reached **{{summary.rev | currency}}** at **{{summary.margin | percent_ratio}}** margin.
            Pending value: {{loading_q.val | integer}}. Typo: {{unknown_q.x}}.
            Sanitized cell: {{summary.evil | raw}}.

            <script>window.__xss = true</script>
            <img src="x" onerror="window.__xss = true">
          `,
        },
        datasets,
        queries,
      },
    })

    await nextTick()

    // Dedented Markdown renders heading, not code block
    expect(wrapper.find('h2').text()).toBe('Executive Summary')
    expect(wrapper.find('pre').exists()).toBe(false)

    // Live formatted citations rendered as clickable buttons
    const cites = wrapper.findAll('button.dot-cite')
    expect(cites.length).toBe(3)
    expect(cites[0].text()).toBe('$9,208,268')
    expect(cites[0].attributes('data-cite-q')).toBe('summary')
    expect(cites[0].attributes('data-cite-col')).toBe('rev')
    expect(cites[0].classes()).toContain('dot-cite--outdated')
    expect(cites[1].text()).toBe('72.1%')
    expect(cites[2].text()).toBe('<img src=x onerror="alert(1)">')

    // Pending declared query renders em-dash; undeclared query preserves raw token
    expect(wrapper.text()).toContain('Pending value: —.')
    expect(wrapper.text()).toContain('Typo: {{unknown_q.x}}.')

    // Strict XSS safety: no <script> or <img> elements created from raw markdown or DB values
    expect(wrapper.find('script').exists()).toBe(false)
    expect(wrapper.find('img').exists()).toBe(false)
    expect(wrapper.html()).toContain('&lt;script&gt;')

    // Clicking a citation opens SourceModal with the query SQL
    await cites[0].trigger('click')
    await nextTick()
    expect(wrapper.vm.citeTarget).toEqual({ q: 'summary', col: 'rev' })
    expect(wrapper.text()).toContain('summary.rev')

    wrapper.unmount()
  })

  it('is dispatched by DashboardRenderer for both <md> and <markdown> tags', async () => {
    const datasets = { kpi: { rows: [{ total: 4200 }] } }
    const queries = [{ name: 'kpi', body: 'SELECT 4200 AS total' }]
    // Prevent happy-dom from attempting to fetch /app-utilities.css during mount
    const stubLink = document.createElement('link')
    stubLink.setAttribute('data-dot-app-utilities', '')
    document.head.appendChild(stubLink)

    for (const tag of ['md', 'markdown']) {
      const wrapper = mount(DashboardRenderer, {
        global: {
          plugins: [pinia],
          directives: STUB_DIRECTIVES,
          stubs: { ...ICON_STUB, Teleport: true },
        },
        props: {
          node: { tag, attrs: {}, text: 'Total: **{{kpi.total | currency}}**' },
          datasets,
          queries,
        },
      })
      await nextTick()
      expect(wrapper.find('.dot-markdown').exists()).toBe(true)
      expect(wrapper.find('strong button.dot-cite').text()).toBe('$4,200')
      wrapper.unmount()
    }
    stubLink.remove()
  })
})

describe('Declarative Zero-JS Cross-Filtering (click-filter)', () => {
  let pinia

  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('parses click-filter specs and extracts/toggles/clears single and multi-select filter values', () => {
    expect(parseClickFilter('region')).toEqual({ filterName: 'region', sourceField: null })
    expect(parseClickFilter('region:product_line')).toEqual({ filterName: 'region', sourceField: 'product_line' })
    expect(parseClickFilter('')).toBeNull()

    // Chart value extraction (auto, explicit col, x, series)
    const pt = {
      x: 'EMEA',
      selected: { name: 'Enterprise', key: 'Enterprise' },
      row: { region: 'EMEA', product_line: 'Analytics Pro', rev: 500 },
    }
    expect(extractChartFilterValue(pt, { filterName: 'region', sourceField: null })).toBe('EMEA')
    expect(extractChartFilterValue(pt, { filterName: 'region', sourceField: 'product_line' })).toBe('Analytics Pro')
    expect(extractChartFilterValue(pt, { filterName: 'segment', sourceField: 'series' })).toBe('Enterprise')
    expect(extractChartFilterValue(pt, { filterName: 'bucket', sourceField: 'x' })).toBe('EMEA')

    // Table value extraction (matching col, explicit col, fallback first non-numeric col)
    const row = { id: 101, region: 'APAC', product_line: 'Core', revenue: 12000 }
    expect(extractTableFilterValue(row, { filterName: 'region', sourceField: null })).toBe('APAC')
    expect(extractTableFilterValue(row, { filterName: 'region', sourceField: 'product_line' })).toBe('Core')
    expect(extractTableFilterValue({ score: 99, customer: 'Acme' }, { filterName: 'acct', sourceField: null })).toBe(
      'Acme'
    )

    // Single-select toggle & clear
    const singleParams = { region: { type: 'select' } }
    const s1 = toggleClickFilterValue({ region: null }, singleParams, 'region', 'EMEA')
    expect(s1).toEqual({ region: 'EMEA' })
    const s2 = toggleClickFilterValue(s1, singleParams, 'region', 'EMEA')
    expect(s2).toEqual({ region: null })

    // Multi-select toggle & clear to null
    const multiParams = { region: { type: 'multi_select' } }
    const m1 = toggleClickFilterValue({ region: null }, multiParams, 'region', 'EMEA')
    expect(m1).toEqual({ region: ['EMEA'] })
    const m2 = toggleClickFilterValue(m1, multiParams, 'region', 'APAC')
    expect(m2).toEqual({ region: ['EMEA', 'APAC'] })
    const m3 = toggleClickFilterValue(m2, multiParams, 'region', 'EMEA')
    expect(m3).toEqual({ region: ['APAC'] })
    const m4 = toggleClickFilterValue(m3, multiParams, 'region', 'APAC')
    expect(m4).toEqual({ region: null })

    expect(activeClickFilterLabel({ region: 'EMEA' }, 'region')).toBe('EMEA')
    expect(activeClickFilterLabel({ region: ['EMEA', 'APAC'] }, 'region')).toBe('EMEA, APAC')
    expect(activeClickFilterLabel({ region: null }, 'region')).toBeNull()
    expect(clearClickFilterValue({ region: 'EMEA', other: 'x' }, 'region')).toEqual({ region: null, other: 'x' })
  })

  it('wires click-filter toggle and active clear pill on DotChartCard', async () => {
    const wrapper = mount(DotChartCard, {
      global: {
        plugins: [pinia],
        directives: STUB_DIRECTIVES,
        stubs: { ...ICON_STUB, NativeChart: true, PlotlyChart: true, AnswerChart: true },
      },
      props: {
        node: {
          tag: 'chart',
          attrs: {
            id: 'rev-by-region',
            title: 'Revenue by Region',
            type: 'bar',
            source: 'by_region',
            x: 'region',
            y: 'revenue',
            'click-filter': 'region',
          },
        },
        dataset: {
          status: 'completed',
          columns: [
            { name: 'region', type: 'string' },
            { name: 'revenue', type: 'number' },
          ],
          rows: [
            { region: 'EMEA', revenue: 450000 },
            { region: 'APAC', revenue: 320000 },
          ],
        },
        appParams: { region: { type: 'select', options: ['EMEA', 'APAC'] } },
        paramValues: { region: null },
      },
    })

    await nextTick()
    expect(wrapper.find('[data-test="click-filter-hint"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="click-filter-pill"]').exists()).toBe(false)

    // Simulate clicking EMEA bar via selectHandler
    wrapper.vm.clickFilterSelectHandler({ x: 'EMEA', index: 0 })
    expect(wrapper.emitted('update:paramValues')?.[0]?.[0]).toEqual({ region: 'EMEA' })

    // Reflect active filter prop -> clean plain-text chip appears and clears on click
    await wrapper.setProps({ paramValues: { region: 'EMEA' } })
    await nextTick()
    const activePill = wrapper.find('[data-test="click-filter-pill"]')
    expect(activePill.exists()).toBe(true)
    expect(activePill.text()).toContain('Filtered: EMEA')
    expect(activePill.findAll('.mock-icon').length).toBe(0)

    // Clicking EMEA again toggles it off
    wrapper.vm.clickFilterSelectHandler({ x: 'EMEA', index: 0 })
    expect(wrapper.emitted('update:paramValues')?.[1]?.[0]).toEqual({ region: null })

    // Clicking the active pill also clears to null
    await activePill.trigger('click')
    expect(wrapper.emitted('update:paramValues')?.[2]?.[0]).toEqual({ region: null })

    wrapper.unmount()
  })

  it('wires click-filter row click toggle and active pill on DotTableCard', async () => {
    const wrapper = mount(DotTableCard, {
      global: {
        plugins: [pinia],
        directives: STUB_DIRECTIVES,
        stubs: { ...ICON_STUB, Teleport: true, NativeTable },
      },
      props: {
        node: {
          tag: 'data-table',
          attrs: {
            id: 'regions-tbl',
            title: 'Regional Breakdown',
            source: 'by_region',
            'click-filter': 'region:region_code',
          },
        },
        dataset: {
          status: 'completed',
          columns: [
            { name: 'region_code', type: 'string' },
            { name: 'revenue', type: 'number' },
          ],
          rows: [
            { region_code: 'EMEA', revenue: 450000 },
            { region_code: 'NA', revenue: 780000 },
          ],
        },
        appParams: { region: { type: 'select', options: ['EMEA', 'NA'] } },
        paramValues: { region: null },
      },
    })

    await flushPromises()
    await nextTick()

    const rows = wrapper.findAll('[data-test="data-table-row"]')
    expect(rows.length).toBe(2)
    expect(rows[0].classes()).toContain('dot-ntable-row--clickable')

    await rows[0].trigger('click')
    expect(wrapper.emitted('update:paramValues')?.[0]?.[0]).toEqual({ region: 'EMEA' })

    // Clicking the same row while active clears filter to null
    await wrapper.setProps({ paramValues: { region: 'EMEA' } })
    await nextTick()
    expect(wrapper.find('[data-test="click-filter-pill"]').text()).toContain('Filtered: EMEA')
    await rows[0].trigger('click')
    expect(wrapper.emitted('update:paramValues')?.[1]?.[0]).toEqual({ region: null })

    wrapper.unmount()
  })
})

describe('Static Offline Bundle Mode & Deploy to Dot Cloud', () => {
  let pinia

  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
    delete window.__DOT_APP_STATIC_BUNDLE__
    window.history.replaceState(null, '', '/')
  })

  afterEach(() => {
    delete window.__DOT_APP_STATIC_BUNDLE__
    vi.restoreAllMocks()
    document.body.innerHTML = ''
    window.history.replaceState(null, '', '/')
  })

  it('hydrates useStandaloneRuntime from window.__DOT_APP_STATIC_BUNDLE__ with zero fetch calls', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')

    window.__DOT_APP_STATIC_BUNDLE__ = {
      app_id: 'executive_summary',
      title: 'Executive Summary',
      exported_at: '2026-01-15T12:00:00Z',
      document: {
        title: 'Executive Summary',
        config: {
          params: {
            region: { type: 'select', default: 'EMEA' },
            scale: { type: 'segmented', scope: 'view', default: 'Linear' },
          },
          theme: {},
        },
        queries: [{ name: 'kpi', type: 'sql', body: 'SELECT 9208268 AS rev' }],
        body: { tag: 'body', attrs: {}, children: [] },
      },
      datasets: {
        kpi: {
          status: 'completed',
          columns: [{ name: 'rev', type: 'number' }],
          rows: [{ rev: 9208268 }],
          execution_time_ms: 42,
        },
      },
      artifacts: {},
      param_values: { region: 'APAC' },
    }

    let runtime
    const Host = defineComponent({
      setup() {
        runtime = useStandaloneRuntime({ baseUrl: '', syncUrl: true })
        return () => null
      },
    })
    const hostWrapper = mount(Host, { global: { plugins: [pinia] } })
    await runtime.loadApp('executive_summary')

    expect(fetchSpy).not.toHaveBeenCalled()
    expect(runtime.activeAppId.value).toBe('executive_summary')
    expect(runtime.appTitle.value).toBe('Executive Summary')
    expect(runtime.datasets.value.kpi.rows[0].rev).toBe(9208268)
    expect(runtime.paramValues.value.region).toBe('APAC')
    expect(runtime.dataAsOf.value).toBe('2026-01-15T12:00:00Z')
    expect(runtime.queryTelemetry.value.kpi.status).toBe('completed')

    // Updating params or calling refresh offline triggers zero network requests
    runtime.updateParamValues({ region: 'EMEA' })
    await runtime.refresh()
    expect(fetchSpy).not.toHaveBeenCalled()

    hostWrapper.unmount()
  })

  it('boots AppShell in static offline mode with hidden single-app sidebar, Static snapshot pill, and zero network/WS calls', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const origWs = globalThis.WebSocket
    const wsSpy = vi.fn()
    globalThis.WebSocket = wsSpy

    window.__DOT_APP_STATIC_BUNDLE__ = {
      app_id: 'revenue_snapshot',
      title: 'Q1 Revenue Snapshot',
      exported_at: '2026-01-15T14:30:00Z',
      config: { dot_url: 'https://app.getdot.ai', dev: true },
      document: {
        title: 'Q1 Revenue Snapshot',
        config: { params: {}, theme: {} },
        queries: [{ name: 'kpi', type: 'sql', body: 'SELECT 100 AS rev' }],
        body: {
          tag: 'body',
          attrs: {},
          children: [{ tag: 'md', attrs: {}, text: 'Total revenue: **{{kpi.rev | currency}}**' }],
        },
      },
      datasets: {
        kpi: { status: 'completed', columns: [{ name: 'rev', type: 'number' }], rows: [{ rev: 100 }] },
      },
      artifacts: {},
    }

    try {
      const wrapper = mount(AppShell, {
        global: {
          plugins: [pinia],
          directives: STUB_DIRECTIVES,
          stubs: { ...ICON_STUB, Teleport: true },
        },
      })

      await flushPromises()
      await nextTick()

      expect(fetchSpy).not.toHaveBeenCalled()
      expect(wsSpy).not.toHaveBeenCalled()

      // Single-app static snapshot hides the sidebar completely
      expect(wrapper.find('.dot-shell-sidebar').exists()).toBe(false)

      // Shows Static snapshot pill with exported timestamp tooltip
      const pill = wrapper.find('[data-test="static-snapshot-pill"]')
      expect(pill.exists()).toBe(true)
      expect(pill.text()).toContain('Static snapshot')
      expect(pill.attributes('title')).toContain('Exported')

      // Renders offline markdown with interpolated value
      expect(wrapper.text()).toContain('Total revenue: $100')
      // Hides dev hot-reload text and server-only controls
      expect(wrapper.text()).not.toContain('Hot reload ready')
      expect(wrapper.find('a.dot-shell-btn--primary').exists()).toBe(false)

      // App menu hides live-only actions, keeps Wide layout, Query inspector, and Print / PDF
      await wrapper.find('[data-test="app-menu-btn"]').trigger('click')
      await nextTick()
      expect(wrapper.find('[data-test="menu-clear-cache"]').exists()).toBe(false)
      expect(wrapper.find('[data-test="menu-copy-link"]').exists()).toBe(false)
      expect(wrapper.find('[data-test="menu-wide-mode"]').exists()).toBe(true)
      expect(wrapper.find('[data-test="menu-query-inspector"]').exists()).toBe(true)
      expect(wrapper.find('[data-test="menu-print"]').exists()).toBe(true)

      wrapper.unmount()
    } finally {
      globalThis.WebSocket = origWs
    }
  })

  it('renders the lean 5-item text-only App Menu and Ask Dot link when dot_url is configured in live mode', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
      const u = String(url)
      if (u.endsWith('/api/config')) {
        return { ok: true, json: async () => ({ dev: false, dot_url: 'https://app.getdot.ai/' }) }
      }
      if (u.endsWith('/api/apps')) {
        return { ok: true, json: async () => ({ apps: [{ id: 'demo', title: 'Demo' }] }) }
      }
      return { ok: false, status: 404, json: async () => ({}) }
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

    await wrapper.find('[data-test="app-menu-btn"]').trigger('click')
    await nextTick()

    const menuItems = wrapper.findAll('[data-test="app-menu-dropdown"] .dot-shell-menu-item')
    expect(menuItems.map(el => el.attributes('data-test'))).toEqual([
      'menu-clear-cache',
      'menu-copy-link',
      'menu-wide-mode',
      'menu-query-inspector',
      'menu-print',
    ])
    expect(wrapper.findAll('.mock-icon').length).toBe(0)

    const askDot = wrapper.find('a.dot-shell-btn--primary')
    expect(askDot.exists()).toBe(true)
    expect(askDot.text()).toBe('Ask Dot')
    expect(askDot.attributes('target')).toBe('_blank')

    wrapper.unmount()
  })
})

describe('Relative Asset URL Rewriting (assets/...)', () => {
  let pinia
  let stubLink

  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
    delete window.__DOT_APP_STATIC_BUNDLE__
    stubLink = document.createElement('link')
    stubLink.setAttribute('data-dot-app-utilities', '')
    document.head.appendChild(stubLink)
  })

  afterEach(() => {
    delete window.__DOT_APP_STATIC_BUNDLE__
    stubLink?.remove()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('rewrites relative assets/... URLs across helpers while preserving absolute and data: URIs', () => {
    const ctx = { appId: 'sales/q1 overview', apiBase: 'https://apps.example.com/', staticMode: false }

    expect(rewriteRelativeAssetUrl('assets/earth-dark.jpg', ctx)).toBe(
      'https://apps.example.com/api/apps/sales/q1%20overview/assets/earth-dark.jpg'
    )
    expect(rewriteRelativeAssetUrl('./assets/sub/hero image.png?v=2', ctx)).toBe(
      'https://apps.example.com/api/apps/sales/q1%20overview/assets/sub/hero%20image.png?v=2'
    )
    expect(rewriteRelativeAssetUrl('data:image/png;base64,iVBORw0KGgo=', ctx)).toBe(
      'data:image/png;base64,iVBORw0KGgo='
    )
    expect(rewriteRelativeAssetUrl('https://cdn.example.com/assets/earth-dark.jpg', ctx)).toBe(
      'https://cdn.example.com/assets/earth-dark.jpg'
    )
    expect(rewriteRelativeAssetUrl('http://localhost:8501/assets/earth-dark.jpg', ctx)).toBe(
      'http://localhost:8501/assets/earth-dark.jpg'
    )
    expect(rewriteRelativeAssetUrl('/assets/earth-dark.jpg', ctx)).toBe('/assets/earth-dark.jpg')

    expect(
      rewriteCssAssetUrls(
        'background-image: url("assets/earth-dark.jpg"), url(\'./assets/overlay.png\'), url(assets/grid.svg), url("https://cdn.example.com/a.png")',
        { appId: 'demo', apiBase: '', staticMode: false }
      )
    ).toBe(
      'background-image: url("/api/apps/demo/assets/earth-dark.jpg"), url(\'/api/apps/demo/assets/overlay.png\'), url(/api/apps/demo/assets/grid.svg), url("https://cdn.example.com/a.png")'
    )

    expect(
      rewriteSrcsetAssetUrls('assets/hero-1x.jpg 1x, ./assets/hero-2x.jpg 2x, https://cdn.example.com/x.jpg 3x', {
        appId: 'demo',
        apiBase: '',
        staticMode: false,
      })
    ).toBe('/api/apps/demo/assets/hero-1x.jpg 1x, /api/apps/demo/assets/hero-2x.jpg 2x, https://cdn.example.com/x.jpg 3x')
  })

  it('rewrites <img src>, <a href>, <video>/<source>/<audio>, and inline style url(...) in DashboardRenderer live mode', async () => {
    const wrapper = mount(DashboardRenderer, {
      global: {
        plugins: [pinia],
        directives: STUB_DIRECTIVES,
        stubs: { ...ICON_STUB, Teleport: true },
        provide: {
          [APP_CONTEXT_KEY]: {
            appId: 'finance/q1 report',
            apiBase: '',
            staticMode: false,
          },
        },
      },
      props: {
        node: {
          tag: 'div',
          attrs: { style: 'background-image: url("assets/bg-dark.jpg");' },
          children: [
            { tag: 'img', attrs: { id: 'rel-img', src: 'assets/earth-dark.jpg', alt: 'Earth' } },
            { tag: 'img', attrs: { id: 'dot-rel-img', src: './assets/logo.svg', alt: 'Logo' } },
            { tag: 'img', attrs: { id: 'data-img', src: 'data:image/png;base64,AAAA', alt: 'Inline' } },
            { tag: 'img', attrs: { id: 'https-img', src: 'https://cdn.example.com/pic.png', alt: 'CDN' } },
            { tag: 'img', attrs: { id: 'abs-img', src: '/assets/static.png', alt: 'Root' } },
            { tag: 'a', attrs: { id: 'asset-link', href: 'assets/q1-deck.pdf' }, text: 'Download' },
            { tag: 'a', attrs: { id: 'ext-link', href: 'https://getdot.ai' }, text: 'Docs' },
            {
              tag: 'video',
              attrs: { id: 'demo-video', poster: 'assets/thumb.jpg' },
              children: [{ tag: 'source', attrs: { id: 'demo-source', src: 'assets/clip.mp4', type: 'video/mp4' } }],
            },
            { tag: 'audio', attrs: { id: 'demo-audio', src: './assets/briefing.mp3' } },
            {
              tag: 'div',
              attrs: { id: 'bare-style', style: 'background: url(assets/tile.png) repeat;' },
            },
            {
              tag: 'style',
              attrs: {},
              text: '.hero { background-image: url(\'assets/hero.webp\'); }',
            },
          ],
        },
      },
    })

    await nextTick()

    expect(wrapper.attributes('style')).toContain('/api/apps/finance/q1%20report/assets/bg-dark.jpg')
    expect(wrapper.find('#rel-img').attributes('src')).toBe('/api/apps/finance/q1%20report/assets/earth-dark.jpg')
    expect(wrapper.find('#dot-rel-img').attributes('src')).toBe('/api/apps/finance/q1%20report/assets/logo.svg')
    expect(wrapper.find('#data-img').attributes('src')).toBe('data:image/png;base64,AAAA')
    expect(wrapper.find('#https-img').attributes('src')).toBe('https://cdn.example.com/pic.png')
    expect(wrapper.find('#abs-img').attributes('src')).toBe('/assets/static.png')
    expect(wrapper.find('#asset-link').attributes('href')).toBe('/api/apps/finance/q1%20report/assets/q1-deck.pdf')
    expect(wrapper.find('#ext-link').attributes('href')).toBe('https://getdot.ai')
    expect(wrapper.find('#demo-video').attributes('poster')).toBe('/api/apps/finance/q1%20report/assets/thumb.jpg')
    expect(wrapper.find('#demo-source').attributes('src')).toBe('/api/apps/finance/q1%20report/assets/clip.mp4')
    expect(wrapper.find('#demo-audio').attributes('src')).toBe('/api/apps/finance/q1%20report/assets/briefing.mp3')
    expect(wrapper.find('#bare-style').attributes('style')).toContain('/api/apps/finance/q1%20report/assets/tile.png')

    const injectedStyle = wrapper.element.querySelector('style')
    expect(injectedStyle?.textContent).toContain('/api/apps/finance/q1%20report/assets/hero.webp')

    wrapper.unmount()
  })

  it('skips relative asset URL rewriting in static bundle mode (appContext.staticMode or static global)', async () => {
    // 1. Explicit staticMode on appContext
    const wrapper = mount(DashboardRenderer, {
      global: {
        plugins: [pinia],
        directives: STUB_DIRECTIVES,
        stubs: { ...ICON_STUB, Teleport: true },
        provide: {
          [APP_CONTEXT_KEY]: {
            appId: 'demo',
            apiBase: '',
            staticMode: true,
          },
        },
      },
      props: {
        node: {
          tag: 'div',
          attrs: { style: 'background-image: url("assets/earth-dark.jpg");' },
          children: [
            { tag: 'img', attrs: { id: 'inlined-img', src: 'data:image/jpeg;base64,/9j/4AAQ' } },
            { tag: 'img', attrs: { id: 'raw-asset', src: 'assets/earth-dark.jpg' } },
          ],
        },
      },
    })

    await nextTick()
    expect(wrapper.find('#inlined-img').attributes('src')).toBe('data:image/jpeg;base64,/9j/4AAQ')
    expect(wrapper.find('#raw-asset').attributes('src')).toBe('assets/earth-dark.jpg')
    expect(wrapper.attributes('style')).toContain('assets/earth-dark.jpg')
    expect(wrapper.attributes('style')).not.toContain('/api/apps/')
    wrapper.unmount()

    // 2. window.__DOT_APP_STATIC_BUNDLE__ set (no explicit staticMode flag)
    window.__DOT_APP_STATIC_BUNDLE__ = { app_id: 'demo', document: { body: { tag: 'body', children: [] } } }
    const wrapper2 = mount(DashboardRenderer, {
      global: {
        plugins: [pinia],
        directives: STUB_DIRECTIVES,
        stubs: { ...ICON_STUB, Teleport: true },
        provide: {
          [APP_CONTEXT_KEY]: { appId: 'demo' },
        },
      },
      props: {
        node: { tag: 'img', attrs: { src: 'assets/earth-dark.jpg' } },
      },
    })
    await nextTick()
    expect(wrapper2.attributes('src')).toBe('assets/earth-dark.jpg')
    wrapper2.unmount()
  })

  it('exposes appId, apiBase, and staticMode via DotApp appContext so rendered images resolve cleanly', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
      const u = String(url)
      if (u.endsWith('/api/apps/geo%20demo/state')) {
        return { ok: true, json: async () => ({ state: {} }) }
      }
      if (u.endsWith('/api/apps/geo%20demo/shell')) {
        return {
          ok: true,
          json: async () => ({
            id: 'geo demo',
            title: 'Geo Demo',
            document: {
              title: 'Geo Demo',
              config: { params: {}, theme: {} },
              queries: [],
              body: {
                tag: 'body',
                attrs: { style: 'background-image: url("assets/canvas.png");' },
                children: [
                  { tag: 'img', attrs: { class: 'earth-img', src: 'assets/earth-dark.jpg', alt: 'Earth' } },
                ],
              },
            },
          }),
        }
      }
      if (u.endsWith('/api/apps/geo%20demo/runtime/stream')) {
        return {
          ok: true,
          headers: new Headers({ 'content-type': 'application/json' }),
          json: async () => ({ datasets: {}, artifacts: {} }),
        }
      }
      return { ok: false, status: 404, json: async () => ({}) }
    })

    const wrapper = mount(DotApp, {
      global: {
        plugins: [pinia],
        directives: STUB_DIRECTIVES,
        stubs: { ...ICON_STUB, Teleport: true, ToastStack: true },
      },
      props: {
        appId: 'geo demo',
        baseUrl: 'https://dot.local/',
        showToasts: false,
      },
    })

    await flushPromises()
    await nextTick()

    expect(wrapper.find('.earth-img').attributes('src')).toBe(
      'https://dot.local/api/apps/geo%20demo/assets/earth-dark.jpg'
    )
    expect(wrapper.find('.dot-app-body').attributes('style')).toContain(
      'https://dot.local/api/apps/geo%20demo/assets/canvas.png'
    )

    wrapper.unmount()
  })
})
