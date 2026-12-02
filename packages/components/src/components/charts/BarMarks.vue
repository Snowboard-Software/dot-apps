<template>
  <g class="dot-bars">
    <g
      v-for="s in drawn"
      :key="s.key"
      class="dot-bar-series"
      :style="{ '--saved-trace-opacity': s.opacity }"
      :class="{ 'dot-bar-series--dim': emphasis != null && emphasis !== s.key }"
    >
      <g :clip-path="clipPath">
        <linearGradient
          v-for="g in s.gradients"
          :id="g.id"
          :key="g.id"
          gradientUnits="userSpaceOnUse"
          x1="0"
          x2="0"
          :y1="g.y1"
          :y2="g.y2"
        >
          <stop offset="0" :stop-color="g.from" />
          <stop offset="1" :stop-color="g.to" />
        </linearGradient>
        <path v-for="c in s.connectors" :key="c.key" :d="c.d" class="dot-funnel-connector" :style="c.style" />
        <path v-for="b in s.bars" :key="b.key" :d="b.d" class="dot-bar" :style="{ fill: b.color }" />
      </g>
    </g>
    <!-- The values go to the shell's label layer, over every mark. -->
    <Teleport :to="labelLayer" defer :disabled="!labelLayer">
      <g
        v-for="s in drawn"
        :key="s.key"
        class="dot-bar-labels"
        :style="{ '--saved-trace-opacity': s.opacity }"
        :class="{ 'dot-bar-labels--dim': emphasis != null && emphasis !== s.key }"
      >
        <text
          v-for="l in s.labels"
          :key="l.key"
          :x="l.x"
          :y="l.y"
          :text-anchor="l.anchor"
          dominant-baseline="central"
          :transform="l.turned ? `rotate(-90 ${l.x} ${l.y})` : undefined"
          :clip-path="s.clipText ? clipPath : undefined"
          class="dot-bar-value"
          :class="{ 'dot-bar-value--inside': l.inside }"
          :style="l.inside ? { fill: l.ink, stroke: l.halo } : undefined"
        >
          <template v-if="l.lines">
            <tspan
              v-for="(line, index) in l.lines"
              :key="index"
              :x="l.x"
              :y="l.y + (index - (l.lines.length - 1) / 2) * LINE_H"
              :fill-opacity="index && l.parts ? ASIDE_OPACITY : undefined"
            >
              {{ line }}
            </tspan>
          </template>
          <template v-else-if="l.parts">
            <tspan>{{ l.parts[0] }}</tspan>
            <tspan :fill-opacity="ASIDE_OPACITY">{{ ` · ${l.parts.slice(1).join(' · ')}` }}</tspan>
          </template>
          <template v-else>{{ l.text }}</template>
        </text>
      </g>
      <g v-if="geometry.totals.length" class="dot-bar-totals">
        <text
          v-for="t in geometry.totals"
          :key="t.key"
          :x="t.x"
          :y="t.y"
          :text-anchor="t.anchor"
          dominant-baseline="central"
          class="dot-bar-value dot-bar-total"
        >
          {{ t.text }}
        </text>
      </g>
    </Teleport>
  </g>
</template>

