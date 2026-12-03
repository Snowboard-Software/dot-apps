import { createApp } from 'vue'
import './index.css'
import '../public/app-utilities.css'
import AppShell from './shell/AppShell.vue'
import { installDotApps } from './plugin'

function mountStaticViewer() {
  const target = document.getElementById('app') || document.body
  if (!target) return
  const app = createApp(AppShell)
  installDotApps(app)
  app.mount(target)
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountStaticViewer, { once: true })
  } else {
    mountStaticViewer()
  }
}
