<template>
  <g
    v-if="geom"
    :class="[weight.class, 'dot-chart-delta', { 'dot-chart-delta--shed': geom.shed }]"
    :style="weight.vars"
  >
    <title>{{ geom.title }}</title>
    <line v-bind="geom.carry" class="dot-delta-carry" />
    <line v-bind="geom.rule" class="dot-delta-rule" />
    <line v-bind="geom.cap1" class="dot-delta-cap" />
    <line v-bind="geom.cap2" class="dot-delta-cap" />
    <!-- A bracket's reading is bare text and prints on the marks rather than
         losing its number, which is the one place in the kit a label lands on
         ink on purpose, so that is the one place it takes the card with it. -->
    <rect v-if="geom.backing" v-bind="geom.backing" rx="3" class="dot-delta-backing" />
    <!-- Shed: the bracket still spans the two points, and its reading, which
         is the measurement, is in this group's title. -->
    <text
      v-if="!geom.shed"
      :x="geom.lx"
      :y="geom.ly"
      :text-anchor="geom.anchor"
      dominant-baseline="central"
      class="dot-delta-label"
    >
      <title v-if="geom.fitted !== geom.label">{{ geom.label }}</title>
      {{ geom.fitted }}
    </text>
  </g>
</template>

<script setup>
  import { computed } from 'vue'
  import { useChartScales, useAnnotationPlacement } from './chartContext'
  import { measureText, fitLabel } from './textMeasure'
  import { lineBox } from './chartTypography'
  import { useComputedAnchor } from './useAnnotationReading'
  import { useAnnotationWeight, backingEarned } from './annotationWeight'
  import {
    resolveSeries,
    deltaBetween,
    fillTemplate,
    readingText,
    signedText,
    changeText,
    xText,
  } from './annotationData'

  /**
   * From one point to another: how much and what percent, the measure a
   * dashboard wants and could not say before, since neither end of it is a
   * number the author knows.
   *
   * Drawn the way Tufte would: the earlier level carried across on a dashed
   * hairline, a light rule between the two values at the later point with a
   * cap at each end, and the reading beside it in plain type. No box, no
   * arrowhead, no fill, the bracket is the measurement and the reading is the
   * number.
   *
   * `from` and `to` are a category or period the series reported, or one of
   * `first` | `last` | `max` | `min`, which the data resolves. `of` names the
   * series (a chart of one needs none). `label` defaults to the change and its
   * percent, and may be written with `{delta}`, `{percent}`, `{value}`,
   * `{from}` and `{to}`. A base of zero has no percent at all rather than an
   * infinity nobody reported. Put it inside a cartesian chart's default slot.
   */
  const props = defineProps({
    from: { type: [String, Number], default: null },
    to: { type: [String, Number], default: null },
    /** Which series the change is read on; a chart of one drawn series needs none. */
    of: { type: String, default: '' },
    label: { type: String, default: '' },
    /** Which value axis the two points are read on: the left, or a combo's right. */
    axis: { type: String, default: 'left' },
    /** How loudly it speaks: `quiet` | `normal` (the default here) | `loud`. */
    weight: { type: String, default: '' },
  })
  // How loudly this bracket speaks (`annotationWeight.js`). Its number is the
  // measurement, so it defaults to the middle step.
  const weight = useAnnotationWeight(() => props.weight, 'delta')
  const LABEL_FONT = computed(() => weight.value.font)
  const LABEL_H = computed(() => lineBox(weight.value.size))
  const LABEL_MAX_W = 200
  // The cap at each end of the rule, and the air between the rule and its reading.
  const CAP = 4
  const GAP = 8
  // The air the reading keeps on each side of its own ink. A pill carries its
  // padding inside its box and the placement pass only has to keep boxes
  // apart; this reading is bare text, so without its own air it lands four
  // pixels from a bar's value label and the two run together into one string
  // (`€940K+€2.3M`). The box it claims is wider than the words by this much
  // either side; the words stay where the offer put them.
  const AIR = 7
  // How many rows a horizontal chart's reading may step to find clear air.
  // **One**, and the reason is what a reader sees: every row down the plot
  // carries that bar's own value label, so a reading three rows away printed
  // `€720K  +€2.3M (+1,671%)` and read as one row's two numbers. Nothing ties
  // it back, a bracket has no lead, and a hairline across three rows of bars
  // would be more ink than the measurement. Past the row next door the text
  // prints on the marks instead, which is what a bracket does rather than
  // lose its number.
  const ROW_REACH = 1
  const scales = useChartScales()
  const reading = useComputedAnchor(scales, props, { want: 'point' })
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi))

  const drawn = computed(() => {
    const s = scales?.value
    if (!s || typeof s.x !== 'function' || typeof s.y !== 'function') return null
    if (props.from == null || props.from === '' || props.to == null || props.to === '') return null
    const data = reading.data.value
    const series = resolveSeries(reading.sided.value, props.of)
    if (!series) return null
    const d = deltaBetween(series, props.from, props.to, { timeX: !!data?.timeX })
    if (!d) return null
    const yFn = props.axis === 'right' ? s.yRight : s.y
    if (!yFn) return null
    // Both ends must be on screen: half a bracket measures nothing. The rule
    // stands in the lane the series was drawn in, which on grouped bars is
    // that series' own bar and not the seam between two of them.
    const lane = v => (typeof s.seriesX === 'function' ? s.seriesX(series.key, v) : s.x(v))
    const c1 = lane(d.from.x)
    const c2 = lane(d.to.x)
    if (c1 == null || c2 == null) return null
    // The two ends are the two **readings**, on the axis' own scale, never the
    // heights the segments were drawn at. A bracket is a ruler: the rule's
    // length has to be the number beside it, and on a stack the top of a
    // series' segment moves with everything beneath it. (A `<note>` is the
    // other way round, because it points at a thing rather than measuring
    // one; see the README.) On a 100% stack the readings are the shares the
    // axis is already in, so the ruler is to scale there too.
    const v1 = yFn(d.from.y)
    const v2 = yFn(d.to.y)
    if (v1 == null || v2 == null) return null

    const opts = reading.opts.value
    const percentText = d.percent == null ? null : signedText(d.percent, { fmt: 'percent-unit' })
    // The change is in the axis' own reading, and in percentage **points**
    // where that reading is itself a percentage, so the two numbers beside
    // each other are never two meanings of one symbol.
    const amountText = changeText(d.change, opts)
    // With no label of its own the bracket reads as the change and its
    // percent, and as the change alone where there is no honest percent.
    const filled = props.label
      ? fillTemplate(props.label, {
          delta: amountText,
          percent: percentText,
          value: readingText(d.to.y, opts),
          from: xText(d.from.x, data || {}),
          to: xText(d.to.x, data || {}),
        })
      : { text: percentText ? `${amountText} (${percentText})` : amountText, ok: amountText != null }
    if (!filled.ok) return null
    const fitted = fitLabel(filled.text, LABEL_MAX_W, LABEL_FONT.value)
    const lw = Math.ceil(measureText(fitted, LABEL_FONT.value))
    // What it claims: the words plus their air.
    const bw = lw + 2 * AIR
    const plot = s.plot

    const h = LABEL_H.value
    // The reading's own offers: beside the rule on one side, then the other,
    // each sliding along the axis it is free on and clear of the marks, since
    // a number lying on the line it measures is the one place it must not be.
    if (s.horizontal) {
      // Categories run down the plot: the rule lies along the later row,
      // between the two values, and the reading stands above it.
      const mid = clamp((v1 + v2) / 2, plot.x + bw / 2, plot.x + plot.w - bw / 2)
      const slide = { axis: 'x', lo: plot.x, hi: plot.x + plot.w - bw }
      // A nudge of its own height keeps the reading inside the bar's own row
      // whenever that row is taller than about 24px, which is every normal
      // height, and sliding along x cannot save it either, since the bar it
      // measures to is the longest one on the chart and the shorter rows'
      // own value labels sit in the air past their ends. So the nearby rows
      // are offered too, nearest first: a reading steps to the next row the
      // way an upright one steps to the other side of its rule.
      const step = Number.isFinite(s.bandStep) && s.bandStep > 0 ? s.bandStep : (GAP + CAP) * 2
      const rows = []
      for (let k = 1; k <= ROW_REACH; k += 1) rows.push(c2 - k * step, c2 + k * step)
      const spots = [c2 - GAP - CAP, c2 + GAP + CAP, ...rows].map(centre => ({
        x: mid - bw / 2,
        y: rowAt(plot, centre, h),
      }))
      return {
        provenance: provenanceFor(series, d, data),
        carry: { x1: v1, y1: c1, x2: v1, y2: c2 },
        rule: { x1: v1, y1: c2, x2: v2, y2: c2 },
        cap1: { x1: v1, y1: c2 - CAP, x2: v1, y2: c2 + CAP },
        cap2: { x1: v2, y1: c2 - CAP, x2: v2, y2: c2 + CAP },
        anchor: 'middle',
        label: filled.text,
        fitted,
        offers: offersFor(spots, { w: bw, h, slide }, 2),
      }
    }
    // Upright: the rule stands at the later point, spanning the two values,
    // with the reading beside it, flipped to the other side where the plot's
    // edge leaves it no room, so it never leaves the chart.
    const right = c2 + GAP + bw <= plot.x + plot.w
    const y = rowAt(plot, (v1 + v2) / 2, h)
    const slide = { axis: 'y', lo: plot.y, hi: plot.y + plot.h - h }
    // The box carries the air; the words still start `GAP` from the rule.
    const sides = [
      { x: c2 + GAP - AIR, anchor: 'start' },
      { x: c2 - GAP - lw - AIR, anchor: 'end' },
    ]
    if (!right) sides.reverse()
    return {
      provenance: provenanceFor(series, d, data),
      carry: { x1: c1, y1: v1, x2: c2, y2: v1 },
      rule: { x1: c2, y1: v1, x2: c2, y2: v2 },
      cap1: { x1: c2 - CAP, y1: v1, x2: c2 + CAP, y2: v1 },
      cap2: { x1: c2 - CAP, y1: v2, x2: c2 + CAP, y2: v2 },
      label: filled.text,
      fitted,
      offers: offersFor(
        sides.map(side => ({ x: side.x, y, anchor: side.anchor })),
        { w: bw, h, slide }
      ),
    }
  })

  // A row inside the plot, so a reading beside a bracket never leaves it.
  const rowAt = (plot, centre, h) => clamp(centre - h / 2, plot.y, plot.y + plot.h - h)
  // Each side twice: clear of the marks first, and then the same sides again
  // without that condition. A bracket with no number measures nothing, and
  // bare text hides no bar the way an opaque box would, so this reading is the
  // one label in the kit that would rather stand on the marks than go.
  const offersFor = (spots, { w, h, slide }, lastResort = spots.length) => [
    ...spots.map(spot => ({ box: { x: spot.x, y: spot.y, w, h }, slide, clearOfInk: true, anchor: spot.anchor })),
    ...spots
      .slice(0, lastResort)
      .map(spot => ({ box: { x: spot.x, y: spot.y, w, h }, slide, clearOfInk: false, anchor: spot.anchor })),
  ]

  const placed = useAnnotationPlacement(
    computed(() => {
      const d = drawn.value
      if (!d) return null
      return [{ key: 'reading', kind: 'delta', order: d.rule.x1, label: d.label, candidates: d.offers }]
    })
  )

  const geom = computed(() => {
    const d = drawn.value
    if (!d) return null
    const at = placed('reading')
    // Shed: the bracket stays and its number goes in the title, a rule
    // between two values with no reading on it measures nothing, so the words
    // must still be reachable from it.
    if (at.shed) return { ...d, shed: true, title: `${d.label}. ${d.provenance}` }
    const chosen = d.offers[at.index] ?? d.offers[0]
    const box = { x: chosen.box.x + at.dx, y: chosen.box.y + at.dy, w: chosen.box.w, h: chosen.box.h }
    const anchor = chosen.anchor ?? d.anchor ?? 'middle'
    return {
      ...d,
      title: d.provenance,
      shed: false,
      anchor,
      // Only where the reading had to print on the marks. Elsewhere it is the
      // bare type Tufte would draw, with no box at all.
      backing: backingEarned({ onInk: at.onInk })
        ? { x: box.x + 1, y: box.y, width: Math.max(0, box.w - 2), height: box.h }
        : null,
      lx: anchor === 'start' ? box.x + AIR : anchor === 'end' ? box.x + box.w - AIR : box.x + box.w / 2,
      ly: box.y + box.h / 2,
    }
  })

  // The face carries the reading; the title carries the two points it is
  // between, which is what a reader wonders when the endpoints were computed.
  function provenanceFor(series, d, data) {
    const of = series?.name ? ` of ${series.name}` : ''
    return `Change${of} from ${xText(d.from.x, data || {})} to ${xText(d.to.x, data || {})}.`
  }
