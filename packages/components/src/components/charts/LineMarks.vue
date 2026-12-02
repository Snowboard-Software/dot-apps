<template>
  <g class="dot-lines">
    <defs v-if="savedPaths || clipPath">
      <clipPath v-if="savedPaths" :id="curveClipId">
        <rect :x="plot.x" :y="plot.y" :width="plot.w" :height="plot.h" />
      </clipPath>
      <clipPath v-if="clipPath" :id="labelClipId">
        <rect :x="labelArea.x" :y="labelArea.y" :width="labelArea.w" :height="labelArea.h" />
      </clipPath>
    </defs>
    <g
      v-for="s in drawn"
      :key="s.key"
      :clip-path="s.unclipped ? markClipPath : clipPath"
      class="dot-line-series"
      :style="{ '--saved-trace-opacity': s.opacity }"
      :class="{ 'dot-line-series--dim': emphasis != null && emphasis !== s.key }"
    >
      <path
        v-if="s.area"
        :d="s.area"
        :clip-path="s.clip ? `url(#${curveClipId})` : undefined"
        class="dot-line-area"
        :style="{ fill: s.fillColor || s.color, fillOpacity: s.fillColor ? 1 : undefined }"
      />
      <path
        v-if="s.d && !s.pointsOnly"
        :d="s.d"
        :clip-path="s.clip ? `url(#${curveClipId})` : undefined"
        class="dot-line-path"
        :class="{ 'dot-line-path--dashed': s.dash }"
        :style="{ stroke: s.color, strokeWidth: s.width }"
        :stroke-dasharray="s.dash || undefined"
      />
      <component :is="mark.tag" v-for="mark in s.marks" :key="mark.key" v-bind="mark.attrs" />
    </g>
    <!-- Labels last, so no line runs over a value. -->
    <g class="dot-line-labels" :clip-path="clipPath ? `url(#${labelClipId})` : undefined">
      <g v-for="s in drawn" :key="s.key" :style="{ opacity: s.opacity }">
        <text
          v-for="l in s.labels"
          :key="l.key"
          :x="l.x"
          :y="l.y"
          :text-anchor="l.anchor"
          dominant-baseline="central"
          class="dot-line-value"
          :class="{ 'dot-line-value--dim': emphasis != null && emphasis !== s.key }"
        >
          {{ l.text }}
        </text>
        <template v-if="s.last">
          <line
            v-if="s.last.lead"
            :x1="s.last.lead.x1"
            :y1="s.last.lead.y1"
            :x2="s.last.lead.x2"
            :y2="s.last.lead.y2"
            class="dot-line-last-lead"
            :class="{ 'dot-line-last--dim': emphasis != null && emphasis !== s.key }"
            :style="{ stroke: s.color }"
          />
          <text
            :x="s.last.x"
            :y="s.last.y"
            text-anchor="start"
            dominant-baseline="central"
            class="dot-line-last"
            :class="{ 'dot-line-last--dim': emphasis != null && emphasis !== s.key }"
            :style="{ fill: s.lastInk }"
          >
            {{ s.last.text }}
          </text>
        </template>
      </g>
    </g>
  </g>
</template>

