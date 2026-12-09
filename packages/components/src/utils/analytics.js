// Analytics facade — delegates through `getDotAppsHost()` so a host app can
// inject its telemetry while standalone OSS remains a zero-telemetry no-op.

import { getDotAppsHost } from '@/host'

export const ANALYTICS_EVENTS = new Proxy(
  {},
  {
    get(_target, prop) {
      return getDotAppsHost().ANALYTICS_EVENTS?.[prop]
    },
    ownKeys() {
      return Reflect.ownKeys(getDotAppsHost().ANALYTICS_EVENTS || {})
    },
    getOwnPropertyDescriptor(_target, prop) {
      const events = getDotAppsHost().ANALYTICS_EVENTS || {}
      if (!(prop in events)) return undefined
      return { configurable: true, enumerable: true, value: events[prop] }
    },
  }
)

export function isDevelopmentHost() {
  return getDotAppsHost().isDevelopmentHost()
}

export function track(...args) {
  return getDotAppsHost().track(...args)
}
