<template>
  <g v-if="geom" :class="[weight.class, 'dot-chart-markers']" :style="weight.vars">
    <title>{{ geom.provenance }}</title>
    <g v-for="span in geom.spans" :key="`b${span.key}`">
      <rect :x="span.x" :y="span.y" :width="span.w" :height="span.h" class="dot-markers-band" />
      <line v-bind="span.e1" class="dot-markers-edge" />
      <line v-bind="span.e2" class="dot-markers-edge" />
    </g>
    <line
      v-for="rule in geom.rules"
      :key="`r${rule.key}`"
      v-bind="rule.line"
      class="dot-markers-rule"
      :class="{ 'dot-markers-tick': rule.tick }"
    />
    <g v-for="pin in geom.pins" :key="`p${pin.key}`" class="dot-markers-pin">
      <title>{{ pin.title }}</title>
      <line v-for="(lead, i) in pin.leads" :key="`l${i}`" v-bind="lead" class="dot-markers-lead" />
      <rect
        :x="pin.box.x"
        :y="pin.box.y"
        :width="pin.box.w"
        :height="pin.box.h"
        rx="4"
        class="dot-markers-pill"
        :class="{ 'dot-annot-backed': pin.backed }"
      />
      <text
        :x="pin.box.x + pin.box.w / 2"
        :y="pin.box.y + pin.box.h / 2"
        text-anchor="middle"
        dominant-baseline="central"
        class="dot-markers-label"
      >
        {{ pin.text }}
      </text>
    </g>
  </g>
</template>

