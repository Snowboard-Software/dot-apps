import { defineStore, getActivePinia } from 'pinia'
import { ref } from 'vue'
import { getDotAppsHost, hasDotAppsHostOverride, registerDotAppsHostDefault } from '@/host'

let _numberStyle = { locale: null, separators: null }

export function workspaceNumberStyle() {
  if (hasDotAppsHostOverride('workspaceNumberStyle')) {
    return getDotAppsHost().workspaceNumberStyle()
  }
  if (hasDotAppsHostOverride('useOrgStore') && getActivePinia()) {
    const store = getDotAppsHost().useOrgStore()
    if (typeof store?.numberStyle === 'function') {
      return store.numberStyle()
    }
  }
  return _numberStyle
}

export function setWorkspaceNumberStyle(style = {}) {
  _numberStyle = {
    locale: style.locale ?? null,
    separators: style.separators ?? null,
  }
}

let _defaultStore = null

function defaultUseOrgStore(...args) {
  if (!_defaultStore) {
    _defaultStore = defineStore('org', () => {
      const org = ref(null)
      const publicBranding = ref(null)
      const publicNumberSeparators = ref(null)

      return {
        org,
        publicBranding,
        publicNumberSeparators,
      }
    })
  }
  return _defaultStore(...args)
}

registerDotAppsHostDefault('useOrgStore', defaultUseOrgStore)
registerDotAppsHostDefault('workspaceNumberStyle', () => _numberStyle)

export function useOrgStore(...args) {
  if (hasDotAppsHostOverride('useOrgStore')) {
    return getDotAppsHost().useOrgStore(...args)
  }
  return defaultUseOrgStore(...args)
}
