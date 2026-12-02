import { exportComposition, shedCaption } from './exportComposition'
import { CHART_NAME } from './chartProps'

/**
 * A chart's title and subtitle, its visible legend, its marks and its
 * footnotes, the labels it had no room for among them. A chart with nothing
 * to draw exports the message it shows instead (`data-chart-empty`), so an
 * image says what the screen says.
 */
export function figureSvg(root, { name = CHART_NAME, subtitle = '', legend = [], captions = [] } = {}) {
  const svg = root.querySelector('svg[data-chart-svg]')
  const reading = !svg && root.querySelector('.dot-kpi-reading')
  const empty = !svg && !reading && root.querySelector('[data-chart-empty]')
  const body = svg || reading?.closest('.dot-kpi-native') || reading || empty
  if (!body) throw new Error('No chart to export')
  const rect = body.getBoundingClientRect()
  const width = Math.max(1, Math.ceil(rect.width), Math.ceil(root.getBoundingClientRect().width))
  const composition = exportComposition(root, width)
  const top = composition.header(name, legend, { subtitle })
  const x = Math.max(0, (width - rect.width) / 2)
  if (svg) composition.chart(svg, x, top)
  else if (reading) composition.metric(reading, 0, top)
  else composition.htmlText(empty, x, top)
  const notes = [...captions, shedCaption(svg)].filter(Boolean)
  let y = top + rect.height + 20
  for (const caption of notes) y = composition.caption(caption, 0, y)
  return composition.finish(notes.length ? y + 4 : top + rect.height + 8)
}
