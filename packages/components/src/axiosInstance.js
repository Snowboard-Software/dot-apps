// Lightweight fetch-based HTTP client with an axios-compatible surface and
// configurable base URL — delegates to `getDotAppsHost().apiClient` when
// configured by a host application (such as Dot Cloud UI).

import { getDotAppsHost, hasDotAppsHostOverride, registerDotAppsHostDefault } from '@/host'

let _baseUrl = ''

export function setApiBaseUrl(url) {
  _baseUrl = (url || '').replace(/\/+$/, '')
}

export function getApiBaseUrl() {
  if (hasDotAppsHostOverride('getApiBaseUrl')) {
    return getDotAppsHost().getApiBaseUrl()
  }
  return _baseUrl
}

function buildUrl(path, params) {
  const isAbsolute = /^https?:\/\//i.test(path)
  const base = isAbsolute ? '' : _baseUrl
  const full = `${base}${path}`
  if (!params || typeof params !== 'object') return full
  const search = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue
    if (Array.isArray(v)) {
      for (const item of v) search.append(k, String(item))
    } else {
      search.set(k, String(v))
    }
  }
  const qs = search.toString()
  if (!qs) return full
  return `${full}${full.includes('?') ? '&' : '?'}${qs}`
}

async function request(method, url, data, config = {}) {
  const fullUrl = buildUrl(url, config.params)
  const headers = { ...(config.headers || {}) }
  let body

  if (data !== undefined && method !== 'GET' && method !== 'HEAD') {
    if (typeof FormData !== 'undefined' && data instanceof FormData) {
      body = data
    } else if (typeof data === 'string') {
      body = data
      if (!headers['Content-Type']) headers['Content-Type'] = 'text/plain'
    } else {
      body = JSON.stringify(data)
      if (!headers['Content-Type']) headers['Content-Type'] = 'application/json'
    }
  }

  const res = await fetch(fullUrl, {
    method,
    headers,
    body,
    signal: config.signal,
    credentials: config.credentials ?? 'same-origin',
  })

  let responseData
  if (config.responseType === 'blob') {
    responseData = await res.blob()
  } else if (config.responseType === 'text') {
    responseData = await res.text()
  } else {
    const contentType = res.headers.get('content-type') || ''
    if (contentType.includes('application/json')) {
      responseData = await res.json().catch(() => null)
    } else {
      responseData = await res.text().catch(() => '')
    }
  }

  if (!res.ok) {
    const detail =
      (responseData && typeof responseData === 'object' && (responseData.detail || responseData.error || responseData.message)) ||
      (typeof responseData === 'string' && responseData) ||
      `HTTP ${res.status}`
    const err = new Error(detail)
    err.response = { status: res.status, data: responseData, headers: res.headers }
    err.status = res.status
    throw err
  }

  return { data: responseData, status: res.status, headers: res.headers }
}

const defaultApiClient = {
  get: (url, config) => request('GET', url, undefined, config),
  post: (url, data, config) => request('POST', url, data, config),
  put: (url, data, config) => request('PUT', url, data, config),
  patch: (url, data, config) => request('PATCH', url, data, config),
  delete: (url, config) => request('DELETE', url, undefined, config),
  request: (config = {}) => request((config.method || 'GET').toUpperCase(), config.url, config.data, config),
  setBaseUrl: setApiBaseUrl,
  getBaseUrl: getApiBaseUrl,
}

registerDotAppsHostDefault('apiClient', defaultApiClient)

function activeClient() {
  return hasDotAppsHostOverride('apiClient') ? getDotAppsHost().apiClient : defaultApiClient
}

const apiClient = {
  get: (...args) => activeClient().get(...args),
  post: (...args) => activeClient().post(...args),
  put: (...args) => activeClient().put(...args),
  patch: (...args) => activeClient().patch(...args),
  delete: (...args) => activeClient().delete(...args),
  request: (...args) => {
    const client = activeClient()
    return typeof client.request === 'function' ? client.request(...args) : client(...args)
  },
  setBaseUrl: setApiBaseUrl,
  getBaseUrl: getApiBaseUrl,
}

export default apiClient
