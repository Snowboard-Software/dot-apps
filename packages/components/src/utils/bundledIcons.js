import { _api, addCollection } from '@iconify/vue'
import collections from 'virtual:dot-icons'

// Iconify asks its API (api.iconify.design, api.simplesvg.com, api.unisvg.com)
// for an icon it has not got. This module answers instead, without a request:
// an icon the bundle lacks renders empty and names itself in the console.
const noRemoteIcons = {
  prepare: (provider, prefix, icons) => [{ type: 'icons', provider, prefix, icons }],
  send: (_host, { prefix, icons }, callback) => {
    console.error(`Icon not bundled: ${icons.map(name => `${prefix}:${name}`).join(', ')} (see ui/iconBundlePlugin.js)`)
    callback('abort', 404)
  },
}

// Registers the icons the build bundled (iconBundlePlugin in vite.config.js).
// No page, dev server included, asks Iconify's API for one: customer firewalls
// block those hosts.
export function installBundledIcons() {
  collections.forEach(collection => addCollection(collection))
  _api.setAPIModule('', noRemoteIcons)
}
