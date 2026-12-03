/**
 * Bundled Plotly geo TopoJSON assets for offline choropleth and scattergeo rendering.
 *
 * Plotly's geo subplot looks up preloaded topologies by
 * `window.PlotlyGeoAssets.topojson[getTopojsonName(geoLayout)]`
 * (see `plotly.js/src/plots/geo/geo.js` and `plotly.js/src/lib/topojson_utils.js`),
 * where `getTopojsonName` builds `${scope.replace(/ /g, '-')}_${resolution}m`.
 * Pre-registering the 110m topologies prevents any runtime fetch to
 * `https://cdn.plot.ly/world_110m.json` (and regional 110m maps) when offline.
 */
import world110m from 'plotly.js/dist/topojson/world_110m.json'
import usa110m from 'plotly.js/dist/topojson/usa_110m.json'
import africa110m from 'plotly.js/dist/topojson/africa_110m.json'
import asia110m from 'plotly.js/dist/topojson/asia_110m.json'
import europe110m from 'plotly.js/dist/topojson/europe_110m.json'
import northAmerica110m from 'plotly.js/dist/topojson/north-america_110m.json'
import southAmerica110m from 'plotly.js/dist/topojson/south-america_110m.json'

export const BUNDLED_TOPOJSON = Object.freeze({
  world_110m: world110m,
  usa_110m: usa110m,
  africa_110m: africa110m,
  asia_110m: asia110m,
  europe_110m: europe110m,
  'north-america_110m': northAmerica110m,
  'south-america_110m': southAmerica110m,
})

/**
 * Populate `window.PlotlyGeoAssets.topojson` (and `globalThis.PlotlyGeoAssets.topojson`)
 * with all bundled 110m TopoJSON topologies, preserving any existing entries.
 */
export function registerBundledGeoAssets() {
  const targets = []
  if (typeof window !== 'undefined') targets.push(window)
  if (typeof globalThis !== 'undefined' && !targets.includes(globalThis)) targets.push(globalThis)
  if (!targets.length) return null

  let assets = targets.find(t => t.PlotlyGeoAssets && typeof t.PlotlyGeoAssets === 'object')?.PlotlyGeoAssets
  if (!assets) {
    assets = { topojson: {} }
  }
  if (!assets.topojson || typeof assets.topojson !== 'object') {
    assets.topojson = {}
  }

  for (const [name, topology] of Object.entries(BUNDLED_TOPOJSON)) {
    if (assets.topojson[name] === undefined) {
      assets.topojson[name] = topology
    }
  }

  for (const target of targets) {
    target.PlotlyGeoAssets = assets
  }
  return assets
}

/**
 * In offline static exports, downgrade geo subplots requesting unbundled 50m
 * topology to the bundled 110m topology so maps render offline instead of
 * attempting a CDN fetch to `cdn.plot.ly/*_50m.json`.
 */
export function ensureOfflineGeoLayout(layout) {
  if (!layout || typeof layout !== 'object') return
  const assets = registerBundledGeoAssets()
  const topojson = assets?.topojson || {}
  for (const [key, value] of Object.entries(layout)) {
    if (!/^geo\d*$/.test(key) || !value || typeof value !== 'object') continue
    const scope = String(value.scope || 'world').replace(/ /g, '-')
    const resolution = Number(value.resolution || 110)
    const requestedKey = `${scope}_${resolution}m`
    const fallbackKey = `${scope}_110m`
    if (topojson[requestedKey] === undefined && topojson[fallbackKey] !== undefined) {
      value.resolution = 110
    }
  }
}
