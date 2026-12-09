import { defineStore } from 'pinia'
import { ref } from 'vue'
import { getDotAppsHost, hasDotAppsHostOverride, registerDotAppsHostDefault } from '@/host'

let _defaultStore = null

function defaultUseAppStore(...args) {
  if (!_defaultStore) {
    _defaultStore = defineStore('app', () => {
      // Shared client-side view control state (`scope="view"` filters).
      const viewValues = ref({})

      function setViewValue(name, value) {
        viewValues.value = { ...viewValues.value, [name]: value }
      }

      function resetViewValues(defaults = {}) {
        viewValues.value = { ...defaults }
      }

      return {
        viewValues,
        setViewValue,
        resetViewValues,
      }
    })
  }
  return _defaultStore(...args)
}

registerDotAppsHostDefault('useAppStore', defaultUseAppStore)

export function useAppStore(...args) {
  if (hasDotAppsHostOverride('useAppStore')) {
    return getDotAppsHost().useAppStore(...args)
  }
  return defaultUseAppStore(...args)
}
