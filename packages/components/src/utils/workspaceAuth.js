// Workspace auth facade — delegates through `getDotAppsHost()`.

import { getDotAppsHost } from '@/host'

export function getBearerToken() {
  return getDotAppsHost().getBearerToken()
}
