// Client-side display transforms for scope="view" controls.
//
// A `view-*` attribute on a card binds it to a control whose value lives in
// the shared appStore.viewValues. These transforms mutate a (deep-cloned)
// Plotly figure config in place — no re-query — so one control restyles every
// card that binds it. Pure functions over (config, attrs, views) so they're
// unit-testable and reusable by any component that renders a Plotly figure.

const LINE_LIKE = /scatter|line/

// Decode a trace's y — a plain array, or Plotly's binary typed-array
// ({dtype,bdata}) that to_plotly_json() emits for numpy-backed data.
export function decodeY(arr) {
  if (Array.isArray(arr)) return arr.slice()
  if (arr && arr.bdata && arr.dtype) {
    try {
      const bin = atob(arr.bdata)
      const buf = new ArrayBuffer(bin.length)
      const bytes = new Uint8Array(buf)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      // Plotly binary-encodes y with the SMALLEST dtype that fits, so small
      // integers arrive as i1/u2 — must match the backend's numpy decode.
      const TA = {
        f8: Float64Array,
        f4: Float32Array,
        i4: Int32Array,
        i2: Int16Array,
        i1: Int8Array,
        u4: Uint32Array,
        u2: Uint16Array,
        u1: Uint8Array,
      }[arr.dtype]
      return TA ? Array.from(new TA(buf)) : null
    } catch {
      return null
    }
  }
  return null
}

// The set of control names a card's attrs bind to via view-* attributes.
// Used for dead-control validation and dependency tracking.
export function boundViewControls(attrs) {
  const out = new Set()
  if (!attrs) return out
  for (const key of ['view-scale', 'view-normalize', 'view-smooth', 'view-series', 'view-window']) {
    const v = attrs[key]
    if (v) out.add(String(v))
  }
  return out
}

function applyScale(config, attrs, views) {
  const v = attrs['view-scale'] ? views[attrs['view-scale']] : null
  if (v == null || !config.layout.yaxis) return
  config.layout.yaxis.type = String(v).toLowerCase().includes('log') ? 'log' : 'linear'
  // A leftover fixed (linear) range breaks a log axis — e.g. a bar chart's
  // tozero range makes the log axis fall back to linear. Clear it and let
  // Plotly autorange in the new space.
  delete config.layout.yaxis.range
  config.layout.yaxis.autorange = true
}

function applyNormalize(config, attrs, views) {
  const v = attrs['view-normalize'] ? views[attrs['view-normalize']] : null
  const mode = v
    ? String(v)
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '')
    : 'raw'
  if (!v || mode === 'raw' || !Array.isArray(config.data)) return
  const isPct = mode.startsWith('pct') || mode.includes('change') || mode.includes('percent')
  for (const t of config.data) {
    if (t.type && !LINE_LIKE.test(t.type)) continue
    const ys = decodeY(t.y)
    if (!ys || !ys.length) continue
    const base = ys.find(n => typeof n === 'number' && Number.isFinite(n) && n !== 0)
    if (base == null) continue
    t.y = ys.map(n => (typeof n === 'number' ? (isPct ? (n / base - 1) * 100 : (n / base) * 100) : n))
  }
  if (config.layout.yaxis) {
    config.layout.yaxis.type = 'linear'
    config.layout.yaxis.tickformat = isPct ? '+.0f' : '~s'
    // Rebasing rewrites the values' scale (e.g. [0,1] rates → ~100), so a
    // leftover fixed range would clip/flatten the chart — autorange instead.
    delete config.layout.yaxis.range
    config.layout.yaxis.autorange = true
  }
}

function applySmooth(config, attrs, views) {
  const bind = attrs['view-smooth']
  const n = bind ? parseInt(views[bind], 10) : 0
  if (!n || n <= 1 || !Array.isArray(config.data)) return
  for (const t of config.data) {
    if (t.type && !LINE_LIKE.test(t.type)) continue
    const ys = decodeY(t.y)
    if (!ys || ys.length < n) continue
    const out = new Array(ys.length)
    const q = []
    let sum = 0
    for (let i = 0; i < ys.length; i++) {
      const val = typeof ys[i] === 'number' && Number.isFinite(ys[i]) ? ys[i] : null
      q.push(val)
      sum += val || 0
      if (q.length > n) sum -= q.shift() || 0
      out[i] = q.length ? sum / q.length : val
    }
    t.y = out
  }
}

