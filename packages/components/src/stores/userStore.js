import { defineStore } from 'pinia'
import { ref } from 'vue'
import { getDotAppsHost, hasDotAppsHostOverride, registerDotAppsHostDefault } from '@/host'

const STORAGE_KEY = 'dot-apps-theme'

function readInitialDarkMode() {
  if (typeof window === 'undefined') return false
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY)
    if (saved === 'dark') return true
    if (saved === 'light') return false
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false
  } catch {
    return false
  }
}

function applyDarkClass(dark) {
  if (typeof document === 'undefined') return
  document.documentElement.classList.toggle('dark', Boolean(dark))
}

let _defaultStore = null

function defaultUseUserStore(...args) {
  if (!_defaultStore) {
    _defaultStore = defineStore('user', () => {
      const isDarkMode = ref(readInitialDarkMode())
      const user = ref(null)

      applyDarkClass(isDarkMode.value)

      function setDarkMode(value) {
        const next = Boolean(value)
        isDarkMode.value = next
        applyDarkClass(next)
        try {
          window.localStorage.setItem(STORAGE_KEY, next ? 'dark' : 'light')
        } catch {
          /* ignore storage errors */
        }
      }

      function toggleDarkMode() {
        setDarkMode(!isDarkMode.value)
      }

      return {
        isDarkMode,
        user,
        setDarkMode,
        toggleDarkMode,
      }
    })
  }
  return _defaultStore(...args)
}

registerDotAppsHostDefault('useUserStore', defaultUseUserStore)

export function useUserStore(...args) {
  if (hasDotAppsHostOverride('useUserStore')) {
    return getDotAppsHost().useUserStore(...args)
  }
  return defaultUseUserStore(...args)
}
