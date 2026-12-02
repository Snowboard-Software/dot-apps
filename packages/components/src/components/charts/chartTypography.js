/**
 * The kit's type, resolved once: the CSS the chart *renders* with and the
 * canvas font strings it *measures* with come out of this one file.
 *
 * Font size in this kit is a layout input, not styling. Every size below is
 * handed to `measureText` to decide a left margin, whether a category label
 * fits straight or must turn 45°, whether a value fits inside its bar, where
 * a line's last values stop colliding and how much room the shell keeps past
 * the plot. Each size is *also* a `font-size` on the element that draws. Two
 * declarations of one number is how a chart comes to reserve room for 11px
 * and then draw 14px: labels clip, collide and leave the SVG. So there is one
 * table, `CHART_TEXT_ROLES`, and both sides read it, the stylesheets through
 * the `--dot-chart-*-size` custom properties `chartTextCssVars` emits, the
 * layout through the font strings `resolveChartText` builds.
 *
 * It is a **theme**, not a per-chart attribute, on purpose: a `tick-font-size`
 * on one card would let it sit at 14px beside its neighbour at 11px, which is
 * the inconsistency the kit exists to prevent. An author picks a reading size
 * for the whole workspace and the roles keep their relative weights.
 */
import { computed, inject, ref, unref, watch } from 'vue'
import { TEXT_LEVELS, DEFAULT_TEXT } from '@/config/themePresets'
import { ensureFontLoaded, fontFamilyCSS } from '@/utils/fontLoader'

/**
 * What a chart injects to learn its type: `{ level, family }`, a ref or a
 * plain object. Provided beside `chartColorPalette` by whoever renders a
 * themed surface (an app page, the app preview, an embed, the showcase); a
 * chart with no provider, chat, a spec, is level 3 in Inter, today's look.
 */
export const CHART_TEXT_KEY = 'chartTypography'

/** The family every chart measured against before typography was themable. */
const DEFAULT_FAMILY = 'Inter'

/**
 * Every role the kit prints, with its size at level 3 and its weight. The
 * scale moves them together; the numbers here are the relationship between
 * them, which is what an author is *not* asked to re-invent per card.
 */
const CHART_TEXT_ROLES = {
  /** A value axis' ticks. */
  tick: { size: 11, weight: 400 },
  /** A category label, straight or turned, and a heatmap's row and column names. */
  label: { size: 12, weight: 400 },
  /** A value axis' name (the combo's right axis). */
  axisTitle: { size: 11, weight: 600 },
  /** A reading on the chart's face: a bar's value, a point's, a cell's, a slice's share. */
  value: { size: 11, weight: 400 },
  /** A line's last value, standing past the plot in the series' own colour. */
  lastValue: { size: 11, weight: 600 },
  /** The legend's series names and their readings. */
  legend: { size: 12, weight: 400 },
  /**
   * A note's box, a highlight's pill, a reference line's or band's pill, at
   * the quiet and the middle step of `annotationWeight.js`. Regular rather
   * than semibold: an annotation is not a reading the marks printed, and a
   * whole card of semibold capsules is why six of them read as a diagram.
   */
  annotation: { size: 11, weight: 400 },
  /**
   * The same labels at the **loud** step: one rung up this same scale, on the
   * step `tooltip` and `message` stand on, so "bigger" is a move within the
   * type rather than a number somebody picked.
   */
  annotationLoud: { size: 13, weight: 600 },
  /** The donut's centre: the total, and the caption beneath it. */
  readout: { size: 20, weight: 600 },
  /** The hover card. */
  tooltip: { size: 13, weight: 400 },
  /** A collapsed band's members, listed inside the hover card. */
  tooltipRow: { size: 12, weight: 400 },
  /** What a chart says instead of drawing: "needs …", "too dense to read". */
  message: { size: 13, weight: 400 },
}

/** The weights the kit draws in, so a face can be waited on before measuring. */
const FACE_WEIGHTS = [400, 600]

/** `axisTitle` → `--dot-chart-axis-title-size`. */
const textSizeVar = role => `--dot-chart-${role.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)}-size`

/** The scale a text level stands for; anything unknown is the default. */
function textScale(level) {
  return (TEXT_LEVELS[Number(level)] || TEXT_LEVELS[DEFAULT_TEXT]).scale
}

/** A role's size in px at `scale`, rounded so CSS and canvas agree to the pixel. */
const roleSize = (role, scale) => Math.round(CHART_TEXT_ROLES[role].size * scale)

/**
 * A pixel constant that holds a line of the kit's text, an axis' height, the
 * rows a horizontal chart thins its labels to, at `scale`. At level 3 it is
 * the constant itself, so today's layout is reproduced exactly.
 */
