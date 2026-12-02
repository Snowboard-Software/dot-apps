// Three-tier plotly.js bundle: common trace types eager (~425 KB gzip vs 1.3 MB
// full), rare families as lazy chunks, everything else via full-library fallback.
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
import { isDevelopmentHost, track } from '@/utils/analytics'

const EAGER_MODULES = [bar, pie, indicator, heatmap, waterfall, table, funnel, funnelarea, histogram, histogram2d]
Plotly.register(EAGER_MODULES)

// scatter ships inside core and is unremovable.
const registeredTypes = new Set(['scatter', ...EAGER_MODULES.map(m => m.name)])

// Grouped loaders: types that share internals load as one chunk.
const hierarchyLoader = () => import('./plotlyLazy/hierarchy.js')
const boxViolinLoader = () => import('./plotlyLazy/boxViolin.js')
const polarLoader = () => import('./plotlyLazy/polar.js')

const LAZY_LOADERS = {
  scattergeo: () => import('plotly.js/lib/scattergeo'),
  choropleth: () => import('plotly.js/lib/choropleth'),
  scattermapbox: () => import('plotly.js/lib/scattermapbox'),
  choroplethmapbox: () => import('plotly.js/lib/choroplethmapbox'),
  scattermap: () => import('plotly.js/lib/scattermap'),
  scatter3d: () => import('plotly.js/lib/scatter3d'),
  scatterpolar: polarLoader,
  barpolar: polarLoader,
  candlestick: () => import('plotly.js/lib/candlestick'),
  sankey: () => import('plotly.js/lib/sankey'),
  treemap: hierarchyLoader,
  sunburst: hierarchyLoader,
  icicle: hierarchyLoader,
  box: boxViolinLoader,
  violin: boxViolinLoader,
  // Pseudo-entries — not trace types, but loadable features detected from the
  // chart config: transform arrays and non-Gregorian calendar attributes.
  transforms: () => import('./plotlyLazy/transforms.js'),
  calendars: () => import('plotly.js/lib/calendars'),
}

// Lazy-chunk fetch telemetry: the eager/lazy split was tuned from stored-chart
// counts (a proxy); real fetch counts let us re-tune it from evidence.
function trackLazyTraceLoad(traceType, tier = 'family') {
  if (isDevelopmentHost()) return
  track('plotly_lazy_trace_load', { trace_type: traceType, tier })
}

// Final tier: types outside the eager+lazy split load the full library, which
// registers every remaining module into the same core. One cached fetch, never an error.
let fullLibraryLoaded = false
let fullLibraryPromise = null

function loadFullLibrary(types) {
  if (!fullLibraryPromise) {
    fullLibraryPromise = import('plotly.js/lib/index.js').then(() => {
      fullLibraryLoaded = true
    })
    fullLibraryPromise.catch(() => {
      fullLibraryPromise = null
    })
    types.forEach(type => trackLazyTraceLoad(type, 'full'))
  }
  return fullLibraryPromise
}

const pendingLoads = new Map()

function loadTraceModule(type) {
  if (!pendingLoads.has(type)) {
    const promise = LAZY_LOADERS[type]().then(m => {
      const mod = m.default ?? m
      const modules = Array.isArray(mod) ? mod : [mod]
      Plotly.register(modules)
      modules.forEach(traceModule => registeredTypes.add(traceModule.name))
    })
    // Don't memoize a rejection (stale deploy chunk, flaky network) — let the
    // next render retry the import instead of failing forever.
    promise.catch(() => pendingLoads.delete(type))
    pendingLoads.set(type, promise)
    trackLazyTraceLoad(type)
  }
  return pendingLoads.get(type)
}

function usesNonGregorianCalendar(node, depth = 0) {
  if (!node || typeof node !== 'object' || Array.isArray(node) || depth > 3) return false
  return Object.entries(node).some(([key, value]) =>
    key.endsWith('calendar') ? Boolean(value) && value !== 'gregorian' : usesNonGregorianCalendar(value, depth + 1)
  )
}

/**
 * MUST be awaited before newPlot/react: an unregistered trace type silently
 * renders as scatter and an unregistered transform is silently ignored.
 */
export function ensureTraces(traces, layout) {
  if (fullLibraryLoaded) return Promise.resolve()
  const needed = [...new Set(traces.map(t => (typeof t === 'string' ? t : t?.type) || 'scatter'))]
  if (traces.some(t => typeof t === 'object' && t?.transforms?.length > 0)) needed.push('transforms')
  if ([...traces, layout].some(node => usesNonGregorianCalendar(node))) needed.push('calendars')
  const missing = needed.filter(t => !registeredTypes.has(t))
  const unknown = missing.filter(t => !LAZY_LOADERS[t])
  if (unknown.length > 0) return loadFullLibrary(unknown)
  return Promise.all(missing.map(loadTraceModule))
}

// plotly.express only emits scattergl above 1k points — below that WebGL buys
// nothing and costs a browser context (Chrome evicts beyond ~16 per tab).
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

/**
 * Rewrite small legacy scattergl traces to scatter in place; large ones keep
 * WebGL deliberately. New charts are normalized server-side (app/viz.py).
 */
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
