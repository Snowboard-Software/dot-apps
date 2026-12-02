import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import path from 'path'
import { fileURLToPath } from 'url'
import { iconBundlePlugin } from './iconBundlePlugin.js'
import postcss from './src/postcss.config.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  define: {
    global: 'globalThis',
    'process.env.NODE_ENV': JSON.stringify('production'),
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
      { find: /^@\/utils\/fontLoader(?:\.js)?$/, replacement: path.resolve(__dirname, 'src/utils/staticFontLoaderShim.js') },
      { find: /^@\/utils\/plotlyBundle(?:\.js)?$/, replacement: path.resolve(__dirname, 'src/utils/staticPlotlyBundle.js') },
      { find: '@', replacement: path.resolve(__dirname, 'src') },
      { find: 'stream', replacement: path.resolve(__dirname, 'src/utils/nodeStreamShim.js') },
    ],
  },
  build: {
    outDir: path.resolve(__dirname, '../../python/dot_apps/static/standalone'),
    emptyOutDir: true,
    copyPublicDir: false,
    cssCodeSplit: false,
    assetsInlineLimit: 0,
    minify: 'esbuild',
    sourcemap: false,
    rollupOptions: {
      input: path.resolve(__dirname, 'src/static-main.js'),
      output: {
        format: 'iife',
        name: 'DotAppStaticViewer',
        inlineDynamicImports: true,
        entryFileNames: 'static-viewer.js',
        assetFileNames(assetInfo) {
          const names = Array.isArray(assetInfo.names) ? assetInfo.names : [assetInfo.name]
          if (names.some(n => typeof n === 'string' && n.endsWith('.css'))) {
            return 'static-viewer.css'
          }
          return 'assets/[name]-[hash][extname]'
        },
      },
    },
  },
})
