import { ref, onUnmounted } from 'vue'

/**
 * Unified reactive mobile/tablet/desktop detection using matchMedia.
 * Aligned to Tailwind breakpoints: md (768px), lg (1024px).
 */
export function useIsMobile() {
  const mobileQuery = window.matchMedia('(max-width: 767px)')
  const tabletQuery = window.matchMedia('(min-width: 768px) and (max-width: 1023px)')

  const isMobile = ref(mobileQuery.matches)
  const isTablet = ref(tabletQuery.matches)
  const isDesktop = ref(!mobileQuery.matches && !tabletQuery.matches)

  const updateMobile = e => {
    isMobile.value = e.matches
    isDesktop.value = !isMobile.value && !isTablet.value
  }
  const updateTablet = e => {
    isTablet.value = e.matches
    isDesktop.value = !isMobile.value && !isTablet.value
  }

  mobileQuery.addEventListener('change', updateMobile)
  tabletQuery.addEventListener('change', updateTablet)

  onUnmounted(() => {
    mobileQuery.removeEventListener('change', updateMobile)
    tabletQuery.removeEventListener('change', updateTablet)
  })

  return { isMobile, isTablet, isDesktop }
}
