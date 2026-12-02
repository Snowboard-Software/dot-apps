import { ref } from 'vue'

// Cross-tile hover sync for KPI trend charts: hovering one tile publishes its
// period; every other tile whose series shares the granularity AND contains
// that period shows the cursor + dots at it (no tooltip — that stays on the
// hovered tile). Module-level state: one dashboard viewport at a time.
export const sparkHoverSync = ref(null) // { gran, key, origin }

export function publishSparkHover(origin, gran, key) {
  sparkHoverSync.value = { origin, gran, key }
}

export function clearSparkHover(origin) {
  if (sparkHoverSync.value?.origin === origin) sparkHoverSync.value = null
}
