// Loads the scoped full-Tailwind stylesheet on demand, for app surfaces only.
//
// Apps render inline in the host SPA and share its *purged* Tailwind bundle, so
// agent-authored utilities would otherwise no-op. public/app-utilities.css holds
// the full utility set scoped under `.dot-app-scope` (built by the `build:app-css`
// npm script from tailwind.app.config.js). We inject it lazily — only on the app
// page, embed page, and editor preview — so the host's initial CSS stays lean.

import { isStaticBundleMode } from '@/utils/staticBundle'

let injected = false

export function ensureAppUtilitiesLoaded(baseUrl = '') {
  if (injected || typeof document === 'undefined') return
  // Static single-file HTML snapshots bundle app utilities inline — never fetch /app-utilities.css.
  if (isStaticBundleMode()) {
    injected = true
    return
  }
  // Survive HMR / double invocation by checking the DOM, not just the flag.
  if (document.querySelector('link[data-dot-app-utilities]')) {
    injected = true
    return
  }
  const trimmed = String(baseUrl || '').replace(/\/+$/, '')
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = `${trimmed}/app-utilities.css`
  link.setAttribute('data-dot-app-utilities', '')
  // Worktrees / dev servers that haven't run `bun run build:app-css` won't
  // have this file — drop the link silently instead of letting the browser
  // log a MIME-mismatch warning for every editor session.
  link.onerror = () => {
    link.remove()
    injected = false
  }
  document.head.appendChild(link)
  injected = true
}
