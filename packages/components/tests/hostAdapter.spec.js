import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, h, shallowRef } from 'vue'

import { configureDotAppsHost, getDotAppsHost, resetDotAppsHost } from '@/host'
import apiClient from '@/axiosInstance'
import { trackChartError, markAppRuntimeError, newErrorCode, requestRefusal } from '@/utils/errorTracking'
import { track, ANALYTICS_EVENTS, isDevelopmentHost } from '@/utils/analytics'
import { withEnvHeader, recoverFromDeadEnvironmentPin } from '@/utils/envHeader'
import { getBearerToken } from '@/utils/workspaceAuth'
import { useOrgStore, workspaceNumberStyle } from '@/stores/orgStore'
import { useUserStore } from '@/stores/userStore'
import { useAppStore } from '@/stores/appStore'
import { useGlobalStore } from '@/stores/globalStore'
import { getActiveBroker, setActiveBroker } from '@/composables/useSandboxBroker'
import { requestAppDataset } from '@/composables/requestAppDataset'
import { APP_LAYOUT_EDITOR } from '@/components/dashboard/layout/editorKey'
import CardLayoutHandles from '@/components/dashboard/layout/CardLayoutHandles.vue'
import EditableText from '@/components/dashboard/layout/EditableText.vue'
import DotIf from '@/components/dashboard/DotIf.vue'
import DotFilterBar from '@/components/dashboard/DotFilterBar.vue'
import DotChartCard from '@/components/dashboard/DotChartCard.vue'
import ChartFrame from '@/components/charts/ChartFrame.vue'
import {
  beginAppInlineScript as beginFromGate,
  endAppInlineScript as endFromGate,
  isInjectingAppInlineScript as isInjectingFromGate,
} from '@/utils/appScriptGate'
import {
  beginAppInlineScript as beginFromAsset,
  endAppInlineScript as endFromAsset,
  isInjectingAppInlineScript as isInjectingFromAsset,
} from '@/components/dashboard/DotHtmlAsset.vue'
import { hasAuthorScript } from '@/stores/appFreshness/datasetFreshness'
import { httpUrl, compactUrls } from '@/components/table/tableFormat'
import { compactValue } from '@/components/charts/heatmapLayout'

