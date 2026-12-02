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
  },
  plugins: [iconBundlePlugin(), vue()],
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
    sourcemap: true,
    lib: {
      entry: path.resolve(__dirname, 'src/lib.js'),
      name: 'DotAppComponents',
      formats: ['es'],
      fileName: () => 'dot-app-components.js',
      cssFileName: 'dot-app-components',
    },
    rollupOptions: {
      external: ['vue', 'pinia'],
      output: {
        globals: {
          vue: 'Vue',
          pinia: 'Pinia',
        },
      },
    },
  },
})
