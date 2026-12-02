import { describe, it, expect } from 'vitest'
import {
  applyNativeViewTransforms,
  resolveNativeViewState,
  boundViewControls,
  windowCutoffMs,
} from '@/utils/viewTransforms'

function makeKit(dates, seriesMap) {
  const xs = dates.map(d => ({ x: d, ms: Date.parse(d), raw: d }))
  const series = Object.entries(seriesMap).map(([name, ys]) => ({
    key: name,
    name,
    points: dates.map((d, i) => ({ x: d, y: ys[i], raw: ys[i] })),
  }))
  return { xs, timeX: true, xGrain: 'month', series, collapsed: null }
}

describe('NativeChart view-* transforms', () => {
  const DATES = [
    '2020-01-01',
    '2023-06-01',
    '2024-07-01',
    '2024-10-01',
    '2025-01-01',
    '2025-02-01',
    '2025-03-01',
    '2025-04-01',
  ]

  const BASE_KIT = makeKit(DATES, {
    Revenue: [50, 80, 100, 120, 200, 220, 260, 300],
    Costs: [40, 60, 75, 90, 100, 110, 130, 150],
    Margin: [10, 20, 25, 30, 100, 110, 130, 150],
  })

  describe('boundViewControls & resolveNativeViewState', () => {
    it('collects all five view-* control bindings', () => {
      const bound = boundViewControls({
        'view-scale': 'scale_ctrl',
        'view-window': 'win_ctrl',
        'view-normalize': 'norm_ctrl',
        'view-smooth': 'ma_ctrl',
        'view-series': 'series_ctrl',
      })
      expect([...bound].sort()).toEqual(['ma_ctrl', 'norm_ctrl', 'scale_ctrl', 'series_ctrl', 'win_ctrl'])
    })

    it('defaults to inactive linear raw state when nothing is bound', () => {
      const state = resolveNativeViewState({}, {})
      expect(state.active).toBe(false)
      expect(state.scale).toBe('linear')
      expect(state.normalizeMode).toBe('raw')
      expect(state.smooth).toBe(0)
      expect(state.series).toBeNull()
    })
  })

  describe('view-window', () => {
    it('slices trailing 1M, 3M, 6M, YTD, 1Y, 5Y, and All windows accurately', () => {
      const attrs = { 'view-window': 'win' }

      const w1m = applyNativeViewTransforms(BASE_KIT, attrs, { win: '1M' })
      expect(w1m.xs.map(p => p.x)).toEqual(['2025-03-01', '2025-04-01'])
      expect(w1m.series[0].points.map(p => p.y)).toEqual([260, 300])

      const w3m = applyNativeViewTransforms(BASE_KIT, attrs, { win: '3M' })
      expect(w3m.xs.map(p => p.x)).toEqual(['2025-01-01', '2025-02-01', '2025-03-01', '2025-04-01'])

      const w6m = applyNativeViewTransforms(BASE_KIT, attrs, { win: '6M' })
      expect(w6m.xs.map(p => p.x)).toEqual(['2024-10-01', '2025-01-01', '2025-02-01', '2025-03-01', '2025-04-01'])

      const wYtd = applyNativeViewTransforms(BASE_KIT, attrs, { win: 'YTD' })
      expect(wYtd.xs.map(p => p.x)).toEqual(['2025-01-01', '2025-02-01', '2025-03-01', '2025-04-01'])

      const w1y = applyNativeViewTransforms(BASE_KIT, attrs, { win: '1Y' })
      expect(w1y.xs.map(p => p.x)).toEqual([
        '2024-07-01',
        '2024-10-01',
        '2025-01-01',
        '2025-02-01',
        '2025-03-01',
        '2025-04-01',
      ])

      const w5y = applyNativeViewTransforms(BASE_KIT, attrs, { win: '5Y' })
      expect(w5y.xs.map(p => p.x)).toEqual(DATES.slice(1))

      const wAll = applyNativeViewTransforms(BASE_KIT, attrs, { win: 'All' })
      expect(wAll.xs.map(p => p.x)).toEqual(DATES)
    })

    it('clamps month-end overflow (Mar 31 - 1M -> Feb 28)', () => {
      const maxMs = Date.parse('2025-03-31T00:00:00Z')
      const cutoff = windowCutoffMs(maxMs, '1M')
      expect(new Date(cutoff).toISOString().slice(0, 10)).toBe('2025-02-28')
    })
  })

  describe('view-normalize', () => {
    it('supports Raw, Rebase 100, and % change', () => {
      const attrs = { 'view-normalize': 'norm' }
      const kit = makeKit(['2025-01-01', '2025-02-01', '2025-03-01'], {
        Revenue: [200, 250, 300],
        Costs: [0, 100, 150],
      })

      const raw = applyNativeViewTransforms(kit, attrs, { norm: 'Raw' })
      expect(raw.series[0].points.map(p => p.y)).toEqual([200, 250, 300])
      expect(raw.normalizeMode).toBe('raw')

      const rebased = applyNativeViewTransforms(kit, attrs, { norm: 'Rebase 100' })
      expect(rebased.series[0].points.map(p => p.y)).toEqual([100, 125, 150])
      // Skips leading 0 when choosing base
      expect(rebased.series[1].points.map(p => p.y)).toEqual([0, 100, 150])
      expect(rebased.normalizeMode).toBe('rebase')
      expect(rebased.clearCurrency).toBe(true)

      const pct = applyNativeViewTransforms(kit, attrs, { norm: '% change' })
      expect(pct.series[0].points.map(p => p.y)).toEqual([0, 25, 50])
      expect(pct.normalizeMode).toBe('pct')
      expect(pct.fmtOverride).toBe('percent-unit')
    })

    it('rebases relative to the active view-window start, not all-time start', () => {
      const attrs = { 'view-window': 'win', 'view-normalize': 'norm' }
      const out = applyNativeViewTransforms(BASE_KIT, attrs, { win: 'YTD', norm: 'Rebase 100' })
      // YTD starts at 2025-01-01 where Revenue=200, Costs=100
      expect(out.series[0].points.map(p => p.y)).toEqual([100, 110, 130, 150])
      expect(out.series[1].points.map(p => p.y)).toEqual([100, 110, 130, 150])
    })
  })

  describe('view-smooth', () => {
    it('computes trailing N-point moving average and preserves null gaps', () => {
      const attrs = { 'view-smooth': 'ma' }
      const kit = makeKit(['2025-01-01', '2025-02-01', '2025-03-01', '2025-04-01'], {
        A: [10, 20, 30, 40],
        Gappy: [10, null, 30, 50],
      })

      const smoothed = applyNativeViewTransforms(kit, attrs, { ma: 3 })
      expect(smoothed.series[0].points.map(p => p.y)).toEqual([10, 15, 20, 30])
      // Null stays null; index 2 averages [10, 30] = 20; index 3 averages [30, 50] = 40
      expect(smoothed.series[1].points.map(p => p.y)).toEqual([10, null, 20, 40])
    })

    it('is a no-op when window is 1 or invalid', () => {
      const attrs = { 'view-smooth': 'ma' }
      const kit = makeKit(['2025-01-01', '2025-02-01'], { A: [10, 20] })
      const out = applyNativeViewTransforms(kit, attrs, { ma: 1 })
      expect(out.series[0].points.map(p => p.y)).toEqual([10, 20])
    })
  })

  describe('view-series', () => {
    it('filters visible series from array or CSV string', () => {
      const attrs = { 'view-series': 'sel' }

      const fromArr = applyNativeViewTransforms(BASE_KIT, attrs, { sel: ['Revenue', 'Margin'] })
      expect(fromArr.series.map(s => s.name)).toEqual(['Revenue', 'Margin'])

      const fromCsv = applyNativeViewTransforms(BASE_KIT, attrs, { sel: 'Costs, Margin' })
      expect(fromCsv.series.map(s => s.name)).toEqual(['Costs', 'Margin'])

      // Empty array hides all series explicitly
      const none = applyNativeViewTransforms(BASE_KIT, attrs, { sel: [] })
      expect(none.series).toEqual([])

      // Unset or empty string keeps all series
      const unset = applyNativeViewTransforms(BASE_KIT, attrs, { sel: '' })
      expect(unset.series.map(s => s.name)).toEqual(['Revenue', 'Costs', 'Margin'])
    })
  })

  describe('view-scale', () => {
    it('sets scale to log when requested on Raw data and forces linear when normalized', () => {
      const logOut = applyNativeViewTransforms(BASE_KIT, { 'view-scale': 'sc' }, { sc: 'Log' })
      expect(logOut.scale).toBe('log')

      const linOut = applyNativeViewTransforms(BASE_KIT, { 'view-scale': 'sc' }, { sc: 'Linear' })
      expect(linOut.scale).toBe('linear')

      // % change overrides log back to linear
      const combined = applyNativeViewTransforms(
        BASE_KIT,
        { 'view-scale': 'sc', 'view-normalize': 'norm' },
        { sc: 'Log', norm: '% change' }
      )
      expect(combined.scale).toBe('linear')
    })
  })

  it('does not mutate the input kit', () => {
    const snapshot = JSON.stringify(BASE_KIT)
    applyNativeViewTransforms(
      BASE_KIT,
      {
        'view-window': 'win',
        'view-series': 'sel',
        'view-normalize': 'norm',
        'view-smooth': 'ma',
        'view-scale': 'sc',
      },
      { win: '3M', sel: ['Revenue'], norm: 'Rebase 100', ma: 2, sc: 'Log' }
    )
    expect(JSON.stringify(BASE_KIT)).toBe(snapshot)
  })
})
