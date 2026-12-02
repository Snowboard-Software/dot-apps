import { exportComposition, downloadComposition, exportCaptionText, shedCaption } from './exportComposition'

const CAPTIONS = 'p, .dot-scatter-footer'

/** Compose every panel, growing grid rows when complete captions need more room. */
export function facetSvg(root, { name, subtitle = '', legend = [], captions = [] }) {
  const grid = root.querySelector('.dot-facet-grid')
  if (!grid) throw new Error('No facet grid to export')
  const rect = grid.getBoundingClientRect()
  const composition = exportComposition(root, Math.max(1, Math.ceil(rect.width)))
  const offset = composition.header(name, legend, { subtitle, gap: 20 })
  const gridRows = new Map()
  for (const panel of grid.querySelectorAll('.dot-facet-panel')) {
    const box = panel.getBoundingClientRect()
    if (!gridRows.has(box.top)) gridRows.set(box.top, [])
    gridRows.get(box.top).push({ panel, box })
  }
  function caption(node, shift) {
    const box = node.getBoundingClientRect()
    if (!box.width || !box.height) return 0
    const style = getComputedStyle(node)
    const size = parseFloat(style.fontSize) || 12
    const lineHeight = Math.max(size * 1.5, parseFloat(style.lineHeight) || 0)
    const originalBottom = box.bottom ?? box.top + box.height
    const bottom = composition.caption(
      exportCaptionText(node),
      box.left - rect.left,
      box.top - rect.top + offset + shift + size,
      box.width,
      { size, lineHeight, color: style.color }
    )
    return Math.max(0, bottom - (originalBottom - rect.top + offset + shift))
  }
  // Each panel's shed labels, named by the panel, join the footnotes.
  const sheds = []
  let growth = 0
  for (const panels of gridRows.values()) {
    let rowGrowth = 0
    let headingGrowth = 0
    for (const { panel, box } of panels) {
      if (panel.classList.contains('dot-kpi-card'))
        composition.card(panel, box.left - rect.left, box.top - rect.top + offset + growth)
      const heading = panel.querySelector('.dot-facet-title')
      if (heading) {
        const bounds = heading.getBoundingClientRect()
        const end = composition.htmlText(heading, bounds.left - rect.left, bounds.top - rect.top + offset + growth)
        headingGrowth = Math.max(
          headingGrowth,
          end - ((bounds.bottom ?? bounds.top + bounds.height) - rect.top + offset + growth)
        )
      }
    }
    for (const { panel, box } of panels) {
      const svg = panel.querySelector('svg[data-chart-svg]'),
        reading = panel.querySelector('.dot-kpi-reading')
      if (svg) {
        const bounds = svg.getBoundingClientRect()
        composition.chart(svg, bounds.left - rect.left, bounds.top - rect.top + offset + growth + headingGrowth)
        const shed = shedCaption(svg)
        const name = panel.querySelector('.dot-facet-title')?.textContent.trim()
        if (shed) sheds.push(name ? `${name}: ${shed}` : shed)
      } else if (reading) {
        const bounds = reading.getBoundingClientRect()
        composition.metric(reading, bounds.left - rect.left, bounds.top - rect.top + offset + growth + headingGrowth)
      } else if (!panel.querySelector('p'))
        composition.text('No observations', box.left - rect.left, box.top - rect.top + offset + growth + 48)
      let panelGrowth = headingGrowth
      for (const node of panel.querySelectorAll(CAPTIONS)) panelGrowth += caption(node, growth + panelGrowth)
      rowGrowth = Math.max(rowGrowth, panelGrowth)
    }
    growth += rowGrowth
  }
  let bottom = rect.height + offset + growth
  let footerGrowth = 0
  for (const node of root.querySelectorAll(CAPTIONS)) {
    if (node.closest('.dot-facet-panel')) continue
    const box = node.getBoundingClientRect()
    footerGrowth += caption(node, growth + footerGrowth)
    bottom = Math.max(bottom, (box.bottom ?? box.top + box.height) - rect.top + offset + growth + footerGrowth)
  }
  for (const text of [...captions, ...sheds])
    bottom = composition.caption(text, 0, bottom + 20, rect.width, { size: 12, lineHeight: 18 })
  return composition.finish(bottom + 8)
}

export async function downloadFacets(root, options) {
  return downloadComposition(facetSvg(root, options), options.name)
}
