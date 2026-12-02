import { color as parseColor, hcl, hsl, rgb } from 'd3-color'
import { atLuminance, contrastRatio, DARK_CARD, darkCardLuminance } from './seriesColors'
import { ANNOTATION_WEIGHT_STEPS } from './annotationWeight'

/**
 * The ink an authored note colour draws in, in each mode.
 *
 * A saved figure's note carries the colour its author picked on a white card
 * (`#444444` is the commonest by far), and the literal drawn on a dark card
 * reads at 1.1 to 1.9:1, which is no text at all. The provenance stays as
 * written; this is how the renderer reads it:
 *
 * - **A grey** (chroma under `NEUTRAL_CHROMA`) asks for quieter text, not for
 *   a colour. It becomes the kit's own `--foreground` at the alpha that gives
 *   it, on a light card, the contrast the grey had on the ground its author
 *   read it on, so `#212121` is full ink, `#666` a quieter note, and in dark
 *   mode the token turns light while the alpha keeps the same quietness. A
 *   dark grey was read on the white card. A light one (`white` is the third
 *   commonest note ink) can only have been read on something dark, a bar or
 *   a `bgcolor` box the kit does not paint, so `white` is full ink too. No
 *   grey draws quieter than the kit's own quiet step, the one alpha measured
 *   to read on every card in both modes: a mid grey short of 4.5:1 on either
 *   ground (`#777`) asked for a quiet note, not for none. It composites on a
 *   wash or a gridline the way every annotation's ink does
 *   (`annotationWeight.js`), and it follows the theme's own warm or cool grey.
 * - **A colour** keeps its literal in light mode, where the author chose it.
 *   On a dark card it is lifted in lightness, hue held, until it reads at
 *   `MIN_CONTRAST` against the lightest card a theme paints in dark mode
 *   (`DARK_CARD`), so it reads on every darker one too.
 *
 * Returns `{ light, dark }` CSS colours (`dark` null where light mode's ink
 * already works in both), or null for no authored colour.
 */

// What an 11px label needs, WCAG AA.
const MIN_CONTRAST = 4.5
// Below this CIE LCh chroma an ink is a grey: production's greys reach about
// 4 (`#4a4c51`, `#7f7977`) and Tailwind's gray scale about 10, while the dark
// chromatic inks authors use start at 17 (`#173F35`) and 19 (`#102a43`).
const NEUTRAL_CHROMA = 12
// The light theme's `--foreground` and card, which a grey's contrast is read on.
const LIGHT_FOREGROUND = hsl(24, 0.1, 0.1).rgb()
const LIGHT_CARD = rgb(255, 255, 255)
// The ground a light grey was picked for: a dark mark or box.
const DARK_GROUND = rgb(0, 0, 0)
// The quietest a grey draws: the quiet step's alpha, measured to clear 4.5:1
// on every card in both modes.
const QUIET_INK = ANNOTATION_WEIGHT_STEPS.quiet.inkOpacity

// `ink` at `alpha` over `ground`, as the browser composites it.
const over = (ink, ground, alpha) =>
  rgb(...['r', 'g', 'b'].map(k => ink[k] * alpha + ground[k] * (1 - alpha))).formatHex()

// The alpha at which the foreground reads at `target` to 1 on a white card.
function alphaFor(target) {
  const at = alpha => contrastRatio(over(LIGHT_FOREGROUND, LIGHT_CARD, alpha), LIGHT_CARD.formatHex())
  if (at(1) <= target) return 1
  let lo = 0
  let hi = 1
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2
    if (at(mid) < target) lo = mid
    else hi = mid
  }
  return Math.round(hi * 100) / 100
}

// The least lift in lightness that clears the dark card (`DARK_CARD`), hue
// and chroma held, found by the search a series colour's lift uses
// (`atLuminance`), aimed at a text's 4.5:1 rather than a mark's 3:1.
function liftForDark(ink) {
  if (contrastRatio(ink.formatHex(), DARK_CARD) >= MIN_CONTRAST) return null
  return atLuminance([ink.r, ink.g, ink.b], darkCardLuminance(MIN_CONTRAST))
}

export function authoredInk(value) {
  const parsed = value ? parseColor(value) : null
  if (!parsed) return null
  const ink = parsed.rgb()
  const opaque = ink.copy({ opacity: 1 })
  // The ground its author read it on: whichever it contrasts with more.
  const hex = opaque.formatHex()
  const ground =
    contrastRatio(hex, DARK_GROUND.formatHex()) > contrastRatio(hex, LIGHT_CARD.formatHex()) ? DARK_GROUND : LIGHT_CARD
  // A translucent ink is read where it lands, on that ground.
  const landed = over(ink, ground, ink.opacity)
  if ((hcl(landed).c || 0) < NEUTRAL_CHROMA) {
    const alpha = Math.max(QUIET_INK, alphaFor(contrastRatio(landed, ground.formatHex())))
    return { light: `hsl(var(--foreground, 24 10% 10%) / ${alpha})`, dark: null }
  }
  return { light: value, dark: liftForDark(opaque) }
}
