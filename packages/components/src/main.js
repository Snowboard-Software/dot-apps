import { createApp } from 'vue'
import './index.css'
import '@fontsource/inter/400.css'
import '@fontsource/inter/500.css'
import '@fontsource/inter/600.css'
import '@fontsource/inter/700.css'
import AppShell from './shell/AppShell.vue'
import { installDotApps } from './plugin'

const app = createApp(AppShell)
installDotApps(app)
app.mount('#app')
