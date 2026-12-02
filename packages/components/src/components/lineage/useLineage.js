/**
 * Lineage access for anything rendered inside a dashboard.
 *
 * `DashboardRenderer` is recursive and the citation affordances (`CitedText`, `CardWrapper`)
 * sit at arbitrary depth, so this is provided rather than drilled. It also makes OFF the
 * default: `EmbedAppPage` renders the same tree for anonymous viewers and provides nothing,
 * so the "View lineage" link simply doesn't exist there — rather than existing and 401ing on
 * the most public surface of the product.
 */

import { inject, provide } from 'vue'

const LINEAGE = Symbol('lineage')

const DISABLED = { enabled: false, open: () => {} }

/** Called by a surface that can open lineage. `enabled` may be a getter so a
 *  route change disables both the visible affordance and the open action. */
export function provideLineage(open, enabled = () => true) {
  const isEnabled = typeof enabled === 'function' ? enabled : () => enabled
  provide(LINEAGE, {
    get enabled() {
      return isEnabled()
    },
    open: (...args) => {
      if (isEnabled()) open(...args)
    },
  })
}

export function useLineage() {
  return inject(LINEAGE, DISABLED)
}