describe('Host adapter seam (src/host.js)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetDotAppsHost()
  })

  afterEach(() => {
    resetDotAppsHost()
    vi.restoreAllMocks()
  })

  it('delegates apiClient calls through configureDotAppsHost', async () => {
    const mockClient = {
      get: vi.fn().mockResolvedValue({ data: { ok: true }, status: 200 }),
      post: vi.fn().mockResolvedValue({ data: { dataset: { rows: [{ a: 1 }] } }, status: 200 }),
      put: vi.fn().mockResolvedValue({ data: null, status: 200 }),
      patch: vi.fn().mockResolvedValue({ data: null, status: 200 }),
      delete: vi.fn().mockResolvedValue({ data: null, status: 200 }),
    }
    configureDotAppsHost({ apiClient: mockClient })

    const res = await apiClient.get('/api/test', { params: { q: '1' } })
    expect(res.data).toEqual({ ok: true })
    expect(mockClient.get).toHaveBeenCalledWith('/api/test', { params: { q: '1' } })

    const rows = await requestAppDataset(
      { basePath: '/api/apps/sales', app: { build: { build_id: 'b1' }, params: {} }, params: {} },
      'revenue',
      {}
    )
    expect(rows).toEqual({ rows: [{ a: 1 }] })
    expect(mockClient.post).toHaveBeenCalledWith('/api/apps/sales/queries/revenue', expect.any(Object), {
      signal: undefined,
    })
  })

  it('delegates errorTracking, analytics, envHeader, and workspaceAuth through configureDotAppsHost', () => {
    const trackChartSpy = vi.fn()
    const markErrSpy = vi.fn((e, op) => Object.assign(e, { taggedByHost: op }))
    const codeSpy = vi.fn(() => 'HOST-999')
    const refusalSpy = vi.fn((msg, status) => Object.assign(new Error(msg), { hostRefusal: status }))
    const trackSpy = vi.fn()
    const envSpy = vi.fn(h => ({ ...h, 'X-Dot-Env': 'staging' }))
    const recoverSpy = vi.fn(() => true)
    const tokenSpy = vi.fn(() => 'jwt-abc')

    configureDotAppsHost({
      trackChartError: trackChartSpy,
      markAppRuntimeError: markErrSpy,
      newErrorCode: codeSpy,
      requestRefusal: refusalSpy,
      track: trackSpy,
      ANALYTICS_EVENTS: { CHART_RENDERER: 'custom_chart_renderer', CUSTOM: 'custom_evt' },
      isDevelopmentHost: () => true,
      withEnvHeader: envSpy,
      recoverFromDeadEnvironmentPin: recoverSpy,
      getBearerToken: tokenSpy,
    })

    const err = new Error('boom')
    trackChartError(err, null, 'ChartFrame', 'download_png')
    expect(trackChartSpy).toHaveBeenCalledWith(err, null, 'ChartFrame', 'download_png')
    // Regression (v0.1.1): 5th `extra` argument (e.g. { error_code, chart_type }) must never be dropped
    const chartCfg = { data: [{ type: 'bar' }] }
    const extra = { error_code: 'ERR-123456', chart_type: 'bar' }
    trackChartError(err, chartCfg, 'DotChartCard', 'render', extra)
    expect(trackChartSpy).toHaveBeenLastCalledWith(err, chartCfg, 'DotChartCard', 'render', extra)
    expect(markAppRuntimeError(err, 'query').taggedByHost).toBe('query')
    expect(newErrorCode()).toBe('HOST-999')
    expect(requestRefusal('denied', 429).hostRefusal).toBe(429)

    track('evt', { a: 1 })
    expect(trackSpy).toHaveBeenCalledWith('evt', { a: 1 })
    expect(ANALYTICS_EVENTS.CHART_RENDERER).toBe('custom_chart_renderer')
    expect(ANALYTICS_EVENTS.CUSTOM).toBe('custom_evt')
    expect(isDevelopmentHost()).toBe(true)

    expect(withEnvHeader({ Accept: 'application/json' })).toEqual({
      Accept: 'application/json',
      'X-Dot-Env': 'staging',
    })
    expect(recoverFromDeadEnvironmentPin()).toBe(true)
    expect(getBearerToken()).toBe('jwt-abc')

    // Resetting restores standalone defaults
    resetDotAppsHost()
    expect(getBearerToken()).toBeNull()
    expect(withEnvHeader({ a: '1' })).toEqual({ a: '1' })
    expect(ANALYTICS_EVENTS.CHART_RENDERER).toBe('chart_renderer')
  })

  it('delegates Pinia stores (useOrgStore, useUserStore, useAppStore, useGlobalStore) without collision', () => {
    const fakeOrgStore = {
      org: { id: 'org-cloud-1' },
      numberStyle: () => ({ locale: 'de-DE', separators: '.,' }),
    }
    const fakeUserStore = { isDarkMode: true, user: { id: 'u1', org_id: 'org-cloud-1' } }
    const fakeAppStore = { viewValues: { scale: 'Log' }, setViewValue: vi.fn() }
    const fakeGlobalStore = { notify: { error: vi.fn(), info: vi.fn() } }

    configureDotAppsHost({
      useOrgStore: () => fakeOrgStore,
      useUserStore: () => fakeUserStore,
      useAppStore: () => fakeAppStore,
      useGlobalStore: () => fakeGlobalStore,
    })

    expect(useOrgStore()).toBe(fakeOrgStore)
    expect(useUserStore()).toBe(fakeUserStore)
    expect(useAppStore()).toBe(fakeAppStore)
    expect(useGlobalStore()).toBe(fakeGlobalStore)
    expect(workspaceNumberStyle()).toEqual({ locale: 'de-DE', separators: '.,' })
    expect(getDotAppsHost().useOrgStore()).toBe(fakeOrgStore)
  })

  it('supports in-memory sandbox broker slot AND host override via configureDotAppsHost', async () => {
    expect(getActiveBroker()).toBeNull()
    const brokerA = { query: vi.fn().mockResolvedValue({ ok: false, status: 429, data: null }) }
    const releaseA = setActiveBroker(brokerA)
    expect(getActiveBroker()).toBe(brokerA)

    // Structured 429 refusal message via requestAppDataset
    await expect(
      requestAppDataset({ broker: brokerA, app: { build: { build_id: 'b1' }, params: {} }, params: {} }, 'sales', {})
    ).rejects.toThrow(/Too many dot\.query calls at once/)

    // Structured 422 FastAPI validation refusal
    const broker422 = {
      query: vi.fn().mockResolvedValue({
        ok: false,
        status: 422,
        data: { detail: [{ loc: ['body', 'params', 'region'], msg: 'value is not permitted' }] },
      }),
    }
    await expect(
      requestAppDataset({ broker: broker422, app: { build: { build_id: 'b1' }, params: {} }, params: {} }, 'sales', {})
    ).rejects.toThrow('dot.query was refused: params.region: value is not permitted')

    releaseA()
    expect(getActiveBroker()).toBeNull()

    // Host override supersedes in-memory slot
    const hostBroker = { query: vi.fn() }
    configureDotAppsHost({
      getActiveBroker: () => hostBroker,
      setActiveBroker: vi.fn(() => () => {}),
    })
    expect(getActiveBroker()).toBe(hostBroker)
  })

  it('delegates CardLayoutHandles and EditableText via configureDotAppsHost and APP_LAYOUT_EDITOR', async () => {
    const HostHandles = defineComponent({
      props: { nodeId: String },
      render() {
        return h('div', { 'data-test': 'host-handles' }, `handles:${this.nodeId}`)
      },
    })
    const HostEditable = defineComponent({
      props: { value: String, label: String },
      emits: ['commit', 'cancel'],
      render() {
        return h(
          'button',
          { 'data-test': 'host-editable', onClick: () => this.$emit('commit', 'Updated') },
          this.value
        )
      },
    })

    // Standalone default stub
    const stubHandles = mount(CardLayoutHandles, { props: { nodeId: 'n1' } })
    expect(stubHandles.find('[data-test="host-handles"]').exists()).toBe(false)
    stubHandles.unmount()

    // Override via configureDotAppsHost
    configureDotAppsHost({ CardLayoutHandles: HostHandles, EditableText: HostEditable })
    const hostHandles = mount(CardLayoutHandles, { props: { nodeId: 'card-7' } })
    expect(hostHandles.find('[data-test="host-handles"]').text()).toBe('handles:card-7')
    hostHandles.unmount()

    const hostEdit = mount(EditableText, { props: { value: 'Old Title', label: 'Title' } })
    expect(hostEdit.find('[data-test="host-editable"]').text()).toBe('Old Title')
    await hostEdit.find('[data-test="host-editable"]').trigger('click')
    expect(hostEdit.emitted('commit')).toEqual([['Updated']])
    hostEdit.unmount()

    // Override via APP_LAYOUT_EDITOR provide/inject supersedes host default
    resetDotAppsHost()
    const providedEdit = mount(EditableText, {
      props: { value: 'Injected Title' },
      global: { provide: { [APP_LAYOUT_EDITOR]: shallowRef({ EditableText: HostEditable }) } },
    })
    expect(providedEdit.find('[data-test="host-editable"]').text()).toBe('Injected Title')
    providedEdit.unmount()
  })
})

