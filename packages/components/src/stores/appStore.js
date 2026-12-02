import { defineStore } from 'pinia'
import { ref } from 'vue'

export const useAppStore = defineStore('app', () => {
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
