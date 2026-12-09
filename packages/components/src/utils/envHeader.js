// Environment header facade — delegates through `getDotAppsHost()`.

import { getDotAppsHost } from '@/host'

export function withEnvHeader(headers = {}) {
  return getDotAppsHost().withEnvHeader(headers)
}

export function recoverFromDeadEnvironmentPin(...args) {
  return getDotAppsHost().recoverFromDeadEnvironmentPin(...args)
}