<script setup>
  import { computed } from 'vue'
  import {
    useChartScales,
    useExtentRegistration,
    useAnnotationPlacement,
    useReservedInk,
    visibleXSpan,
  } from './chartContext'
  import { PLACEMENT_GAP } from './annotationPlacement'
  import { measureText, fitLabel } from './textMeasure'
  import { pillBox, lineBox } from './chartTypography'
  import { readMarkers, placeMarkers, clusterPins, pinTitle, markersProvenance } from './markerData'
  import { useAnnotationWeight, backingEarned } from './annotationWeight'

  /**
   * Markers a chart takes from a **dataset** rather than from markup: one row
   * a release, a price change, an outage, a campaign. `x` is the column
   * holding when it happened, `label` what it was, `kind` an optional category
   * and `until` an optional end, which makes that row a span instead of a
   * moment.
   *
   * Every other annotation is written by hand, so a chart carries three of
   * them; a table has twenty, and twenty labels will not fit. What this draws
   * is therefore split in two:
   *
   * - **Every marker keeps its rule.** A moment is the dashed hairline a
   *   `<note>` drops through its period; a span is the wash a `<ref-band>`
   *   lays over its range. Markers on one period are one rule, because they
   *   are at one place on the axis.
   * - **Labels fold until they fit** (`clusterPins`), and a fold says what it
   *   swallowed: the pill counts what it holds, its `<title>` names them, and
   *   hovering the period lists them in the chart's own card beside that
   *   period's values. Nothing is dropped in silence, a marker the chart's
   *   periods cannot place is not drawn *and* is counted in this annotation's
   *   own `<title>`, with the build advisory naming it besides.
   *
   * A marker belongs to a **period**, not to a pixel: 2025-03-14 on a monthly
   * axis is March (`markerData.js`, the rule `annotation_warnings` uses on the
   * backend). Put it inside a cartesian chart's default slot; a ring has no
   * axis and a grid's columns are labels, so neither takes one.
   */
  const props = defineProps({
    /** The marker rows, as the query returned them. */
    rows: { type: Array, default: () => [] },
    /** The column holding when each marker happened. */
    x: { type: String, default: '' },
    /** The column holding what it was. */
    label: { type: String, default: '' },
    /** An optional column naming a category, which a folded pill can be named by. */
    kind: { type: String, default: '' },
    /** An optional column holding an end, which makes a row a span. */
    until: { type: String, default: '' },
    /** How loudly they speak: `quiet` (the default here) | `normal` | `loud`. */
    weight: { type: String, default: '' },
  })
  // How loudly these speak (`annotationWeight.js`). A change log is twenty
  // annotations, so it defaults **quiet**, and at that step a moment is a
  // tick at the plot's own edge, where the label's lead arrives, instead of a
  // dashed rule through the data. Twenty full-height rules is a picket fence;
  // twenty ticks is a second row of axis marks, which is what they are.
  const weight = useAnnotationWeight(() => props.weight, 'markers')
  // A marker's type, from its weight's own role: one source for the font its
  // labels are measured in and the size its stylesheet draws them at.
  const FONT = computed(() => weight.value.font)
  const LABEL_H = computed(() => pillBox(weight.value.size))
  // A horizontal chart's labels stack down the category axis, so the room one
  // takes along it is a line of type rather than a width.
  const ROW_H = computed(() => lineBox(weight.value.size))
  // Every pill in the kit holds this much text before it is cut.
  const LABEL_MAX_W = 260
  // The air two labels keep between them, the gap calendar ticks keep.
  const LABEL_GAP = 12
  // A span of one period still has to be visible as a band.
  const MIN_BAND_W = 4
  // How far a span's lead drops into the plot before it runs across. Its pill
  // straddles the plot's own top edge, so a lead from the pill's middle to the
  // band's top would be a horizontal hairline lying exactly along that edge,
  // indistinguishable from the frame. This is the dogleg that leaves it.
  const SPAN_LEAD_DROP = 8
  // A quiet tick cut shorter than this is a speck rather than a mark, so it
  // is not drawn; the lead still reaches the plot's edge.
  const MIN_TICK = 3
  const WANTS_BAND = Object.freeze({ noteBand: true })

  const scales = useChartScales()
  const reservedInk = useReservedInk()
  const data = computed(() => scales?.value?.data ?? null)
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi))

  // The rows, read into markers. Independent of the layout on purpose: the
  // chart's own periods decide what can be placed, so what this annotation
  // asks the chart to keep room for never chases the room it was given.
  const read = computed(() => readMarkers(props.rows, props))
  const placed = computed(() => {
    const d = data.value
    if (!d || d.kind !== 'cartesian') return { pins: [], unplaced: [] }
    return placeMarkers(read.value.markers, d.xs || [], { timeX: !!d.timeX, xGrain: d.xGrain })
  })
  const provenance = computed(() =>
    markersProvenance({
      drawn: placed.value.pins.reduce((n, p) => n + p.markers.length, 0),
      rows: props.rows?.length ?? 0,
      unplaced: placed.value.unplaced.length,
      blank: read.value.blank,
      missing: read.value.missing,
      optional: read.value.optional,
    })
  )

  // The band above the plot holds the labels, as a note's box does, asking
  // for it is what makes the chart reserve one. A horizontal chart's
  // categories run down the side, so its labels ride the end of their own
  // rule instead and it asks for nothing.
  useExtentRegistration(computed(() => (placed.value.pins.length && !scales?.value?.horizontal ? WANTS_BAND : null)))
  // What the hover card says at a period: the markers on it, so everything a
  // folded pill holds is reachable one hover away.
  useExtentRegistration(
    computed(() => {
      const pins = placed.value.pins
      if (!pins.length) return null
      return {
        markers: pins.map(p => ({
          from: p.from,
          to: p.to,
          items: p.markers.map(m => ({ label: m.label, kind: m.kind })),
        })),
      }
    })
  )

  const titleOpts = computed(() => ({ timeX: !!data.value?.timeX, xGrain: data.value?.xGrain }))

  const wanted = computed(() => {
    const s = scales?.value
    if (!s || typeof s.x !== 'function' || !s.plot) return null
    const d = data.value
    if (!d || d.kind !== 'cartesian') return null
    const { pins } = placed.value
    if (!pins.length) return null
    const plot = s.plot
    const upright = !s.horizontal
    const rules = []
    const spans = []
    // A moment's label stands in the band above the plot, a span's on its own
    // band's top edge, where a `<ref-band>`'s pill already rides. They are
    // two rows, so they crowd each other out of neither: a wash a reader can
    // see is never the annotation whose name got folded away.
    const moments = []
    const bands = []
    for (const pin of pins) {
      const key = `${pin.from}-${pin.to}-${pin.markers[0].label}`
      if (pin.span) {
        // A range resolves through the one helper `RefBand` and `ChartHighlight`
        // share, so three annotations can never disagree about the same x.
        const range = visibleXSpan(s, pin.x, pin.xEnd, { minWidth: MIN_BAND_W })
        if (!range) continue
        spans.push(
          upright
            ? {
                key,
                x: range.lo,
                y: plot.y,
                w: range.hi - range.lo,
                h: plot.h,
                e1: { x1: range.lo, y1: plot.y, x2: range.lo, y2: plot.y + plot.h },
                e2: { x1: range.hi, y1: plot.y, x2: range.hi, y2: plot.y + plot.h },
              }
            : {
                key,
                x: plot.x,
                y: range.lo,
                w: plot.w,
                h: range.hi - range.lo,
                e1: { x1: plot.x, y1: range.lo, x2: plot.x + plot.w, y2: range.lo },
                e2: { x1: plot.x, y1: range.hi, x2: plot.x + plot.w, y2: range.hi },
              }
        )
        ;(upright ? bands : moments).push({ ...pin, key, pos: (range.lo + range.hi) / 2 })
        continue
      }
      // A period outside the zoom is not drawn at all, the rule every anchor
      // in the kit follows: a hairline clamped to the edge would claim a
      // period nobody can see.
      const pos = s.x(pin.x)
      if (pos == null) continue
      // A moment's ink, at this annotation's weight. Quiet is a **tick** at
      // the plot's own edge, the edge the label's lead arrives at, so the
      // pill, its lead and the tick are one continuous mark in one column and
      // nothing crosses the data at all. Louder, it is the full-height dashed
      // rule a `<note>` drops through its period.
      const tick = weight.value.tick ? weight.value.tickLen : null
      rules.push({
        key,
        tick: !!tick,
        line: upright
          ? { x1: pos, y1: plot.y, x2: pos, y2: tick ? plot.y + tick : plot.y + plot.h }
          : { x1: tick ? plot.x + plot.w - tick : plot.x, y1: pos, x2: plot.x + plot.w, y2: pos },
      })
      moments.push({ ...pin, key, pos })
    }
    if (!moments.length && !bands.length) return null
    const font = FONT.value
    const measure = upright ? text => Math.min(LABEL_MAX_W, Math.ceil(measureText(text, font)) + 16) : () => ROW_H.value
    // The band above the plot is room the chart keeps because this annotation
    // asked for it, so on the first paint there is none yet: the rules are
    // drawn and the labels follow a tick later.
    const bandY = s.noteBand ? s.noteBand.y + s.noteBand.h / 2 : null
    const half = LABEL_H.value / 2
    const h = LABEL_H.value
    const label = (c, row) => {
      const text = fitLabel(c.label, LABEL_MAX_W - 16, font)
      const w = Math.min(LABEL_MAX_W, Math.ceil(measureText(text, font)) + 16)
      const title = pinTitle(c.markers, titleOpts.value)
      // Every position this pill folded in, so a fold that took a label away
      // from a wash still leads back to it.
      const holds = c.holds ?? [c.pos]
      if (!upright) {
        // The category axis runs down the plot: the pill rides the end of its
        // own rule, where a category band's pill already stands.
        const y = clamp(c.pos, plot.y + half, plot.y + plot.h - half)
        return {
          key: c.key,
          pos: c.pos,
          holds,
          span: !!c.span,
          words: c.label,
          row,
          text,
          title,
          box: { x: plot.x + plot.w - w - 4, y: y - half, w, h },
          slide: { axis: 'y', lo: plot.y, hi: plot.y + plot.h - h },
          clearOfInk: true,
        }
      }
      const x = clamp(c.pos, plot.x + w / 2, plot.x + plot.w - w / 2)
      return {
        key: c.key,
        pos: c.pos,
        holds,
        span: !!c.span,
        words: c.label,
        row,
        text,
        title,
        box: { x: x - w / 2, y: (row === 'above' ? bandY : plot.y) - half, w, h },
        // A pill may slide along the band it stands in; its lead keeps it tied
        // to the rule it names however far it went.
        slide: { axis: 'x', lo: plot.x, hi: plot.x + plot.w - w },
        clearOfInk: row !== 'above',
      }
    }
    const cluster = (list, row) =>
      upright && row === 'above' && bandY == null
        ? []
        : clusterPins(list, measure, { gap: LABEL_GAP }).map(c => label(c, row))
    return {
      provenance: provenance.value,
      rules,
      spans,
      upright,
      plotTop: plot.y,
      // A horizontal chart has one row for both, at the end of the plot.
      pins: [...cluster(moments, 'above'), ...cluster(bands, 'band')],
    }
  })

  // Every pill is a claim of its own, lowest priority in the kit: its rule or
  // its wash stays whatever happens to the label, the hover card still names
  // what it held, and a fold has already thinned them once, so a marker is the
  // label a crowded chart can most afford to lose.
  const placedPin = useAnnotationPlacement(
    computed(() => {
      const pins = wanted.value?.pins
      if (!pins?.length) return null
      return pins.map(pin => ({
        key: pin.key,
        // A span's pill outranks a moment's: a wash across the plot is a far
        // bigger mark to leave unexplained than a hairline, and the hairline
        // still has the hover card. Read from what the pill **holds**, not
        // from which row it landed in, a horizontal chart has one row for
        // both, and reading the row there quietly gave every span a moment's
        // rank.
        kind: pin.span ? 'markers-span' : 'markers',
        order: pin.pos,
        // The pill's own words, as every other annotation claims: the shed
        // counter names what the reader lost, and a multi-line list of dates
        // read out in a one-line sentence names nothing.
        label: pin.words,
        candidates: [{ box: pin.box, slide: pin.slide, clearOfInk: pin.clearOfInk }],
      }))
    })
  )

  const geom = computed(() => {
    const g = wanted.value
    // Nothing is drawn, no column a marker can exist without, no date inside
    // the chart's own periods, nothing left once the blank rows are counted.
    // The verdict still has to reach the reader: the group renders with its
    // `<title>` alone, because an annotation that draws nothing *and* says
    // nothing is the silent no-op this whole contract exists to refuse. The
    // build advisory reaches the author; this is the viewer's only channel.
    // A `<markers>` with no rows at all mounts nothing, as it always has.
    if (!g) {
      const d = data.value
      if (!props.rows?.length || !d || d.kind !== 'cartesian' || placed.value.pins.length) return null
      return { provenance: provenance.value, rules: [], spans: [], pins: [], shed: 0 }
    }
    const pins = []
    let shed = 0
    for (const pin of g.pins) {
      const at = placedPin(pin.key)
      if (at.shed) {
        shed += 1
        continue
      }
      const box = { ...pin.box, x: pin.box.x + at.dx, y: pin.box.y + at.dy }
      // A pill in the band above the plot is words on the card, and a span's
      // straddles the plot's top edge over its own 0.06 wash, where the ink
      // still measures 4.99:1. Only a pill the pass had to put on the marks
      // takes the card with it (`backingEarned`).
      pins.push({
        ...pin,
        box,
        backed: backingEarned({ onInk: at.onInk }),
        leads: leadsFor(g, pin, box),
      })
    }
    const rules = g.rules.map(rule => (rule.tick ? tickFor(g, rule, pins) : rule)).filter(Boolean)
    return { ...g, rules, pins, shed }
  })

  // A quiet tick continues its pill's lead into the plot, and stops short of
  // what is printed where it reaches: a reading the marks put just under the
  // plot's edge (a step line's 1.9K under its own moment), and on a
  // horizontal chart the pill riding the tick's own row, whose last glyph it
  // ran into. It is drawn here, from where the labels ended up, so no claim
  // ever reads it.
  function tickFor(g, rule, pins) {
    const line = { ...rule.line }
    if (g.upright) {
      for (const box of reservedInk.value) {
        if (line.x1 < box.x || line.x1 > box.x + box.w) continue
        if (box.y + box.h <= line.y1 || box.y - PLACEMENT_GAP >= line.y2) continue
        line.y2 = Math.min(line.y2, box.y - PLACEMENT_GAP)
      }
      return line.y2 - line.y1 >= MIN_TICK ? { ...rule, line } : null
    }
    for (const { box } of pins) {
      if (line.y1 < box.y || line.y1 > box.y + box.h) continue
      line.x1 = Math.max(line.x1, box.x + box.w)
    }
    return line.x2 - line.x1 >= MIN_TICK ? { ...rule, line } : null
  }

  // The lead is always drawn, so which mark a pill names is never a guess, a
  // pill the plot's edge or another label pushed off its rule keeps the line
  // back. A moment's leads to the first rule it holds, since twenty hairlines
  // with twenty leads is a diagram; a span's leads to **every** wash it holds,
  // because a wash a reader can see is never the annotation whose name got
  // folded away.
  function leadsFor(g, pin, box) {
    const cx = box.x + box.w / 2
    if (!g.upright) {
      // Categories run down the plot: the pill rides the end of its row and
      // may slide the plot's whole height, so the lead is the riser back to
      // the rule or wash, drawn only where the pill has actually left it.
      const leads = []
      for (const pos of pin.holds) {
        if (Math.abs(pos - (box.y + box.h / 2)) <= box.h / 2 + 1) continue
        leads.push({ x1: cx, y1: pos < box.y ? box.y : box.y + box.h, x2: cx, y2: pos })
      }
      return leads
    }
    if (pin.row === 'above') return [{ x1: cx, y1: box.y + box.h, x2: pin.pos, y2: g.plotTop }]
    // A span's pill straddles the plot's top edge, so a lead run straight
    // across from its middle lies **on** that edge and reads as the frame.
    // It drops into the plot first, then runs (`SPAN_LEAD_DROP`).
    const y = box.y + box.h + SPAN_LEAD_DROP
    const leads = [{ x1: cx, y1: box.y + box.h, x2: cx, y2: y }]
    for (const pos of pin.holds) leads.push({ x1: cx, y1: y, x2: pos, y2: y })
    return leads
  }
