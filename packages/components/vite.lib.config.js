import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { iconBundlePlugin } from './iconBundlePlugin.js'
import postcss from './src/postcss.config.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8'))

// Externalize every declared dependency & peerDependency (exact + any subpath)
// so dist-lib stays small (~1-3 MB) and host apps (like Dot Cloud UI) never
// double-bundle Vue, Pinia, Plotly, @fontsource fonts, reka-ui, etc.
const externalPkgNames = new Set([
  ...Object.keys(pkg.dependencies || {}),
  ...Object.keys(pkg.peerDependencies || {}),
  'vue-router',
  'lucide-vue-next',
])

const EXTERNAL_PATTERNS = [
  /^plotly\.js(\/.*)?$/,
  /^@fontsource\//,
  /^@iconify\//,
  /^reka-ui(\/.*)?$/,
  /^date-fns(\/.*)?$/,
  /^highlight\.js(\/.*)?$/,
  /^markdown-it(\/.*)?$/,
  /^dompurify(\/.*)?$/,
  /^apache-arrow(\/.*)?$/,
  /^lucide-vue-next(\/.*)?$/,
  /^d3-/,
]

function isExternal(id) {
  if (
    !id ||
    id.startsWith('.') ||
    id.startsWith('/') ||
    id.startsWith('@/') ||
    id.startsWith('\0') ||
    id.startsWith('virtual:')
  ) {
    return false
  }
  const cleanId = id.split('?')[0]
  if (externalPkgNames.has(cleanId)) return true
  for (const pkgName of externalPkgNames) {
    if (cleanId.startsWith(`${pkgName}/`)) return true
  }
  return EXTERNAL_PATTERNS.some(re => re.test(cleanId))
}

function writeDistLibEsmMarker() {
  const outDir = path.resolve(__dirname, 'dist-lib')
  return {
    name: 'dot-dist-lib-esm-marker',
    closeBundle() {
      fs.writeFileSync(path.join(outDir, 'package.json'), JSON.stringify({ type: 'module' }, null, 2) + '\n')
    },
  }
}

export default defineConfig({
  define: {
    global: 'globalThis',
  },
  plugins: [iconBundlePlugin(), vue(), writeDistLibEsmMarker()],
  css: {
    postcss,
  },
  resolve: {
    alias: [
      { find: '@', replacement: path.resolve(__dirname, 'src') },
      { find: 'stream', replacement: path.resolve(__dirname, 'src/utils/nodeStreamShim.js') },
    ],
  },
  build: {
    outDir: path.resolve(__dirname, 'dist-lib'),
    emptyOutDir: true,
    copyPublicDir: false,
    cssCodeSplit: false,
    sourcemap: false,
    lib: {
      entry: {
        index: path.resolve(__dirname, 'src/lib.js'),
        host: path.resolve(__dirname, 'src/entries/host.js'),
        charts: path.resolve(__dirname, 'src/entries/charts.js'),
        table: path.resolve(__dirname, 'src/entries/table.js'),
        ui: path.resolve(__dirname, 'src/entries/ui.js'),
        composables: path.resolve(__dirname, 'src/entries/composables.js'),
        utils: path.resolve(__dirname, 'src/entries/utils.js'),
        plotly: path.resolve(__dirname, 'src/entries/plotly.js'),
        shell: path.resolve(__dirname, 'src/entries/shell.js'),
      },
      formats: ['es'],
      cssFileName: 'dot-app-components',
    },
    rollupOptions: {
      external: isExternal,
      output: {
        preserveModules: true,
        preserveModulesRoot: 'src',
        entryFileNames: '[name].js',
        chunkFileNames: '[name].js',
        exports: 'named',
      },
    },
  },
})
