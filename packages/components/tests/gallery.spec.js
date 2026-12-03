import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'

vi.mock('@iconify/vue', () => ({
  Icon: { name: 'Icon', props: ['icon'], template: '<span class="mock-icon" :data-icon="icon" />' },
}))

import GalleryHome from '@/shell/GalleryHome.vue'
import AppShell from '@/shell/AppShell.vue'

const STUB_DIRECTIVES = {
  tooltip: {},
  'dompurify-html': {},
  'scroll-fade': {},
}

const SAMPLE_APPS = [
  {
    id: '01_malloy_revenue',
    rel_path: '01_malloy_revenue.app',
    title: 'Malloy Revenue Pulse',
    description: 'Executive ARR, NRR, and regional breakdown powered by a semantic Malloy model.',
    category: 'BI & Semantic',
    theme_color: '#0F766E',
    query_kinds: ['malloy'],
    query_count: 4,
    chart_count: 3,
    has_plotly: false,
    has_markdown: false,
    has_lock: false,
  },
  {
    id: '02_sql_duckdb_analytics',
    rel_path: '02_sql_duckdb_analytics.app',
    title: 'DuckDB SQL Explorer',
    description: 'Ad-hoc funnel and cohort exploration over local Parquet files with DuckDB SQL.',
    category: 'SQL & Exploration',
    theme_color: '#2563EB',
    query_kinds: ['raw-sql'],
    query_count: 3,
    chart_count: 2,
    has_plotly: true,
    has_markdown: false,
    has_lock: false,
  },
  {
    id: '03_python_simulator',
    rel_path: '03_python_simulator.app',
    title: 'ARR Growth Simulator',
    description: 'Interactive Monte Carlo forecast running inside a sandboxed Python cell.',
    category: 'Python & Simulation',
    theme_color: '#D97706',
    query_kinds: ['python', 'sql'],
    query_count: 2,
    chart_count: 1,
    has_plotly: true,
    has_markdown: true,
    has_lock: false,
  },
  {
    id: '04_locked_dot_cloud',
    rel_path: '04_locked_dot_cloud.app',
    title: 'Locked Dot Cloud Memo',
    category: 'Dot Cloud Lockfile',
    query_kinds: ['malloy'],
    query_count: 1,
    chart_count: 2,
    has_plotly: false,
    has_markdown: true,
    has_lock: true,
  },
]