function applySeries(config, attrs, views) {
  const bind = attrs['view-series']
  if (!bind || !Array.isArray(config.data)) return
  const sel = views[bind]
  // Unset or a cleared scalar → show all (never blank a chart from an absent
  // control). An explicit empty array (user deselected every pill) → hide all.
  if (sel == null || sel === '') return
  const want = (Array.isArray(sel) ? sel : [sel]).map(String)
  for (const t of config.data) {
    t.visible = want.includes(String(t.name)) ? true : 'legendonly'
  }
}

// Slice a trace's x/y AND every parallel per-point array (text, hovertext,
// customdata, marker.color, error bars) in tandem from `from`, so nothing
// misaligns. `from === origLen` empties the trace (e.g. data predates window).
function sliceTraceWindow(t, from, ys, origLen) {
  const sl = a => (Array.isArray(a) && a.length === origLen ? a.slice(from) : a)
  t.x = t.x.slice(from)
  t.y = ys && ys.length === origLen ? ys.slice(from) : new Array(t.x.length).fill(null)
  if (Array.isArray(t.text)) t.text = sl(t.text)
  if (Array.isArray(t.hovertext)) t.hovertext = sl(t.hovertext)
  if (Array.isArray(t.customdata)) t.customdata = sl(t.customdata)
  if (t.marker && Array.isArray(t.marker.color)) t.marker.color = sl(t.marker.color)
  if (t.error_y && Array.isArray(t.error_y.array)) t.error_y.array = sl(t.error_y.array)
  if (t.error_x && Array.isArray(t.error_x.array)) t.error_x.array = sl(t.error_x.array)
}

// view-window is a DATA slice (not just an x-axis zoom): drop out-of-window
// points so normalize/smooth and the y-axis are all window-relative. Runs
// FIRST so a "% change" rebases to the window start, not the all-time start.
function applyWindow(config, attrs, views) {
  const v = attrs['view-window'] ? views[attrs['view-window']] : null
  if (v == null || !Array.isArray(config.data)) return
  const win = String(v).toLowerCase().replace(/\s/g, '')
  if (win === 'all' || win === 'max' || !win) return // full data
  let maxMs = -Infinity
  for (const t of config.data) {
    const xs = Array.isArray(t.x) ? t.x : null
    if (!xs) continue
    for (let i = xs.length - 1; i >= 0; i--) {
      const ms = Date.parse(xs[i])
      if (!Number.isNaN(ms)) {
        if (ms > maxMs) maxMs = ms
        break
      }
    }
  }
  if (!Number.isFinite(maxMs)) return // non-date x → can't window
  const start = new Date(maxMs)
  if (win === 'ytd') {
    start.setMonth(0)
    start.setDate(1)
  } else {
    const months = { '1m': 1, '3m': 3, '6m': 6, '1y': 12, '2y': 24, '5y': 60, '10y': 120 }[win]
    if (!months) return
    const day = start.getDate()
    start.setMonth(start.getMonth() - months)
    // setMonth overflows when the target month is shorter (Mar 31 − 1mo →
    // "Feb 31" rolls to Mar 2); clamp back to the intended month's last day.
    if (start.getDate() !== day) start.setDate(0)
  }
  const cutoff = start.getTime()
  for (const t of config.data) {
    const xs = Array.isArray(t.x) ? t.x : null
    if (!xs) continue
    const origLen = xs.length
    const found = xs.findIndex(x => {
      const ms = Date.parse(x)
      return !Number.isNaN(ms) && ms >= cutoff
    })
    if (found === 0) continue // every point already in window → leave as-is
    const ys = decodeY(t.y)
    // found === -1 (data entirely predates the window) OR an un-sliceable y
    // (no decode / length mismatch): empty the trace in-window so it never
    // renders full-range beside sliced siblings on a shared x-axis.
    const from = found < 0 || !ys || ys.length !== origLen ? origLen : found
    sliceTraceWindow(t, from, ys, origLen)
  }
  if (config.layout.xaxis) {
    config.layout.xaxis.autorange = true
    delete config.layout.xaxis.range
  }
}

