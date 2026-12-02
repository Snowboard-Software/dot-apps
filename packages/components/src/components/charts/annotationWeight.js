/**
 * How loudly an annotation speaks, one vocabulary for all seven kinds.
 *
 * Every annotation in the kit used to look the same whatever it was doing:
 * semibold text in a card-filled capsule with a full-strength border, a solid
 * lead and a filled dot. A note that is a quiet caveat looked exactly like a
 * note that is the headline, and a chart carrying six of them read as a
 * diagram rather than as a chart.
 *
 * So there are three steps, named in plain words:
 *
 * - **quiet**: marginalia. Held-back ink, a hairline at reduced opacity, a
 *   small dot, and for a `<markers>` a tick at the plot's edge instead of a
 *   rule through it. A routine reference line and a change log are this.
 * - **normal**: roughly the presence the kit had, lighter: regular weight
 *   rather than semibold, and no border on what backing it does earn.
 * - **loud**: the annotation *is* the point ("record month", "the outage").
 *   A step **up the type scale** (`annotationLoud`, the rung `tooltip` and
 *   `message` stand on, never an arbitrary px), heavier ink, a bigger dot.
 *
 * Each kind's parts answer together: the numbers below are one table, emitted
 * as CSS custom properties onto the annotation's own `<g>` so a stylesheet
 * reads them and `getComputedStyle` resolves them for the PNG export. Sizes
 * are the exception and stay where every other size in this kit lives
 * (`chartTypography.js`), read by the stylesheet through `--dot-chart-*-size`
 * and by `measureText` through the same table.
 *
 * **Every step's ink is `--foreground`, held back by its own alpha, never a
 * second colour token, and that is measured.** `--muted-foreground` is
 * comfortable on `--card` (4.74:1 at worst) and short of AA on the card a
 * dashboard actually paints: `card-style: 'filled'` is the default and sets
 * `--dot-card-bg` to `hsl(var(--muted))`, where the same ink measures
 * **4.34–4.40:1** across the five bases we ship. An alpha composites on
 * whatever is behind the glyphs, so one number is true on either card style,
 * on a wash and on a gridline alike: at 0.65 the quiet step clears 4.5:1 on
 * every one of them (4.82 at worst) and stays hopeless on a mark, which is
 * what leaves `onInk` as the whole reason a backing exists.
 *
 * **Loud is the foreground, not the accent, and that is measured too.**
 * `--primary` as 11px text on the card is 2.55:1 in Dot's light theme and
 * `--destructive` is 2.0:1 in dark, both far under the 4.5:1 an 11px label
 * needs, and `--primary` is *also* the single-series mark colour and Dot's
 * own palette slot 0 (`#E8960A`), so an accent annotation on a Dot-themed
 * chart would be drawn in a series' colour. The accent belongs to the data.
 * `ChartAnnotationWeight.spec.js` measures every one of those claims.
 */
import { computed, unref } from 'vue'
import { useChartTypography } from './chartTypography'

/** The three steps, quietest first. */
export const ANNOTATION_WEIGHTS = Object.freeze(['quiet', 'normal', 'loud'])

/**
 * What each kind says when the author says nothing.
 *
 * A reference and a change log default **quiet**: both are the ruler rather
 * than the reading, and a `<markers>` is twenty of them. A note, an outline
 * and a bracket default **normal**: each carries words or a number that is
 * the whole of what it says. **Nothing defaults loud**: a chart where every
 * annotation shouts says nothing at all.
 */
export const DEFAULT_ANNOTATION_WEIGHT = Object.freeze({
  note: 'normal',
  highlight: 'normal',
  delta: 'normal',
  'ref-line': 'quiet',
  'ref-band': 'quiet',
  trend: 'quiet',
  markers: 'quiet',
})

/**
 * The one table. Every number a weight moves, per step.
 *
 * `rule` is a reference's line standing at a value or a period, dashed at the
 * step's own `dash` so it never reads as one more gridline; `trace` the other
 * dashed lines (a fit, a moment, the level a bracket carries across); `lead`
 * the connector between a mark and its words, and a bracket's own rule and
 * caps, which must read at every step because without them there is no
 * measurement. `wash` holds a floor of 0.06 at both lower steps, it is the
 * faintest mark the kit has and below it a wash is not seen at all, which the
 * README's own "seen beats untinted" already settled.
 */
