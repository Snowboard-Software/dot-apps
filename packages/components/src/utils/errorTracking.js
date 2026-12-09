// Error-tracking facade — delegates through `getDotAppsHost()` so a host app
// can inject PostHog / Sentry / frame error reporting while standalone OSS
// uses lightweight local defaults.

import { getDotAppsHost } from '@/host'

export function markAppRuntimeError(error, operation = '', ...rest) {
  return getDotAppsHost().markAppRuntimeError(error, operation, ...rest)
}

export function trackChartError(error, config, component = 'Chart', action = 'render', ...extra) {
  return getDotAppsHost().trackChartError(error, config, component, action, ...extra)
}

export function newErrorCode(...args) {
  return getDotAppsHost().newErrorCode(...args)
}

export function requestRefusal(message, status, ...rest) {
  return getDotAppsHost().requestRefusal(message, status, ...rest)
}
