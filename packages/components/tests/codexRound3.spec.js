import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'

vi.mock('@iconify/vue', () => ({
  Icon: { name: 'Icon', props: ['icon'], template: '<span class="mock-icon" :data-icon="icon" />' },
}))

import DotApp from '@/shell/DotApp.vue'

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

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('Codex Round 3 Frontend Saved-State Concurrency Fixes', () => {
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

  it('does not let a delayed initial GET /state overwrite a newer, already-flushed local edit or deletion', async () => {
    const initialGet = deferred()
    const statePosts = []

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, opts = {}) => {
      const u = String(url)
      if (u.endsWith('/api/apps/app_a/state') && opts.method === 'POST') {
        statePosts.push(JSON.parse(opts.body))
        return makeJsonResponse({ ok: true })
      }
      if (u.endsWith('/api/apps/app_a/state')) {
        return initialGet.promise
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

    const wrapper = mount(DotApp, {
      props: { appId: 'app_a', syncUrl: false, showDevOverlay: false, showToasts: false },
      global: { plugins: [pinia], directives: STUB_DIRECTIVES, stubs: { Teleport: true } },
    })

    // Let mount, shell, and initial GET start (GET is still pending)
    await nextTick()
    await Promise.resolve()

    // Local user updates `view` and removes `obsolete`, then flushes cleanly BEFORE the initial GET returns
    window.dot.store.set('view', 'newer-local')
    window.dot.store.remove('obsolete')
    await window.dot.store.flush()

    expect(statePosts).toEqual([
      { key: 'view', value: 'newer-local', delete: false },
      { key: 'obsolete', value: null, delete: true },
    ])
    expect(window.dot.store.get('view')).toBe('newer-local')
    expect(window.dot.store.get('obsolete')).toBeNull()

    // Now the slow initial GET resolves with stale values for `view` & `obsolete`, plus an untouched key `theme`
    initialGet.resolve(
      makeJsonResponse({
        state: {
          view: 'stale-from-server',
          obsolete: 'stale-resurrected',
          untouched: 'hydrated-ok',
        },
      })
    )
    await flushPromises()
    await nextTick()

    // Newer local edit and deletion must NOT be overwritten; untouched server key still hydrates
    expect(window.dot.store.get('view')).toBe('newer-local')
    expect(window.dot.store.get('obsolete')).toBeNull()
    expect(window.dot.store.get('untouched')).toBe('hydrated-ok')

    wrapper.unmount()
  })

  it('ignores a delayed GET /state if appId switched before the GET resolved', async () => {
    const appAGet = deferred()

    vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
      const u = String(url)
      if (u.endsWith('/api/apps/app_a/state')) return appAGet.promise
      if (u.endsWith('/api/apps/app_b/state')) return makeJsonResponse({ state: { tab: 'b-tab' } })
      if (u.includes('/shell')) {
        const id = u.includes('app_b') ? 'app_b' : 'app_a'
        return makeJsonResponse({ title: id, parse_errors: [], document: makeSimpleDoc(id, id) })
      }
      if (u.includes('/runtime/stream')) return makeJsonResponse({ datasets: {}, artifacts: {} })
      return makeJsonResponse({}, { status: 404 })
    })

    const wrapper = mount(DotApp, {
      props: { appId: 'app_a', syncUrl: false, showDevOverlay: false, showToasts: false },
      global: { plugins: [pinia], directives: STUB_DIRECTIVES, stubs: { Teleport: true } },
    })

    await nextTick()
    await wrapper.setProps({ appId: 'app_b' })
    await flushPromises()
    await nextTick()

    expect(window.dot.store.get('tab')).toBe('b-tab')

    // Late response from app_a must not leak into app_b
    appAGet.resolve(makeJsonResponse({ state: { tab: 'a-tab', leaked: 'secret' } }))
    await flushPromises()
    await nextTick()

    expect(window.dot.store.get('tab')).toBe('b-tab')
    expect(window.dot.store.get('leaked')).toBeNull()

    wrapper.unmount()
  })

  it('sends remaining keys and retains failed keys for retry when the first POST in a two-key batch returns 503', async () => {
    let failK1Once = true
    const statePosts = []

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, opts = {}) => {
      const u = String(url)
      if (u.endsWith('/api/apps/app_a/state') && opts.method === 'POST') {
        const body = JSON.parse(opts.body)
        statePosts.push(body)
        if (body.key === 'k1' && failK1Once) {
          failK1Once = false
          return makeJsonResponse({ detail: 'Transient 503' }, { status: 503 })
        }
        return makeJsonResponse({ ok: true })
      }
      if (u.endsWith('/api/apps/app_a/state')) {
        return makeJsonResponse({ state: {} })
      }
      if (u.endsWith('/api/apps/app_a/shell')) {
        return makeJsonResponse({ title: 'App A', parse_errors: [], document: makeSimpleDoc('App A', 'Body A') })
      }
      if (u.endsWith('/api/apps/app_a/runtime/stream')) {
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

    // Queue a 2-key batch
    window.dot.store.set('k1', 'v1')
    window.dot.store.set('k2', 'v2')

    // First flush: k1 returns 503, but k2 MUST still be sent and acknowledged
    await window.dot.store.flush()

    expect(statePosts).toEqual([
      { key: 'k1', value: 'v1', delete: false },
      { key: 'k2', value: 'v2', delete: false },
    ])
    expect(window.dot.store.error).toContain('Transient 503')

    // Second flush: retries ONLY the unacknowledged k1 (not already-succeeded k2) and clears the error
    statePosts.length = 0
    await window.dot.store.flush()

    expect(statePosts).toEqual([{ key: 'k1', value: 'v1', delete: false }])
    expect(window.dot.store.error).toBeNull()

    // Third flush: nothing left pending
    statePosts.length = 0
    await window.dot.store.flush()
    expect(statePosts).toEqual([])

    wrapper.unmount()
  })

  it('retains a key in pending writes if its value changes while an earlier POST is still in flight', async () => {
    const firstPost = deferred()
    const statePosts = []
    let postCall = 0

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, opts = {}) => {
      const u = String(url)
      if (u.endsWith('/api/apps/app_a/state') && opts.method === 'POST') {
        const body = JSON.parse(opts.body)
        statePosts.push(body)
        postCall += 1
        if (postCall === 1) return firstPost.promise
        return makeJsonResponse({ ok: true })
      }
      if (u.endsWith('/api/apps/app_a/state')) return makeJsonResponse({ state: {} })
      if (u.endsWith('/api/apps/app_a/shell')) {
        return makeJsonResponse({ title: 'App A', parse_errors: [], document: makeSimpleDoc('App A', 'Body A') })
      }
      if (u.endsWith('/api/apps/app_a/runtime/stream')) return makeJsonResponse({ datasets: {}, artifacts: {} })
      return makeJsonResponse({}, { status: 404 })
    })

    const wrapper = mount(DotApp, {
      props: { appId: 'app_a', syncUrl: false, showDevOverlay: false, showToasts: false },
      global: { plugins: [pinia], directives: STUB_DIRECTIVES, stubs: { Teleport: true } },
    })

    await flushPromises()
    await nextTick()

    window.dot.store.set('draft', 'v1')
    const flush1 = window.dot.store.flush()

    // Mutate the same key while v1 POST is in flight
    window.dot.store.set('draft', 'v2')

    // Now v1 POST completes — because rev advanced, v2 MUST stay pending
    firstPost.resolve(makeJsonResponse({ ok: true }))
    await flush1

    await window.dot.store.flush()
    expect(statePosts).toEqual([
      { key: 'draft', value: 'v1', delete: false },
      { key: 'draft', value: 'v2', delete: false },
    ])

    wrapper.unmount()
  })
})