export const ANNOTATION_WEIGHT_STEPS = Object.freeze({
  quiet: Object.freeze({
    role: 'annotation',
    // The foreground at 0.65, the ink held back rather than swapped. Below
    // this it stops clearing AA on the card a dashboard paints (4.41 at 0.62
    // over a loud wash on stone light); above it, it stops reading as quieter
    // than the step above. See the file header.
    inkOpacity: 0.65,
    lineWidth: 1,
    // A quiet reference is still a reference and not furniture: at 0.25 it
    // measured 11.3 in Lab from a gridline in Dot's light theme, under the
    // kit's own 12, and read as one more gridline on the card. A dashed trace
    // holds the same alpha, it lays down a third of the ink over the same
    // distance, so anything less and a `<trend>`'s fit, whose only mark *is*
    // that line, disappears under the marks it is drawn beneath.
    ruleOpacity: 0.3,
    traceOpacity: 0.3,
    leadOpacity: 0.45,
    dash: '2 4',
    dotR: 1.5,
    washOpacity: 0.06,
    edgeOpacity: 0.16,
    outlineWidth: 1,
    outlineOpacity: 0.45,
    /** A `<markers>` moment: a tick at the plot's own edge, not a rule through it. */
    tick: true,
  }),
  normal: Object.freeze({
    role: 'annotation',
    inkOpacity: 1,
    lineWidth: 1,
    ruleOpacity: 0.5,
    traceOpacity: 0.4,
    leadOpacity: 0.7,
    dash: '3 3',
    dotR: 2.5,
    washOpacity: 0.06,
    edgeOpacity: 0.25,
    outlineWidth: 1.5,
    outlineOpacity: 0.75,
    tick: false,
  }),
  loud: Object.freeze({
    role: 'annotationLoud',
    inkOpacity: 1,
    lineWidth: 1.5,
    ruleOpacity: 0.8,
    traceOpacity: 0.65,
    leadOpacity: 1,
    dash: '5 3',
    dotR: 3.5,
    washOpacity: 0.1,
    edgeOpacity: 0.45,
    outlineWidth: 2,
    outlineOpacity: 1,
    tick: false,
  }),
})

/** How far a quiet `<markers>` tick reaches into the plot, as a line of its own type. */
const MARKER_TICK = size => Math.round(size * 1.3)

/**
 * Does this label need the card behind it?
 *
 * **The backing is earned, never default.** A capsule with a border is drawn
 * ink hiding drawn ink, and on a card carrying six annotations it is most of
 * what the reader sees. So a label is words on the card wherever the card is
 * what it stands on, and takes a backing in exactly two cases, both of them
 * *something is drawn under these glyphs*, measured rather than tasted
 * (`ChartAnnotationWeight.spec.js`):
 *
 * - **It lies on the marks.** The ink on the worst slot of Dot's own palette
 *   measures 1.56–2.28:1 at every step, against the 4.5:1 an 11px label needs.
 *   The placement pass answers this one (`onInk`), read from where the box
 *   ended up rather than where it asked to go.
 * - **It lies on its own annotation's ink**: a `<highlight>`'s pill rides its
 *   outline's edge. The marks-only test cannot see that, so the candidate says
 *   so itself (`onOwnInk`). A `<ref-line>`'s category pill is the exception
 *   that proves it: there the **rule gives way instead**, cut at the pill, and
 *   an annotation whose own ink has already stood down never asks for a box on
 *   top of the cut, two marks where one would do.
 *
 * There was a third clause, "the quiet step, anywhere inside the plot", and
 * it is gone. It was a proxy for ink that *might* be under the box, written
 * when the quiet ink was `--muted-foreground` and fell short of AA over a wash
 * (4.17) and a gridline (3.78). The ink is now `--foreground` at 0.65, which
 * composites on whatever it stands on and clears 4.5:1 on every one of them
 * (4.82 at worst), so the clause backed labels that were already readable: it
 * drew a box over clear air for eleven of the twelve backed pills on the
 * showcase, and gave a `<ref-line>`'s category pill a capsule *and* a cut rule.
 */
export function backingEarned({ onInk = false, onOwnInk = false } = {}) {
  return !!(onInk || onOwnInk)
}

/** The word, or this kind's own default; anything unknown is that default too. */
export function resolveAnnotationWeight(value, kind) {
  const word = String(value || '').toLowerCase()
  if (ANNOTATION_WEIGHTS.includes(word)) return word
  return DEFAULT_ANNOTATION_WEIGHT[kind] || 'normal'
}

/**
 * The custom properties one weight emits. Read by the annotation stylesheets,
 * so there is one table rather than seven copies of these numbers, and
 * resolved by `getComputedStyle`, so the PNG carries them too.
 */
export function annotationWeightVars(step) {
  return {
    // One ink at three strengths. The alpha is what makes the measurement
    // portable: it composites on the card, on a wash and on a gridline alike.
    '--dot-annot-ink': `hsl(var(--foreground, 24 10% 10%) / ${step.inkOpacity})`,
    '--dot-annot-line-w': String(step.lineWidth),
    '--dot-annot-rule-o': String(step.ruleOpacity),
    '--dot-annot-trace-o': String(step.traceOpacity),
    '--dot-annot-lead-o': String(step.leadOpacity),
    '--dot-annot-dash': step.dash,
    '--dot-annot-wash-o': String(step.washOpacity),
    '--dot-annot-edge-o': String(step.edgeOpacity),
    '--dot-annot-outline-w': String(step.outlineWidth),
    '--dot-annot-outline-o': String(step.outlineOpacity),
  }
}

/**
 * One annotation's resolved weight: the step's numbers, the type role it
 * prints in (so `measureText` and the stylesheet agree), the class its `<g>`
 * carries and the custom properties that class reads.
 *
 * `weight` is a getter or a ref; `kind` is the markup's own tag name, which is
 * what decides the default.
 */
export function useAnnotationWeight(weight, kind) {
  const chartText = useChartTypography()
  return computed(() => {
    const name = resolveAnnotationWeight(unref(typeof weight === 'function' ? weight() : weight), kind)
    const step = ANNOTATION_WEIGHT_STEPS[name]
    const type = chartText.value
    return {
      ...step,
      name,
      size: type.size[step.role],
      font: type.font[step.role],
      tickLen: MARKER_TICK(type.size.annotation),
      class: `dot-annot dot-annot--${name}`,
      vars: annotationWeightVars(step),
    }
  })
}
