import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import path from 'path'
import { fileURLToPath } from 'url'
import { iconBundlePlugin } from './iconBundlePlugin.js'
import postcss from './src/postcss.config.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const API_TARGET = process.env.DOT_APPS_API_URL || 'http://localhost:8501'

export default defineConfig({
  base: '/',
  define: {
    global: 'globalThis',
  },
  plugins: [
    iconBundlePlugin(),
    vue({
      template: {
        compilerOptions: {
          hoistStatic: true,
          optimizeBindings: true,
        },
      },
    }),
  ],
  css: {
    postcss,
  },
  resolve: {
    alias: [
      { find: '@', replacement: path.resolve(__dirname, 'src') },
      { find: 'stream', replacement: path.resolve(__dirname, 'src/utils/nodeStreamShim.js') },
    ],
  },
  optimizeDeps: {
    esbuildOptions: {
      define: { global: 'globalThis' },
    },
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
    cors: true,
    proxy: {
      '/api': { target: API_TARGET, changeOrigin: true },
      '/ws': { target: API_TARGET, ws: true, changeOrigin: true },
    },
  },
  build: {
    outDir: path.resolve(__dirname, '../../python/dot_apps/static'),
    emptyOutDir: true,
    assetsInlineLimit: 0,
    minify: 'esbuild',
    sourcemap: false,
    rollupOptions: {
      input: path.resolve(__dirname, 'index.html'),
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (
              ['vue', '@vue', 'pinia', '@floating-ui', '@iconify/vue', 'reka-ui'].some(pkg =>
                id.includes(`/node_modules/${pkg}/`)
              )
            ) {
              return 'vendor'
            }
          }
        },
        chunkFileNames(chunkInfo) {
          const isPlotly = chunkInfo.moduleIds.some(
            id =>
              id.includes('node_modules/plotly.js/') ||
              id.includes('node_modules/maplibre-gl/') ||
              id.includes('node_modules/mapbox-gl/')
          )
          const name = isPlotly && !chunkInfo.name.startsWith('plotly') ? 'plotly-[name]' : '[name]'
          return `assets/${name}-[hash].js`
        },
      },
    },
  },
})
