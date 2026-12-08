import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import path from 'path'
import { fileURLToPath } from 'url'
import { iconBundlePlugin } from './iconBundlePlugin.js'
import postcss from './src/postcss.config.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

/**
 * Strip `@font-face` rules referencing external `/fonts/...` files from the
 * single-file offline static bundle CSS so standalone HTML exports never emit
 * 404 requests on static hosts (matching `staticFontLoaderShim.js`).
 */
function stripExternalFontFacesPlugin() {
  const externalFontFaceRe = /@font-face\s*\{[^{}]*url\((?:"|')?\/fonts\/[^{}]*\}/g
  return {
    name: 'dot-strip-external-font-faces',
    enforce: 'post',
    generateBundle(_options, bundle) {
      for (const asset of Object.values(bundle)) {
        if (asset.type !== 'asset' || !asset.fileName.endsWith('.css')) continue
        if (typeof asset.source === 'string') {
          asset.source = asset.source.replace(externalFontFaceRe, '')
        } else if (asset.source instanceof Uint8Array) {
          const decoded = new TextDecoder().decode(asset.source)
          asset.source = decoded.replace(externalFontFaceRe, '')
        }
      }
    },
  }
}

export default defineConfig({
  define: {
    global: 'globalThis',
    'process.env.NODE_ENV': JSON.stringify('production'),
  },
  plugins: [
    iconBundlePlugin(),
    stripExternalFontFacesPlugin(),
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
