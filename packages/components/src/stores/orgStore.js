import { defineStore } from 'pinia'
import { ref } from 'vue'

let _numberStyle = { locale: null, separators: null }

export function workspaceNumberStyle() {
  return _numberStyle
}

export function setWorkspaceNumberStyle(style = {}) {
  _numberStyle = {
    locale: style.locale ?? null,
    separators: style.separators ?? null,
  }
}

export const useOrgStore = defineStore('org', () => {
  const org = ref(null)
  const publicBranding = ref(null)
  const publicNumberSeparators = ref(null)

  return {
    org,
    publicBranding,
    publicNumberSeparators,
  }
})
