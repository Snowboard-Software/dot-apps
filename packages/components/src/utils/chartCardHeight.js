// The height a chart takes in an answer card, known from its figure before Plotly
// loads, so whatever holds its place (and the chart itself) never changes size.
import { HEATMAP, RIGHT_PAD, heatmapRowHeight } from '@/components/charts/chartMetrics'

// Count stacked subplot rows by distinct y-axis domain bands. Single-panel
// charts (and dual-axis combos, which share one domain) return 1; only a
// make_subplots stack/grid yields >1. Cheap, layout-only, no DOM reads.
export function subplotRowCount(chartConfig) {
  const bands = new Set()
  const addTop = top => {
    if (typeof top === 'number') bands.add(Math.round(top * 100))
  }
  // A subplot's row band lives in one of three places by type:
  //   cartesian        → layout.yaxis*.domain = [y0, y1]
  //   scene/polar/geo… → layout.<container>*.domain.y = [y0, y1]
  //   domain traces    → trace.domain.y = [y0, y1]  (indicator, pie, sunburst, …)
  const layout = chartConfig?.layout || {}
  for (const key of Object.keys(layout)) {
    const container = layout[key]
    if (!container || typeof container !== 'object') continue
    if (/^yaxis\d*$/.test(key) && Array.isArray(container.domain) && container.domain.length === 2) {
      addTop(container.domain[1])
    } else if (Array.isArray(container.domain?.y) && container.domain.y.length === 2) {
      addTop(container.domain.y[1])
    }
  }
  for (const trace of chartConfig?.data || []) {
    if (Array.isArray(trace?.domain?.y) && trace.domain.y.length === 2) {
      addTop(trace.domain.y[1])
    }
  }
  return Math.max(1, bands.size)
}

// Inline charts use a fixed height, which crams multi-panel figures into
// one slot: bottom panels clip and labels/legends collide. Give each extra
// row proportional height; single-panel charts keep the base untouched.
function inlineChartHeight(chartConfig, base) {
  const rows = subplotRowCount(chartConfig)
  if (rows <= 1) return base
  return base + Math.min(230 * (rows - 1), 690)
}

// A matrix's rows and columns: its z grid, or the distinct coordinates of
// one cell per point. Null when the figure holds no single heatmap drawn as
// rows: smoothed cells blend into an image, and cells held to the axes'
// aspect ratio (px.imshow) shrink to fit a row-high card, so both take a
// chart's. Every other heatmap keeps its rows whichever renderer draws it,
// since Plotly fills the height it is given and the placeholders, sized in
// the main bundle without the adapter, cannot know which one will.
function heatmapShape(chartConfig) {
  const traces = chartConfig?.data || []
  const trace = traces[0]
  if (traces.length !== 1 || trace?.type !== 'heatmap' || trace.zsmooth) return null
  const layout = chartConfig.layout || {}
  const axisOf = id => layout[String(id).replace(/^([xy])/, '$1axis')]
  if (axisOf(trace.xaxis || 'x')?.scaleanchor || axisOf(trace.yaxis || 'y')?.scaleanchor) return null
  const shape = String(trace.z?.shape ?? '')
    .split(',')
    .map(Number)
  if (shape.length === 2 && shape.every(n => n > 0)) return shape
  if (Array.isArray(trace.z?.[0])) return [trace.z.length, Math.max(...trace.z.map(row => row?.length || 0))]
  const distinct = values => (Array.isArray(values) ? new Set(values.map(String)).size : 0)
  return distinct(trace.y) && distinct(trace.x) ? [distinct(trace.y), distinct(trace.x)] : null
}

// The answer column (ChatComponent's 950px) less the page's and the card's
// gutters, and the row names a matrix usually keeps beside its cells.
const ANSWER_WIDTH = 950
const CARD_GUTTERS = 64
const ROW_NAMES = 80
// AnswerChart's header, a title beside its 32px tools, and padding.
const CARD_CHROME = 68
// One straight row of column labels over the cells.
const COLUMN_LABELS = 26
// A grid of a row or two still reads as a card, not a strip.
const HEATMAP_CARD_MIN = 200

// A heatmap stands at its rows' height, not a chart's: its rows as tall as its
// cells are wide at this screen's answer width, under its column labels and
// over its colour key. The card fills it exactly, rows easing to the height
// actually given, so a short grid leaves no band and a tall one no jump.
function heatmapCardHeight([rows, columns]) {
  const width = Math.min(window.innerWidth, ANSWER_WIDTH) - CARD_GUTTERS
  const cellW = (width - ROW_NAMES - RIGHT_PAD) / columns
  return Math.max(
    HEATMAP_CARD_MIN,
    Math.round(CARD_CHROME + COLUMN_LABELS + rows * heatmapRowHeight(cellW, rows) + HEATMAP.key)
  )
}

/** The height of a chart drawn in a card (not fullscreen, not sized by its container). */
export function chartCardHeight(chartConfig, { showControls = true } = {}) {
  const isMobile = window.innerWidth < 768
  if (!showControls) return isMobile ? 200 : 250
  const heatmap = heatmapShape(chartConfig)
  if (heatmap) return heatmapCardHeight(heatmap)
  return inlineChartHeight(chartConfig, isMobile ? 300 : 450)
}
