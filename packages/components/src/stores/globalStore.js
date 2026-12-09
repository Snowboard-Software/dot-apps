import { defineStore } from 'pinia'
import { ref } from 'vue'
import { getDotAppsHost, hasDotAppsHostOverride, registerDotAppsHostDefault } from '@/host'

let nextToastId = 1
let _defaultStore = null

function defaultUseGlobalStore(...args) {
  if (!_defaultStore) {
    _defaultStore = defineStore('global', () => {
      const toasts = ref([])

      function dismissToast(id) {
        toasts.value = toasts.value.filter(t => t.id !== id)
      }

      function clearToasts() {
        toasts.value = []
      }

      function pushToast(type, message, options = {}) {
        if (!message) return null
        const id = nextToastId++
        const duration = options.duration ?? (type === 'error' ? 6000 : 3500)
        const toast = { id, type, message: String(message), title: options.title || '' }
        toasts.value = [...toasts.value.slice(-4), toast]
        if (duration > 0 && typeof window !== 'undefined') {
          window.setTimeout(() => dismissToast(id), duration)
        }
        return id
      }

      const notify = {
        success: (message, options) => pushToast('success', message, options),
        error: (message, options) => pushToast('error', message, options),
        info: (message, options) => pushToast('info', message, options),
        warning: (message, options) => pushToast('warning', message, options),
      }

      return {
        toasts,
        notify,
        dismissToast,
        clearToasts,
      }
    })
  }
  return _defaultStore(...args)
}

registerDotAppsHostDefault('useGlobalStore', defaultUseGlobalStore)

export function useGlobalStore(...args) {
  if (hasDotAppsHostOverride('useGlobalStore')) {
    return getDotAppsHost().useGlobalStore(...args)
  }
  return defaultUseGlobalStore(...args)
}