<script setup>
  import { computed, inject, unref } from 'vue'
  import { compactValue } from './format'
  import { measureText } from './textMeasure'
  import { useChartTypography, inkBox, lineBox } from './chartTypography'
  import {
    useExtentRegistration,
    useReservedBoxes,
    useAnnotationPlacement,
    useMarkInk,
    useMarkLabelLayer,
    useUndrawnLabels,
    nextChartId,
  } from './chartContext'
  import { fillOnCard, inkOn, translucentFill, useDrawnOnDark } from './seriesColors'
  import { barSeriesLanes } from './cartesianLayout'
  import { wordLines } from './categoryLabels'
  import { chartRadius, DEFAULT_CHART_RADIUS, roundedRect } from './chartShape'
  import { SAVED_FIGURE, savedLabelMap, savedLabelClaims, fitSavedLabels } from './savedFigureContext'
  import { CHART_INTERVAL } from './intervalLayout'
  import { PLACEMENT_GAP, onMarkInk, overlaps } from './annotationPlacement'

  const presentation = inject(SAVED_FIGURE, null)
  // A saved funnel's bars stand centred, each joined to the next stage.
  const funnel = computed(() => !!unref(presentation)?.funnel)
  const dark = useDrawnOnDark()
  const intervals = inject(CHART_INTERVAL, null)
  const savedLabels = computed(() => savedLabelMap(unref(presentation)))
  const labelLayer = useMarkLabelLayer()
  // The other marks' ink, a combo's line and its markers, which a fitted
  // label stays off as it does the bars beside its own.
  const markInk = useMarkInk()

  /**
   * The bars, drawn inside `CartesianChart`'s `marks` slot from what the shell
   * hands it: every series with its pixel coordinates (`c` along the category
   * axis, `v0`/`v1` along the value axis, a stack's span, or the zero baseline
   * for a lone bar), the band geometry and the formats. Single, grouped (2px
   * gaps inside the band, thinner once the band cannot spare them), stacked
   * and 100% stacks, upright or horizontal. The outer end is rounded, never by
   * more than half the bar's thickness or length; the end on the baseline is
   * square unless asked, and a stack's inner joins stay square. Value
   * labels in the compact reading take one place per chart: inside every
   * bar's end when every bar holds its own, else past every bar's end, and
   * then the shell is asked for the room they need past the longest bar
   * (`endRoom`, through `CHART_EXTENTS`). A bar drawn with an interval
   * (`CHART_INTERVAL`) has a whisker standing through the middle of its end,
   * where its value would print, so its label stands past the whisker's far
   * cap instead. The values are drawn in the shell's label layer
   * (`useMarkLabelLayer`), over every mark, so a combo's line passes under a
   * bar's number rather than through it; each wears a halo of what it stands
   * on, the card, or inside a bar its own fill. Outside a shell they stay
   * in place. Hover is the shell's: it lights the category's band behind
   * these marks, so a pointer moving over 2,000 bars re-renders none of them.
   * Like `HeatmapCells`, this component re-renders only when the layout, the
   * data or the legend's emphasis change.
   *
   * Every fill goes through `style`, never a `fill` attribute: a series colour
   * may be `hsl(var(--primary))`, which resolves only in CSS. (That note lives
   * here rather than in the template because a comment inside the exported
   * SVG must not contain two dashes.)
   */
  defineOptions({ inheritAttrs: false })
  const props = defineProps({
    plot: { type: Object, required: true },
    horizontal: { type: Boolean, default: false },
    /** The shell's series in view, each with `color`, `key` and pixel points. */
    series: { type: Array, required: true },
    bandStep: { type: Number, default: 0 },
    bandwidth: { type: Number, default: 0 },
    stacked: { type: Boolean, default: false },
    percent: { type: Boolean, default: false },
    fmt: { type: String, default: '' },
    currency: { type: String, default: '' },
    rightFmt: { type: String, default: '' },
    rightCurrency: { type: String, default: '' },
    /** The saved figure's separators (Plotly's `layout.separators`) its readings print in. */
    separators: { type: String, default: '' },
    /** The workspace's locale (BCP 47) its readings print in, where the figure has one. */
    locale: { type: String, default: '' },
    /** 'auto' labels every bar when every label has a place; true draws the ones that fit; false none. */
    showValues: { type: [Boolean, String], default: 'auto' },
    /** The full SVG, including room reserved around its plot. */
    bounds: { type: Object, default: null },
    clipPath: { type: String, default: undefined },
    /** The legend's hovered series key: the others dim. */
    emphasis: { type: String, default: null },
    /** `sign` colours negative bars with the destructive token (single series). */
    colorBy: { type: String, default: '' },
    /**
     * Also round the end on the baseline. Square by default: a bar grows from
     * its baseline, and a rounded foot lifts it off zero, so a diverging
     * chart's bars read as pills floating either side of the axis.
     */
    roundBase: { type: Boolean, default: false },
    /** Opt in to rounded joins between segments, without moving their value endpoints. */
    roundSegments: { type: Boolean, default: false },
    /** Each stack's total, semibold, past the stack's end (`stackTotalLabels`). */
    stackTotal: { type: Boolean, default: false },
    radius: { type: Number, default: DEFAULT_CHART_RADIUS },
    /** Points notes are pinned to, `{ xi, y, axis }` in the shell's view: the bar under one gives its outside label to the note. */
    pins: { type: Array, default: () => [] },
    /** The value axis' scale, value to pixels, which an interval's whiskers are drawn on. */
    y: { type: Function, default: null },
  })

  const PAD = 4
  const DESTRUCTIVE = 'hsl(var(--destructive, 0 84% 60%))'
  // The most of the chart's height a turned label may run up, so the plot
  // keeps the rest (`turnable`).
  const TURNED_SHARE = 1 / 3

  // A value label's type, from the theme: the font it is measured in, the
  // height of its ink (inside a bar) and the line box it occupies (what the
  // shell must keep above the plot so a label past the tallest bar stays
  // inside the SVG). One source for the measuring and the stylesheet, or a
  // chart reserves room for 11px and prints 14px.
  const chartText = useChartTypography()
  const LABEL_FONT = computed(() => chartText.value.font.value)
  const LABEL_H = computed(() => inkBox(chartText.value.size.value))
  const LINE_H = computed(() => lineBox(chartText.value.size.value))
  // Values print in tabular digits. Measure them like the pie legend's
  // readings, or narrow proportional digits (notably 1) understate the box.
  const readingWidth = text => measureText(text.replace(/\d/g, '0'), LABEL_FONT.value)
  // A stack's total reads a step heavier than its segments, as a line's last
  // value does; the value role is regular, so its font takes the weight.
  const totalWidth = text => measureText(text.replace(/\d/g, '0'), `600 ${LABEL_FONT.value}`)

  const radius = computed(() => chartRadius(props.radius))
  // A connector is its upper stage's colour, this much of it on the card,
  // where the figure gives it none.
  const CONNECTOR_ALPHA = 0.35
  // A funnel stage reads its first part (the value textinfo leads with) at
  // full ink and the shares after it a step quieter, so the count leads; any
  // other label's lines read alike.
  const ASIDE_OPACITY = 0.72
  // A funnel stage is a block the eye follows down, rounded as a Dot card's
  // controls are (rounded-12) rather than as a thin bar's end.
  const STAGE_RADIUS = 12

  // Whether the slot across the bar has room for its label at all: a row
  // thinner than a line of text, or a bar narrower than its label, has none.
  const roomAcross = ({ across, w }) => (props.horizontal ? across >= LABEL_H.value : across >= w + PAD)
  // The fill a label inside its bar is read on: the bar's colour, or for a
  // translucent funnel stage that colour as the card shows it through, which
  // Plotly prints inside too. Any other translucent bar has no fixed ground.
  const groundOf = ({ color, opacity }) =>
    opacity === 1 && !translucentFill(color) ? color : funnel.value ? fillOnCard(color, opacity, dark.value) : null
  // Whether the bar itself holds the label: a ground to ink it on, longer
  // than the text plus padding, and (upright) wide enough for it.
  const holds = l =>
    groundOf(l) != null &&
    (props.horizontal ? l.len >= l.w + 2 * PAD : l.len >= LABEL_H.value + 2 * PAD && l.thick >= l.w + 2 * PAD)
  // A funnel stage's label on its parts' lines, as Plotly breaks it, where
  // the bar holds those but not the one line: as wide as its widest part,
  // and a line of the bar's thickness for each.
  const holdsParts = l => !!l.parts && l.thick >= l.parts.length * LINE_H.value && holds({ ...l, w: l.partsW })
  // The label inside the bar's end, or a funnel's in its middle.
  function placeInside({ positive, lo, hi, mid }) {
    if (funnel.value && props.horizontal) return { x: (lo + hi) / 2, y: mid, anchor: 'middle', inside: true }
    if (props.horizontal) {
      return positive
        ? { x: hi - PAD, y: mid, anchor: 'end', inside: true }
        : { x: lo + PAD, y: mid, anchor: 'start', inside: true }
    }
    return positive
      ? { x: mid, y: lo + PAD + LABEL_H.value / 2, anchor: 'middle', inside: true }
      : { x: mid, y: hi - PAD - LABEL_H.value / 2, anchor: 'middle', inside: true }
  }
  // The label just past the bar's end. Past the high end is always possible,
  // the shell reserves that room, and a negative bar takes the far side of
  // the baseline when the plot has no room past its own end (a hair-thin
  // negative among millions is labelled right of the zero line).
  function placeOutside({ positive, lo, hi, mid, w }) {
    const { plot } = props
    if (props.horizontal) {
      const right = { x: hi + PAD, y: mid, anchor: 'start', inside: false }
      const left = { x: lo - PAD, y: mid, anchor: 'end', inside: false }
      return positive || lo - PAD - w < plot.x ? right : left
    }
    const above = { x: mid, y: lo - PAD - LABEL_H.value / 2, anchor: 'middle', inside: false }
    const below = { x: mid, y: hi + PAD + LABEL_H.value / 2, anchor: 'middle', inside: false }
    return positive || hi + PAD + LABEL_H.value > plot.y + plot.h ? above : below
  }

  const isBar = s => !s.kind || s.kind === 'bar'
  // Whether a note's value lies on the bar, base to end, and was read on the
  // bar's own axis, since a percent on the right axis is not a euro here.
  const onBar = (v, y) => (y >= 0 ? v >= 0 && v <= y + 1e-9 : v <= 0 && v >= y - 1e-9)
  const sameAxis = (pin, s) => (pin.axis ?? 'left') === (s.axis ?? 'left')
  const optsFor = s =>
    s.axis === 'right'
      ? { fmt: props.rightFmt, currency: props.rightCurrency, separators: props.separators, locale: props.locale }
      : { fmt: props.fmt, currency: props.currency, separators: props.separators, locale: props.locale }

  // The span along the value axis a bar's interval whisker covers, in
  // pixels, or null where none is drawn. `ChartInterval` draws them on the
  // left scale and never on a stack.
  function whiskerOf(s, p) {
    const bound = props.stacked || !props.y ? null : unref(intervals)?.bounds?.get(s.key)?.get(p.x)
    if (!bound) return null
    const ends = [props.y(bound.lower), props.y(bound.upper)]
    return ends.every(Number.isFinite) ? [Math.min(...ends), Math.max(...ends)] : null
  }

  // One side of a connector, from one stage's edge to the next's: a curve
  // that leaves and meets each edge upright, so the funnel's outline runs on
  // from its rounded stages without a corner, as one stream narrowing.
  const at = (x, y) => `${Math.round(x * 100) / 100} ${Math.round(y * 100) / 100}`
  function neckPath([x0, y0], [x1, y1]) {
    const m = (y0 + y1) / 2
    return `C${at(x0, m)} ${at(x1, m)} ${at(x1, y1)}`
  }

  const gradientId = nextChartId('funnel-connector')

  // The connectors joining each of a funnel's stages to the next, in the
  // series' own colour unless the figure gave them one: the region between
  // one bar's foot and the next bar's head, and its two sides where the
  // figure draws them. A stage the series lacks is crossed, as Plotly joins
  // each of a trace's stages to its own next one.
  function funnelConnectors(ends, thick, connector, idPrefix) {
    if (!connector) return []
    const line = connector.line
    return ends.slice(1).flatMap((end, i) => {
      const before = ends[i]
      // The upper bar's foot and the next bar's head, which lies below it.
      const [foot, head] = [before.a0 + thick, end.a0]
      if (head < foot) return []
      // From the flat of one edge to the flat of the next, each side easing
      // out of the upper stage and into the lower one.
      const [a, b, c, d] = [
        [before.lo + before.insetLo, foot],
        [before.hi - before.insetHi, foot],
        [end.hi - end.insetHi, head],
        [end.lo + end.insetLo, head],
      ]
      // Unless the figure colours it, a connector runs from a tint of the
      // stage it leaves to one of the stage it meets.
      const [from, to] = [before, end].map(stage => fillOnCard(stage.color, CONNECTOR_ALPHA, dark.value))
      const blend = connector.fill == null && from !== to
      const gradient = blend ? { id: `${idPrefix}-${i}`, y1: foot, y2: head, from, to } : null
      const region = {
        key: `${end.key}-region`,
        d: `M${at(...a)}L${at(...b)}${neckPath(b, c)}L${at(...d)}${neckPath(d, a)}Z`,
        style: { fill: gradient ? `url(#${gradient.id})` : (connector.fill ?? from), stroke: 'none' },
        gradient,
      }
      if (!line) return [region]
      return [
        region,
        {
          key: `${end.key}-sides`,
          d: `M${at(...a)}${neckPath(a, d)}M${at(...b)}${neckPath(b, c)}`,
          style: {
            fill: 'none',
            stroke: line.color,
            strokeWidth: `${line.width}px`,
            strokeDasharray: line.dash || 'none',
          },
        },
      ]
    })
  }

  const labelBox = label => {
    const h = (label.lines?.length ?? 1) * LINE_H.value
    return {
      x: label.anchor === 'end' ? label.x - label.w : label.anchor === 'middle' ? label.x - label.w / 2 : label.x,
      y: label.y - h / 2,
      w: label.w,
      h,
    }
  }

  // Every bar's path and label, computed once per layout change. Each bar
  // also keeps its box, which the specs read.
  const geometry = computed(() => {
    const none = { series: [], totals: [], placement: null, endRoom: 0, startRoom: 0, undrawn: [] }
    const list = props.series.filter(isBar)
    const n = list.length
    if (!n) return none
    const H = props.horizontal
    // Grouped bars share the band with 2px gaps, the gap shrinks to what the
    // band can spare once the bars are hairlines, and a group never reaches
    // into the next category's step, so two series never trade places. The
    // arithmetic is `barLanes` because the shell reads the same answer to say
    // where a series' lane is (`seriesX`), and two copies of it drift.
    const lanes = barSeriesLanes(list, {
      bandwidth: props.bandwidth,
      bandStep: props.bandStep,
      stacked: props.stacked,
      overlay: unref(presentation)?.barMode === 'overlay',
      axisGroups: unref(presentation)?.barLanes === 'axis',
    })
    // In a stack only the outermost segment of each sign gets a rounded end,
    // and a funnel's centred pile is rounded at its first segment's too.
    const outerPos = new Map()
    const outerNeg = new Map()
    const firstPos = new Map()
    if (props.stacked) {
      list.forEach((s, si) =>
        s.points.forEach((p, i) => {
          if (p.y1 == null || p.y1 === p.y0) return
          const end = `${s.axis || 'left'}:${i}`
          ;(p.y1 > p.y0 ? outerPos : outerNeg).set(end, si)
          if (p.y1 > p.y0 && !firstPos.has(end)) firstPos.set(end, si)
        })
      )
    }
    const forced = props.showValues === true || props.showValues === 'true'
    // A chart whose bars carry intervals prints no values unless asked to:
    // the tooltip reads each value with its interval, and a precise number
    // at the bar's end competes with the uncertainty the chart exists to show.
    const whiskered = list.some(s => s.points.some(p => p.v0 != null && whiskerOf(s, p)))
    const off =
      !savedLabels.value && (props.showValues === false || props.showValues === 'false' || (whiskered && !forced))

    // Pass one: the bars, and every label with its text and the room it has.
    const series = list.map((s, si) => {
      const opts = optsFor(s)
      const { thick, gap, grouped, offset } = lanes.get(s.key)
      const across = grouped ? thick + gap : props.bandStep
      const bars = []
      const labels = []
      const ends = []
      s.points
        .flatMap((point, index) =>
          point.observations
            ? point.observations.map((observation, j) => ({
                ...point,
                ...observation,
                categoryIndex: index,
                observationIndex: j,
              }))
            : [point]
        )
        .forEach((p, i) => {
          if (p.y == null || p.c == null || p.v0 == null || p.v1 == null) return
          const positive = p.y1 != null ? p.y1 >= p.y0 : p.y >= 0
          const a0 = p.c + offset - thick / 2
          const lo = Math.min(p.v0, p.v1)
          const hi = Math.max(p.v0, p.v1)
          const len = hi - lo
          const whisker = whiskerOf(s, p)
          const key = `${s.key}-${i}`
          const color =
            p.color || s.pointColors?.get(p.x) || (props.colorBy === 'sign' && p.y < 0 ? DESTRUCTIVE : s.color)
          const stageEnd = { key, a0, lo, hi, stage: p.x, color, insetLo: 0, insetHi: 0 }
          ends.push(stageEnd)
          if (len > 0) {
            const end = `${s.axis || 'left'}:${i}`
            const outer =
              props.roundSegments ||
              (p.outer ?? (!props.stacked || (positive ? outerPos.get(end) : outerNeg.get(end)) === si))
            let corners = []
            let stageRadius = 0
            if (outer) corners = H ? (positive ? ['tr', 'br'] : ['tl', 'bl']) : positive ? ['tl', 'tr'] : ['bl', 'br']
            if (
              (props.roundBase && (!props.stacked || p.y0 === 0)) ||
              (props.roundSegments && props.stacked && p.y0 !== 0)
            ) {
              corners.push(...(H ? (positive ? ['tl', 'bl'] : ['tr', 'br']) : positive ? ['bl', 'br'] : ['tl', 'tr']))
            }
            if (funnel.value && H) {
              // A funnel's stage is rounded at both ends, a stacked one's
              // pile at its first and last segment's, and its connectors
              // leave the flat of each edge, inside the rounded corners.
              const first = !props.stacked || firstPos.get(end) === si
              corners = [...(first ? ['tl', 'bl'] : []), ...(outer ? ['tr', 'br'] : [])]
              // A small stage stays a rounded block, never a pill, so it keeps
              // a flat edge (half its length) for its connectors.
              stageRadius = Math.min(STAGE_RADIUS, len / 4, thick / 2)
              stageEnd.insetLo = first ? stageRadius : 0
              stageEnd.insetHi = outer ? stageRadius : 0
            }
            const box = H ? { x: lo, y: a0, w: len, h: thick } : { x: a0, y: lo, w: thick, h: len }
            const r = funnel.value && H ? stageRadius : radius.value
            bars.push({ key, color, ...box, d: roundedRect(box.x, box.y, box.w, box.h, r, corners) })
          }
          // A bar the plot clips, outside a zoomed viewport or a fixed range,
          // is not drawn, so there is nothing for its label to name.
          if (off || p.clipped) return
          // A stack's segment that is not visibly there, zero, or thinner than
          // a hairline, has nowhere for a label and costs the stack none.
          if (props.stacked && len < 1 && !savedLabels.value) return
          const authored = savedLabels.value?.get(s.name)
          const literal = p.index != null ? p.label : authored?.get(String(p.x))
          if (savedLabels.value && !literal) return
          // A funnel stage's parts, its value and shares, read on one line,
          // parted by a middle dot, unless only their own lines fit.
          const parts = funnel.value && literal?.includes('\n') ? literal.split('\n') : null
          const text =
            parts?.join(' · ') ??
            literal ??
            (props.percent && p.y1 != null
              ? compactValue(p.y1 - p.y0, { fmt: 'percent-unit', separators: props.separators, locale: props.locale })
              : compactValue(p.y, opts))
          const w = readingWidth(text)
          const pinned =
            !props.stacked &&
            props.pins.some(pin => pin.xi === (p.categoryIndex ?? i) && sameAxis(pin, s) && onBar(pin.y, p.y))
          const required = !!authored && unref(presentation)?.labelPolicy?.[s.name] !== 'adaptive'
          labels.push({
            key,
            text,
            value: p.y,
            series: s.key,
            where: [p.categoryIndex ?? i, p.observationIndex ?? null],
            color,
            opacity: s.savedStyle?.opacity ?? 1,
            positive,
            // Past the end means past the whisker too: the label clears
            // whichever reaches further, the bar or its interval.
            lo: whisker ? Math.min(lo, whisker[0]) : lo,
            hi: whisker ? Math.max(hi, whisker[1]) : hi,
            whisker: !!whisker,
            len,
            mid: a0 + thick / 2,
            stage: p.x,
            thick,
            across,
            w,
            ...(parts ? { parts, partsW: Math.max(...parts.map(readingWidth)) } : {}),
            pinned,
            required,
            unread: s.savedStyle?.hover === false,
          })
        })
      const connectors =
        funnel.value && H ? funnelConnectors(ends, thick, s.savedStyle?.connector, `${gradientId}-${si}`) : []
      return {
        key: s.key,
        bars,
        connectors,
        // A gradient is never drawn itself, so it stands beside its connectors with no defs of its own.
        gradients: connectors.flatMap(c => (c.gradient ? [c.gradient] : [])),
        ends,
        labels,
        opacity: s.savedStyle?.opacity ?? 1,
        clipText: s.savedStyle?.clipText !== false,
      }
    })

    // One place per chart: inside every bar's end when every bar holds its
    // label, else past every end. A stack's segments take inside only, past
    // a segment's end is the next segment. A whisker crosses the inside of
    // its bar's end, so a chart drawing one prints past every end. A
    // funnel's stage reads inside its bar where it fits, on one line or else
    // on its parts' lines, and just past its end where it does not, as Plotly
    // prints it: the bars are centred, so the stages' ends never line up for
    // one place to serve them all. A stacked funnel's segment takes inside
    // only, on either.
    const all = series.flatMap(s => s.labels)
    let placement = null
    if (!off && all.length) {
      if (props.stacked) placement = 'stack'
      else if (funnel.value) placement = 'each'
      else placement = !all.some(l => l.whisker) && all.every(l => holds(l)) ? 'inside' : 'outside'
    }
    // An overlaid funnel stands every series' stages on one centre line,
    // the last series in front as Plotly draws it, so the middle of a stage
    // is the front series' to print in. A series behind prints just past its
    // own end where that clears every bar in front of it, and nowhere where
    // a bar in front covers it, as Plotly's front bar covers its label.
    const overlaid = funnel.value && H && unref(presentation)?.barMode === 'overlay'
    const reachInFront = series.map(() => new Map())
    if (overlaid)
      for (let si = series.length - 2; si >= 0; si--) {
        const reach = new Map(reachInFront[si + 1])
        for (const end of series[si + 1].ends) reach.set(end.stage, Math.max(reach.get(end.stage) ?? -Infinity, end.hi))
        reachInFront[si] = reach
      }
    let everyLabelPlaced = true
    // The author's labels with no place on the chart, which the readings at
    // their bars carry instead (`useUndrawnLabels`).
    const undrawn = []
    // Upright bars whose labels all stand above them may turn them (`turnedLine`).
    const upright = !H && placement === 'outside' && all.every(l => l.positive)
    // The forms an author's label may take once its chart is fitted, by label.
    const fittedForms = new Map()
    series.forEach((s, si) => {
      const behind = overlaid && si < series.length - 1
      s.labels = s.labels.flatMap(l => {
        // A bar a note points at gives its outside label's place to the note,
        // so the lead never runs through a value; the tooltip keeps the value.
        // The note stands for that bar, so an author's label given up to it
        // leaves the rest of its series drawn.
        if (placement === 'outside' && l.pinned) {
          if (l.required) undrawn.push(l)
          return []
        }
        let place = null
        if (roomAcross(l) || (savedLabels.value && placement === 'outside' && !H)) {
          const piece = ['stack', 'each'].includes(placement)
          if (behind) place = l.hi > (reachInFront[si].get(l.stage) ?? -Infinity) ? placeOutside(l) : null
          else if (placement === 'inside' || (piece && holds(l))) place = placeInside(l)
          else if (piece && holdsParts(l)) place = { ...placeInside(l), lines: l.parts, w: l.partsW }
          else if (placement === 'outside' || placement === 'each') place = placeOutside(l)
        }
        // A stack's labels stand inside their segments or nowhere, since past
        // a segment's end is the next segment. One whose segment is only too
        // short for it (opaque, and wide enough to hold it were it longer) is
        // left out on its own and the rest stand: the sliver says by its
        // height why it carries no words, as it does in Plotly, which shrinks
        // them past reading, so the labels beside it do not read as saying
        // more than it did. Its reading says it.
        if (!place && placement === 'stack' && l.required && roomAcross(l) && holds({ ...l, len: Infinity })) {
          undrawn.push(l)
          return []
        }
        if (!place && (!savedLabels.value || !l.required)) {
          if (!savedLabels.value) everyLabelPlaced = false
          return []
        }
        const bounds = s.clipText && props.clipPath ? props.plot : props.bounds
        const label = {
          key: l.key,
          text: l.text,
          w: l.w,
          required: l.required,
          unread: l.unread,
          stacked: placement === 'stack',
          // A funnel prints every stage's label, as Plotly does.
          funnel: funnel.value,
          series: l.series,
          // Every bar series of a chart stands beside the others, grouped,
          // stacked or overlaid, so their labels settle together.
          group: 'bars',
          where: l.where,
          bounds,
          parts: l.parts,
          ...place,
          // A halo in a translucent fill would darken the fill around
          // the glyphs, so a label on one has none.
          ink: place?.inside ? inkOn(groundOf(l)) : '',
          halo: place?.inside ? (groundOf(l) === l.color ? l.color : 'none') : '',
          // Where an author's label may stand, best first (`fitSavedLabels`):
          // where the figure put it, then the forms a fitted chart offers.
          candidates: savedLabels.value && place ? [{ ...place, box: labelBox({ w: l.w, ...place }) }] : [],
        }
        if (savedLabels.value && l.required && place)
          fittedForms.set(label, {
            slotted: slotLine(l, place),
            turned: upright && bounds && bounds !== props.plot ? turnedLine(l, bounds) : null,
          })
        return [label]
      })
    })
    // The author's labels stand where the figure put them when every series
    // fits there, and a chart that fits is laid out as it always was. Where one
    // does not, the chart is fitted, and every label of it offers the same
    // forms: each within its bar's slot, on two lines where one does not fit
    // (`slotLine`), where every label has that form; else turned
    // (`turnedLine`), where every label may turn (`turnable`). No label of the
    // chart may cover a bar but its own. The strip above the plot holds the
    // form offered, never the one taken, and once it has come down it does
    // not go back up and down again (`heldStrip`).
    let lines = 1
    let turned = 0
    if (savedLabels.value) {
      const candidates = series.flatMap(s => s.labels)
      const authored = candidates.filter(label => label.required)
      const forms = authored.map(label => fittedForms.get(label))
      const slotted = forms.every(form => form?.slotted)
      const turns = !slotted && turnable(authored, forms, series)
      authored.forEach((label, i) => {
        if (forms[i]) label.candidates.push(slotted ? forms[i].slotted : null, turns ? forms[i].turned : null)
      })
      const options = { air: PLACEMENT_GAP }
      let fitted = fitSavedLabels(candidates, props.bounds, { ...options, forms: 1 })
      if (fitted.leftOut.size) {
        const coversBar = coversOtherBar(series)
        const onInk = (box, label) => coversBar(box, label) || onMarkInk(markInk.others(), box)
        fitted = fitSavedLabels(candidates, props.bounds, { ...options, onInk })
        if (slotted && forms.some(form => form.slotted.lines)) lines = 2
        // A turned label runs up from its bar's end, so the strip above the
        // plot holds the longest.
        if (turns) turned = Math.max(...authored.map(label => label.w)) + PAD
      }
      ;({ lines, turned } = heldStrip(all, lines, turned))
      for (const s of series)
        s.labels = s.labels.flatMap(label => {
          const offer = fitted.placed.get(label)
          if (offer) return [Object.assign(label, offer)]
          if (label.required) undrawn.push(label)
          return []
        })
    }
    // Reserve the desired extent even on the first layout, before the shell
    // has made room for it. Otherwise a failed fit can prevent its own repair.
    // Optional numeric labels must not squeeze out the chart's ruler. Their
    // exact readings remain in hover when a narrow card cannot fit them.
    const optional = savedLabels.value && !all.some(label => label.required) && props.bounds
    const roomPast = labels => {
      if (!labels.length) return 0
      const room = H ? Math.ceil(Math.max(...labels.map(l => l.w))) + 2 * PAD : stripOf(lines, turned)
      return optional ? Math.min(room, props.bounds.w * 0.2) : room
    }
    const outside = placement === 'outside' ? all : []
    const totals =
      props.stackTotal && props.stacked && !props.percent && !savedLabels.value && !funnel.value
        ? stackTotalLabels(list, lanes)
        : []
    const endRoom = Math.max(roomPast(outside), roomPast(totals.filter(t => t.positive)))
    // A negative bar's label stands past its low end, which is the plot's own
    // edge where that end is a sliver past zero (`niceWithStep`): the shell
    // keeps it room there too (`startRoom`).
    const startRoom = Math.max(roomPast(outside.filter(l => !l.positive)), roomPast(totals.filter(t => !t.positive)))
    // Never half-labelled: unless forced, one label without a place hides them all.
    if (off || (!forced && !everyLabelPlaced)) for (const s of series) s.labels = []
    // A stack of one segment would print its figure twice, inside and past
    // its end: the total the author asked for stands alone.
    const lone = new Set(totals.filter(t => t.lone).map(t => t.stack))
    if (lone.size)
      series.forEach((s, si) => {
        const axis = list[si].axis || 'left'
        s.labels = s.labels.filter(l => !lone.has(`${axis}:${l.where[0]}`))
      })
    // The boxes those readings stand in. A label printed *inside* a bar is
    // already on the mark and claims nothing; one past a bar's end is a
    // reading in the whitespace, and no annotation's label may cover it
    // (`useReservedBoxes`).
    const labelBoxes = [...series.flatMap(s => s.labels.filter(l => !l.inside)), ...totals].map(labelBox)
    return { series, totals, placement, endRoom, startRoom, labelBoxes, undrawn }
  })
  // Each stack's total, the net of the segments it draws, past the end of its
  // sign: above a positive stack, below a negative one (right and left when
  // horizontal), in the room the shell keeps past the plot. A stack the plot
  // cuts, past its viewport or an authored range, names nothing, so no total
  // is clipped and none needs the plot's clip, which ends a few pixels past
  // the plot and would cut the tallest stack's. The totals print together or
  // not at all: a total that has no room across its bar would leave the rest
  // reading as the whole story, and the hover's total says it. A stack missing
  // a series it stacks (no row for it there, or a band with holes) has no
  // total to print: its sum is of what was reported, which the hover calls
  // partial (`stackSeries`). It prints none and the complete stacks keep
  // theirs, since rows a GROUP BY never returned are common.
  function stackTotalLabels(list, lanes) {
    const { plot } = props
    const [catLo, catHi] = props.horizontal ? [plot.y, plot.y + plot.h] : [plot.x, plot.x + plot.w]
    const [valLo, valHi] = props.horizontal ? [plot.x, plot.x + plot.w] : [plot.y, plot.y + plot.h]
    const cut = ({ lo, hi, mid }) => mid < catLo || mid > catHi || lo < valLo - 0.5 || hi > valHi + 0.5
    const stacks = new Map()
    const partial = new Set()
    for (const s of list) {
      const { offset } = lanes.get(s.key)
      s.points.forEach((p, i) => {
        const key = `${s.axis || 'left'}:${i}`
        if (p.y == null || p.holes) partial.add(key)
        if (p.y == null || p.c == null || p.v0 == null || p.v1 == null) return
        const stack = stacks.get(key) ?? {
          key,
          total: 0,
          segments: 0,
          lo: Infinity,
          hi: -Infinity,
          mid: p.c + offset,
          opts: optsFor(s),
        }
        stack.total += p.y
        // A segment thinner than a hairline carries no label of its own.
        if (Math.abs(p.v1 - p.v0) >= 1) stack.segments += 1
        stack.lo = Math.min(stack.lo, p.v0, p.v1)
        stack.hi = Math.max(stack.hi, p.v0, p.v1)
        stack.clipped = stack.clipped || !!p.clipped
        stacks.set(key, stack)
      })
    }
    const totals = [...stacks.values()]
      .filter(stack => !stack.clipped && !cut(stack) && !partial.has(stack.key))
      .map(({ key, total, segments, lo, hi, mid, opts }) => {
        const text = compactValue(total, opts)
        return {
          key: `total-${key}`,
          stack: key,
          lone: segments <= 1,
          text,
          positive: total >= 0,
          lo,
          hi,
          mid,
          w: totalWidth(text),
          across: props.bandStep,
        }
      })
    if (!totals.every(roomAcross)) return []
    return totals.map(t => ({ ...t, ...placeOutside(t) }))
  }
  // Whether a label's box covers a bar other than its own, which carries its key.
  function coversOtherBar(series) {
    const bars = series.flatMap(s => s.bars).sort((a, b) => a.x - b.x)
    const widest = Math.max(0, ...bars.map(bar => bar.w))
    return (box, label) => {
      let lo = 0
      let hi = bars.length
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (bars[mid].x + widest <= box.x) lo = mid + 1
        else hi = mid
      }
      for (let i = lo; i < bars.length && bars[i].x < box.x + box.w; i++)
        if (bars[i].key !== label.key && overlaps(box, bars[i])) return true
      return false
    }
  }
  // The label within its bar's slot, the air between two labels kept, as a
  // category name stands within its band (`wordLines`): on its one line where
  // that fits, else on two broken between words where every word fits, so a
  // label wider than its bar still stands whole. Past an upright bar's end
  // only; null where it takes more than two lines.
  function slotLine(l, place) {
    if (props.horizontal || place.inside) return null
    const lines = wordLines(l.text, l.across - PLACEMENT_GAP, LABEL_FONT.value, readingWidth)
    if (!lines || lines.length > 2) return null
    if (lines.length === 1) return { ...place, box: labelBox({ ...place, w: l.w }) }
    const w = Math.max(...lines.map(readingWidth))
    // Above a bar the first line stands one line higher; below, the second one
    // lower. `y` is the middle of the two, where the template centres them.
    const y = place.y < l.lo ? place.y - LINE_H.value / 2 : place.y + LINE_H.value / 2
    return { ...place, y, lines, box: { x: place.x - w / 2, y: y - LINE_H.value, w, h: 2 * LINE_H.value } }
  }
  // Whether every one of the author's labels may turn: each past an upright
  // bar's end, no longer than a share of the chart's height, so the bars keep
  // the most of it, and each in a column of its own, a line wide over its
  // bar, that no other bar crosses and no other label's column comes within
  // the air of. Turned there, a label fits however tall the bars stand.
  function turnable(labels, forms, series) {
    const ups = forms.map(form => form?.turned)
    if (!ups.length || !ups.every(up => up && up.box.h + PAD <= props.bounds.h * TURNED_SHARE)) return false
    const mids = ups.map(up => up.x).sort((a, b) => a - b)
    if (mids.some((x, i) => i > 0 && x - mids[i - 1] < LINE_H.value + PLACEMENT_GAP)) return false
    const crosses = coversOtherBar(series)
    return !labels.some((label, i) => crosses({ ...ups[i].box, y: props.bounds.y, h: props.bounds.h }, label))
  }
  // The label turned to run up from its bar's end, a line wide, where bars
  // stand closer than their labels are long, as a dense axis turns its
  // names. It is judged with the strip above the plot already holding it
  // (`bounds` raised by its length), since that strip is what it asks for.
  function turnedLine(l, bounds) {
    const y = l.lo - PAD
    const box = { x: l.mid - LINE_H.value / 2, y: y - l.w, w: LINE_H.value, h: l.w }
    return {
      x: l.mid,
      y,
      anchor: 'start',
      inside: false,
      turned: true,
      box,
      bounds: { ...bounds, y: bounds.y - l.w - PAD, h: bounds.h + l.w + PAD },
    }
  }
  // The strip above an upright plot that holds labels `lines` deep, or
  // turned and `turned` long.
  const stripOf = (lines, turned) => Math.max(lines * LINE_H.value + PAD, Math.ceil(turned))
  // The strip the author's labels last asked for, and the chart it was asked
  // for (`heldStrip`).
  let asked = null
  // The labels are judged in a plot their own strip sizes. Two lines above
  // the plot can leave room for a tick fewer, so a narrower ruler and wider
  // bars, where the labels stand on one line as the figure put them and give
  // the second back; the tick returns, and they need two lines again. Judged
  // afresh each pass, the chart went round for ever and froze the tab. So
  // under one chart (its size, the type, its labels and their values, which
  // the strip does not move) the strip may come down, as it does once the
  // shell has made room after a first layout, but once it has come down and
  // is asked up again it stays up, and the plot it leaves is the one the
  // labels are drawn in.
  function heldStrip(labels, lines, turned) {
    const chart = JSON.stringify([
      props.bounds?.w,
      props.bounds?.h,
      LABEL_FONT.value,
      props.horizontal,
      props.stacked,
      labels.map(label => [label.key, label.text, label.value, label.w]),
    ])
    const last = asked?.chart === chart ? asked : null
    const held = !!last && (last.held || (last.fell && stripOf(lines, turned) > last.room))
    if (held) {
      lines = Math.max(lines, last.lines)
      turned = Math.max(turned, last.turned)
    }
    const room = stripOf(lines, turned)
    asked = { chart, lines, turned, room, fell: !!last && (last.fell || room < last.room), held }
    return { lines, turned }
  }
  const placedLabel = useAnnotationPlacement(
    computed(() => (savedLabels.value ? savedLabelClaims(geometry.value.series) : []))
  )
  // The author's readings, which the chart's annotations shed in part, are
  // shed whole (`savedLabelClaims`), as `fitSavedLabels` leaves them out.
  const drawn = computed(() =>
    geometry.value.series.map(series =>
      savedLabels.value ? { ...series, labels: series.labels.filter(label => !placedLabel(label.key).shed) } : series
    )
  )
  useUndrawnLabels(
    computed(() => [
      ...geometry.value.undrawn,
      ...(savedLabels.value
        ? geometry.value.series.flatMap(series =>
            series.labels.filter(label => label.required && placedLabel(label.key).shed)
          )
        : []),
    ])
  )
  // A combo's lines fit their labels clear of the bars.
  markInk.register(
    computed(() =>
      savedLabels.value && props.series.some(s => !isBar(s))
        ? { boxes: geometry.value.series.flatMap(s => s.bars.map(({ x, y, w, h }) => ({ x, y, w, h }))), runs: [] }
        : null
    )
  )
  const placement = computed(() => geometry.value.placement)
  const endRoom = computed(() => geometry.value.endRoom)
  useReservedBoxes(computed(() => (savedLabels.value ? [] : geometry.value.labelBoxes)))
  useExtentRegistration(
    computed(() => {
      const { endRoom, startRoom } = geometry.value
      return endRoom > 0 || startRoom > 0 ? { endRoom, startRoom } : null
    })
  )

  defineExpose({ drawn, placement, endRoom })
</script>

<style scoped>
  .dot-bar-series {
    opacity: var(--saved-trace-opacity, 1);
    transition: opacity 0.15s;
  }
  .dot-bar-series--dim,
  .dot-bar-labels--dim {
    opacity: calc(var(--saved-trace-opacity, 1) * 0.35);
  }
  .dot-bar-labels {
    opacity: var(--saved-trace-opacity, 1);
    transition: opacity 0.15s;
  }
  /* The halo parts a line from the number it passes under; painted beneath
     the glyphs, it never thins them. */
  .dot-bar-value {
    font-size: var(--dot-chart-value-size, 11px);
    font-variant-numeric: tabular-nums;
    fill: hsl(var(--foreground, 24 10% 10%));
    paint-order: stroke;
    stroke: var(--dot-card-bg, hsl(var(--card, 0 0% 100%)));
    stroke-width: 3px;
    stroke-linejoin: round;
    pointer-events: none;
  }
  .dot-bar-value--inside {
    font-weight: 500;
  }
  .dot-bar-total {
    font-weight: 600;
  }
</style>
