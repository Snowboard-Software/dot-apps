// Host adapter seam for @getdot/app-components.
//
// Standalone Dot Apps runs zero-config with lightweight local defaults.
// A host application (such as Dot Cloud UI) calls `configureDotAppsHost(...)`
// once at startup to inject its real HTTP client, Pinia stores, analytics,
// error tracking, auth headers, sandbox broker, and layout editor components.
//
// Kept as a pure-JS leaf module (zero Vue/Pinia/Plotly imports) so importing
// `@getdot/app-components/host` never pulls UI or charting code into a bundle.

const DOT_FAILURE_STATUSES = new Set([0, 401, 403, 404, 408, 409])

const DEFAULT_ANALYTICS_EVENTS = {
  CHART_RENDERER: 'chart_renderer',
}

let _activeBroker = null

function defaultGetActiveBroker() {
  return _activeBroker
}

function defaultSetActiveBroker(broker) {
  _activeBroker = broker
  return () => {
    if (_activeBroker === broker) _activeBroker = null
  }
}

function defaultGetBearerToken() {
  return null
}

function defaultWithEnvHeader(headers = {}) {
  return { ...headers }
}

function defaultRecoverFromDeadEnvironmentPin() {
  return false
}

function defaultIsDevelopmentHost() {
  if (typeof window === 'undefined') return false
  const host = window.location?.hostname || ''
  return host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0'
}

function defaultTrack() {
  // No-op in standalone OSS runtime.
}

function defaultMarkAppRuntimeError(error, operation = '') {
  const err = error instanceof Error ? error : new Error(String(error ?? 'App runtime error'))
  if (operation && !err.appOperation) {
    err.appOperation = operation
  }
  return err
}

function defaultTrackChartError(error, _config, component = 'Chart', action = 'render', ...extra) {
  if (typeof console !== 'undefined' && console.warn) {
    console.warn(`[dot-apps] ${component} ${action} error:`, error, ...extra)
  }
}

function defaultNewErrorCode() {
  return `ERR-${Math.random().toString(36).slice(2, 8).toUpperCase()}`
}

function defaultRequestRefusal(message, status) {
  const err = new Error(message)
  err.status = status
  if (DOT_FAILURE_STATUSES.has(status) || (status >= 500 && status < 600)) {
    err.dotRequestFailure = true
  }
  return err
}

const _defaults = {
  apiClient: null,
  getApiBaseUrl: null,
  getBearerToken: defaultGetBearerToken,
  withEnvHeader: defaultWithEnvHeader,
  recoverFromDeadEnvironmentPin: defaultRecoverFromDeadEnvironmentPin,
  track: defaultTrack,
  ANALYTICS_EVENTS: DEFAULT_ANALYTICS_EVENTS,
  isDevelopmentHost: defaultIsDevelopmentHost,
  trackChartError: defaultTrackChartError,
  markAppRuntimeError: defaultMarkAppRuntimeError,
  newErrorCode: defaultNewErrorCode,
  requestRefusal: defaultRequestRefusal,
  useAppStore: null,
  useUserStore: null,
  useOrgStore: null,
  useGlobalStore: null,
  workspaceNumberStyle: null,
  getActiveBroker: defaultGetActiveBroker,
  setActiveBroker: defaultSetActiveBroker,
  CardLayoutHandles: null,
  EditableText: null,
  // Drawn inside TableEmptyState instead of its own block: takes title, description, icon and
  // a default slot for the action.
  EmptyState: null,
}

const _overrides = {}

// Live view: every property read checks host overrides first, then falls back
// to standalone defaults.
const _hostView = new Proxy(_defaults, {
  get(target, prop, receiver) {
    if (Object.prototype.hasOwnProperty.call(_overrides, prop)) {
      return _overrides[prop]
    }
    return Reflect.get(target, prop, receiver)
  },
  has(target, prop) {
    return Object.prototype.hasOwnProperty.call(_overrides, prop) || prop in target
  },
  ownKeys(target) {
    return Array.from(new Set([...Reflect.ownKeys(target), ...Reflect.ownKeys(_overrides)]))
  },
  getOwnPropertyDescriptor(target, prop) {
    if (Object.prototype.hasOwnProperty.call(_overrides, prop)) {
      return { configurable: true, enumerable: true, value: _overrides[prop], writable: true }
    }
    return Reflect.getOwnPropertyDescriptor(target, prop)
  },
})

/**
 * Internal helper used by standalone modules to register their default
 * implementation without creating circular top-level imports from host.js.
 */
export function registerDotAppsHostDefault(key, value) {
  _defaults[key] = value
}

/**
 * Configure host overrides for @getdot/app-components.
 * Passing `undefined` or `null` for a key clears that override back to the
 * standalone default.
 */
export function configureDotAppsHost(overrides = {}) {
  if (!overrides || typeof overrides !== 'object') return _hostView
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined || value === null) {
      delete _overrides[key]
    } else {
      _overrides[key] = value
    }
  }
  return _hostView
}

/**
 * Reset all host overrides (and the in-memory sandbox broker slot) back to
 * standalone defaults. Intended for unit tests.
 */
export function resetDotAppsHost() {
  for (const key of Object.keys(_overrides)) {
    delete _overrides[key]
  }
  _activeBroker = null
}

/**
 * Check whether the host explicitly overrode a given key.
 */
export function hasDotAppsHostOverride(key) {
  return Object.prototype.hasOwnProperty.call(_overrides, key)
}

/**
 * Return the active host hooks object (host overrides layered over defaults).
 */
export function getDotAppsHost() {
  return _hostView
}
