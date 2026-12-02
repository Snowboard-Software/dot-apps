import { ref, watch } from 'vue'

// Only application-owned copy uses this helper. Never rewrite messages,
// documents, code, URLs, or other customer content to apply branding.
let organizationStore = null
export const appLogoRevision = ref(0)

export function refreshAppLogo() {
  appLogoRevision.value += 1
}

export function getAppBranding() {
  return organizationStore?.publicBranding ?? organizationStore?.org ?? {}
}

export function setPublicAppBranding(branding) {
  if (organizationStore) organizationStore.publicBranding = branding ?? {}
}

export function getAppName() {
  const name = getAppBranding().app_name
  return typeof name === 'string' && name.trim() ? name.trim() : 'Dot'
}

// Authentication historically identifies a company before it has configured an app name.
export function getAuthDisplayName(branding = getAppBranding()) {
  for (const name of [branding.app_name, branding.name, branding.org_id, branding.id]) {
    if (typeof name === 'string' && name.trim()) return name.trim()
  }
  return 'Dot'
}

// Only a custom App Name white-labels a workspace (docs/white-label-branding.md). A logo is
// ordinary branding, so it must not hide vendor surfaces such as Docs, What's new or help.
export function isWhiteLabeled() {
  return getAppName() !== 'Dot'
}

export function getAppLogo() {
  const branding = getAppBranding()
  const orgId = branding.org_id || branding.id
  if (!(branding.logo || branding.has_logo) || !orgId) return null
  // Images cannot send Axios's workspace bearer token. Select the already-public
  // logo explicitly so a child workspace never inherits its parent login cookie.
  const params = new URLSearchParams({ org_id: orgId })
  if (appLogoRevision.value) params.set('v', appLogoRevision.value)
  return `/api/public/org_logo?${params}`
}

export function getAppFavicon() {
  const branding = getAppBranding()
  const orgId = branding.org_id || branding.id
  if (branding.use_domain_favicon === true && orgId) {
    return `/api/public/org_favicon?${new URLSearchParams({ org_id: orgId })}`
  }
  return '/favicon.ico'
}

export function watchAppFavicon() {
  return watch(
    getAppFavicon,
    favicon => {
      const link = document.querySelector("link[rel='icon']") || document.createElement('link')
      link.rel = 'icon'
      link.removeAttribute('type')
      link.href = favicon
      if (!link.parentNode) document.head.appendChild(link)
    },
    { immediate: true }
  )
}

export function installAppBranding(app, store) {
  organizationStore = store ?? null
  appLogoRevision.value = 0
  for (const [name, get] of Object.entries({ $appName: getAppName, $isWhiteLabeled: isWhiteLabeled })) {
    Object.defineProperty(app.config.globalProperties, name, { get })
  }
}
