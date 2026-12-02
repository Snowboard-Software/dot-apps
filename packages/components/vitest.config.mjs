import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'
import path from 'path'
import { fileURLToPath } from 'url'
import { iconBundlePlugin } from './iconBundlePlugin.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  plugins: [vue(), iconBundlePlugin()],
  resolve: {
    alias: [
      { find: '@', replacement: path.resolve(__dirname, 'src') },
      { find: 'stream', replacement: path.resolve(__dirname, 'src/utils/nodeStreamShim.js') },
    ],
  },
  test: {
    environment: 'happy-dom',
    globals: true,
    include: ['tests/**/*.spec.{js,ts}'],
    testTimeout: 10000,
    css: { include: [/@fontsource\//] },
  },
})
