<template>
  <g v-if="savedGeometry" class="dot-saved-ref-line" :opacity="savedShape.opacity">
    <defs>
      <clipPath :id="savedClipId"><rect v-bind="savedGeometry.clip" /></clipPath>
    </defs>
    <line
      v-bind="savedGeometry.line"
      :clip-path="`url(#${savedClipId})`"
      :style="{ stroke: savedShape.stroke, strokeWidth: savedShape.width, strokeDasharray: savedShape.dash || 'none' }"
    />
  </g>
  <g
    v-else-if="!savedShape && geom"
    :class="[weight.class, 'dot-ref-line', { 'dot-ref-line--shed': geom.shed }]"
    :style="weight.vars"
  >
    <title v-if="title">{{ title }}</title>
    <line
      v-for="(seg, i) in geom.segments"
      :key="i"
      :x1="seg.x1"
      :y1="seg.y1"
      :x2="seg.x2"
      :y2="seg.y2"
      class="dot-ref-line-stroke"
    />
    <!-- Shed: the hairline still stands at a height the axis can be read
         against, and the pill's words are in this group's title. -->
    <template v-if="pillLabel && !geom.shed">
      <rect :x="geom.pill.x" :y="geom.pill.y" :width="geom.pill.w" :height="geom.pill.h" rx="4" class="dot-ref-pill" />
      <text
        :x="geom.pill.x + geom.pill.w / 2"
        :y="geom.pill.y + geom.pill.h / 2"
        text-anchor="middle"
        dominant-baseline="central"
        class="dot-ref-label"
      >
        <title v-if="geom.text !== pillLabel">{{ pillLabel }}</title>
        {{ geom.text }}
      </text>
    </template>
  </g>
</template>

