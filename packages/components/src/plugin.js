import { createPinia, getActivePinia } from 'pinia'
import { Icon } from '@iconify/vue'
import VueDOMPurifyHTML from 'vue-dompurify-html'
import { installBundledIcons } from '@/utils/bundledIcons'
import { vTooltip } from '@/directives/tooltip'
import { scrollFade } from '@/directives/scrollFade'
import {
  chatMarkdownSanitizerConfig,
  chatMarkdownSanitizerHooks,
  sanitizedHtmlConfig,
  tableCellSanitizerConfig,
} from '@/utils/markdownLinks'
import LoadingIcon from '@/components/icons/LoadingIcon.vue'
import { setApiBaseUrl } from '@/axiosInstance'
import { configureDotAppsHost } from '@/host'
import { setGlobalStore } from '@/utils/notificationQueue'
import { useGlobalStore } from '@/stores/globalStore'
import { installAppBranding } from '@/utils/appBranding'
import { useOrgStore } from '@/stores/orgStore'

export const DOMPURIFY_OPTIONS = {
  default: sanitizedHtmlConfig,
  namedConfigurations: {
    chatMarkdown: chatMarkdownSanitizerConfig,
    tableCell: tableCellSanitizerConfig,
    logoSanitizer: {
      FORBID_TAGS: ['script', 'style', 'iframe', 'form', 'input', 'embed', 'object', 'meta', 'link'],
      FORBID_ATTR: [
        'onerror',
        'onload',
        'onclick',
        'onmouseover',
        'onmouseout',
        'onmouseenter',
        'onmouseleave',
        'ontouchstart',
        'ontouchend',
        'ontouchmove',
      ],
      USE_PROFILES: { svg: true, svgFilters: false },
    },
  },
  hooks: chatMarkdownSanitizerHooks,
}

export function installDotApps(app, { baseUrl, host } = {}) {
  if (host) configureDotAppsHost(host)
  if (baseUrl !== undefined) setApiBaseUrl(baseUrl)
  installBundledIcons()

  let pinia = getActivePinia()
  if (!pinia) {
    pinia = createPinia()
    app.use(pinia)
  }

  setGlobalStore(useGlobalStore(pinia))
  installAppBranding(app, useOrgStore(pinia))

  app.component('Icon', Icon)
  app.component('LoadingIcon', LoadingIcon)
  app.directive('tooltip', vTooltip)
  app.directive('scroll-fade', scrollFade)
  app.use(VueDOMPurifyHTML, DOMPURIFY_OPTIONS)
}

export const DotAppsPlugin = {
  install(app, options = {}) {
    installDotApps(app, options)
  },
}
