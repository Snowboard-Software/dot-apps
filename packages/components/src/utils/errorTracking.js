// Lightweight local error-tracking hooks (zero SaaS / PostHog coupling).

export function markAppRuntimeError(error, operation = '') {
  const err = error instanceof Error ? error : new Error(String(error ?? 'App runtime error'))
  if (operation && !err.appOperation) {
    err.appOperation = operation
  }
  return err
}

export function trackChartError(error, _config, component = 'Chart', action = 'render') {
  if (typeof console !== 'undefined' && console.warn) {
    console.warn(`[dot-apps] ${component} ${action} error:`, error)
  }
}

export function newErrorCode() {
  return `ERR-${Math.random().toString(36).slice(2, 8).toUpperCase()}`
}
