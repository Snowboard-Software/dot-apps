import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { getIcons } from '@iconify/utils'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.resolve(__dirname, 'src')

// Every icon the UI names ships inside the bundle, so no page fetches one from
// api.iconify.design or its fallback hosts at runtime: customer firewalls block
// those hosts, and the MCP views run under a host CSP that names only Dot.
// `virtual:dot-icons` is the subset of each set that src/ names in a quoted
// `prefix:name` literal. A name its set lacks, an icon from a set not listed
// here, or a name built from a template fails the build and
// tests-unit/bundledIcons.spec.js: write each full name.
export const ICON_SETS = ['lucide', 'mdi', 'simple-icons', 'ph', 'hugeicons', 'mynaui', 'heroicons-outline', 'ic']
const ICONS_MODULE = 'virtual:dot-icons'
const SETS = ICON_SETS.join('|')
const ICON_NAME = new RegExp(`["'\`](${SETS}):([a-z0-9]+(?:-[a-z0-9]+)*)["'\`]`, 'g')
// `icon="tabler:x"` or `icon: 'tabler:x'`: an icon from a set the bundle does not load.
const ICON_ATTRIBUTE = /\bicon(?:=|:\s*)["'`]([a-z0-9]+(?:-[a-z0-9]+)*):[a-z0-9-]+["'`]/g
// `lucide:${name}`: a name only the running page knows, so the bundle cannot hold it.
const BUILT_NAME = new RegExp(`\`(?:${SETS}):[a-z0-9-]*\\$\\{`, 'g')

function iconNamesIn(text) {
  return [...text.matchAll(ICON_NAME)].map(([, prefix, name]) => `${prefix}:${name}`)
}

function sourceFiles() {
  return fs
    .readdirSync(SRC, { recursive: true })
    .filter(file => /\.(vue|js|ts)$/.test(file))
    .map(file => ({ file, text: fs.readFileSync(path.resolve(SRC, file), 'utf8') }))
}

// The icon data the bundle registers, and every icon in src/ it cannot draw.
export function collectBundledIcons() {
  const names = Object.fromEntries(ICON_SETS.map(prefix => [prefix, new Set()]))
  const problems = []
  for (const { file, text } of sourceFiles()) {
    for (const icon of iconNamesIn(text)) {
      const [prefix, name] = icon.split(':')
      names[prefix].add(name)
    }
    for (const [, prefix] of text.matchAll(ICON_ATTRIBUTE)) {
      if (!ICON_SETS.includes(prefix))
        problems.push(`${file}: icon set "${prefix}" is not bundled (add it to ICON_SETS)`)
    }
    for (const [built] of text.matchAll(BUILT_NAME)) {
      problems.push(`${file}: ${built}...} builds an icon name the bundle cannot know`)
    }
  }
  const collections = []
  for (const [prefix, wanted] of Object.entries(names)) {
    if (!wanted.size) continue
    const set = JSON.parse(fs.readFileSync(path.resolve(__dirname, `node_modules/@iconify-json/${prefix}/icons.json`)))
    const subset = getIcons(set, [...wanted], true)
    problems.push(...(subset.not_found ?? []).map(name => `${prefix}:${name} is not in the installed set`))
    delete subset.not_found
    collections.push(subset)
  }
  return { collections, problems }
}

export function iconBundlePlugin() {
  let isBuild = false
  let bundled = new Set()

  return {
    name: 'dot-icons',
    configResolved(config) {
      isBuild = config.command === 'build'
    },
    resolveId(id) {
      if (id === ICONS_MODULE) return '\0' + ICONS_MODULE
    },
    load(id) {
      if (id !== '\0' + ICONS_MODULE) return
      const { collections, problems } = collectBundledIcons()
      if (problems.length) {
        const message = `Icons the bundle cannot draw:\n  ${problems.join('\n  ')}`
        if (isBuild) this.error(message)
        this.warn(message)
      }
      bundled = new Set(
        collections.flatMap(({ prefix, icons, aliases = {} }) =>
          [...Object.keys(icons), ...Object.keys(aliases)].map(name => `${prefix}:${name}`)
        )
      )
      return `export default ${JSON.stringify(collections)}`
    },
    // The dev server never fetches an icon either: saving a file that names one
    // the bundle lacks rebuilds the bundle and reloads the page.
    async handleHotUpdate({ file, read, server }) {
      if (!file.startsWith(SRC + path.sep) || !/\.(vue|js|ts)$/.test(file)) return
      if (iconNamesIn(await read()).every(icon => bundled.has(icon))) return
      const module = server.moduleGraph.getModuleById('\0' + ICONS_MODULE)
      if (!module) return
      server.moduleGraph.invalidateModule(module)
      server.ws.send({ type: 'full-reload' })
      return []
    },
  }
}
