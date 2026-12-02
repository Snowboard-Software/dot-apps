// Lightweight local analytics stub (zero SaaS / PostHog telemetry).

export const ANALYTICS_EVENTS = {
  CHART_RENDERER: 'chart_renderer',
}

export function isDevelopmentHost() {
  if (typeof window === 'undefined') return false
  const host = window.location?.hostname || ''
  return host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0'
}

export function track() {
  // No-op in standalone OSS runtime.
}
