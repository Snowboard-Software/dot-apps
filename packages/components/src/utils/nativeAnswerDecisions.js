import { compileNativeAnswerChart } from './nativeAnswerChart'

// A chart mounts again whenever its card comes back: a chat scrolled back
// into view, an app tab opened again, a dashboard drawn anew. Compiling the
// largest figures takes tens of milliseconds, so the decision is kept for the
// next mount. It is keyed by the figure's JSON, the whole of what it is
// decided from: no width, theme or palette enters the compile, so an edited
// figure is a new key and is never served the decision of the one before.
// The decision shares no object with the figure it read (Plotly writes into
// the figure it draws) and nothing that draws it writes into it, so charts of
// one figure can share it.
//
// The most recently used figures are kept, up to MAX_FIGURES of them and
// MAX_BYTES of memory between them. A decision is weighed by what it holds,
// not by its figure's JSON, which says little: an 8 KB heatmap's decision
// holds 1.2 MB. Measured with forced garbage collection over the gallery and
// figures of up to 9,000 points, a decision holds 15 to 55 bytes per property
// or array element it reaches, so each one weighs SLOT_BYTES, and its key two
// bytes per character, the most a character takes.
const MAX_FIGURES = 64
const MAX_BYTES = 16e6
const SLOT_BYTES = 56
const decisions = new Map()
let bytes = 0

// The properties and array elements under a decision, a tree of plain objects
// and arrays.
function slotsOf(value) {
  if (!value || typeof value !== 'object') return 0
  let slots = 0
  if (Array.isArray(value)) for (const member of value) slots += 1 + slotsOf(member)
  else for (const key in value) slots += 1 + slotsOf(value[key])
  return slots
}

/**
 * `compileNativeAnswerChart(figure, readingStyle)`, compiled once per figure
 * and style. `json` is `JSON.stringify(figure)`; the workspace's number style
 * (`orgStore.numberStyle`) is part of the key, as a figure read in German is
 * a different chart from the same figure read in English.
 */
export function nativeAnswerDecision(json, figure, readingStyle = null) {
  const style = readingStyle?.locale || readingStyle?.separators ? readingStyle : null
  const key =
    style && typeof json === 'string' ? `${json}\u0000${style.locale || ''}\u0000${style.separators || ''}` : json
  const kept = decisions.get(key)
  if (kept) {
    decisions.delete(key)
    decisions.set(key, kept)
    return kept.decision
  }
  const decision = compileNativeAnswerChart(figure, style)
  if (typeof json !== 'string') return decision
  const weight = 2 * json.length + SLOT_BYTES * slotsOf(decision)
  if (weight > MAX_BYTES) return decision
  decisions.set(key, { decision, weight })
  bytes += weight
  for (const [key, entry] of decisions) {
    if (decisions.size <= MAX_FIGURES && bytes <= MAX_BYTES) break
    decisions.delete(key)
    bytes -= entry.weight
  }
  return decision
}
