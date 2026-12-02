<template>
  <g
    v-if="box"
    :class="[weight.class, 'dot-chart-highlight', { 'dot-chart-highlight--shed': shed }]"
    :style="weight.vars"
  >
    <!-- Shed: the outline still points at the range, and the pill's words are
         on the outline itself. -->
    <title v-if="title">{{ title }}</title>
    <rect :x="box.x" :y="box.y" :width="box.w" :height="box.h" rx="4" class="dot-chart-highlight-box" />
    <template v-if="pill">
      <rect
        :x="pill.x"
        :y="pill.y"
        :width="pill.w"
        :height="pill.h"
        rx="4"
        class="dot-chart-highlight-pill"
        :class="{ 'dot-annot-backed': backed }"
      />
      <text
        :x="pill.x + pill.w / 2"
        :y="pill.y + pill.h / 2"
        text-anchor="middle"
        dominant-baseline="central"
        class="dot-chart-highlight-label"
      >
        <title v-if="labelText !== pillLabel">{{ pillLabel }}</title>
        {{ labelText }}
      </text>
    </template>
  </g>
</template>

<script setup>
  import { computed } from 'vue'
  import { useChartScales, useAnnotationPlacement, useExtentRegistration, visibleXSpan } from './chartContext'
  import { measureText, fitLabel } from './textMeasure'
  import { pillBox } from './chartTypography'
  import { useComputedAnchor } from './useAnnotationReading'
  import { useAnnotationWeight, backingEarned } from './annotationWeight'

  /**
   * An outline around a range of data: `x`/`y` take a label or a `[from, to]`
   * pair. On a grid both are cell labels; on a cartesian chart `x` is a
   * category or period range and `y` an optional value range, left out, the
   * outline runs the plot's whole height, around the bars of those categories.
   * A range partly outside a zoom is clipped to what is visible, and one
   * wholly outside it is not drawn. `axis="right"` reads `y` on a combo's
   * right axis, as on `RefBand`; with no right axis to read it on the outline
   * is not drawn at all rather than measured against the wrong scale. Put it
   * inside a chart's default slot.
   *
   * `at` outlines a **point the data names** rather than one the author typed:
   * `max`, `min`, `first` or `last` of the series `of` names, which on a grid
   * is one cell (its row and its column both). `label` may carry the reading
   * with `{value}` and `{x}`. What the reading is over is `annotationData.js`.
   */
  const props = defineProps({
    x: { type: [String, Number, Array], default: '' },
    y: { type: [String, Number, Array], default: '' },
    /** A computed point: `max` | `min` | `first` | `last`. */
    at: { type: String, default: '' },
    /** Which series the computed point is read over; a chart of one needs none. */
    of: { type: String, default: '' },
    label: { type: String, default: '' },
    /** Which value axis `y` is read on: the left, or a combo's right. */
    axis: { type: String, default: 'left' },
    /** How loudly it speaks: `quiet` | `normal` (the default here) | `loud`. */
    weight: { type: String, default: '' },
  })
  // How loudly this outline speaks (`annotationWeight.js`). Pointing at one
  // mark is its whole job, so it defaults to the middle step: a hairline
  // outline at a quarter opacity points at nothing.
  const weight = useAnnotationWeight(() => props.weight, 'highlight')
  // The pill's type, from the weight's own role: the font it is measured in
  // and the capsule that holds it, so both move with the chart's text.
  const LABEL_H = computed(() => pillBox(weight.value.size))
  const LABEL_MAX_W = 260
  // Between a pill standing past the value axis' end and the plot's edge, the
  // air `RefLine`'s own pill keeps there.
  const PILL_GAP = 4
  // The row beneath a plot that a pill stands on, `RefLine`'s own constant:
  // a capsule centred here is inside the axis' band at every type scale.
  const TICK_ROW = 12
  const LABEL_FONT = computed(() => weight.value.font)
  const scales = useChartScales()
  const pair = v => (Array.isArray(v) ? v : [v, v])
  // A point the data named, or the range the author typed.
  const reading = useComputedAnchor(scales, props, {
    want: 'point',
    literalX: () => (Array.isArray(props.x) ? props.x[0] : props.x),
  })
  const provenance = computed(() => reading.provenance.value)
  const anchorX = computed(() => (props.at ? (reading.anchor.value?.x ?? null) : props.x))
  // A grid's computed point names a cell: its column is the x and its row the
  // y, so `at="max"` outlines the hottest cell rather than its whole column.
  const anchorY = computed(() => {
    if (!props.at) return props.y
    const a = reading.anchor.value
    return a && a.series?.grid ? a.y : props.y
  })
  const filled = computed(() => reading.resolveLabel(props.label, {}))
  // Does this outline's own axis carry a reading at all? One rule for every
  // tag (`sideReports` in `annotationData.js`): a `y` registered on a side
  // nothing was measured on would *create* that axis, and an outline anchored
  // to a scale the chart does not have is not drawn at all.
  const sideReports = reading.reports
  // The mark a computed point names, where the chart drew several in one
  // category. A grid's reading already names one cell rather than its whole
  // column, and a bar chart's is no different once the band holds more than
  // one mark: `at` + `of` names the lane a grouped bar stands in and the
  // segment a stack piled, so the outline is around that mark and not around
  // a category the reading says nothing about. An outline the author wrote by
  // hand (`x`, `y`) names the period and still takes the whole band.
  const namedMark = computed(() => (props.at ? reading.anchor.value : null))
  // The label rides the top edge as a pill, so it stays legible over any
  // cells; it holds 260px of text, a longer one is cut with an ellipsis and
  // carries its full text in a <title>.
  const pillLabel = computed(() => (filled.value.ok ? filled.value.text : ''))
  const labelText = computed(() => fitLabel(pillLabel.value, LABEL_MAX_W - 16, LABEL_FONT.value))
  const labelW = computed(() => Math.min(LABEL_MAX_W, Math.ceil(measureText(labelText.value, LABEL_FONT.value)) + 16))

  function cartesian(s, x1, x2) {
    const plot = s.plot
    // A range at the first or last point of a line chart reaches past the
    // plot's edge; the outline stops at the plot, and a range wholly outside
    // the view is not drawn at all.
    const span = visibleXSpan(s, x1, x2, { minWidth: 8 })
    if (!span) return null
    let { lo, hi } = span
    const named = namedMark.value
    // Narrowed to the lane its series drew, where the category holds several:
    // the band's centre is the seam between two grouped bars and the band
    // itself is both of them.
    const lane = named && typeof s.seriesBand === 'function' ? s.seriesBand(named.series.key, named.x) : null
    if (lane) {
      lo = Math.max(lo, lane.x)
      hi = Math.min(hi, lane.x + lane.w)
      if (!(hi > lo)) return null
    }
    const yValue = anchorY.value
    const hasY = yValue !== '' && yValue != null && !(Array.isArray(yValue) && !yValue.length)
    // Two values on this outline's own axis, in pixels, clipped to the plot,
    // for the reason `RefBand` clips its wash and `RefLine` refuses a value
    // outright: an outline at a height the axis does not reach stands outside
    // the plot, and outside the card, since the SVG does not clip. The axis
    // widens to hold what this registers (below), so the clip only ever bites
    // on the one that cannot: a 100% stack's share axis. A range wholly off
    // the axis outlines nothing.
    const onAxis = (a, b) => {
      const value = props.axis === 'right' ? s.yRight : s.y
      if (!value) return null
      const p1 = value(a)
      const p2 = value(b)
      if (p1 == null || p2 == null) return null
      const [alo, ahi] = s.horizontal ? [plot.x, plot.x + plot.w] : [plot.y, plot.y + plot.h]
      const near = Math.max(alo, Math.min(p1, p2))
      const far = Math.min(ahi, Math.max(p1, p2))
      return far > near ? [near, far] : null
    }
    // A stack piles several marks in one column, so a reading there names a
    // segment, and the outline is around that segment, between where it
    // started and the height it was drawn at. A box from the plot's floor to
    // its ceiling would claim every series beneath it and the air above them.
    const segment =
      named && Number.isFinite(named.base) && Number.isFinite(named.y) && named.base !== named.y ? named : null
    let vlo
    let vhi
    if (hasY || segment) {
      const band = hasY ? onAxis(...pair(yValue)) : onAxis(segment.base, segment.y)
      // A range this axis cannot hold outlines nothing at all.
      if (!band) return null
      ;[vlo, vhi] = band
    } else if (s.horizontal) {
      vlo = plot.x
      vhi = plot.x + plot.w
    } else {
      vlo = plot.y
      vhi = plot.y + plot.h
    }
    // The category span runs across a vertical chart and down a horizontal one.
    const x = s.horizontal ? vlo : lo
    const y = s.horizontal ? lo : vlo
    const w = s.horizontal ? vhi - vlo : hi - lo
    const h = s.horizontal ? hi - lo : vhi - vlo
    return { x: x - 1.5, y: y - 1.5, w: w + 3, h: h + 3 }
  }

  // A cartesian chart answers with value scales; a grid (the heatmap) answers
  // with bands alone, and prints its column names above the plot.
  const isCartesian = s => typeof s.x === 'function' && typeof s.y === 'function'

  const box = computed(() => {
    const s = scales?.value
    if (!s) return null
    // A computed point the chart cannot answer draws nothing, and so does a
    // label asking for a reading the rows do not support.
    if (props.at && !reading.anchor.value) return null
    if (!filled.value.ok || anchorX.value == null || anchorX.value === '') return null
    const [x1, x2] = pair(anchorX.value)
    if (isCartesian(s)) return cartesian(s, x1, x2)
    // An outline runs between two axes. A chart whose labels name one mark
    // rather than a row and a column (a pie slice) has no range to outline, so
    // nothing is drawn, a box around one mark's middle would say nothing.
    if (!s.yBand) return null
    const [y1, y2] = pair(anchorY.value)
    const bx1 = s.xBand(x1)
    const bx2 = s.xBand(x2)
    const by1 = s.yBand(y1)
    const by2 = s.yBand(y2)
    if (!bx1 || !bx2 || !by1 || !by2) return null
    const x = Math.min(bx1.x, bx2.x) - 1.5
    const y = Math.min(by1.y, by2.y) - 1.5
    return {
      x,
      y,
      w: Math.max(bx1.x + bx1.w, bx2.x + bx2.w) - x + 1.5,
      h: Math.max(by1.y + by1.h, by2.y + by2.h) - y + 1.5,
    }
  })

  // The pill rides the outline's top edge, and may slide **along that edge**
  // to get out of another label's way: never off its own outline, since a pill
  // standing beside the box it names has stopped naming it. Where the edge is
  // taken it stands just above it, which on a chart with a note band is that
  // band; where neither is free it sheds and the outline keeps its words in
  // the title. The chart's one placement pass decides between them
  // (`annotationPlacement.js`).
  // An outline with no `y` runs the plot's whole height, so its top edge *is*
  // the top of the plot and a bar reaching it leaves the pill nowhere to
  // stand. That one asks the chart for the band above the plot, exactly as a
  // note does, and the ask is the markup's own shape, never the outcome of
  // the placement pass, so the layout still settles in one go.
  const WANTS_BAND = Object.freeze({ noteBand: true })
  useExtentRegistration(
    computed(() => {
      const s = scales?.value
      if (!s?.plot || typeof s.y !== 'function') return null
      const y = anchorY.value
      const hasY = y !== '' && y != null && !(Array.isArray(y) && !y.length)
      // A value range the author typed is a reading, and the axis widens to
      // hold it exactly as it does for a `<ref-band>`, so an outline around a
      // target range above every bar is drawn rather than dropped. A computed
      // `at` names a point the chart already drew and asks for nothing.
      if (hasY) {
        if (props.at || !sideReports.value) return null
        const [lo, hi] = pair(y).map(Number)
        if (!Number.isFinite(lo) || !Number.isFinite(hi)) return null
        const ends = [Math.min(lo, hi), Math.max(lo, hi)]
        return props.axis === 'right' ? { yRight: ends } : { y: ends }
      }
      return pillLabel.value && !s.horizontal ? WANTS_BAND : null
    })
  )
  // A horizontal chart has no band above the plot and its rows run down the
  // side, so a pill that has to leave the marks leaves them **past the value
  // axis' end**, the room `BarMarks` already keeps for the labels past its
  // longest bar. The ask is the markup's own shape (a horizontal chart, a
  // label), never the outcome of the placement pass.
  //
  // That strip is also where the mark prints its own reading, and the two are
  // the same number when the pill carries `{value}`. So the mark this outline
  // names gives its outside label up, exactly as a bar a `<note>` is pinned to
  // does: one reading per mark, and the pill has the row to stand on. Only on
  // a horizontal chart, upright, the pill stands at the plot's top edge and
  // the bar's own label sits just above the bar, two different places.
  useExtentRegistration(
    computed(() => {
      const s = scales?.value
      if (!s?.plot || !s.horizontal || !pillLabel.value) return null
      const extent = { endRoom: Math.ceil(labelW.value + 2 * PILL_GAP) }
      const anchor = reading.anchor.value
      if (anchor && Number.isFinite(anchor.y)) {
        // The chart's own x, never stringified, a time axis' categories are
        // timestamps and a string of one parses as no period at all.
        extent.pin = { x: anchor.x, y: Number(anchor.y), axis: props.axis === 'right' ? 'right' : 'left' }
      }
      return extent
    })
  )

  const offers = computed(() => {
    const b = box.value
    const s = scales?.value
    if (!b || !pillLabel.value || !s?.plot) return null
    const plot = s.plot
    const w = labelW.value
    const h = LABEL_H.value
    const x = b.x + b.w / 2 - w / 2
    // A pill narrower than the outline stays inside it; a wider one covers it
    // end to end. Either way the two always overlap.
    const ends = [b.x, b.x + b.w - w].sort((p, q) => p - q)
    const slide = {
      axis: 'x',
      lo: Math.max(ends[0], plot.x),
      hi: Math.min(ends[1], plot.x + plot.w - w),
    }
    // Centred on the outline's own top edge, so that stroke runs under the
    // words: `onOwnInk` is the marks-only ink test's blind spot, and it is
    // what earns this one its backing.
    const onEdge = { box: { x, y: b.y - h / 2, w, h }, slide, clearOfInk: true, onOwnInk: true }
    // Just clear of that edge: the band above the plot where the chart keeps
    // one, else as close to the edge as the drawing allows, an outline that
    // starts where the plot does still has this second place to stand.
    const clearOfEdge = {
      box: { x, y: s.noteBand ? s.noteBand.y + (s.noteBand.h - h) / 2 : Math.max(0, b.y - h - 2), w, h },
      slide,
      clearOfInk: true,
    }
    // **On a grid the plot's top edge is not free air.** A heatmap prints its
    // column names in the row above the cells, so a pill riding an outline
    // whose top edge is the first data row is drawn across them, and an
    // opaque backing cut one column header off at a third of its height while
    // its neighbours drew in full. A grid runs no placement pass, so there is
    // no rule that could make that name give way (`CartesianChart` has one for
    // its ticks); the band above the grid, which the chart already reserves
    // for exactly this, comes first instead. An outline deeper in the grid
    // keeps the edge it names: a pill beside the box it names has stopped
    // naming it.
    const overHeader = !isCartesian(s) && b.y - h / 2 < plot.y
    const list = overHeader || s.noteBand ? [clearOfEdge, onEdge] : [onEdge, clearOfEdge]
    // Third: **the outline's other edge**, off the plot where the outline
    // reaches it. The two above both stand at the top, and the marks this
    // annotation is written for, the peak of a sorted chart, a range outlined
    // over the plot's whole height, are exactly the ones whose ink starts
    // there, so both were impossible by construction rather than crowded out.
    // A label that cannot be placed on any arrangement its own documentation
    // puts it in is not "no room"; the shed contract is for a crowded card.
    if (s.horizontal) {
      // Categories run down the plot: the row's own end, in the strip past the
      // value axis that this annotation asked the shell to keep. It slides
      // within its own band, so it stays on the row it outlines, past the
      // bar's own reading where the marks printed one there.
      list.push({
        box: { x: plot.x + plot.w + PILL_GAP, y: b.y + b.h / 2 - h / 2, w, h },
        slide: { axis: 'y', lo: b.y, hi: Math.max(b.y, b.y + b.h - h) },
        clearOfInk: false,
      })
    } else {
      // Upright: on the tick row below the outline's bottom edge, sliding
      // along it the way the top edge does, the row a reference pill already
      // stands on where the value axis runs along the bottom. An outline
      // running the plot's whole height puts that beneath the plot, outside it
      // and so never over a mark. Measured from the row rather than from the
      // edge, so the pill is still inside the drawing at the largest type: a
      // box that merely cleared the outline by two pixels left the SVG.
      list.push({ box: { x, y: b.y + b.h + TICK_ROW - h / 2, w, h }, slide, clearOfInk: true })
    }
    return list
  })

  const placed = useAnnotationPlacement(
    computed(() => {
      const list = offers.value
      if (!list) return null
      return [{ key: 'pill', kind: 'highlight', order: list[0].box.x, label: pillLabel.value, candidates: list }]
    })
  )
  const spot = computed(() => (offers.value ? placed('pill') : null))
  const shed = computed(() => !!spot.value?.shed)
  const pill = computed(() => {
    const list = offers.value
    if (!list || spot.value?.shed) return null
    const chosen = list[spot.value.index]?.box ?? list[0].box
    return { ...chosen, x: chosen.x + spot.value.dx, y: chosen.y + spot.value.dy }
  })
  // Earned by landing on the marks, or on the outline's own edge, the one
  // place a pill in this kit sits on ink its chart cannot see.
  const backed = computed(() => {
    const at = spot.value
    if (!at || at.shed) return false
    return backingEarned({ onInk: at.onInk, onOwnInk: offers.value?.[at.index]?.onOwnInk })
  })
  const title = computed(() => [shed.value ? pillLabel.value : '', provenance.value].filter(Boolean).join(' '))
</script>

<style scoped>
  .dot-chart-highlight-box {
    fill: none;
    stroke: hsl(var(--foreground, 24 10% 10%));
    stroke-opacity: var(--dot-annot-outline-o, 0.75);
    stroke-width: var(--dot-annot-outline-w, 1.5);
    pointer-events: none;
  }
  /* The pill rides the outline's own edge, so its backing is earned there,
     but it is the card this chart is drawn on and nothing else, never a
     border: a stroke round a capsule that already sits on a stroke is two
     lines saying one thing. */
  .dot-chart-highlight-pill {
    fill: none;
    pointer-events: none;
  }
  .dot-chart-highlight-pill.dot-annot-backed {
    fill: var(--dot-card-bg, hsl(var(--card, 0 0% 100%)));
  }
  .dot-chart-highlight-label {
    font-size: var(--dot-chart-annotation-size, 11px);
    font-weight: 400;
    fill: var(--dot-annot-ink, hsl(var(--foreground, 24 10% 10%)));
    pointer-events: none;
  }
  .dot-annot--loud .dot-chart-highlight-label {
    font-size: var(--dot-chart-annotation-loud-size, 13px);
    font-weight: 600;
  }
</style>