describe('Ported dot/ui improvements parity', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetDotAppsHost()
  })

  afterEach(() => {
    resetDotAppsHost()
    vi.restoreAllMocks()
  })

  it('DotIf supports SQL = and <> operators and numeric-aware equals ("0.00" = 0)', () => {
    const wEq = mount(DotIf, {
      props: {
        node: { tag: 'if', attrs: { source: 'q1', when: 'balance = 0' }, children: [{ id: 'c1', tag: 'p', text: 'zero' }] },
        datasets: { q1: { status: 'completed', rows: [{ balance: '0.00' }] } },
      },
      global: { stubs: { DashboardRenderer: true } },
    })
    expect(wEq.vm.conditionMet).toBe(true)
    wEq.unmount()

    const wNeq = mount(DotIf, {
      props: {
        node: { tag: 'if', attrs: { source: 'q1', when: 'balance <> 0' }, children: [{ id: 'c1', tag: 'p', text: 'nonzero' }] },
        datasets: { q1: { status: 'completed', rows: [{ balance: '0.00' }] } },
      },
      global: { stubs: { DashboardRenderer: true } },
    })
    expect(wNeq.vm.conditionMet).toBe(false)
    wNeq.unmount()
  })

  it('DotFilterBar reserves ch-based minWidth on slider values', () => {
    const wrapper = mount(DotFilterBar, {
      props: {
        params: {
          rate: { type: 'number', widget: 'slider', label: 'Rate', min: -10, max: 100, step: 0.5, default: 5 },
        },
        paramValues: { rate: 5 },
      },
      global: { stubs: { Icon: true } },
    })
    const val = wrapper.find('.dot-slider-value')
    expect(val.attributes('style')).toContain('min-width: max(1.5rem, 5ch)')
    wrapper.unmount()
  })

  it('DotChartCard keeps figure/KPI skeletons sized and preserves non-numeric product names in bin normalization', () => {
    const wrapper = mount(DotChartCard, {
      props: {
        node: { tag: 'chart', attrs: { source: 'q1', title: 'Custom Plotly' } },
        dataset: { status: 'completed', rows: [{ x: 'Enterprise Postgres Plus', y: 10 }] },
        artifact: {
          status: 'compiled',
          output: {
            data: [{ type: 'bar', x: ['Enterprise Postgres Plus', '250K plus', '75K to 100K'], y: [10, 20, 30] }],
            layout: { xaxis: { tickvals: ['Enterprise Postgres Plus', '250K plus', '75K to 100K'] } },
          },
        },
      },
      global: {
        directives: { tooltip: {}, 'scroll-fade': {} },
        stubs: { Icon: true, PlotlyChart: true, NativeChart: true, AnswerChart: true },
      },
    })
    const cfg = wrapper.vm.responsiveChartConfig
    expect(cfg.data[0].x).toEqual(['Enterprise Postgres Plus', '250K+', '75K–100K'])
    expect(cfg.layout.xaxis.tickvals).toEqual(['Enterprise Postgres Plus', '250K+', '75K–100K'])
    expect(wrapper.vm.skeletonShape).toBe('figure')
    wrapper.unmount()
  })

  it('ChartFrame sets aria-busy while downloading and reports thrown exporter errors via trackChartError', async () => {
    const trackSpy = vi.fn()
    configureDotAppsHost({ trackChartError: trackSpy })

    let rejectExport
    const exporter = vi.fn(
      () =>
        new Promise((_resolve, reject) => {
          rejectExport = reject
        })
    )

    const wrapper = mount(ChartFrame, {
      props: { controls: true, exporter },
      global: {
        directives: { tooltip: {} },
        stubs: { Icon: true },
      },
    })

    const btn = wrapper.find('[data-test="chart-download-btn"]')
    await btn.trigger('click')
    expect(btn.attributes('aria-busy')).toBe('true')
    // Double-click guard: second click while downloading is ignored
    await btn.trigger('click')
    expect(exporter).toHaveBeenCalledTimes(1)

    const err = new Error('canvas tainted')
    rejectExport(err)
    await flushPromises()

    expect(btn.attributes('aria-busy')).toBeUndefined()
    expect(trackSpy).toHaveBeenCalledWith(err, null, 'ChartFrame', 'download_png')
    wrapper.unmount()
  })

  it('preserves inline script tracking, hasAuthorScript, tableFormat URL helpers, and heatmap compactValue exports', () => {
    expect(isInjectingFromGate()).toBe(false)
    expect(isInjectingFromAsset()).toBe(false)
    beginFromAsset('node-1')
    expect(isInjectingFromGate()).toBe(true)
    expect(isInjectingFromAsset()).toBe(true)
    endFromGate()
    expect(isInjectingFromAsset()).toBe(false)
    beginFromGate('node-2')
    expect(isInjectingFromAsset()).toBe(true)
    endFromAsset()
    expect(isInjectingFromGate()).toBe(false)

    expect(hasAuthorScript({ tag: 'div', children: [{ tag: 'script', text: '1+1' }] })).toBe(true)
    expect(hasAuthorScript({ tag: 'div', children: [{ tag: 'p', text: 'hi' }] })).toBe(false)

    expect(httpUrl('https://getdot.ai/docs')).toBe('https://getdot.ai/docs')
    expect(httpUrl('javascript:alert(1)')).toBeNull()
    expect(typeof compactUrls).toBe('function')
    expect(compactValue(1200, { fmt: 'currency', currency: 'USD' })).toBe('$1.2K')
  })
})
