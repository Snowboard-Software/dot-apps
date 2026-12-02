/**
 * Lean Plotly bundle for the single-file offline static HTML viewer.
 * Registers core + common chart trace types without pulling the 6MB full
 * plotly.js index / WebGL 3D / Mapbox chunks into inlineDynamicImports.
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
]
Plotly.register(STATIC_MODULES)

export function ensureTraces() {
  return Promise.resolve()
}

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
