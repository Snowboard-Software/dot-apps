// Error-tracking facade — delegates through `getDotAppsHost()` so a host app
// can inject PostHog / Sentry / frame error reporting while standalone OSS
// uses lightweight local defaults.

import { getDotAppsHost } from '@/host'

export function markAppRuntimeError(error, operation = '') {
  return getDotAppsHost().markAppRuntimeError(error, operation)
}

export function trackChartError(error, config, component = 'Chart', action = 'render') {
  return getDotAppsHost().trackChartError(error, config, component, action)
}

export function newErrorCode() {
  return getDotAppsHost().newErrorCode()
}

export function requestRefusal(message, status) {
  return getDotAppsHost().requestRefusal(message, status)
}