</script>

<style scoped>
  /* A moment: at the quiet step a tick at the plot's edge, louder the dashed
     hairline a note drops through the period it marks. */
  .dot-markers-rule {
    stroke: hsl(var(--foreground, 24 10% 10%));
    stroke-opacity: var(--dot-annot-trace-o, 0.4);
    stroke-width: var(--dot-annot-line-w, 1);
    stroke-dasharray: var(--dot-annot-dash, 3 3);
    pointer-events: none;
  }
  /* The tick is the lead's last stretch, so it is drawn as the lead is: one
     solid hairline, where the quiet dash broke 14px into two stray dashes. */
  .dot-markers-tick {
    stroke-dasharray: none;
    stroke-opacity: var(--dot-annot-lead-o, 0.45);
  }
  /* A span: the wash and edges a reference band lays over its range. */
  .dot-markers-band {
    fill: hsl(var(--foreground, 24 10% 10%));
    fill-opacity: var(--dot-annot-wash-o, 0.06);
    pointer-events: none;
  }
  .dot-markers-edge {
    stroke: hsl(var(--foreground, 24 10% 10%));
    stroke-opacity: var(--dot-annot-edge-o, 0.25);
    stroke-width: var(--dot-annot-line-w, 1);
    pointer-events: none;
  }
  .dot-markers-lead {
    stroke: hsl(var(--foreground, 24 10% 10%));
    stroke-opacity: var(--dot-annot-lead-o, 0.7);
    stroke-width: var(--dot-annot-line-w, 1);
    pointer-events: none;
  }
  /* The box is the label's claim; the fill is the backing, it is earned, and
     it is the card this chart is drawn on (`--dot-card-bg`). */
  .dot-markers-pill {
    fill: none;
  }
  .dot-markers-pill.dot-annot-backed {
    fill: var(--dot-card-bg, hsl(var(--card, 0 0% 100%)));
  }
  .dot-markers-label {
    font-size: var(--dot-chart-annotation-size, 11px);
    font-weight: 400;
    fill: var(--dot-annot-ink, hsl(var(--foreground, 24 10% 10%)));
    pointer-events: none;
  }
  .dot-annot--loud .dot-markers-label {
    font-size: var(--dot-chart-annotation-loud-size, 13px);
    font-weight: 600;
  }
</style>
