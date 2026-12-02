<template>
  <g v-if="geom" :class="[weight.class, 'dot-chart-trend']" :style="weight.vars">
    <title>{{ geom.shed && geom.label ? `${geom.label}. ${geom.provenance}` : geom.provenance }}</title>
    <line :x1="geom.x1" :y1="geom.y1" :x2="geom.x2" :y2="geom.y2" class="dot-trend-line" />
    <text
      v-if="geom.fitted"
      :x="geom.lx"
      :y="geom.ly"
      text-anchor="start"
      dominant-baseline="central"
      class="dot-trend-label"
    >
      <title v-if="geom.fitted !== geom.label">{{ geom.label }}</title>
      {{ geom.fitted }}
    </text>
  </g>
</template>

<script setup>
  import { computed } from 'vue'
  import { useChartScales, useExtentRegistration, useAnnotationPlacement } from './chartContext'
  import { measureText, fitLabel } from './textMeasure'
  import { lineBox } from './chartTypography'
  import { useComputedAnchor } from './useAnnotationReading'
  import { useAnnotationWeight } from './annotationWeight'
  import { resolveSeries, fitTrend, fillTemplate, readingText, xText, readingProvenance } from './annotationData'

  /**
   * A straight least-squares line over one series, drawn as a **reference**
   * and not as data: a dashed hairline beneath the marks, no legend entry, and
   * no claim on the value axis, a fit that runs past the marks is clipped at
   * the plot rather than widening the domain and squashing the series it is
   * about.
   *
   * What it **is**: the line that minimises the squared distance to the
   * series' reported points, over the whole chart. On a time axis it is
   * regressed on the period, so months nobody reported leave a real gap rather
   * than a row number. What it is **not**: a forecast (it stops where the
   * series' own points stop and never extrapolates), a fit through anything
   * but a straight line, and not a reading of a period, the marks are the
   * data, this is a summary drawn beneath them.
   *
   * `of` names the series; a chart of one needs none. `label` may carry the
   * fitted value where the line ends with `{value}`, and that period with
   * `{x}`; it prints in the strip past the plot's end, where a line's own last
   * value goes, because the fit lies under the marks and a bar would cover a
   * label riding it. Put it inside a cartesian chart's default slot.
   */
  const props = defineProps({
    /** Which series is fitted; a chart of one drawn series needs none. */
    of: { type: String, default: '' },
    label: { type: String, default: '' },
    /** Which value axis the series is read on: the left, or a combo's right. */
    axis: { type: String, default: 'left' },
    /** How loudly it speaks: `quiet` (the default here) | `normal` | `loud`. */
    weight: { type: String, default: '' },
  })
  // How loudly this fit speaks (`annotationWeight.js`). A trend is a reference
  // drawn beneath the marks and never data, so it defaults quiet.
  const weight = useAnnotationWeight(() => props.weight, 'trend')
  const LABEL_H = computed(() => lineBox(weight.value.size))
  const LABEL_FONT = computed(() => weight.value.font)
  const LABEL_MAX_W = 160
  // Between the plot's end and the reading, as a line's last value keeps.
  const END_GAP = 6
  const scales = useChartScales()
  const reading = useComputedAnchor(scales, props, { want: 'level' })
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi))

  // Where a point sits along the axis the fit is measured on. A zoom moves
  // which periods are on screen but never the fit, so the line is clipped to
  // the window rather than refitted inside it.
  const positionOf = (series, x, timeX) => (timeX ? Number(x) : series.points.findIndex(p => String(p.x) === String(x)))
  const valueAtPosition = (series, pos, timeX) => (timeX ? pos : series.points[pos]?.x)

  const fit = computed(() => {
    const data = reading.data.value
    const series = resolveSeries(reading.sided.value, props.of)
    if (!series) return null
    const line = fitTrend(series, { timeX: !!data?.timeX })
    return line ? { series, line, data, timeX: !!data?.timeX } : null
  })

  // The reading, and what it needs past the plot's end. The shell keeps that
  // room the way it keeps a line's last values, so the label never leaves the
  // SVG and never borrows the plot's own width.
  const endLabel = computed(() => {
    const f = fit.value
    if (!f || !props.label) return null
    const filled = fillTemplate(props.label, {
      value: readingText(f.line.to.y, reading.opts.value),
      x: xText(f.line.to.x, f.data || {}),
    })
    if (!filled.ok) return null
    const text = fitLabel(filled.text, LABEL_MAX_W, LABEL_FONT.value)
    return { label: filled.text, text, w: Math.ceil(measureText(text, LABEL_FONT.value)) + END_GAP }
  })
  useExtentRegistration(computed(() => (endLabel.value ? { xEndRoom: endLabel.value.w } : null)))

  const drawn = computed(() => {
    const s = scales?.value
    if (!s || typeof s.x !== 'function' || typeof s.y !== 'function') return null
    const f = fit.value
    if (!f) return null
    const { series, line, data, timeX } = f
    const yFn = props.axis === 'right' ? s.yRight : s.y
    if (!yFn) return null
    // The segment is the fit's own span narrowed to what is on screen: a zoom
    // into the middle of a series keeps its trend instead of losing it.
    const inView = s.xsInView || []
    if (!inView.length) return null
    let lo = positionOf(series, line.from.x, timeX)
    let hi = positionOf(series, line.to.x, timeX)
    lo = Math.max(lo, positionOf(series, inView[0], timeX))
    hi = Math.min(hi, positionOf(series, inView[inView.length - 1], timeX))
    if (!(hi > lo)) return null
    // The fit runs through the series' own points, so it stands in the lane
    // that series was drawn in: on grouped bars the band's centre is the seam
    // between two of them, and a fit drawn there is a fit of the bars next
    // door. The same lane a `<delta>`'s rule takes, from the same arithmetic.
    const lane = v => (typeof s.seriesX === 'function' ? s.seriesX(series.key, v) : s.x(v))
    const x1 = lane(valueAtPosition(series, lo, timeX))
    const x2 = lane(valueAtPosition(series, hi, timeX))
    if (x1 == null || x2 == null) return null
    const plot = s.plot
    // The value axis belongs to the marks: a fit that leaves it is cut where
    // it **crosses** the plot's edge rather than asking the axis to make room
    // for it. Cutting is not clamping: dragging one endpoint onto the edge
    // tilts the segment, and a line drawn at a slope the fit does not have is
    // not the fit, which is the whole of what a trend claims to be. A fit
    // that is nowhere inside the plot is drawn nowhere.
    const [vlo, vhi] = s.horizontal ? [plot.x, plot.x + plot.w] : [plot.y, plot.y + plot.h]
    const seg = clipToBand({ c: x1, v: yFn(line.at(lo)) }, { c: x2, v: yFn(line.at(hi)) }, vlo, vhi)
    if (!seg) return null
    const y1 = seg.from.v
    const y2 = seg.to.v
    // Where the shell cannot keep that room, a card so narrow the plot has
    // taken it, or a horizontal chart whose category axis ends at the bottom,
    // there is no reading at all, the way a plot too short for a line's last
    // values prints none.
    const room = endLabel.value
    const fits = !!room && !s.horizontal && room.w <= (s.xEndRoomMax ?? 0)
    const h = LABEL_H.value
    const half = h / 2
    // The reading stands past the plot's end, on the fit's own last row. It is
    // outside the plot, so it covers no mark; it may move up or down that
    // strip to get out of a last value's way, which is the one thing already
    // printed there.
    const x = plot.x + plot.w + END_GAP
    const y = clamp(y2, plot.y + half, plot.y + plot.h - half) - half
    return {
      provenance: `${readingProvenance('trend', series, { data })} A straight least-squares fit, not a forecast.`,
      x1: s.horizontal ? y1 : seg.from.c,
      y1: s.horizontal ? seg.from.c : y1,
      x2: s.horizontal ? y2 : seg.to.c,
      y2: s.horizontal ? seg.to.c : y2,
      label: room?.label ?? '',
      fitted: fits ? room.text : '',
      offers: fits
        ? [
            {
              box: { x, y, w: room.w, h },
              slide: { axis: 'y', lo: plot.y, hi: plot.y + plot.h - h },
              clearOfInk: false,
            },
          ]
        : null,
    }
  })

  /**
   * The part of a segment that lies between `lo` and `hi` on its value axis,
   * cut where it crosses each edge so both the slope and the direction the
   * reader sees are the fit's own. `null` when none of it is inside.
   */
  function clipToBand(a, b, lo, hi) {
    const span = b.v - a.v
    if (!span) return a.v < lo - 0.5 || a.v > hi + 0.5 ? null : { from: a, to: b }
    const tOf = v => (v - a.v) / span
    const ends = [tOf(lo), tOf(hi)].sort((m, n) => m - n)
    const t0 = Math.max(0, ends[0])
    const t1 = Math.min(1, ends[1])
    if (t1 < t0) return null
    const at = t => ({ c: a.c + (b.c - a.c) * t, v: a.v + span * t })
    return { from: at(t0), to: at(t1) }
  }

  const placed = useAnnotationPlacement(
    computed(() => {
      const g = drawn.value
      if (!g?.offers) return null
      return [{ key: 'reading', kind: 'trend', order: g.offers[0].box.y, label: g.label, candidates: g.offers }]
    })
  )

  const geom = computed(() => {
    const g = drawn.value
    if (!g) return null
    if (!g.offers) return { ...g, shed: false, fitted: '', lx: 0, ly: 0 }
    const at = placed('reading')
    // Shed: the dashed fit still shows the direction, which is what the trend
    // is; its reading is in the group's title.
    if (at.shed) return { ...g, shed: true, fitted: '', lx: 0, ly: 0 }
    const box = g.offers[at.index]?.box ?? g.offers[0].box
    return { ...g, shed: false, lx: box.x, ly: box.y + at.dy + box.h / 2 }
  })
</script>

<style scoped>
  .dot-trend-line {
    stroke: hsl(var(--foreground, 24 10% 10%));
    stroke-opacity: var(--dot-annot-trace-o, 0.4);
    stroke-width: var(--dot-annot-line-w, 1);
    stroke-dasharray: var(--dot-annot-dash, 3 3);
    stroke-linecap: butt;
    pointer-events: none;
  }
  /* A reference, not data: the annotation ink its own step names, never a
     series' colour, and it stands past the plot, so it earns no backing. */
  .dot-trend-label {
    font-size: var(--dot-chart-annotation-size, 11px);
    font-weight: 400;
    font-variant-numeric: tabular-nums;
    fill: var(--dot-annot-ink, hsl(var(--foreground, 24 10% 10%)));
    pointer-events: none;
  }
  .dot-annot--loud .dot-trend-label {
    font-size: var(--dot-chart-annotation-loud-size, 13px);
    font-weight: 600;
  }
</style>
