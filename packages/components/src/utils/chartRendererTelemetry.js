// Which renderer drew a saved chart figure, and why one fell back to Plotly.
//
// The native rate and its top fallback reasons are otherwise visible only in
// an offline replay: a runtime refusal (a tooltip that cannot fit, say)
// depends on the viewer's own screen, so the browser is the one place that
// sees it. One event per figure and decision, so a chat reopened ten times
// counts once.
import { ANALYTICS_EVENTS, isDevelopmentHost, track } from './analytics'

// A native draw is the common case and needs only a rate, so a tenth of them
// are sent; every fallback is, since its reason is what the event is for.
const NATIVE_SAMPLE_RATE = 0.1
// Widths in 160px bands (a phone is 320, a half-width card 480 or 640),
// with everything from 1280 up in one.
const WIDTH_BAND = 160
const WIDEST_BAND = 1280

const reported = new Set()

// FNV-1a: a figure is remembered by a 32-bit digest rather than its JSON, which
// can run to megabytes. A collision costs one event.
function digest(text) {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193)
  return (hash >>> 0).toString(36)
}

function widthBucket(width) {
  if (!(width > 0)) return null
  return Math.min(WIDEST_BAND, Math.floor(width / WIDTH_BAND) * WIDTH_BAND)
}

/**
 * Send one `chart_renderer` event for this figure at this stage ('compile',
 * the compiler's decision; 'runtime', a native chart that refused or threw
 * once drawn), unless this page has already sent it. Codes, paths and trace
 * types only: a diagnostic's message can quote a series name, so it stays out.
 * `width` is read only when the event is sent.
 */
export function reportChartRenderer({ figureKey, figure, decision, stage, surface, historical, width }) {
  try {
    if (!figure || !decision || isDevelopmentHost()) return
    const key = `${digest(figureKey)}:${stage}`
    if (reported.has(key)) return
    reported.add(key)
    const native = decision.renderer === 'native'
    if (native && Math.random() >= NATIVE_SAMPLE_RATE) return
    const first = decision.diagnostics?.[0]
    const types = (Array.isArray(figure?.data) ? figure.data : []).map(trace => String(trace?.type || 'scatter'))
    track(ANALYTICS_EVENTS.CHART_RENDERER, {
      renderer: decision.renderer,
      stage,
      code: first?.code ?? null,
      path: first?.path ?? null,
      contract_version: decision.contractVersion ?? null,
      trace_types: [...new Set(types)].sort(),
      surface,
      width_bucket: widthBucket(width?.()),
      historical: !!historical,
      sample_rate: native ? NATIVE_SAMPLE_RATE : 1,
    })
  } catch {
    // Telemetry never stands between a viewer and their chart.
  }
}
