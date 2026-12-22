import { describe, expect, it } from 'vitest'
import { tickDensityPatch, tickListPatch } from '@/utils/chartLegibility'

// 6px per character: deterministic in place of canvas text metrics.
const measure = text => String(text).length * 6

describe('tickDensityPatch on straight category names', () => {
  // Twelve months ('2025-06' to '2026-05') on a category axis `length` px wide, every one labelled.
  function months(length, tickangle, nticks) {
    const names = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(2025, 5 + i, 1)).toISOString().slice(0, 7))
    return {
      xaxis: {
        type: 'category',
        tickangle,
        showticklabels: true,
        _length: length,
        _vals: names.map((text, x) => ({ x, text })),
        _input: nticks ? { nticks } : {},
        l2p: x => ((x + 0.5) / names.length) * length,
      },
    }
  }

  it('thins names the figure keeps straight, which Plotly would print over each other', () => {
    // A 300 px plot: 42 px names 25 px apart. Five ticks keep each 52 px clear.
    expect(tickDensityPatch(months(300, 0), measure)).toEqual({ 'xaxis.nticks': 5 })
    // Wide again: room for 17 ticks, so every one of the twelve names comes back.
    expect(tickDensityPatch(months(900, 0, 5), measure)).toEqual({ 'xaxis.nticks': 17 })
    // Names Plotly may turn are left to it.
    expect(tickDensityPatch(months(300, 'auto'), measure)).toEqual({})
  })
})

describe('tickListPatch', () => {
  // A straight axis listing its own 21 ticks, each named in six letters as "Jan 25"
  // is, drawn `length` px wide; `drawnCount` ticks of the list are drawn now.
  const labels = Array.from({ length: 21 }, (_, i) => `M${String(i).padStart(2, '0')} 25`)
  const layout = {
    xaxis: { tickmode: 'array', tickangle: 0, tickvals: labels.map((_, i) => i * 10), ticktext: labels },
  }
  function drawn(length, drawnCount = labels.length, tickangle = 0) {
    return {
      xaxis: {
        type: 'linear',
        tickmode: 'array',
        tickangle,
        showticklabels: true,
        tickvals: layout.xaxis.tickvals.slice(0, drawnCount),
        _length: length,
        _vals: [],
        d2l: v => v,
        l2p: x => (x / 200) * length,
      },
    }
  }

  it('keeps every few of its own ticks while they would touch, and the whole list once they fit', () => {
    // 21 names, 46 px with their gap, 15 px apart: every 4th stands clear.
    const thinned = tickListPatch(drawn(300), layout, measure)
    expect(thinned['xaxis.tickvals']).toEqual([0, 40, 80, 120, 160, 200])
    expect(thinned['xaxis.ticktext']).toEqual(['M00 25', 'M04 25', 'M08 25', 'M12 25', 'M16 25', 'M20 25'])
    // Drawn thinned on a chart wide enough for all of them: the list comes back.
    expect(tickListPatch(drawn(1200, 6), layout, measure)).toEqual({
      'xaxis.tickvals': layout.xaxis.tickvals,
      'xaxis.ticktext': labels,
    })
    // Already whole and fitting, or free to turn: nothing to do.
    expect(tickListPatch(drawn(1200), layout, measure)).toEqual({})
    expect(tickListPatch(drawn(300, 21, 'auto'), layout, measure)).toEqual({})
  })
})