</script>

<style scoped>
  .dot-delta-carry {
    stroke: hsl(var(--foreground, 24 10% 10%));
    stroke-opacity: var(--dot-annot-trace-o, 0.4);
    stroke-width: var(--dot-annot-line-w, 1);
    stroke-dasharray: var(--dot-annot-dash, 3 3);
    pointer-events: none;
  }
  /* The ruler itself: it keeps the lead's weight, because a bracket nobody can
     follow measures nothing at any step. */
  .dot-delta-rule,
  .dot-delta-cap {
    stroke: hsl(var(--foreground, 24 10% 10%));
    stroke-opacity: var(--dot-annot-lead-o, 0.7);
    stroke-width: var(--dot-annot-line-w, 1);
    pointer-events: none;
  }
  .dot-delta-backing {
    fill: var(--dot-card-bg, hsl(var(--card, 0 0% 100%)));
    pointer-events: none;
  }
  .dot-delta-label {
    font-size: var(--dot-chart-annotation-size, 11px);
    font-weight: 400;
    font-variant-numeric: tabular-nums;
    fill: var(--dot-annot-ink, hsl(var(--foreground, 24 10% 10%)));
    pointer-events: none;
  }
  .dot-annot--loud .dot-delta-label {
    font-size: var(--dot-chart-annotation-loud-size, 13px);
    font-weight: 600;
  }
</style>