// Apply all view-controls to a figure config in place. `attrs` are the card's
// node attributes (carry the view-* bindings); `views` is appStore.viewValues.
// Order matters: window slices the data first; scale before normalize so a
// normalized series gets its (forced-linear) axis last.
export function applyViewTransforms(config, attrs, views) {
  if (!config || !config.layout || !attrs) return config
  views = views || {}
  applyWindow(config, attrs, views)
  applyScale(config, attrs, views)
  applyNormalize(config, attrs, views)
  applySmooth(config, attrs, views)
  applySeries(config, attrs, views)
  return config
}

// ── NativeChart view-* transforms ───────────────────────────────────────────

const WINDOW_MONTHS = {
  '1m': 1,
  '3m': 3,
  '6m': 6,
  '1y': 12,
  '2y': 24,
  '5y': 60,
  '10y': 120,
}

function normalizeWindowToken(value) {
  if (value == null) return ''
  return String(value).toLowerCase().replace(/\s+/g, '')
}

function normalizeModeToken(value) {
  if (value == null) return 'raw'
  const mode = String(value)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
  if (!mode || mode === 'raw') return 'raw'
  if (mode.startsWith('pct') || mode.includes('change') || mode.includes('percent')) return 'pct'
  return 'rebase'
}

function parseSeriesSelection(value) {
  // Unset or cleared scalar -> show all (null). Explicit empty array -> hide all ([]).
  if (value == null || value === '') return null
  if (Array.isArray(value)) return value.map(v => String(v).trim()).filter(Boolean)
  const parts = String(value)
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
  return parts.length ? parts : null
}

/**
 * Resolve the effective native chart view-transform state from `<chart>` attrs
 * and `appStore.viewValues`.
 */
export function resolveNativeViewState(attrs, views) {
  const a = attrs || {}
  const v = views || {}
  const windowVal = a['view-window'] ? normalizeWindowToken(v[a['view-window']]) : ''
  const normalizeMode = a['view-normalize'] ? normalizeModeToken(v[a['view-normalize']]) : 'raw'
  const smoothRaw = a['view-smooth'] ? parseInt(v[a['view-smooth']], 10) : 0
  const smooth = Number.isFinite(smoothRaw) && smoothRaw > 1 ? smoothRaw : 0
  const series = a['view-series'] ? parseSeriesSelection(v[a['view-series']]) : null
  const scaleRaw = a['view-scale'] ? v[a['view-scale']] : null
  const wantsLog = scaleRaw != null && String(scaleRaw).toLowerCase().includes('log')
  // Normalization (% change / rebase) forces a linear axis.
  const scale = wantsLog && normalizeMode === 'raw' ? 'log' : 'linear'
  const fmtOverride = normalizeMode === 'pct' ? 'percent-unit' : normalizeMode === 'rebase' ? '' : undefined
  const clearCurrency = normalizeMode !== 'raw'

  return {
    window: windowVal,
    normalizeMode,
    smooth,
    series,
    scale,
    fmtOverride,
    clearCurrency,
    active: Boolean(
      (windowVal && windowVal !== 'all' && windowVal !== 'max') ||
        normalizeMode !== 'raw' ||
        smooth > 1 ||
        series !== null ||
        scale === 'log'
    ),
  }
}

/**
 * Compute the UTC cutoff timestamp (ms) for a trailing date window relative to `maxMs`.
 * Returns `null` when the window means "all data" or isn't recognized.
 */
export function windowCutoffMs(maxMs, windowToken) {
  const win = normalizeWindowToken(windowToken)
  if (!win || win === 'all' || win === 'max' || !Number.isFinite(maxMs)) return null
  const start = new Date(maxMs)
  if (win === 'ytd') {
    start.setUTCMonth(0, 1)
    start.setUTCHours(0, 0, 0, 0)
    return start.getTime()
  }
  const months = WINDOW_MONTHS[win]
  if (!months) return null
  const day = start.getUTCDate()
  start.setUTCMonth(start.getUTCMonth() - months)
  // Clamp month overflow (e.g. Mar 31 - 1M -> Feb 28/29 instead of Mar 2/3).
  if (start.getUTCDate() !== day) start.setUTCDate(0)
  return start.getTime()
}