export const scaledPx = (px, scale) => Math.round(px * scale)

/**
 * The three boxes a reading takes, from its own size. At 11px these are the
 * kit's long-standing 12 / 14 / 20, so the default scale changes nothing:
 * `inkBox` is the glyphs' own height (a label inside a bar), `lineBox` the row
 * it occupies (what the shell keeps above the plot, and the step last values
 * are pushed apart by), `pillBox` an annotation's capsule.
 */
export const inkBox = px => Math.round(px * 1.1)
export const lineBox = px => Math.round(px * 1.3)
export const pillBox = px => Math.round(px * 1.85)

/**
 * The step two labels turned 45° need between them along their own axis.
 *
 * They lie in strips at that angle, so the air between two of them is the
 * step read through it (`step × sin 45°`), and what has to fit in that air is
 * a line of the label's own type. Derived from the size for the same reason
 * every other box here is: as a bare 16px it never moved while the type grew,
 * so the room each turned label got *shrank* at Presentation until thirty
 * names read as one grey mass.
 */
export const turnedStep = px => Math.ceil(px / Math.SQRT1_2)

/**
 * The CSS custom properties the chart stylesheets read. Emitted onto a themed
 * container beside `--dot-card-padding` and friends, so an SVG's `font-size`
 * and the number `measureText` was given are the same number.
 */
export function chartTextCssVars(level) {
  const scale = textScale(level)
  const vars = {}
  for (const role of Object.keys(CHART_TEXT_ROLES)) vars[textSizeVar(role)] = `${roleSize(role, scale)}px`
  return vars
}

/**
 * The resolved type for one chart: the scale, the family stack it will draw
 * in, every role's size, and the canvas font string for each.
 *
 * The family is the theme's own (`fontFamilyCSS`, the same call that sets the
 * container's `font-family`), so what is measured is what renders, fallback
 * included. A chart whose webfont never arrives measures the fallback it is
 * about to draw in, rather than Inter's metrics under a serif.
 */
export function resolveChartText({ level, family } = {}) {
  const scale = textScale(level)
  const name = family || DEFAULT_FAMILY
  const stack = fontFamilyCSS(name)
  const size = {}
  const font = {}
  for (const [role, spec] of Object.entries(CHART_TEXT_ROLES)) {
    const px = roleSize(role, scale)
    size[role] = px
    font[role] = `${spec.weight === 400 ? '' : `${spec.weight} `}${px}px ${stack}`
  }
  return { level: Number(level) || DEFAULT_TEXT, scale, family: name, stack, size, font }
}

/** `document.fonts` where the browser has one; happy-dom and SSR do not. */
function fontSet() {
  const fonts = typeof document !== 'undefined' ? document.fonts : null
  return fonts && typeof fonts.load === 'function' ? fonts : null
}

/**
 * Resolve, and re-resolve once the family's faces have actually loaded.
 *
 * `measureText` silently falls back to a system font while the requested
 * family is still downloading, so a chart laid out before its webfont arrives
 * measures the wrong metrics and then renders the right ones, labels clip and
 * collide on first paint and look right after a reload, which is the worst
 * kind of bug to chase. So the faces are requested (`ensureFontLoaded` for the
 * app's lazy families, `document.fonts.load` for the exact weights this kit
 * draws in) and a new resolution is published when one that was not loaded
 * lands, which invalidates every measurement that read it. A face that never
 * arrives never publishes and costs nothing: the fallback in the stack is what
 * was measured and what draws.
 *
 * `document.fonts.check` is not asked first: headless Chromium answers true
 * for a family whose faces have not loaded at all, which is how server
 * exports came to measure the fallback and draw Inter 4 to 8 px past it.
 */
export function useChartTypography() {
  const injected = inject(CHART_TEXT_KEY, null)
  const faces = ref(0)

  const settings = computed(() => {
    const value = unref(injected) || {}
    return { level: value.level, family: value.family || DEFAULT_FAMILY }
  })

  watch(
    () => settings.value.family,
    family => {
      ensureFontLoaded(family)
      const fonts = fontSet()
      if (!fonts) return
      const unloaded = new Set([...fonts].filter(face => face.status !== 'loaded'))
      Promise.all(FACE_WEIGHTS.map(w => fonts.load(`${w} 16px "${family}"`).catch(() => []))).then(loaded => {
        if (loaded.flat().some(face => unloaded.has(face))) faces.value += 1
      })
    },
    { immediate: true }
  )

  return computed(() => {
    // A face that arrived invalidates every width measured without it.
    faces.value
    return resolveChartText(settings.value)
  })
}
