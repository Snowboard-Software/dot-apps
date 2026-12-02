<template>
  <g v-if="savedGeometry" class="dot-saved-ref-band" :opacity="savedShape.opacity">
    <defs>
      <clipPath :id="savedClipId"><rect v-bind="savedGeometry.clip" /></clipPath>
    </defs>
    <rect
      v-bind="savedGeometry.rect"
      :clip-path="`url(#${savedClipId})`"
      :style="{
        stroke: savedShape.stroke,
        strokeWidth: savedShape.width,
        strokeDasharray: savedShape.dash || 'none',
        fill: savedShape.fill,
      }"
    />
  </g>
  <g
    v-else-if="!savedShape && geom"
    :class="[weight.class, 'dot-ref-band', { 'dot-ref-band--shed': geom.shed }]"
    :style="weight.vars"
  >
    <!-- Shed: the wash and its edges still mark the range, and the words are
         here, on the band itself. -->
    <title v-if="geom.shed">{{ label }}</title>
    <rect :x="geom.x" :y="geom.y" :width="geom.w" :height="geom.h" class="dot-ref-band-fill" />
    <line :x1="geom.e1.x1" :y1="geom.e1.y1" :x2="geom.e1.x2" :y2="geom.e1.y2" class="dot-ref-band-edge" />
    <line :x1="geom.e2.x1" :y1="geom.e2.y1" :x2="geom.e2.x2" :y2="geom.e2.y2" class="dot-ref-band-edge" />
    <template v-if="geom.pill">
      <rect :x="geom.pill.x" :y="geom.pill.y" :width="geom.pill.w" :height="geom.pill.h" rx="4" class="dot-ref-pill" />
      <text
        :x="geom.pill.x + geom.pill.w / 2"
        :y="geom.pill.y + geom.pill.h / 2"
        text-anchor="middle"
        dominant-baseline="central"
        class="dot-ref-label"
      >
        <title v-if="geom.text !== label">{{ label }}</title>
        {{ geom.text }}
      </text>
    </template>
  </g>
</template>