function mockShellFetch({ apps = SAMPLE_APPS, config = { dev: false } } = {}) {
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

describe('GalleryHome.vue', () => {
  it('renders hero header, category filter pills, accent bars, capability chips, descriptions, and footer metadata', () => {
    const wrapper = mount(GalleryHome, {
      props: {
        apps: SAMPLE_APPS,
      },
    })

    expect(wrapper.find('.dot-gallery-title').text()).toBe('Dot Apps Gallery')
    expect(wrapper.find('.dot-gallery-subtitle').text()).toContain('zero LLM tokens required')

    // Category filter pills: All + 4 distinct categories
    const catButtons = wrapper.findAll('[data-test="gallery-category-pills"] button')
    expect(catButtons.map(b => b.text().replace(/\d+$/, '').trim())).toEqual([
      'All',
      'BI & Semantic',
      'SQL & Exploration',
      'Python & Simulation',
      'Dot Cloud Lockfile',
    ])

    // Grid renders all 4 cards
    const grid = wrapper.find('[data-test="gallery-grid"]')
    expect(grid.exists()).toBe(true)

    const card1 = wrapper.find('[data-test="gallery-card-01_malloy_revenue"]')
    expect(card1.exists()).toBe(true)
    expect(card1.attributes('href')).toBe('/app/01_malloy_revenue')
    expect(card1.attributes('style')).toContain('--gallery-accent: #0F766E')
    expect(card1.find('[data-test="gallery-card-category"]').text()).toBe('BI & Semantic')
    expect(card1.findAll('[data-test="gallery-card-caps"] .dot-gallery-cap-pill').map(el => el.text())).toEqual([
      'Malloy',
    ])
    expect(card1.find('[data-test="gallery-card-meta"]').text()).toBe('4 queries · 3 charts')
    expect(card1.text()).toContain('Open')
    expect(card1.text()).toContain('→')

    // Card 3 has Python, DuckDB SQL, Plotly, Markdown chips
    const card3 = wrapper.find('[data-test="gallery-card-03_python_simulator"]')
    expect(card3.findAll('[data-test="gallery-card-caps"] .dot-gallery-cap-pill').map(el => el.text())).toEqual([
      'Python',
      'DuckDB SQL',
      'Plotly',
      'Markdown',
    ])
    expect(card3.find('[data-test="gallery-card-meta"]').text()).toBe('2 queries · 1 chart')

    // Card 4 falls back to default theme accent color, fallback description, and shows Lockfile pill
    const card4 = wrapper.find('[data-test="gallery-card-04_locked_dot_cloud"]')
    expect(card4.attributes('style')).toContain('--gallery-accent: #0F766E')
    expect(card4.find('.dot-gallery-card-desc').text().length).toBeGreaterThan(10)
    expect(card4.findAll('[data-test="gallery-card-caps"] .dot-gallery-cap-pill').map(el => el.text())).toEqual([
      'Malloy',
      'Markdown',
      'Lockfile',
    ])
    expect(card4.find('[data-test="gallery-card-meta"]').text()).toBe('1 query · 2 charts')

    wrapper.unmount()
  })

  it('filters cards by live search query and category pills, and supports resetting filters', async () => {
    const wrapper = mount(GalleryHome, {
      props: {
        apps: SAMPLE_APPS,
      },
    })

    // Search by capability ("plotly") -> matches cards 2 and 3
    const searchInput = wrapper.find('[data-test="gallery-search"]')
    await searchInput.setValue('plotly')
    await nextTick()

    expect(wrapper.findAll('.dot-gallery-card').length).toBe(2)
    expect(wrapper.find('[data-test="gallery-card-02_sql_duckdb_analytics"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="gallery-card-03_python_simulator"]').exists()).toBe(true)

    // Clear search
    await wrapper.find('[data-test="gallery-search-clear"]').trigger('click')
    await nextTick()
    expect(wrapper.findAll('.dot-gallery-card').length).toBe(4)

    // Filter by category pill ("Python & Simulation")
    await wrapper.find('[data-test="gallery-category-python-simulation"]').trigger('click')
    await nextTick()
    expect(wrapper.findAll('.dot-gallery-card').length).toBe(1)
    expect(wrapper.find('[data-test="gallery-card-03_python_simulator"]').exists()).toBe(true)

    // Combine with non-matching search -> empty state + reset button
    await searchInput.setValue('nonexistent-xyz')
    await nextTick()
    expect(wrapper.find('[data-test="gallery-grid"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="gallery-empty"]').exists()).toBe(true)

    await wrapper.find('[data-test="gallery-reset-filters"]').trigger('click')
    await nextTick()
    expect(wrapper.findAll('.dot-gallery-card').length).toBe(4)

    wrapper.unmount()
  })

  it('emits select(appId) on primary card click', async () => {
    const wrapper = mount(GalleryHome, {
      props: {
        apps: SAMPLE_APPS,
      },
    })

    await wrapper.find('[data-test="gallery-card-02_sql_duckdb_analytics"]').trigger('click', { button: 0 })
    expect(wrapper.emitted('select')).toEqual([['02_sql_duckdb_analytics']])

    // Modifier clicks (e.g. Cmd+click) do not hijack native open-in-new-tab navigation
    await wrapper.find('[data-test="gallery-card-01_malloy_revenue"]').trigger('click', { button: 0, metaKey: true })
    expect(wrapper.emitted('select')).toHaveLength(1)

    wrapper.unmount()
  })
})

describe('AppShell Gallery routing & navigation', () => {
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

  const DotAppStub = {
    name: 'DotApp',
    props: ['appId', 'baseUrl', 'syncUrl', 'showDevOverlay', 'showToasts'],
    template: '<div class="dot-app-stub" :data-active-app-id="appId" />',
  }

  it('shows GalleryHome on "/" for multi-app workspaces, navigates to /app/<id> on card click, and returns on Back', async () => {
    mockShellFetch({ apps: SAMPLE_APPS, config: { dev: false } })
    const pushSpy = vi.spyOn(window.history, 'pushState')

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

    // Gallery renders by default on "/"
    expect(wrapper.find('[data-test="gallery-home"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="gallery-grid"]').exists()).toBe(true)
    expect(wrapper.findComponent(DotAppStub).exists()).toBe(false)

    // Sidebar displays active "Gallery" button at top
    const navGallery = wrapper.find('[data-test="nav-gallery"]')
    expect(navGallery.exists()).toBe(true)
    expect(navGallery.classes()).toContain('dot-shell-gallery-btn--active')

    // Clicking a gallery card pushes /app/<id> and opens the app
    await wrapper.find('[data-test="gallery-card-02_sql_duckdb_analytics"]').trigger('click', { button: 0 })
    await nextTick()

    expect(pushSpy).toHaveBeenCalledWith(
      { appId: '02_sql_duckdb_analytics' },
      '',
      '/app/02_sql_duckdb_analytics'
    )
    expect(window.location.pathname).toBe('/app/02_sql_duckdb_analytics')
    expect(wrapper.find('[data-test="gallery-home"]').exists()).toBe(false)
    const dotApp = wrapper.findComponent(DotAppStub)
    expect(dotApp.exists()).toBe(true)
    expect(dotApp.props('appId')).toBe('02_sql_duckdb_analytics')

    // Browser Back button to "/" returns cleanly to GalleryHome
    window.history.replaceState(null, '', '/')
    window.dispatchEvent(new PopStateEvent('popstate'))
    await nextTick()

    expect(wrapper.find('[data-test="gallery-home"]').exists()).toBe(true)
    expect(wrapper.findComponent(DotAppStub).exists()).toBe(false)

    wrapper.unmount()
  })

  it('shows GalleryHome on "/gallery" and opens deep links ("/app/<id>" and "?app=<id>") directly', async () => {
    // 1. /gallery lands on GalleryHome
    window.history.replaceState(null, '', '/gallery')
    mockShellFetch({ apps: SAMPLE_APPS, config: { dev: false } })

    const wGallery = mount(AppShell, {
      global: {
        plugins: [pinia],
        directives: STUB_DIRECTIVES,
        stubs: { DotApp: DotAppStub, ToastStack: true, Teleport: true },
      },
    })
    await flushPromises()
    await nextTick()
    expect(wGallery.find('[data-test="gallery-home"]').exists()).toBe(true)
    wGallery.unmount()

    // 2. /app/01_malloy_revenue opens the app directly
    window.history.replaceState(null, '', '/app/01_malloy_revenue')
    const wDeep = mount(AppShell, {
      global: {
        plugins: [pinia],
        directives: STUB_DIRECTIVES,
        stubs: { DotApp: DotAppStub, ToastStack: true, Teleport: true },
      },
    })
    await flushPromises()
    await nextTick()
    expect(wDeep.find('[data-test="gallery-home"]').exists()).toBe(false)
    expect(wDeep.findComponent(DotAppStub).props('appId')).toBe('01_malloy_revenue')

    // Clicking sidebar Gallery button returns to "/"
    await wDeep.find('[data-test="nav-gallery"]').trigger('click')
    await nextTick()
    expect(window.location.pathname).toBe('/')
    expect(wDeep.find('[data-test="gallery-home"]').exists()).toBe(true)
    wDeep.unmount()

    // 3. ?app=03_python_simulator opens the app directly
    window.history.replaceState(null, '', '/?app=03_python_simulator')
    const wQuery = mount(AppShell, {
      global: {
        plugins: [pinia],
        directives: STUB_DIRECTIVES,
        stubs: { DotApp: DotAppStub, ToastStack: true, Teleport: true },
      },
    })
    await flushPromises()
    await nextTick()
    expect(wQuery.find('[data-test="gallery-home"]').exists()).toBe(false)
    expect(wQuery.findComponent(DotAppStub).props('appId')).toBe('03_python_simulator')
    wQuery.unmount()
  })

  it('includes "Open Gallery" in the ⌘K Command Palette for multi-app workspaces', async () => {
    window.history.replaceState(null, '', '/app/01_malloy_revenue')
    mockShellFetch({ apps: SAMPLE_APPS, config: { dev: false } })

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
    expect(wrapper.findComponent(DotAppStub).exists()).toBe(true)

    // Open ⌘K Command Palette and execute "Open Gallery"
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, cancelable: true }))
    await nextTick()

    const openGalleryItem = wrapper.find('[data-test="palette-item-cmd-open-gallery"]')
    expect(openGalleryItem.exists()).toBe(true)
    expect(openGalleryItem.text()).toContain('Open Gallery')

    await openGalleryItem.trigger('click')
    await nextTick()

    expect(wrapper.find('[data-test="gallery-home"]').exists()).toBe(true)
    expect(window.location.pathname).toBe('/')

    wrapper.unmount()
  })

  it('skips GalleryHome for single-app workspaces and opens the app immediately', async () => {
    mockShellFetch({ apps: [SAMPLE_APPS[0]], config: { dev: false } })

    const wrapper = mount(AppShell, {
      global: {
        plugins: [pinia],
        directives: STUB_DIRECTIVES,
        stubs: { DotApp: DotAppStub, ToastStack: true, Teleport: true },
      },
    })

    await flushPromises()
    await nextTick()

    expect(wrapper.find('[data-test="gallery-home"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="nav-gallery"]').exists()).toBe(false)
    expect(wrapper.findComponent(DotAppStub).exists()).toBe(true)
    expect(wrapper.findComponent(DotAppStub).props('appId')).toBe('01_malloy_revenue')

    wrapper.unmount()
  })
})
