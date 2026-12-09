// Active sandbox broker slot — works out of the box in memory (for iframe
// hosts like Dot Cloud's AppSandboxFrame) and delegates through
// `getDotAppsHost()` when overridden by a host.

import { getDotAppsHost } from '@/host'

export function getActiveBroker() {
  return getDotAppsHost().getActiveBroker()
}

export function setActiveBroker(broker) {
  return getDotAppsHost().setActiveBroker(broker)
}