<script setup>
  import { computed } from 'vue'
  import {
    useChartScales,
    useExtentRegistration,
    useAnnotationPlacement,
    visibleXSpan,
    nextChartId,
  } from './chartContext'
  import { savedShapeGeometry, savedShapeExtent } from '@/utils/nativeAnswerShapes'
  import { refValueOffers, refCategoryOffers } from './annotationPlacement'
  import { sideReports } from './annotationData'
  import { pillForms } from './textMeasure'
  import { pillBox } from './chartTypography'
  import { useAnnotationWeight } from './annotationWeight'

  /**
   * A labelled band between two values (`y1`/`y2`, a target range) or two
   * categories or periods (`x1`/`x2`, an outage, a campaign). A faint
   * foreground wash with hairline edges; the label an 11px pill riding the
   * band's top for categories, and for values standing inside the plot where
   * `RefLine`'s does: in the band's own wash at its far end when the words
   * fit there, else just past one of its edges, clear of the marks either way
   * and cut shorter where it must (`refValueOffers`). Categories cover their whole bars; a band partly outside
   * a zoom is clipped to what is visible, and one wholly outside it is not
   * drawn, a sliver at the plot's edge would claim a period nobody can see.
   * Put it inside a cartesian chart's default slot.
   */
  const props = defineProps({
    savedShape: { type: Object, default: null },
    x1: { type: [String, Number], default: null },
    x2: { type: [String, Number], default: null },
    y1: { type: [String, Number], default: null },
    y2: { type: [String, Number], default: null },
    label: { type: String, default: '' },
    axis: { type: String, default: 'left' },
    /** How loudly it speaks: `quiet` (the default here) | `normal` | `loud`. */
    weight: { type: String, default: '' },
  })
  // How loudly this band speaks (`annotationWeight.js`). A target range is
  // context rather than a reading, so it defaults quiet, and the wash keeps
  // the kit's 0.06 floor at both lower steps, since below it nothing is seen.
  const weight = useAnnotationWeight(() => props.weight, 'ref-band')
  // The label's type, from the weight's own role: the font it is measured in
  // and the capsule that holds it, so both move together with the chart's text.
  const LABEL_H = computed(() => pillBox(weight.value.size))
  const LABEL_FONT = computed(() => weight.value.font)
  const scales = useChartScales()
  const savedClipId = nextChartId('saved-reference')
  const savedGeometry = computed(() => savedShapeGeometry(props.savedShape, scales?.value))
  const isNum = v => v != null && v !== '' && Number.isFinite(Number(v))
  const given = v => v != null && v !== ''

  const hasY = computed(() => isNum(props.y1) && isNum(props.y2))
  const hasX = computed(() => given(props.x1) && given(props.x2))
  // Where the whole label finds no clear air, a shorter form may (`pillForms`),
  // and a cut label carries its full text in a <title>.
  const fits = computed(() => pillForms(props.label, scales?.value?.plot?.w, LABEL_FONT.value))

  // The values stay in the axis.
  //
  // A reference's own range is a reading, so on the **left**, the chart's one
  // value axis, it keeps that axis even where every series is empty. A right
  // axis is different in kind: it exists because a series was measured on it,
  // and a range registered on a side nothing was measured on *creates* one,
  // ticks and margin and all, for a band nothing on the chart can be read
  // against. So there it registers nothing and draws nothing, which is the
  // rule a note and an outline already follow.
  useExtentRegistration(
    computed(() => {
      if (props.savedShape) return savedShapeExtent(props.savedShape)
      if (!hasY.value) return null
      const right = props.axis === 'right'
      if (right && !sideReports(scales?.value?.data, 'right')) return null
      const lo = Math.min(Number(props.y1), Number(props.y2))
      const hi = Math.max(Number(props.y1), Number(props.y2))
      return right ? { yRight: [lo, hi] } : { y: [lo, hi] }
    })
  )

  // The band's extent along the axis it spans, in that axis' pixels.
  const span = computed(() => {
    const s = scales?.value
    if (!s || typeof s.x !== 'function' || typeof s.y !== 'function') return null
    if (hasY.value) {
      const yFn = props.axis === 'right' ? s.yRight : s.y
      if (!yFn) return null
      const a = yFn(Number(props.y1))
      const b = yFn(Number(props.y2))
      if (a == null || b == null) return null
      // Clipped to the plot for the same reason `RefLine` refuses a value the
      // axis does not reach: a wash outside the plot is ink outside the card.
      const [vlo, vhi] = s.horizontal ? [s.plot.x, s.plot.x + s.plot.w] : [s.plot.y, s.plot.y + s.plot.h]
      const lo = Math.max(vlo, Math.min(a, b))
      const hi = Math.min(vhi, Math.max(a, b))
      return hi > lo ? { lo, hi, alongValueAxis: true } : null
    }
    if (!hasX.value) return null
    const span = visibleXSpan(s, props.x1, props.x2)
    return span ? { ...span, alongValueAxis: false } : null
  })

  // The wash and its edges, and the label's offers: the ones `RefLine` makes,
  // so a band and a line never disagree about where a label belongs.
  const drawn = computed(() => {
    const s = scales?.value
    const sp = span.value
    if (!s || !sp) return null
    const plot = s.plot
    const mid = (sp.lo + sp.hi) / 2
    const box = { widths: fits.value.map(f => f.w), h: LABEL_H.value }
    const offers = sp.alongValueAxis
      ? refValueOffers(s, { ...box, lo: sp.lo, hi: sp.hi })
      : refCategoryOffers(s, { ...box, pos: mid })
    // A band across the value axis lies flat in a vertical chart and stands
    // up in a horizontal one; a category band does the opposite.
    const upright = sp.alongValueAxis ? !!s.horizontal : !s.horizontal
    if (upright) {
      return {
        mid,
        offers,
        band: {
          x: sp.lo,
          y: plot.y,
          w: sp.hi - sp.lo,
          h: plot.h,
          e1: { x1: sp.lo, y1: plot.y, x2: sp.lo, y2: plot.y + plot.h },
          e2: { x1: sp.hi, y1: plot.y, x2: sp.hi, y2: plot.y + plot.h },
        },
      }
    }
    return {
      mid,
      offers,
      band: {
        x: plot.x,
        y: sp.lo,
        w: plot.w,
        h: sp.hi - sp.lo,
        e1: { x1: plot.x, y1: sp.lo, x2: plot.x + plot.w, y2: sp.lo },
        e2: { x1: plot.x, y1: sp.hi, x2: plot.x + plot.w, y2: sp.hi },
      },
    }
  })

  const placed = useAnnotationPlacement(
    computed(() => {
      const d = drawn.value
      if (!d || !props.label) return null
      return [{ key: 'pill', kind: 'ref', order: d.mid, label: props.label, candidates: d.offers }]
    })
  )

  const geom = computed(() => {
    const d = drawn.value
    if (!d) return null
    if (!props.label) return { ...d.band, shed: false, pill: null }
    const at = placed('pill')
    if (at.shed) return { ...d.band, shed: true, pill: null }
    const chosen = d.offers[at.index]
    // Bare text: a label stands on its own band's wash or the card beside it,
    // and the ink measures 4.99:1 on a wash at the quietest step and 15.5:1
    // above it, text reads across a wash. It is never placed on the marks, so
    // it never earns a backing.
    const pill = { ...chosen.box, x: chosen.box.x + at.dx, y: chosen.box.y + at.dy }
    return { ...d.band, shed: false, pill, text: fits.value[chosen.fit].text }
  })
</script>

<style scoped>
  .dot-ref-band-fill {
    fill: hsl(var(--foreground, 24 10% 10%));
    fill-opacity: var(--dot-annot-wash-o, 0.06);
    pointer-events: none;
  }
  .dot-ref-band-edge {
    stroke: hsl(var(--foreground, 24 10% 10%));
    stroke-opacity: var(--dot-annot-edge-o, 0.25);
    stroke-width: var(--dot-annot-line-w, 1);
    pointer-events: none;
  }
  /* The box is the label's claim, and never filled: a reference's label is
     never placed on the marks, so it never earns a backing. */
  .dot-ref-pill {
    fill: none;
    pointer-events: none;
  }
  .dot-ref-label {
    font-size: var(--dot-chart-annotation-size, 11px);
    font-weight: 400;
    fill: var(--dot-annot-ink, hsl(var(--foreground, 24 10% 10%)));
    pointer-events: none;
  }
  .dot-annot--loud .dot-ref-label {
    font-size: var(--dot-chart-annotation-loud-size, 13px);
    font-weight: 600;
  }
</style>
