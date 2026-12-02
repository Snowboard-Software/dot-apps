import { getAppName } from '@/utils/appBranding'

/**
 * Whether a served build may run its author scripts (ENG-1793).
 *
 * The render check stamps `render_verdict` on the build record when a real
 * browser found the app's own <script> never yields — a MutationObserver that
 * writes the attribute it observes, a busy loop, an endless timer chain. Such a
 * build still serves its shell, but no surface may execute its scripts: every
 * viewer's tab would hang the same way. The verdict rides on `app.build`, which
 * every runtime payload (preview stream, app page, embed) already carries.
 *
 * A build can also carry `suspect` — the one script shape that cannot yield,
 * recognised in the source before any browser runs it. Same pause, softer
 * words, and the probe replaces it either way within the minute.
 */
export function scriptGateFor(app) {
  const verdict = app?.build?.manifest?.render_verdict
  // `suspect` is the source's own text, not a browser's answer: one script
  // shape (a MutationObserver that writes the attribute it watches) cannot
  // yield, and the first viewer must not be the one who proves it. The probe
  // that follows replaces it either way.
  if (verdict?.status === 'suspect') {
    return {
      blocked: true,
      message: `Scripts paused while ${getAppName()} checks this app.`,
    }
  }
  if (verdict?.status !== 'unresponsive') return { blocked: false, message: '' }
  const where = verdict.phase ? `after ${verdict.phase}` : 'while loading'
  return {
    blocked: true,
    message: `Scripts paused: a script stopped responding ${where}. Ask ${getAppName()} to fix it.`,
  }
}

/** The gate as AppNoticeLine items: one line while scripts are paused, none otherwise. */
export function scriptGateNotices(gate) {
  return gate?.blocked ? [{ text: gate.message, test: 'scripts-paused' }] : []
}
