/**
 * Plotly bundle for the single-file offline static HTML viewer.
 * Registers core + common 2D, 3D, geo, financial, statistical, and hierarchy
 * trace types, and fails loudly if an unregistered trace type is encountered
 * instead of silently downgrading it to 2D scatter.
 */
import Plotly from 'plotly.js/lib/core'
import bar from 'plotly.js/lib/bar'
import pie from 'plotly.js/lib/pie'
import indicator from 'plotly.js/lib/indicator'
import heatmap from 'plotly.js/lib/heatmap'
import waterfall from 'plotly.js/lib/waterfall'
import table from 'plotly.js/lib/table'
import funnel from 'plotly.js/lib/funnel'
import funnelarea from 'plotly.js/lib/funnelarea'
import histogram from 'plotly.js/lib/histogram'
import histogram2d from 'plotly.js/lib/histogram2d'
import box from 'plotly.js/lib/box'
import violin from 'plotly.js/lib/violin'
import treemap from 'plotly.js/lib/treemap'
import sunburst from 'plotly.js/lib/sunburst'
import icicle from 'plotly.js/lib/icicle'
import scatter3d from 'plotly.js/lib/scatter3d'
import surface from 'plotly.js/lib/surface'
import choropleth from 'plotly.js/lib/choropleth'
import scattergeo from 'plotly.js/lib/scattergeo'
import sankey from 'plotly.js/lib/sankey'
import candlestick from 'plotly.js/lib/candlestick'
import ohlc from 'plotly.js/lib/ohlc'
import contour from 'plotly.js/lib/contour'
import scatterpolar from 'plotly.js/lib/scatterpolar'
import barpolar from 'plotly.js/lib/barpolar'
import { BUNDLED_TOPOJSON, ensureOfflineGeoLayout, registerBundledGeoAssets } from './plotlyGeoAssets'

const STATIC_MODULES = [
  bar,
  pie,
  indicator,
  heatmap,
  waterfall,
  table,
  funnel,
  funnelarea,
  histogram,
  histogram2d,
  box,
  violin,
  treemap,
  sunburst,
  icicle,
  scatter3d,
  surface,
  choropleth,
  scattergeo,
  sankey,
  candlestick,
  ohlc,
  contour,
  scatterpolar,
  barpolar,
]
Plotly.register(STATIC_MODULES)
registerBundledGeoAssets()

export { BUNDLED_TOPOJSON, registerBundledGeoAssets }

// `scatter` ships inside `plotly.js/lib/core` and is always registered.
export const REGISTERED_TRACE_TYPES = new Set([
  'scatter',
  ...STATIC_MODULES.map(m => m?.name).filter(Boolean),
])

export function ensureTraces(traces = [], layout = null) {
  registerBundledGeoAssets()
  ensureOfflineGeoLayout(layout)
  const list = Array.isArray(traces) ? traces : []
  const unsupported = []
  for (const trace of list) {
    const rawType = typeof trace === 'string' ? trace : trace?.type
    const traceType = String(rawType || 'scatter').toLowerCase()
    if (!REGISTERED_TRACE_TYPES.has(traceType) && !unsupported.includes(traceType)) {
      unsupported.push(traceType)
    }
  }
  if (unsupported.length > 0) {
    return Promise.reject(
      new Error(
        `Unsupported Plotly trace type${unsupported.length === 1 ? '' : 's'} in static snapshot: ${unsupported.join(', ')}`
      )
    )
  }
  return Promise.resolve()
}

export const ensureTraceModules = ensureTraces

const SCATTERGL_REWRITE_MAX_POINTS = 1000

function tracePointCount(trace) {
  for (const key of ['x', 'y']) {
    const value = trace[key]
    if (Array.isArray(value)) return value.length
    if (typeof value?.bdata === 'string' && /^[a-z]\d$/.test(value.dtype || '')) {
      return Math.floor((value.bdata.replace(/=+$/, '').length * 3) / 4 / Number(value.dtype.slice(1)))
    }
  }
  return null
}

export function normalizeTraceTypes(data) {
  if (!Array.isArray(data)) return data
  for (const trace of data) {
    if (trace && trace.type === 'scattergl') {
      const count = tracePointCount(trace)
      if (count !== null && count <= SCATTERGL_REWRITE_MAX_POINTS) trace.type = 'scatter'
    }
  }
  return data
}

export default Plotly