<script setup>
  import { computed } from 'vue'
  import { useChartScales, useExtentRegistration, useAnnotationPlacement, nextChartId } from './chartContext'
  import { savedShapeGeometry, savedShapeExtent } from '@/utils/nativeAnswerShapes'
  import { refValueOffers, refCategoryOffers, cutLine } from './annotationPlacement'
  import { readingText, templateKeys, printsReading } from './annotationData'
  import { pillForms } from './textMeasure'
  import { pillBox } from './chartTypography'
  import { useComputedAnchor } from './useAnnotationReading'
  import { useAnnotationWeight } from './annotationWeight'

  /**
   * A labelled reference line: `y="1000000"` runs across the plot at a value
   * (`axis="right"` reads the right axis), `x="2025-03"` runs down it at a
   * category or period. A hairline in the foreground colour at reduced
   * opacity, dashed at its weight's own step so it never reads as one more
   * gridline, and an 11px label. A value's label stands inside the plot,
   * right-aligned just above its line and carrying the reading it marks
   * (`Average · $149.6K`), and moves along the line, or beneath it, to clear
   * the marks (`refValueOffers`), cut shorter where it must, its reading
   * whole; the axis keeps every tick and its margin. A category's label rides
   * the top of its line. Neither ever lies on the marks. The value it marks
   * is kept inside the axis, so a target above every bar is still drawn. Put
   * it inside a cartesian chart's default slot.
   *
   * `at` marks a **level the data decides** instead of one the author typed:
   * `mean`, `median`, `max`, `min`, `first` or `last` of the series `of`
   * names, an average line that is still the average after the window rolls
   * forward. `label` may place the reading itself with `{value}` (and `{x}`
   * on a category line); a value line's label that does not, and does not
   * already print it, has it added after a middle dot. What the reading is
   * over, and why it does not move with a zoom or a legend click, is
   * `annotationData.js`.
   */
  const props = defineProps({
    savedShape: { type: Object, default: null },
    x: { type: [String, Number], default: null },
    y: { type: [String, Number], default: null },
    /** A computed level: `mean` | `median` | `max` | `min` | `first` | `last`. */
    at: { type: String, default: '' },
    /** Which series the computed level is read over; a chart of one needs none. */
    of: { type: String, default: '' },
    label: { type: String, default: '' },
    axis: { type: String, default: 'left' },
    /** How loudly it speaks: `quiet` (the default here) | `normal` | `loud`. */
    weight: { type: String, default: '' },
  })
  // How loudly this line speaks (`annotationWeight.js`). A reference is the
  // ruler rather than the reading, so it defaults quiet.
  const weight = useAnnotationWeight(() => props.weight, 'ref-line')
  // The label's type, from the weight's own role: the font it is measured in
  // and the capsule that holds it, so both move together with the chart's text.
  const LABEL_H = computed(() => pillBox(weight.value.size))
  const LABEL_FONT = computed(() => weight.value.font)
  const scales = useChartScales()
  const savedClipId = nextChartId('saved-reference')
  const savedGeometry = computed(() => savedShapeGeometry(props.savedShape, scales?.value))

  const hasX = computed(() => props.x != null && props.x !== '')
  // A level the data decided, or the one the author typed.
  const reading = useComputedAnchor(scales, props, { want: 'level', literalX: () => (hasX.value ? props.x : null) })
  const resolvedY = computed(() => {
    if (props.at) return reading.anchor.value?.y ?? null
    const n = Number(props.y)
    return props.y != null && props.y !== '' && Number.isFinite(n) ? n : null
  })
  const hasY = computed(() => resolvedY.value != null)
  const provenance = computed(() => reading.provenance.value)
  // A label that asked for a reading the data cannot support prints nothing at
  // all rather than standing there with a brace in it.
  const filled = computed(() => reading.resolveLabel(props.label, { value: hasY.value ? resolvedY.value : undefined }))
  // A value's label carries its reading. In the plot it no longer stands where
  // that value's tick would, so `Average` alone leaves the reader to
  // interpolate between gridlines for the one number the line exists to mark.
  // A label that places the reading itself, or already prints it as a number
  // of its own ("95% decision threshold" at 0.95, `printsReading`), is left as
  // written.
  const words = computed(() => {
    const name = filled.value.ok ? filled.value.text : ''
    const value = hasY.value ? readingText(resolvedY.value, reading.opts.value) : ''
    const adds = name && value && !templateKeys(props.label).includes('value') && !printsReading(name, value)
    return { name, value, reading: adds ? value : '' }
  })
  const pillLabel = computed(() => [words.value.name, words.value.reading].filter(Boolean).join(' · '))
  // Where the whole label finds no clear air, a shorter form may (`pillForms`):
  // the words are cut, the reading never, since a number cut short reads as
  // another number, and a cut label carries its full text in a <title>.
  const fits = computed(() => pillForms(pillLabel.value, scales?.value?.plot?.w, LABEL_FONT.value, words.value.value))

  // The value stays in the axis.
  //
  // A reference's own value is a reading, so on the **left**, the chart's one
  // value axis, it keeps that axis even where every series is empty. A right
  // axis is different in kind: it exists because a series was measured on it,
  // and a value registered on a side nothing was measured on *creates* one,
  // ticks and margin and all, for a target nothing on the chart can be read
  // against. So there it registers nothing and draws nothing, which is the
  // rule a note and an outline already follow.
  useExtentRegistration(
    computed(() => {
      if (props.savedShape) return savedShapeExtent(props.savedShape)
      if (!hasY.value) return null
      const right = props.axis === 'right'
      if (right && !reading.reports.value) return null
      return right ? { yRight: resolvedY.value } : { y: resolvedY.value }
    })
  )

  // The hairline, and the label's offers: where it would stand, and how far
  // it may move along its line to get out of the marks' way.
  const drawn = computed(() => {
    const s = scales?.value
    if (!s || typeof s.x !== 'function' || typeof s.y !== 'function') return null
    // A computed line whose reading the chart cannot answer, no such series,
    // several series and no `of`, a series the reader took out, draws nothing.
    if (props.at && !reading.anchor.value) return null
    if (!filled.value.ok) return null
    const plot = s.plot
    const box = { widths: fits.value.map(f => f.w), h: LABEL_H.value }
    if (hasY.value) {
      const yFn = props.axis === 'right' ? s.yRight : s.y
      if (!yFn) return null
      const pos = yFn(resolvedY.value)
      if (pos == null) return null
      // A value the axis does not reach is not a height this chart has, and a
      // hairline drawn there stands outside the plot, and outside the card,
      // since the SVG does not clip. Every axis in the kit widens to hold what
      // a reference registers, so this only ever bites on the one that cannot:
      // a 100% stack's, which is the share axis and holds shares alone.
      const [vlo, vhi] = s.horizontal ? [plot.x, plot.x + plot.w] : [plot.y, plot.y + plot.h]
      if (pos < vlo - 0.5 || pos > vhi + 0.5) return null
      const line = s.horizontal
        ? { x1: pos, y1: plot.y, x2: pos, y2: plot.y + plot.h }
        : { x1: plot.x, y1: pos, x2: plot.x + plot.w, y2: pos }
      return { line, pos, offers: refValueOffers(s, { ...box, lo: pos }) }
    }
    if (!hasX.value) return null
    const pos = s.x(props.x)
    if (pos == null) return null
    const line = s.horizontal
      ? { x1: plot.x, y1: pos, x2: plot.x + plot.w, y2: pos }
      : { x1: pos, y1: plot.y, x2: pos, y2: plot.y + plot.h }
    return { line, pos, offers: refCategoryOffers(s, { ...box, pos }) }
  })

  const placed = useAnnotationPlacement(
    computed(() => {
      const d = drawn.value
      if (!d || !pillLabel.value) return null
      return [{ key: 'pill', kind: 'ref', order: d.pos, label: pillLabel.value, candidates: d.offers }]
    })
  )

  const geom = computed(() => {
    const d = drawn.value
    if (!d) return null
    if (!pillLabel.value) return { ...d.line, segments: [d.line], shed: false, pill: null }
    const at = placed('pill')
    if (at.shed) return { ...d.line, segments: [d.line], shed: true, pill: null }
    const chosen = d.offers[at.index]
    const box = chosen.box
    const pill = { ...box, x: box.x + at.dx, y: box.y + at.dy }
    // Bare text, always: a value's label stands beside its line in clear air,
    // and a category's pill rides its rule, which gives way (`cutLine`)
    // rather than the label growing a box. Neither is ever placed on the
    // marks, so neither earns a backing.
    const onRule = !!chosen.onOwnInk
    return {
      ...d.line,
      segments: cutLine(d.line, onRule ? [pill] : []),
      shed: false,
      pill,
      text: fits.value[chosen.fit].text,
    }
  })

  // The group's title: what the reading was over, and the pill's own words
  // where there was no room for the pill.
  const title = computed(() => [geom.value?.shed ? pillLabel.value : '', provenance.value].filter(Boolean).join(' '))
</script>

<style scoped>
  .dot-ref-line-stroke {
    stroke: hsl(var(--foreground, 24 10% 10%));
    stroke-opacity: var(--dot-annot-rule-o, 0.5);
    stroke-width: var(--dot-annot-line-w, 1);
    stroke-dasharray: var(--dot-annot-dash, 3 3);
    pointer-events: none;
  }
  /* The box is the label's claim on the card, always, and never filled: a
     reference's label is never placed on the marks, so it never earns a
     backing. */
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