function pointTimeMs(xEntry) {
  if (xEntry == null) return NaN
  if (typeof xEntry === 'object') {
    if (Number.isFinite(xEntry.ms)) return xEntry.ms
    return pointTimeMs(xEntry.x ?? xEntry.raw)
  }
  if (typeof xEntry === 'number') return xEntry
  if (xEntry instanceof Date) return xEntry.getTime()
  return Date.parse(String(xEntry))
}

/**
 * Pure client-side view-* transform pipeline for NativeChart cartesian kits
 * (`{ xs, timeX, xGrain, series, collapsed }`).
 *
 * Order matches Plotly's `applyViewTransforms`:
 *   1. `view-window` slices date x-values and parallel point arrays first
 *   2. `view-series` filters visible series
 *   3. `view-normalize` rebases each series to its first finite non-zero value
 *      in the active window (either Rebase 100 or % change)
 *   4. `view-smooth` applies a trailing moving average of window N
 *   5. `view-scale` resolves `'log'` vs `'linear'` (normalization forces linear)
 *
 * Never mutates the input kit.
 */
export function applyNativeViewTransforms(kit, attrs, views) {
  if (!kit || !Array.isArray(kit.xs) || !Array.isArray(kit.series)) return kit
  const state = resolveNativeViewState(attrs, views)
  if (!state.active) {
    return { ...kit, scale: 'linear', normalizeMode: 'raw' }
  }

  let xs = kit.xs.slice()
  let series = kit.series.map(s => ({
    ...s,
    points: Array.isArray(s.points) ? s.points.map(p => (p ? { ...p } : p)) : [],
  }))

  // 1. view-window: trailing time slice
  if (state.window && state.window !== 'all' && state.window !== 'max' && xs.length) {
    let maxMs = -Infinity
    const xMs = xs.map(x => {
      const ms = pointTimeMs(x)
      if (Number.isFinite(ms) && ms > maxMs) maxMs = ms
      return ms
    })
    if (Number.isFinite(maxMs)) {
      const cutoff = windowCutoffMs(maxMs, state.window)
      if (cutoff != null) {
        const keepIndices = []
        for (let i = 0; i < xMs.length; i++) {
          if (Number.isFinite(xMs[i]) && xMs[i] >= cutoff) keepIndices.push(i)
        }
        xs = keepIndices.map(i => xs[i])
        series = series.map(s => ({
          ...s,
          points: keepIndices.map(i => s.points[i]),
        }))
      }
    }
  }

  // 2. view-series: subset of visible series names/keys
  if (state.series !== null) {
    const want = new Set(state.series)
    series = series.filter(s => want.has(String(s.name).trim()) || want.has(String(s.key).trim()))
  }

  // 3. view-normalize: rebase to 100 or % change relative to first non-zero point
  if (state.normalizeMode !== 'raw') {
    const isPct = state.normalizeMode === 'pct'
    series = series.map(s => {
      const basePt = s.points.find(p => p && typeof p.y === 'number' && Number.isFinite(p.y) && p.y !== 0)
      if (!basePt) return s
      const base = basePt.y
      return {
        ...s,
        points: s.points.map(p => {
          if (!p || typeof p.y !== 'number' || !Number.isFinite(p.y)) return p
          const y = isPct ? ((p.y - base) * 100) / base : (p.y * 100) / base
          return { ...p, y }
        }),
      }
    })
  }

  // 4. view-smooth: trailing N-point simple moving average
  if (state.smooth > 1) {
    const n = state.smooth
    series = series.map(s => {
      const pts = s.points
      const nextPoints = new Array(pts.length)
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i]
        if (!p || typeof p.y !== 'number' || !Number.isFinite(p.y)) {
          nextPoints[i] = p
          continue
        }
        let sum = 0
        let count = 0
        const startIdx = Math.max(0, i - n + 1)
        for (let j = startIdx; j <= i; j++) {
          const val = pts[j]?.y
          if (typeof val === 'number' && Number.isFinite(val)) {
            sum += val
            count += 1
          }
        }
        nextPoints[i] = count > 0 ? { ...p, y: sum / count } : p
      }
      return { ...s, points: nextPoints }
    })
  }

  return {
    ...kit,
    xs,
    series,
    scale: state.scale,
    normalizeMode: state.normalizeMode,
    fmtOverride: state.fmtOverride,
    clearCurrency: state.clearCurrency,
  }
}