<script setup>
  import { computed, inject, unref, watch, nextTick } from 'vue'
  import { compactValue } from './format'
  import { measureText } from './textMeasure'
  import { useChartTypography, inkBox, lineBox } from './chartTypography'
  import { useDrawnOnDark, valueInk } from './seriesColors'
  import {
    useExtentRegistration,
    useHoverDotsRegistration,
    useReservedBoxes,
    nextChartId,
    useAnnotationPlacement,
    useMarkInk,
    useUndrawnLabels,
  } from './chartContext'
  import { savedLinePath } from './savedLinePath'
  import { SAVED_FIGURE, savedLineRuns, savedLabelMap, savedLabelClaims, fitSavedLabels } from './savedFigureContext'
  import { CHART_QUALITY } from './chartQuality'
  import { markerInkRadius, markerElement } from './savedMarkerShape'
  import { inside, meets, onMarkInk, overlaps, PLACEMENT_GAP, segmentRows, strikes } from './annotationPlacement'
  import { truthy, falsy } from './chartProps'

  const presentation = inject(SAVED_FIGURE, null)
  const quality = inject(CHART_QUALITY, null)
  const savedLabels = computed(() => savedLabelMap(unref(presentation)))
  // The other marks' ink, a combo's bars, which a fitted label stays off as
  // it does the lines and the other markers.
  const markInk = useMarkInk()
  const curveClipId = nextChartId('saved-line-clip')
  const labelClipId = nextChartId('line-label-clip')
  const savedPaths = computed(() => props.series.some(s => s.savedStyle))

  /**
   * The lines and areas, drawn inside `CartesianChart`'s `marks` slot from
   * what the shell hands it: every series of kind `line` or `area` with its
   * pixel coordinates (`c` along the category axis, `v1` the value or the
   * stack's top, `v0` the zero baseline or the stack's bottom). One `<path>`
   * per series of 2px straight segments, no splines, with round joins; a
   * null point breaks the line, and a run of a single point is drawn as a
   * marker even when markers are off, since a lone point is otherwise
   * invisible. An area fills to `v0` at 0.18 opacity beneath its stroke, so
   * stacked areas pile in series order with the first at the bottom. A
   * stacked point whose column is missing a series beneath it (`partial`) is
   * not drawable: the band breaks over the hole instead of diving to a total
   * nobody reported. `step="after"` holds each value until the next x, and
   * one band past the last point of a run, the period that value covers.
   * Markers are 3px circles in the series colour: `auto` shows them while the
   * chart would draw fewer than 30 of them **in total**: a marker is a
   * reading, and what speckles a chart is the count of dots on it, not the
   * count per line, so ten series of twenty-four periods is 240 dots and not
   * ten passes of a threshold written for one line. Never on a stacked area,
   * whose band edge is already a shape and whose dots would mark the stack's
   * total rather than the series' own value. A dashed series (`dash` on the
   * series) takes butt caps so its 6/4 dash reads as drawn.
   *
   * Value labels take one rule per chart: `showValues` `true` prints every
   * point's compact value above it, `auto` only on a lone series of at most
   * 12 points whose every label has its place (inside the plot, clear of
   * every other label, a short line then reads as a table, while numbers
   * over several lines are ink over the data), `false` none; a point a note
   * is pinned to gives its label to the note. On a stacked band a label sits
   * in the middle of its own band, since its value is the band's thickness
   * and not the height the band's top edge stands at. A step line labels
   * each level once, where its value changes, from the level's start past
   * the riser that enters it. Elsewhere a label takes the first side of its
   * point (above, below, beside) that its own line leaves clear, since a
   * number struck through by a stroke reads as part of the line; in `auto`
   * one label with no clear side means none, judged in the plot the labels'
   * own room leaves. `lastValue` prints each
   * line's last value past its end in its series hue, darkened (lightened
   * on a dark card) until it reads as text: the labels are
   * ordered by their y and pushed apart by their line height, only against
   * the labels whose x they share, without leaving the plot (none when they
   * cannot all fit, and none when the card is too narrow to keep the room
   * they asked the shell for), and one pushed off its line keeps a hairline
   * back to it. A line that ends inside the plot prints no last value where
   * another line or band carries on through it (actuals ending where their
   * forecast begins), since that number would read as the other line's.
   * Among bars, a combo, that column stands past the plot's
   * end, so a number never sits on a bar. Labels above the points ask for
   * `endRoom`, like a bar's; the rows the last values end up on are handed
   * back as `xEndRows`, and the value axis standing beside that strip prints
   * no tick of its own on one of them.
   * Every stroke and fill goes through `style`, since a series colour may be
   * `hsl(var(--primary))`, which resolves only in CSS, a note kept here
   * because a template comment inside the exported SVG must not hold two
   * dashes.
   *
   * Hover is the shell's: the hairline, the tooltip and the dots at the
   * hovered x (asked for through `CHART_HOVER_DOTS` for the series drawn
   * without markers) are drawn around these marks, so a pointer moving over
   * 10,000 points re-renders no path. This component re-renders only when
   * the layout, the rows or the legend's emphasis change.
   */
  defineOptions({ inheritAttrs: false })
  const props = defineProps({
    pointsOnly: { type: Boolean, default: false },
    plot: { type: Object, required: true },
    bounds: { type: Object, default: null },
    clipPath: { type: String, default: undefined },
    /** The clip of a series Plotly leaves unclipped, which keeps its edge marks whole. */
    markClipPath: { type: String, default: undefined },
    horizontal: { type: Boolean, default: false },
    /** The shell's series in view, each with `color`, `key`, `kind`, `dash` and pixel points. */
    series: { type: Array, required: true },
    bandStep: { type: Number, default: 0 },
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
    /** The most room the shell can keep past the plot's end for what the marks print there. */
    xEndRoomMax: { type: Number, default: Infinity },
    /** 'auto' labels every point when every label has a place; true prints them all; false none. */
    showValues: { type: [Boolean, String], default: 'auto' },
    /** 'auto' marks a series with fewer than 30 points in view; true/false force it. */
    markers: { type: [Boolean, String], default: 'auto' },
    /** `after` holds each value until the next x. */
    step: { type: [Boolean, String], default: false },
    /** Print each line's last value past its end. */
    lastValue: { type: Boolean, default: false },
    /** The legend's hovered series key: the others dim. */
    emphasis: { type: String, default: null },
    /** Points notes are pinned to, `{ xi, y, axis }` in the shell's view: the point under one gives its value label to the note. */
    pins: { type: Array, default: () => [] },
  })

  // `auto` markers: shown while the whole chart would draw fewer dots than
  // this. Counted per **chart**, not per series, a marker is a reading and
  // never speckles, and ten lines of twenty-four periods each passed a
  // per-series threshold written to protect one line, then drew 240 dots.
  const MARKER_MAX_POINTS = 30
  const PAD = 4
  // Between a line's last point and its value.
  const LAST_PAD = 6
  // A last value pushed this far past its line's end has left it, and takes a leader.
  const LEAD_MIN = 3
  // Far below a pixel, far above the error of a scale's arithmetic.
  const ROOM_NOISE = 1e-6
  // No label fits between points closer than this: `auto` need not measure.
  const MIN_LABEL_STEP = 24
  // `auto` value labels: a lone series of at most this many points in view
  // reads as a table; more lines or more points are ink over the data.
  const AUTO_LABEL_MAX_POINTS = 12

  // The kit's type, one source for what is measured and what is drawn.
  const chartText = useChartTypography()

  const num = n => Math.round(n * 100) / 100
  const isLine = s => s.kind === 'line' || s.kind === 'area'
  // A stacked point over a hole stands on a base nobody reported: not drawable.
  const drawable = p => p && p.y != null && Number.isFinite(p.y) && p.c != null && p.v1 != null && !p.partial
  const optsFor = s =>
    s.axis === 'right'
      ? { fmt: props.rightFmt, currency: props.rightCurrency, separators: props.separators, locale: props.locale }
      : { fmt: props.fmt, currency: props.currency, separators: props.separators, locale: props.locale }
  // A pin names a point only on the axis it was read on: a note at 0.31 on
  // the right axis is not the bar or the line standing at 0.31 on the left.
  const pinnedAt = (s, i, y) =>
    props.pins.some(
      pin => pin.xi === i && (pin.axis ?? 'left') === (s.axis ?? 'left') && Math.abs(pin.y - y) <= Math.abs(y) * 1e-9
    )

  // The element a marker is drawn as: its point's saved style where it has
  // one, else its series'.
  const markOf = (marker, s) => {
    const own = marker.style
    const saved = s.savedStyle
    return {
      key: marker.key,
      ...markerElement({
        x: marker.x,
        y: marker.y,
        radius: own?.radius ?? (saved?.size ?? 6) / 2,
        symbol: own?.symbol || saved?.markerSymbol || 'circle',
        class: 'dot-line-marker',
        style: {
          fill: own?.color ?? (saved?.markerColor || s.color),
          opacity: own?.opacity ?? saved?.markerOpacity ?? 1,
          stroke: own?.strokeColor ?? saved?.markerStroke?.color,
          strokeWidth: own?.strokeWidth ?? saved?.markerStroke?.width,
        },
      }),
    }
  }

  // Runs of consecutive drawable points: a null between two runs is a gap.
  function runsOf(points) {
    const runs = []
    let run = null
    points.forEach((p, i) => {
      if (drawable(p)) {
        if (!run) runs.push((run = []))
        run.push(i)
      } else run = null
    })
    return runs
  }
  /**
   * A step edge through `[category, value]` points: each value held until the
   * next x, with no corner where the value did not change (a flat month costs
   * one command, not three), and `tread` more of the last value past the last
   * point, the period that value covers, as a bar covers its band.
   */
  function stepEdge(pts, tread) {
    const out = [pts[0]]
    for (let i = 1; i < pts.length; i++) {
      const held = pts[i - 1][1]
      const [c, v] = pts[i]
      if (v !== held) out.push([c, held])
      out.push([c, v])
    }
    const last = pts[pts.length - 1]
    if (tread > 0) out.push([last[0] + tread, last[1]])
    return out
  }
  const segment = (pts, first) => pts.map(([x, y], i) => `${i === 0 && first ? 'M' : 'L'}${num(x)} ${num(y)}`).join('')

  // Does a run's ink cover any of the box: its line, or for an area the fill
  // between its edges, every row from the lowest either edge reaches across
  // the box's columns to the highest.
  function covers(run, box, pad) {
    if (!run.base) return strikes(run, box, pad)
    const rows = [run.top, run.base].flatMap(edge => segmentRows(edge, box.x, box.x + box.w, run.sorted))
    return rows.length > 0 && meets([Math.min(...rows.map(r => r[0])), Math.max(...rows.map(r => r[1]))], box, pad)
  }

  // Does every label stand inside the plot's columns and clear of every other
  // label? Checked with a sweep along x.
  function labelsFit(series, plot) {
    const boxes = series.flatMap(s => s.labels.map(l => l.box)).sort((a, b) => a.x - b.x)
    for (let i = 0; i < boxes.length; i++) {
      const a = boxes[i]
      if (a.x < plot.x - 0.5 || a.x + a.w > plot.x + plot.w + 0.5) return false
      for (let j = i + 1; j < boxes.length && boxes[j].x < a.x + a.w; j++) {
        const b = boxes[j]
        if (b.y < a.y + a.h && a.y < b.y + b.h) return false
      }
    }
    return true
  }

  // The unit a reading prints in (K, M, B, %), so a column of last values can
  // settle on one precision per unit, and the decimals it is written with.
  const unitOf = t => (t.match(/[^\d.,]*$/) || [''])[0]
  const decimalsOf = t => (/\.(\d+)/.exec(t)?.[1] ?? '').length

  // What `auto` value labels were last shown under, and what they were shown
  // under and then lost their place, as `geometry` keys them below. Plain
  // state, not reactive: it only remembers what a pass decided.
  let autoShown = null
  let autoLost = null

  // Every series' paths, markers and labels, computed once per layout change.
  const geometry = computed(() => {
    const type = chartText.value
    const LABEL_FONT = type.font.value
    const LAST_FONT = type.font.lastValue
    const LABEL_H = inkBox(type.size.value)
    // The line box a label's text takes, taller than its ink: what the shell
    // keeps above the plot for a label over the highest point, and the height
    // last-value labels are pushed apart by.
    const LINE_H = lineBox(type.size.lastValue)
    // A last value's ink, what it may move by and still stand on its line.
    const LAST_INK = inkBox(type.size.lastValue)
    const list = props.series.filter(isLine)
    const H = props.horizontal
    const { plot } = props
    const at = (c, v) => (H ? [v, c] : [c, v])
    const catEnd = H ? plot.y + plot.h : plot.x + plot.w
    // The strip above the plot a label over the highest point stands in,
    // which the shell keeps for it (`endRoom`).
    const labelRoom = H ? 0 : LINE_H + PAD
    // A combo: the bars fill the plot, so a last value stands past the plot's
    // end rather than over the bar its line's last point sits in.
    const withBars = props.series.some(s => s.kind === 'bar')
    const stepAfter = props.step === 'after' || truthy(props.step)
    // Saved bar labels can turn on the shared switch in a combo; they must
    // never add unrequested value labels to its line traces.
    const labelsOff = falsy(props.showValues) || !!savedLabels.value
    const labelsForced = truthy(props.showValues)
    // `auto` labels a lone short line whose labels have room between points.
    const labelsAuto = !labelsOff && !labelsForced && list.length === 1 && props.bandStep >= MIN_LABEL_STEP
    const markersForced = truthy(props.markers)
    const markersOff = falsy(props.markers)
    // What `auto` would actually draw: every point of every series that would
    // carry markers at all, across the chart. A stacked band never takes them
    // (its edge is already a shape), so it is not part of the count either.
    const autoDots = list.reduce((n, s) => {
      if (props.stacked && s.kind === 'area') return n
      return n + s.points.reduce((k, p) => k + (drawable(p) ? 1 : 0), 0)
    }, 0)
    const markersAuto = !markersOff && !markersForced && autoDots > 0 && autoDots < MARKER_MAX_POINTS
    // How far past its last point a step holds its value, inside the plot.
    const treadAt = c => (stepAfter ? Math.max(0, Math.min(props.bandStep, catEnd - c)) : 0)
    // What a set of last values reaches past the plot's end. It is measured
    // from each line's own end, so it does not move when the room is granted.
    const overhangOf = list => list.reduce((m, s) => Math.max(m, s.last.x + s.last.w - catEnd), 0)
    // Plotly hides each marker and value of an unclipped trace whose point
    // lies outside the axes' ranges (Drawing.hideOutsideRangePoint), and the
    // mark clip such a series is drawn under keeps the rest whole. Those
    // ranges are the plot's edges, and a point on one, give or take the
    // scale's arithmetic, is inside.
    const outsidePlot = (x, y) =>
      x < plot.x - ROOM_NOISE ||
      x > plot.x + plot.w + ROOM_NOISE ||
      y < plot.y - ROOM_NOISE ||
      y > plot.y + plot.h + ROOM_NOISE

    // The author's labels with no place on the chart, which the readings at
    // their points carry instead (`useUndrawnLabels`).
    const undrawn = []
    // A kit label with no side its line leaves clear; `auto` then prints none.
    let unclear = false
    const series = list.map(s => {
      const authored = savedLabels.value?.get(s.name)
      const required = !!authored && unref(presentation)?.labelPolicy?.[s.name] !== 'adaptive'
      // A series whose labels carry no digit names its points (a scatter's
      // organisations), and a name is placed or left out on its own
      // (`fitSavedLabels`): no number goes missing with it. A name is never
      // cut short, since its end is often what tells two points apart.
      const names = required && [...authored.values()].every(label => !/\d/.test(label))
      const opts = optsFor(s)
      // A band in a stack: its value is its thickness and its top edge is a
      // running total, so its labels sit in the middle of it.
      const band = props.stacked && s.kind === 'area'
      const middle = p => (band && p.v0 != null ? (p.v0 + p.v1) / 2 : p.v1)
      const pathPoints = s.sourcePoints || s.points
      const runs = savedLineRuns(pathPoints, s.savedStyle) || runsOf(pathPoints)
      const inViewXs = new Set(s.points.map(p => p.x))
      const inView = runs.reduce((n, r) => n + r.length, 0)
      const saved = s.savedStyle
      const unclipped = saved?.clipMarks === false && !!props.markClipPath
      const markerStyles = saved?.markerStyles ? new Map(saved.markerStyles) : null
      const hasMarkers = saved?.mode
        ? saved.mode.includes('markers')
        : markersForced || (markersAuto && !band && inView > 0)
      const pointsOnly = saved?.mode ? ['markers', 'text'].includes(saved.mode) : props.pointsOnly
      const linePath = points =>
        saved?.shape ? savedLinePath(points, saved.shape, saved.smoothing) : segment(points, true)
      const strokes = []
      const fills = []
      const markers = []
      // Each run's drawn edge in pixels, its tread included, and an area's
      // base: what a label has to stay clear of. The kit draws its points
      // in category order; a saved trace keeps its author's.
      const ink = []
      for (const run of runs) {
        const pts = run.map(i => [pathPoints[i].c, pathPoints[i].v1])
        const mark = (i, [c, v]) => {
          if (!inViewXs.has(pathPoints[i].x)) return
          const [x, y] = at(c, v)
          if (unclipped && outsidePlot(x, y)) return
          markers.push({
            key: `${s.key}-${i}`,
            x,
            y,
            ...(markerStyles ? { style: pathPoints[i].markerStyle || markerStyles.get(pathPoints[i].x) } : {}),
          })
        }
        if (run.length === 1) {
          // A lone point has no line to sit on: it is a marker whatever `markers` says.
          if (!saved || hasMarkers) mark(run[0], pts[0])
          continue
        }
        const tread = treadAt(pts[pts.length - 1][0])
        const top = (stepAfter ? stepEdge(pts, tread) : pts).map(([c, v]) => at(c, v))
        strokes.push(linePath(top))
        let base = null
        if (s.kind === 'area') {
          const v0 = run.map(i => [pathPoints[i].c, pathPoints[i].v0 ?? pathPoints[i].v1])
          base = (stepAfter ? stepEdge(v0, tread) : v0).map(([c, v]) => at(c, v))
          fills.push(`${linePath(top)}${segment([...base].reverse(), false)}Z`)
        }
        if (!pointsOnly) ink.push({ top, base, sorted: !saved && !H })
        if (hasMarkers) run.forEach((i, k) => mark(i, pts[k]))
      }
      // Every point's compact value above it (right of it when horizontal),
      // with its box, for the one-rule-per-chart decision below.
      const labels = []
      if (authored || (!savedLabels.value && (labelsForced || (labelsAuto && inView <= AUTO_LABEL_MAX_POINTS)))) {
        const labelPoints = saved?.lineObservations ? pathPoints : s.points
        // A point the plot clips, outside a zoomed viewport or a fixed range,
        // is not drawn, so there is nothing for its label to name.
        const shown = p => drawable(p) && !(unclipped ? outsidePlot(...at(p.c, p.v1)) : p.clipped)
        // Among a scatter's points at one x, which of them each is.
        const seen = new Map()
        const nth = labelPoints.map(p => {
          const n = seen.get(p.x) ?? 0
          seen.set(p.x, n + 1)
          return n
        })
        labelPoints.forEach((p, i) => {
          if (!shown(p) || !inViewXs.has(p.x)) return
          const literal = saved?.lineObservations ? p.label : authored?.get(String(p.x))
          if (authored && !literal) return
          // A step holds its value until the next x, so a level is read once,
          // where the value changes, not once for every period it was held.
          const held = labelPoints[i - 1]
          if (stepAfter && !authored && shown(held) && held.y === p.y) return
          const xi = saved?.lineObservations ? s.points.findIndex(point => point.x === p.x) : i
          // Where the point's reading finds it: its category, and on a
          // scatter, which of the points at that x it is.
          const where = [xi, saved?.lineObservations ? nth[i] : null]
          const text = literal ?? compactValue(p.y, opts)
          // The note pinned there stands for the point, so an author's label
          // given up to it leaves the rest of its series drawn.
          if (pinnedAt(s, xi, p.y)) {
            if (required) undrawn.push({ series: s.key, where, text, pinned: true })
            return
          }
          const w = measureText(text, LABEL_FONT)
          const [px, py] = at(p.c, middle(p))
          const pointPad = saved ? Math.max(PAD, (saved.size || 0) / 2 + (saved.markerStroke?.width || 0) / 2 + 2) : PAD
          const label = {
            key: `${s.key}-${i}`,
            required,
            unread: saved?.hover === false,
            each: names,
            sides: true,
            series: s.key,
            where,
            text,
            value: p.y,
          }
          if (H) {
            const x = band ? px : px + pointPad
            const place = { x, y: py, anchor: band ? 'middle' : 'start' }
            const box = { x: band ? x - w / 2 : x, y: py - LINE_H / 2, w, h: LINE_H }
            // An author's label beside a point may take its other side.
            const left = { x: px - pointPad - w, y: py, anchor: 'start' }
            labels.push({
              ...label,
              ...place,
              box,
              candidates:
                authored && !band
                  ? [
                      { ...place, box },
                      { ...left, box: { ...box, x: left.x } },
                    ]
                  : null,
            })
          } else {
            // The first and last labels stay inside the plot rather than centred past its edge.
            const clampX = x => Math.max(plot.x, Math.min(x, plot.x + plot.w - w))
            let [bx, y] = [clampX(px - w / 2), band ? py : py - pointPad - LABEL_H / 2]
            // Where a label beside its point may stand, best first, as [box x,
            // centre y]: centred above or below, the four corners, then level
            // with the point, a little further out past its marker.
            const above = py - pointPad - LABEL_H / 2
            const below = py + pointPad + LABEL_H / 2
            const [right, left] = [px + pointPad, px - pointPad - w]
            const sides = [
              [bx, above],
              [bx, below],
              [right, above],
              [left, above],
              [right, below],
              [left, below],
              [right + 2, py],
              [left - 2, py],
            ]
            // The kit's own labels; a saved figure's keep the place Plotly gives them.
            if (!band && !saved && !authored) {
              // A straight line's point takes the first side its line leaves
              // clear. A step's level is read from its start, right of the
              // riser entering it and over its tread, clear of the tread
              // before it either way.
              const offered = stepAfter ? [[right, above]] : sides
              const room = { x: plot.x, y: plot.y - labelRoom, w: plot.w, h: plot.h + labelRoom }
              // Clear means no stroke through the digits' ink, which is
              // shorter than the line box: a line rising from the plot's
              // corner leaves no side whose whole line box it misses.
              const clear = ([x, cy]) =>
                inside({ x, y: cy - LINE_H / 2, w, h: LINE_H }, room) &&
                !ink.some(run => strikes(run, { x, y: cy - LABEL_H * 0.34, w, h: LABEL_H * 0.68 }))
              const side = offered.find(clear)
              if (!side) unclear = true
              ;[bx, y] = side ?? [clampX(offered[0][0]), offered[0][1]]
            }
            const placeAt = ([x, cy]) => ({
              x: x + w / 2,
              y: cy,
              anchor: 'middle',
              box: { x, y: cy - LINE_H / 2, w, h: LINE_H },
            })
            labels.push({
              ...label,
              ...placeAt([bx, y]),
              // An author's label stands where the figure put it, over its
              // point; fitted, it may take the point's other sides, in the
              // order the kit's own labels try them.
              candidates: authored && !band ? [[bx, y], ...sides.slice(1)].map(placeAt) : null,
            })
          }
        })
      }
      const lastRun = runs.length ? runs[runs.length - 1] : null
      const lastIndex = lastRun ? lastRun[lastRun.length - 1] : -1
      const lastPoint = lastRun ? pathPoints[lastIndex] : null
      let last = null
      // A note pinned to a point takes that point's reading, and the *last*
      // point prints two of them: its own value label and the line's last
      // value. Reading the pin in only the `showValues` branch left the peak
      // printed twice beside a note pointing at it, `BarMarks` already gives
      // its label up, and the two have to agree.
      if (props.lastValue && lastPoint && !lastPoint.clipped && !H && !pinnedAt(s, lastIndex, lastPoint.y)) {
        // The label follows the line's drawn end, a step's tread included.
        const endC = lastPoint.c + (lastRun.length > 1 ? treadAt(lastPoint.c) : 0)
        const anchorY = middle(lastPoint)
        last = {
          value: lastPoint.y,
          opts,
          text: '',
          w: 0,
          x: (withBars ? Math.max(endC, catEnd) : endC) + LAST_PAD,
          y: anchorY,
          anchorX: endC,
          anchorY,
          lead: null,
        }
      }
      return {
        key: s.key,
        color: s.color,
        pointsOnly,
        clip: !!saved,
        unclipped,
        width: s.savedStyle?.width ?? 2,
        opacity: s.savedStyle?.opacity ?? 1,
        dash: s.dash || '',
        d: strokes.join(''),
        area: fills.join(''),
        fillColor: s.savedStyle?.fillColor,
        markers,
        marks: markers.map(marker => markOf(marker, s)),
        hasMarkers,
        labels,
        last,
        ink,
      }
    })

    // One rule per chart: every point's label, or none. `auto` prints them
    // only when every label has its place, inside the plot, clear of its
    // line and of every other label (`labelsFit`).
    const requestedLabels = series.some(s => s.labels.length)
    let showLabels = (!labelsOff || !!savedLabels.value) && requestedLabels
    // Saved labels keep that strip whenever any was asked for, the ones a
    // fit then sheds included, so the room does not move as they come and go.
    const savedRoom = requestedLabels ? labelRoom : 0
    // Every marker as the box it inks, a saved point's own size, symbol and
    // outline where it has them (as `markOf` draws it): what a fitted label
    // stays off, here and, in a combo, among the bars.
    let inkedMarkers = null
    const markerBoxes = () => {
      if (!inkedMarkers)
        inkedMarkers = list.flatMap((item, k) =>
          series[k].markers.flatMap(marker => {
            const saved = item.savedStyle
            const radius = marker.style?.radius ?? (saved?.size ?? 6) / 2
            // A transparent marker, or one of no size, inks nothing.
            if (!radius || (marker.style?.opacity ?? saved?.markerOpacity ?? 1) === 0) return []
            const r =
              markerInkRadius(marker.style?.symbol || saved?.markerSymbol, radius) +
              (marker.style?.strokeWidth ?? saved?.markerStroke?.width ?? 0) / 2
            return [{ key: marker.key, x: marker.x - r, y: marker.y - r, w: 2 * r, h: 2 * r }]
          })
        )
      return inkedMarkers
    }
    const shownBefore = autoShown
    autoShown = null
    if (savedLabels.value) {
      // In a clipped plot a saved label may still use that strip: the marks
      // are clipped to the plot, their labels to the room kept for them.
      const room = { ...plot, y: plot.y - savedRoom, h: plot.h + savedRoom }
      const candidates = series.flatMap(s => s.labels)
      const options = { air: PLACEMENT_GAP }
      // The author's labels stand where the figure put them when every one
      // fits there, and a chart that fits is laid out as it always was. Where
      // one does not, the chart is fitted: a label may take its point's other
      // sides, inside the plot and the strip kept above it, and none may
      // cover a line, or a marker but its own point's.
      let fitted = fitSavedLabels(candidates, props.clipPath ? room : props.bounds, { ...options, forms: 1 })
      if (candidates.some(label => label.required && !fitted.placed.has(label))) {
        // A label's digits, which a line may not run through (as the kit's own labels' `clear`).
        const digits = box => ({ x: box.x, y: box.y + box.h / 2 - LABEL_H * 0.34, w: box.w, h: LABEL_H * 0.68 })
        // A line strikes the digits as wide as it is drawn.
        const onInk = (box, label) =>
          series.some(s => s.ink.some(run => strikes(run, digits(box), s.width / 2))) ||
          markerBoxes().some(marker => marker.key !== label.key && overlaps(box, marker)) ||
          onMarkInk(markInk.others(), box, digits(box))
        fitted = fitSavedLabels(candidates, room, { ...options, onInk })
      }
      for (const s of series)
        s.labels = s.labels.flatMap(label => {
          const offer = fitted.placed.get(label)
          if (offer) return [Object.assign(label, offer)]
          if (label.required) undrawn.push(label)
          return []
        })
      showLabels = series.some(s => s.labels.length)
    } else if (showLabels && !labelsForced) {
      // The labels are judged in a plot they change: shown, they take the
      // strip above it and the last value they replace gives its strip back,
      // and a label clear in the plot without them can be struck in the plot
      // with them. Judged afresh each pass, they turned on in the one and off
      // in the other for ever and froze the tab. Labels shown and then found
      // without their place stay off until something other than the plot
      // moves (the card's size, the type, how the line is drawn, the
      // readings), which is the answer for the plot they would be drawn in.
      const judged = JSON.stringify([
        props.bounds?.w,
        props.bounds?.h,
        LABEL_FONT,
        stepAfter,
        props.stacked,
        props.percent,
        props.pointsOnly,
        H,
        series.flatMap(s => s.labels.map(l => [l.key, l.text, l.value])),
      ])
      showLabels = judged !== autoLost && !unclear && labelsFit(series, plot)
      if (!showLabels && judged === shownBefore) autoLost = judged
      if (showLabels) autoShown = judged
    }
    if (!showLabels) for (const s of series) s.labels = []
    // A point already labelled above needs no second value past the line's end.
    if (showLabels) for (const s of series) s.last = null

    // Last values in their column past the lines' ends. The column settles on
    // one reading per unit: two lines ending near each other read as one
    // number in the compact form (1.32M and 1.29M are both 1.3M), so the unit
    // they share takes a digit more, all of it, so every M reading prints the
    // same digits, and each is printed at that many rather than padded up
    // from a coarser rounding, which would claim digits the value has not
    // got. A unit that never collided keeps its own reading, so thousands
    // beside millions are not dragged to three decimals they do not need.
    // The column settles on plain English readings, which `unitOf` and
    // `decimalsOf` read, and prints them in the figure's separators or locale.
    const lasts = series.filter(s => s.last)
    if (lasts.length) {
      const precision = lasts.map(() => ({}))
      const textAt = (s, decimals, pad) =>
        compactValue(s.last.value, { ...s.last.opts, separators: '', locale: '', decimals, padDecimals: pad })
      let texts = lasts.map(s => textAt(s, null, false))
      // Readings collide as printed: in a locale `1.32e8` and `1.29e8` both
      // read `1.3億` though their English `132M` and `129M` differ.
      const printed = i => compactValue(lasts[i].last.value, { ...lasts[i].last.opts, ...precision[i] })
      const level = new Map()
      for (let decimals = 2; decimals <= 3; decimals++) {
        const shown = lasts.map((_, i) => printed(i))
        const seen = new Map()
        for (const t of shown) seen.set(t, (seen.get(t) ?? 0) + 1)
        const collided = new Set(texts.filter((t, i) => seen.get(shown[i]) > 1).map(unitOf))
        if (!collided.size) break
        for (const unit of collided) level.set(unit, decimals)
        texts = texts.map((t, i) => {
          if (!collided.has(unitOf(t))) return t
          precision[i] = { decimals }
          return textAt(lasts[i], decimals, false)
        })
      }
      // A unit's readings are then padded to the widest precision any of
      // them needs, so a column of them lines up. A unit holding a single
      // reading has no column to line up with and keeps the form its axis
      // uses, since padding it to compactValue's usual digits printed a last
      // value of "−4.0%" beside its own tick's "−4%" on the same row.
      const units = new Map()
      for (const t of texts) {
        const unit = unitOf(t)
        const seen = units.get(unit) ?? { n: 0, decimals: level.get(unit) ?? 0 }
        seen.n += 1
        seen.decimals = Math.max(seen.decimals, decimalsOf(t))
        units.set(unit, seen)
      }
      // Only a reading short of that precision is padded. compactValue
      // takes `decimals` as a floor under its own digits, so asking a whole
      // "1%" for none gives back its usual "1.0%", a digit the column beside
      // "99%" never asked for.
      texts.forEach((t, i) => {
        const unit = units.get(unitOf(t))
        if (unit.n > 1 && decimalsOf(t) < unit.decimals) precision[i] = { decimals: unit.decimals, padDecimals: true }
      })
      lasts.forEach((s, i) => {
        s.last.text = printed(i)
        s.last.w = measureText(s.last.text, LAST_FONT)
      })
      // Labels crowd only where their x ranges overlap: a line ending in
      // March and one ending in December share no column, so neither moves.
      const columns = []
      for (const s of [...lasts].sort((a, b) => a.last.x - b.last.x)) {
        const column = columns[columns.length - 1]
        if (column && s.last.x < column.end) {
          column.items.push(s)
          column.end = Math.max(column.end, s.last.x + s.last.w)
        } else columns.push({ end: s.last.x + s.last.w, items: [s] })
      }
      // None rather than a pile; and none when the room past the plot went to
      // the plot instead, since on a card that narrow they would leave the SVG.
      const crowded = columns.some(c => c.items.length * LINE_H > plot.h)
      const outside = overhangOf(lasts) > props.xEndRoomMax
      if (crowded || outside) for (const s of lasts) s.last = null
      else {
        const top = plot.y + LINE_H / 2
        const bottom = plot.y + plot.h - LINE_H / 2
        for (const column of columns) {
          const items = column.items.sort((a, b) => a.last.y - b.last.y)
          const ys = items.map(s => s.last.y)
          ys[0] = Math.max(ys[0], top)
          for (let i = 1; i < ys.length; i++) ys[i] = Math.max(ys[i], ys[i - 1] + LINE_H)
          ys[ys.length - 1] = Math.min(ys[ys.length - 1], bottom)
          for (let i = ys.length - 2; i >= 0; i--) ys[i] = Math.min(ys[i], ys[i + 1] - LINE_H)
          items.forEach((s, i) => {
            // A label that had to move keeps a hairline back to its own line:
            // eleven-pixel numbers must not be matched to lines by colour
            // alone. Moving means either axis, in a combo a line that ends
            // early is left behind by a column standing past the plot. Up or
            // down, a label whose ink still spans its line's end has not
            // left it: the plot's edge nudging one a few pixels drew a 4px
            // hook that read as a stray tick.
            const moved =
              Math.abs(ys[i] - s.last.anchorY) > LAST_INK / 2 || s.last.x - s.last.anchorX > LAST_PAD + LEAD_MIN
            const lead = moved ? { x1: s.last.anchorX + 1, y1: s.last.anchorY, x2: s.last.x - 1, y2: ys[i] } : null
            s.last = { ...s.last, y: ys[i], lead }
          })
        }
      }
      // A line ending inside the plot hands its last x to whatever goes on
      // from there, a forecast starting where the actuals stop, another
      // series, a band: a number printed over that ink is read as its.
      // Past the plot's end the strip is the labels' own.
      for (const s of lasts) {
        if (!s.last || s.last.x >= catEnd) continue
        const box = { x: s.last.x, y: s.last.y - LINE_H / 2, w: s.last.w, h: LINE_H }
        if (series.some(o => o !== s && o.ink.some(run => covers(run, box, o.width / 2)))) s.last = null
      }
    }
    const endRoom = savedLabels.value ? savedRoom : showLabels ? labelRoom : 0
    // What the labels reach past the plot is the room the shell must keep.
    const drawnLasts = series.filter(s => s.last)
    const overhang = overhangOf(drawnLasts)
    // Whole pixels, less the float noise a scale leaves at the plot's end: a
    // label reaching 35px past it at one width and 35.0000000000001px at the
    // next asked 1px more, then less, and the layout never settled.
    const xEndRoom = overhang > 0 ? Math.ceil(overhang - ROOM_NOISE) + 2 : 0
    // And the rows they stand on in that strip, so the value axis beside it
    // prints no tick of its own on one of them: two numbers at the same
    // height that disagree ("38%" beside "37.5%") are one number too many.
    const xEndRows = drawnLasts.map(s => s.last.y)
    const hoverDots = series.filter(s => !s.hasMarkers).map(s => s.key)
    // The boxes these readings stand in. They are the data's own numbers, so
    // no annotation's label may cover one; the marks are the only ones who
    // know which of them are drawn, so the marks are the ones who say where
    // they are (`useReservedBoxes`).
    const labelBoxes = showLabels ? series.flatMap(s => s.labels.map(l => ({ ...l.box }))) : []
    for (const s of drawnLasts) {
      labelBoxes.push({ x: s.last.x, y: s.last.y - LINE_H / 2, w: s.last.w, h: LINE_H })
    }
    // A combo's bars fit their labels clear of the lines and their markers.
    const sharedInk =
      savedLabels.value && withBars
        ? {
            boxes: markerBoxes().map(({ x, y, w, h }) => ({ x, y, w, h })),
            runs: series.flatMap(s => s.ink.map(({ top, sorted }) => ({ top, sorted, pad: s.width / 2 }))),
          }
        : null
    return { series, showLabels, endRoom, xEndRoom, xEndRows, hoverDots, labelBoxes, undrawn, sharedInk }
  })
  const placedLabel = useAnnotationPlacement(
    computed(() => (savedLabels.value ? savedLabelClaims(geometry.value.series) : []))
  )
  // A last value is text in its series hue, so it is drawn darker (lighter
  // on a dark card) where the hue itself reads under 4.5:1; its leader, its
  // line and its markers keep the hue as it is.
  const dark = useDrawnOnDark()
  // A series of the author's numbers that the chart's annotations shed in
  // part is shed whole (`savedLabelClaims`), as `fitSavedLabels` leaves one
  // out; a name goes alone.
  const shed = label => placedLabel(label.key).shed
  const drawn = computed(() =>
    geometry.value.series.map(series => ({
      ...series,
      labels: savedLabels.value ? series.labels.filter(label => !shed(label)) : series.labels,
      lastInk: series.last ? valueInk(series.color, dark.value) : null,
    }))
  )
  useUndrawnLabels(
    computed(() => [
      ...geometry.value.undrawn,
      ...(savedLabels.value
        ? geometry.value.series.flatMap(series => series.labels.filter(label => label.required && shed(label)))
        : []),
    ])
  )
  const markerInkFits = computed(
    () =>
      props.clipPath ||
      !props.bounds ||
      geometry.value.series.every(series =>
        series.markers.every(marker => {
          if (!marker.style || marker.style.opacity === 0 || marker.style.radius === 0) return true
          const radius = markerInkRadius(marker.style.symbol, marker.style.radius) + marker.style.strokeWidth / 2
          return inside({ x: marker.x - radius, y: marker.y - radius, w: radius * 2, h: radius * 2 }, props.bounds)
        })
      )
  )
  watch(
    markerInkFits,
    async (_, __, onCleanup) => {
      let stale = false
      onCleanup(() => {
        stale = true
      })
      await nextTick()
      if (!stale && !markerInkFits.value)
        quality?.unsupported({
          code: 'marker.style',
          path: 'data',
          message: 'These source marker sizes do not fit this native chart viewport. Plotly retained.',
        })
    },
    { immediate: true, flush: 'post' }
  )
  // Where the labels may print in a clipped plot: the plot and the room the
  // shell keeps for them above it and past its end.
  const labelArea = computed(() => {
    const { plot } = props
    const { endRoom, xEndRoom } = geometry.value
    return { x: plot.x, y: plot.y - endRoom, w: plot.w + xEndRoom, h: plot.h + endRoom }
  })
  markInk.register(computed(() => geometry.value.sharedInk))
  const showLabels = computed(() => geometry.value.showLabels)
  const endRoom = computed(() => geometry.value.endRoom)
  const xEndRoom = computed(() => geometry.value.xEndRoom)
  const xEndRows = computed(() => geometry.value.xEndRows)
  const hoverDots = computed(() => geometry.value.hoverDots)
  useReservedBoxes(computed(() => (savedLabels.value ? [] : geometry.value.labelBoxes)))
  useExtentRegistration(
    computed(() => {
      const extent = {}
      if (endRoom.value > 0) extent.endRoom = endRoom.value
      if (xEndRoom.value > 0) extent.xEndRoom = xEndRoom.value
      if (xEndRows.value.length) extent.xEndRows = xEndRows.value
      return Object.keys(extent).length ? extent : null
    })
  )
  useHoverDotsRegistration(computed(() => (hoverDots.value.length ? hoverDots.value : null)))

  defineExpose({ drawn, showLabels, endRoom, xEndRoom, xEndRows, hoverDots })
</script>

<style scoped>
  .dot-line-series {
    opacity: var(--saved-trace-opacity, 1);
    transition: opacity 0.15s;
  }
  .dot-line-series--dim {
    opacity: calc(var(--saved-trace-opacity, 1) * 0.35);
  }

  .dot-line-value--dim,
  .dot-line-last--dim {
    opacity: 0.35;
  }
  .dot-line-path {
    fill: none;
    stroke-width: 2;
    stroke-linejoin: round;
    stroke-linecap: round;
  }
  .dot-line-path--dashed {
    stroke-linecap: butt;
  }
  .dot-line-area {
    fill-opacity: 0.18;
    stroke: none;
  }
  .dot-line-marker {
    stroke: none;
  }
  .dot-line-value {
    font-size: var(--dot-chart-value-size, 11px);
    font-variant-numeric: tabular-nums;
    fill: hsl(var(--foreground, 24 10% 10%));
    pointer-events: none;
  }
  .dot-line-last {
    font-size: var(--dot-chart-last-value-size, 11px);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    pointer-events: none;
  }
  .dot-line-last-lead {
    stroke-width: 1;
    pointer-events: none;
  }
</style>
