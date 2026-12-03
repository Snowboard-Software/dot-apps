import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import topojsonUtils from 'plotly.js/src/lib/topojson_utils'

vi.mock('@iconify/vue', () => ({
  Icon: { name: 'Icon', props: ['icon'], template: '<span class="mock-icon" :data-icon="icon" />' },
}))

import DotMarkdown, { isSafeMarkdownUrl } from '@/components/dashboard/DotMarkdown.vue'
import DotApp from '@/shell/DotApp.vue'
import {
  lastWriteErrorByApp,
  pendingStateWritesByApp,
  resetSavedStateQueue,
} from '@/shell/savedStateQueue'
import { APP_CONTEXT_KEY } from '@/composables/appContext'
import staticPlotly, {
  BUNDLED_TOPOJSON,
  ensureTraces as ensureStaticTraces,
  registerBundledGeoAssets,
} from '@/utils/staticPlotlyBundle'

const STUB_DIRECTIVES = {
  tooltip: {},
  'dompurify-html': {},
  'scroll-fade': {},
}

function makeSimpleDoc(title, bodyText) {
  return {
    title,
    config: { params: {}, theme: {} },
    queries: [],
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

describe('Codex Round 4 Frontend Fixes', () => {
  let pinia
  let utilitiesStubLink

  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
    resetSavedStateQueue()
    delete window.__DOT_APP_STATIC_BUNDLE__
    window.history.replaceState(null, '', '/')
    utilitiesStubLink = document.createElement('link')
    utilitiesStubLink.setAttribute('data-dot-app-utilities', '')
    document.head.appendChild(utilitiesStubLink)
  })

  afterEach(() => {
    resetSavedStateQueue()
    delete window.__DOT_APP_STATIC_BUNDLE__
    vi.restoreAllMocks()
    utilitiesStubLink?.remove()
    document.body.innerHTML = ''
    window.history.replaceState(null, '', '/')
  })

  // ── 1. P1: Revalidate Final Markdown Citation URLs ──
  describe('1. DotMarkdown revalidates final normalized citation URLs', () => {
    it('isSafeMarkdownUrl enforces strict allowlist for schemes, relative paths, fragments, and safe raster data URIs', () => {
      // Allowed URLs
      expect(isSafeMarkdownUrl('https://example.com/report?q=1')).toBe(true)
      expect(isSafeMarkdownUrl('http://localhost:8080/app')).toBe(true)
      expect(isSafeMarkdownUrl('mailto:team@example.com')).toBe(true)
      expect(isSafeMarkdownUrl('#summary')).toBe(true)
      expect(isSafeMarkdownUrl('assets/doc.pdf')).toBe(true)
      expect(isSafeMarkdownUrl('./assets/chart.png')).toBe(true)
      expect(isSafeMarkdownUrl('/api/apps/demo/assets/doc.pdf')).toBe(true)
      expect(isSafeMarkdownUrl('data:image/png;base64,iVBORw0KGgo=')).toBe(true)
      expect(isSafeMarkdownUrl('data:image/jpeg;base64,/9j/4AAQ')).toBe(true)
      expect(isSafeMarkdownUrl('data:image/webp;base64,UklGRg==')).toBe(true)
      expect(isSafeMarkdownUrl('data:image/avif;base64,AAAA')).toBe(true)

      // Rejected URLs
      expect(isSafeMarkdownUrl('file:///etc/passwd')).toBe(false)
      expect(isSafeMarkdownUrl('FILE:///etc/passwd')).toBe(false)
      expect(isSafeMarkdownUrl('javascript:alert(1)')).toBe(false)
      expect(isSafeMarkdownUrl('  JavaScript:alert(1)')).toBe(false)
      expect(isSafeMarkdownUrl('java\tscript:alert(1)')).toBe(false)
      expect(isSafeMarkdownUrl('vbscript:msgbox(1)')).toBe(false)
      expect(isSafeMarkdownUrl('data:text/html,<script>alert(1)</script>')).toBe(false)
      expect(isSafeMarkdownUrl('data:text/html;base64,PHNjcmlwdD4=')).toBe(false)
      expect(isSafeMarkdownUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBe(false)
      expect(isSafeMarkdownUrl('//evil.example/phish')).toBe(false)
      expect(isSafeMarkdownUrl('/\\evil.example/phish')).toBe(false)
      expect(isSafeMarkdownUrl('https://example.com/\nfoo')).toBe(false)
      expect(isSafeMarkdownUrl('')).toBe(false)
      expect(isSafeMarkdownUrl('   ')).toBe(false)
    })

    it('rejects file:, javascript:, vbscript:, data:text/html, and control-char citation URLs while keeping safe links and images', async () => {
      const datasets = {
        q: {
          rows: [
            {
              file_url: 'file:///etc/passwd',
              js_url: 'javascript:alert(1)',
              tab_js_url: 'java\tscript:alert(1)',
              vbs_url: 'vbscript:msgbox(1)',
              html_data_url: 'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
              proto_rel_url: '//evil.example/steal',
              safe_https: 'https://example.com/docs',
              safe_asset: 'assets/doc.pdf',
              safe_img: 'assets/logo.png',
              safe_data_img: 'data:image/png;base64,iVBORw0KGgo=',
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
              [Leak local file]({{q.file_url}})
              [Run JS]({{q.js_url}})
              [Run tab JS]({{q.tab_js_url}})
              [Run VBS]({{q.vbs_url}})
              [HTML data]({{q.html_data_url}})
              [Protocol relative]({{q.proto_rel_url}})
              [Ref file][badref]

              [Docs]({{q.safe_https}})
              [PDF]({{q.safe_asset}})

              ![Blocked file img]({{q.file_url}})
              ![Blocked js img]({{q.js_url}})
              ![Safe asset img]({{q.safe_img}})
              ![Safe data img]({{q.safe_data_img}})

              [badref]: {{q.file_url}}
            `,
          },
          datasets,
          queries,
        },
        global: {
          plugins: [pinia],
          directives: STUB_DIRECTIVES,
          stubs: { Teleport: true },
          provide: {
            [APP_CONTEXT_KEY]: {
              appId: 'demo',
              apiBase: '',
              staticMode: false,
            },
          },
        },
      })

      await nextTick()

      // Only the 2 safe links render as <a> elements
      const anchors = wrapper.findAll('a')
      expect(anchors.map(a => ({ text: a.text(), href: a.attributes('href') }))).toEqual([
        { text: 'Docs', href: 'https://example.com/docs' },
        { text: 'PDF', href: '/api/apps/demo/assets/doc.pdf' },
      ])
      expect(anchors[0].attributes('target')).toBe('_blank')
      expect(anchors[0].attributes('rel')).toBe('noopener noreferrer')

      // Blocked links render their text as plain text with zero <a> tags or dangerous hrefs
      const text = wrapper.text()
      for (const label of [
        'Leak local file',
        'Run JS',
        'Run tab JS',
        'Run VBS',
        'HTML data',
        'Protocol relative',
        'Ref file',
      ]) {
        expect(text).toContain(label)
      }
      expect(wrapper.html()).not.toContain('file:///etc/passwd')
      expect(wrapper.html()).not.toContain('javascript:alert')
      expect(wrapper.html()).not.toContain('vbscript:')
      expect(wrapper.html()).not.toContain('data:text/html')

      // Blocked images do not emit <img> tags with dangerous src; their alt text renders inertly
      const imgs = wrapper.findAll('img')
      expect(imgs.map(img => ({ alt: img.attributes('alt'), src: img.attributes('src') }))).toEqual([
        { alt: 'Safe asset img', src: '/api/apps/demo/assets/logo.png' },
        { alt: 'Safe data img', src: 'data:image/png;base64,iVBORw0KGgo=' },
      ])
      expect(text).toContain('Blocked file img')
      expect(text).toContain('Blocked js img')

      wrapper.unmount()
    })
  })

  // ── 2. P2: Offline Plotly World Choropleth Maps ──
  describe('2. staticPlotlyBundle pre-registers bundled TopoJSON on window.PlotlyGeoAssets', () => {
    it('registers world_110m and regional 110m topologies under PlotlyGeoAssets.topojson matching topojson_utils', async () => {
      const worldKey = topojsonUtils.getTopojsonName({ scope: 'world', resolution: 110 })
      const usaKey = topojsonUtils.getTopojsonName({ scope: 'usa', resolution: 110 })
      expect(worldKey).toBe('world_110m')
      expect(usaKey).toBe('usa_110m')

      // Registration happens on module import
      expect(window.PlotlyGeoAssets).toBeDefined()
      expect(window.PlotlyGeoAssets.topojson).toBeDefined()
      expect(window.PlotlyGeoAssets.topojson[worldKey]).toBe(BUNDLED_TOPOJSON.world_110m)
      expect(window.PlotlyGeoAssets.topojson[worldKey].type).toBe('Topology')
      expect(window.PlotlyGeoAssets.topojson[worldKey].objects.countries).toBeDefined()
      expect(window.PlotlyGeoAssets.topojson[usaKey]).toBe(BUNDLED_TOPOJSON.usa_110m)
      expect(window.PlotlyGeoAssets.topojson[usaKey].type).toBe('Topology')

      // Re-registration after clearing window.PlotlyGeoAssets works cleanly via ensureTraces
      delete window.PlotlyGeoAssets
      const layout = { geo: { scope: 'world', resolution: 50 } }
      await ensureStaticTraces(
        [{ type: 'choropleth', locations: ['USA', 'DEU'], locationmode: 'ISO-3', z: [10, 20] }],
        layout
      )
      expect(window.PlotlyGeoAssets.topojson.world_110m).toBe(BUNDLED_TOPOJSON.world_110m)
      // Offline static mode downgrades unbundled 50m resolution to bundled 110m so no CDN fetch occurs
      expect(layout.geo.resolution).toBe(110)

      // Plotly's topojson feature extraction works directly against the registered topology without network
      const fetchSpy = vi.spyOn(globalThis, 'fetch')
      registerBundledGeoAssets()
      const features = topojsonUtils.getTopojsonFeatures(
        { locationmode: 'ISO-3' },
        window.PlotlyGeoAssets.topojson[worldKey]
      )
      expect(Array.isArray(features)).toBe(true)
      expect(features.length).toBeGreaterThan(100)
      expect(features.some(f => f.id === 'USA')).toBe(true)
      expect(staticPlotly).toBeDefined()
      expect(fetchSpy).not.toHaveBeenCalled()
    })
  })

  // ── 3. P2: Shell-Level Saved-State Queue Surviving Gallery Navigation ──
  describe('3. Shell-level saved-state queue survives DotApp unmount after 503 and retries cleanly on remount', () => {
    it('preserves an unacknowledged edit across unmount 503, re-applies on remount, retries POST, and clears error on 200', async () => {
      const statePosts = []
      let postAttempt = 0

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, opts = {}) => {
        const u = String(url)
        if (u.endsWith('/api/apps/app_a/state') && opts.method === 'POST') {
          postAttempt += 1
          const body = JSON.parse(opts.body)
          statePosts.push({ ...body, keepalive: !!opts.keepalive, attempt: postAttempt })
          if (postAttempt === 1) {
            return makeJsonResponse({ detail: 'Service unavailable (503)' }, { status: 503 })
          }
          return makeJsonResponse({ ok: true })
        }
        if (u.endsWith('/api/apps/app_a/state')) {
          // Server has no persisted value because POST #1 failed with 503
          return makeJsonResponse({ state: {} })
        }
        if (u.endsWith('/api/apps/app_a/shell')) {
          return makeJsonResponse({
            title: 'App A',
            parse_errors: [],
            document: makeSimpleDoc('App A', 'Body A'),
          })
        }
        if (u.endsWith('/api/apps/app_a/runtime/stream')) {
          return makeJsonResponse({ datasets: {}, artifacts: {} })
        }
        return makeJsonResponse({}, { status: 404 })
      })

      // 1. Mount app_a and edit a key
      const wrapper1 = mount(DotApp, {
        props: { appId: 'app_a', syncUrl: false, showDevOverlay: false, showToasts: false },
        global: { plugins: [pinia], directives: STUB_DIRECTIVES, stubs: { Teleport: true } },
      })
      await flushPromises()
      await nextTick()

      window.dot.store.set('draft', 'unsaved-edit')
      expect(window.dot.store.get('draft')).toBe('unsaved-edit')

      // 2. Navigate back to Gallery -> DotApp unmounts and triggers keepalive flush -> receives 503
      wrapper1.unmount()
      await flushPromises()

      expect(statePosts).toHaveLength(1)
      expect(statePosts[0]).toEqual({
        key: 'draft',
        value: 'unsaved-edit',
        delete: false,
        keepalive: true,
        attempt: 1,
      })
      // Unacknowledged write and its error survive unmount in the shell-level queue
      expect(pendingStateWritesByApp.get('app_a')?.get('draft')?.value).toBe('unsaved-edit')
      expect(lastWriteErrorByApp.get('app_a')).toContain('503')

      // 3. Reopen app_a from Gallery -> fresh DotApp mount re-applies draft and retries cleanly
      const wrapper2 = mount(DotApp, {
        props: { appId: 'app_a', syncUrl: false, showDevOverlay: false, showToasts: false },
        global: { plugins: [pinia], directives: STUB_DIRECTIVES, stubs: { Teleport: true } },
      })
      await flushPromises()
      await nextTick()

      expect(window.dot.store.get('draft')).toBe('unsaved-edit')
      expect(statePosts).toHaveLength(2)
      expect(statePosts[1]).toEqual({
        key: 'draft',
        value: 'unsaved-edit',
        delete: false,
        keepalive: false,
        attempt: 2,
      })
      expect(window.dot.store.error).toBeNull()
      expect(pendingStateWritesByApp.has('app_a')).toBe(false)

      // Subsequent explicit flush does not duplicate an already-acknowledged write
      await window.dot.store.flush()
      expect(statePosts).toHaveLength(2)

      wrapper2.unmount()
    })

    it('retains the write error on remount if retry still receives 503, then succeeds on explicit flush', async () => {
      const statePosts = []
      let postAttempt = 0

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, opts = {}) => {
        const u = String(url)
        if (u.endsWith('/api/apps/app_a/state') && opts.method === 'POST') {
          postAttempt += 1
          const body = JSON.parse(opts.body)
          statePosts.push({ ...body, attempt: postAttempt })
          if (postAttempt <= 2) {
            return makeJsonResponse({ detail: `Backend busy #${postAttempt}` }, { status: 503 })
          }
          return makeJsonResponse({ ok: true })
        }
        if (u.endsWith('/api/apps/app_a/state')) {
          return makeJsonResponse({ state: { draft: 'stale-server-value', other: 'kept' } })
        }
        if (u.endsWith('/api/apps/app_a/shell')) {
          return makeJsonResponse({
            title: 'App A',
            parse_errors: [],
            document: makeSimpleDoc('App A', 'Body A'),
          })
        }
        if (u.endsWith('/api/apps/app_a/runtime/stream')) {
          return makeJsonResponse({ datasets: {}, artifacts: {} })
        }
        return makeJsonResponse({}, { status: 404 })
      })

      const wrapper1 = mount(DotApp, {
        props: { appId: 'app_a', syncUrl: false, showDevOverlay: false, showToasts: false },
        global: { plugins: [pinia], directives: STUB_DIRECTIVES, stubs: { Teleport: true } },
      })
      await flushPromises()
      await nextTick()

      window.dot.store.set('draft', 'newer-local-edit')
      wrapper1.unmount()
      await flushPromises()

      // Remount while backend is still returning 503 on POST #2
      const wrapper2 = mount(DotApp, {
        props: { appId: 'app_a', syncUrl: false, showDevOverlay: false, showToasts: false },
        global: { plugins: [pinia], directives: STUB_DIRECTIVES, stubs: { Teleport: true } },
      })
      await flushPromises()
      await nextTick()

      // Pending edit survives stale GET and failed remount retry; error is retained
      expect(window.dot.store.get('draft')).toBe('newer-local-edit')
      expect(window.dot.store.get('other')).toBe('kept')
      expect(window.dot.store.error).toContain('Backend busy #2')
      expect(statePosts).toHaveLength(2)

      // Explicit flush retries POST #3 (now 200) and clears error
      await window.dot.store.flush()
      expect(statePosts).toHaveLength(3)
      expect(statePosts[2]).toEqual({ key: 'draft', value: 'newer-local-edit', delete: false, attempt: 3 })
      expect(window.dot.store.error).toBeNull()
      expect(window.dot.store.get('draft')).toBe('newer-local-edit')

      wrapper2.unmount()
    })

    it('preserves a failed key deletion across unmount 503 without letting stale GET resurrect it', async () => {
      const statePosts = []
      let postAttempt = 0

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, opts = {}) => {
        const u = String(url)
        if (u.endsWith('/api/apps/app_a/state') && opts.method === 'POST') {
          postAttempt += 1
          const body = JSON.parse(opts.body)
          statePosts.push({ ...body, attempt: postAttempt })
          if (postAttempt === 1) {
            return makeJsonResponse({ detail: 'Delete 503' }, { status: 503 })
          }
          return makeJsonResponse({ ok: true })
        }
        if (u.endsWith('/api/apps/app_a/state')) {
          return makeJsonResponse({ state: { obsolete: 'still-on-server' } })
        }
        if (u.endsWith('/api/apps/app_a/shell')) {
          return makeJsonResponse({
            title: 'App A',
            parse_errors: [],
            document: makeSimpleDoc('App A', 'Body A'),
          })
        }
        if (u.endsWith('/api/apps/app_a/runtime/stream')) {
          return makeJsonResponse({ datasets: {}, artifacts: {} })
        }
        return makeJsonResponse({}, { status: 404 })
      })

      const wrapper1 = mount(DotApp, {
        props: { appId: 'app_a', syncUrl: false, showDevOverlay: false, showToasts: false },
        global: { plugins: [pinia], directives: STUB_DIRECTIVES, stubs: { Teleport: true } },
      })
      await flushPromises()
      await nextTick()

      expect(window.dot.store.get('obsolete')).toBe('still-on-server')
      window.dot.store.remove('obsolete')
      expect(window.dot.store.get('obsolete')).toBeNull()

      // Unmount triggers delete POST #1 -> 503
      wrapper1.unmount()
      await flushPromises()
      expect(statePosts).toHaveLength(1)

      // Remount -> stale GET must NOT resurrect `obsolete`, and retry POST #2 succeeds
      const wrapper2 = mount(DotApp, {
        props: { appId: 'app_a', syncUrl: false, showDevOverlay: false, showToasts: false },
        global: { plugins: [pinia], directives: STUB_DIRECTIVES, stubs: { Teleport: true } },
      })
      await flushPromises()
      await nextTick()

      expect(window.dot.store.get('obsolete')).toBeNull()
      expect(statePosts).toHaveLength(2)
      expect(statePosts[1]).toEqual({ key: 'obsolete', value: null, delete: true, attempt: 2 })
      expect(window.dot.store.error).toBeNull()

      wrapper2.unmount()
    })
  })
})
