<template>
  <g
    v-if="geom"
    :class="[weight.class, 'dot-chart-note', { 'dot-chart-note--shed': geom.shed }]"
    :style="{ ...weight.vars, ...inkVars, opacity: savedNote?.opacity }"
  >
    <title v-if="title">{{ title }}</title>
    <line
      v-if="geom.marker"
      :x1="geom.marker.x1"
      :y1="geom.marker.y1"
      :x2="geom.marker.x2"
      :y2="geom.marker.y2"
      class="dot-chart-note-marker"
    />
    <circle v-if="!savedNote?.position" :cx="geom.ax" :cy="geom.ay" :r="weight.dotR" class="dot-chart-note-dot" />
    <!-- Shed: the point keeps its dot and its hairline and the words are in
         this group's own title, because a lead running to a box that is not
         there points at nothing. -->
    <template v-if="!geom.shed">
      <line
        v-if="!savedNote?.position"
        :x1="geom.ax"
        :y1="geom.ay"
        :x2="geom.lx"
        :y2="geom.ly"
        class="dot-chart-note-lead"
      />
      <rect
        :x="geom.bx"
        :y="geom.by"
        :width="geom.bw"
        :height="geom.bh"
        rx="4"
        class="dot-chart-note-box"
        :class="{ 'dot-annot-backed': geom.backed }"
      />
      <text
        :x="geom.bx + geom.bw / 2"
        :y="geom.by + geom.bh / 2"
        text-anchor="middle"
        dominant-baseline="central"
        class="dot-chart-note-text"
      >
        <title v-if="!labelComplete">{{ noteText }}</title>
        <tspan
          v-for="(line, index) in labelLines"
          :key="index"
          :x="geom.bx + geom.bw / 2"
          :dy="index ? lineHeight : -((labelLines.length - 1) * lineHeight) / 2"
        >
          {{ line }}
        </tspan>
      </text>
    </template>
  </g>
</template>

<script setup>
  import { computed, inject, nextTick, watch } from 'vue'
  import { CHART_QUALITY } from './chartQuality'
  import { useChartScales, useExtentRegistration, useAnnotationPlacement } from './chartContext'
  import { measureText, fitLabel, wrapText } from './textMeasure'
  import { pillBox } from './chartTypography'
  import { useComputedAnchor } from './useAnnotationReading'
  import { resolveSeries } from './annotationData'
  import { useAnnotationWeight, backingEarned } from './annotationWeight'
  import { authoredInk } from './annotationInk'
  import { PLACEMENT_GAP } from './annotationPlacement'
  import { savedShapeExtent } from '@/utils/nativeAnswerShapes'
  import { savedAxisRef, savedCoordinatePosition, savedPaperFraction } from '@/utils/nativeAnswerCoordinates'

  /**
   * A short note pinned to a data point: a dot on the point, a hairline lead
   * and a label box beside it. On a grid (the heatmap) `x` and `y` are labels;
   * on a cartesian chart `x` is a category or period and `y` a value, leave
   * `y` out to mark the period itself, and the note stands at the top of the
   * plot with a hairline down through it. `placement` says which side the box
   * sits on; `auto` (the default) keeps the lead out of the bar the note
   * points at: above a positive point and below a negative one when upright,
   * past the bar's end (right of a positive, left of a negative) when
   * horizontal. A box above an upright chart's point takes the band above the
   * plot, which the note asks the chart for; any box flips to a side with room
   * when its own has none. `axis="right"` reads `y` on a combo's right axis,
   * as on `RefLine`; with no right axis to read it on the note is not drawn at
   * all, since anchoring a value to the scale it was not measured against
   * points at a reading nobody reported. Put it inside a chart's default slot.
   *
   * `at` pins the note to a **point the data names** rather than one the
   * author typed: `max`, `min`, `first` or `last` of the series `of` names,
   * the peak of a rolling window is still the peak after it rolls. `text` may
   * carry what it resolved to with `{value}` and `{x}`, and a note on a
   * literal `x` can read that period's own value the same way. What the
   * reading is over is `annotationData.js`.
   */
  const props = defineProps({
    /** Private saved-figure provenance; not an app authoring attribute. */
    savedNote: { type: Object, default: null },
    x: { type: [String, Number], default: '' },
    y: { type: [String, Number], default: '' },
    /** A computed point: `max` | `min` | `first` | `last`. */
    at: { type: String, default: '' },
    /** Which series the computed point is read over; a chart of one needs none. */
    of: { type: String, default: '' },
    text: { type: String, required: true },
    placement: { type: String, default: 'auto' },
    /** Which value axis `y` is read on: the left, or a combo's right. */
    axis: { type: String, default: 'left' },
    /** How loudly it speaks: `quiet` | `normal` (the default here) | `loud`. */
    weight: { type: String, default: '' },
  })
  // How loudly this note speaks (`annotationWeight.js`). A note is a sentence
  // somebody wrote, so it defaults to the middle step; `loud` steps it up the
  // type scale for the one on the card that *is* the point.
  const weight = useAnnotationWeight(() => props.weight, 'note')
  // A note's type, from its weight's own role: one source for the font it is
  // measured in and the size its stylesheet draws, so the box holds its words.
  const FONT = computed(() => weight.value.font)
  const lineHeight = computed(() => Math.ceil(weight.value.size * 1.4))
  const BOX_H = computed(() => pillBox(weight.value.size) + (labelLines.value.length - 1) * lineHeight.value)
  const BOX_MAX_W = 260
  const LEAD = 14
  // Where a box goes when its wanted side has no room, in order.
  const FALLBACKS = {
    above: ['above', 'below', 'right', 'left'],
    below: ['below', 'right', 'left', 'above'],
    right: ['right', 'above', 'below', 'left'],
    left: ['left', 'above', 'below', 'right'],
  }
  const WANTS_BAND = Object.freeze({ noteBand: true })
  // How far inside its box a note's own point stays wherever the placement
  // pass slides the box, so the lead always meets the box square, the
  // shortest line between the two. A box that travelled further would stop
  // naming its point, and its lead, running across the card, would cross
  // every lead between.
  const REACH_INSET = 6
  const scales = useChartScales()
  // An authored colour, read for the card it is drawn on (`annotationInk.js`).
  // The dot and the words both draw in it; `.dark` reads the lifted one.
  const inkVars = computed(() => {
    const ink = authoredInk(props.savedNote?.color)
    if (!ink) return {}
    return { '--dot-annot-ink': ink.light, ...(ink.dark ? { '--dot-annot-ink-dark': ink.dark } : {}) }
  })
  // A point the data named, or the one the author typed. A grid's computed
  // point carries a row as well as a column, so `at="max"` on a heatmap names
  // one cell; a ring's carries no value axis at all.
  const reading = useComputedAnchor(scales, props, { want: 'point', literalX: () => props.x })
  const provenance = computed(() => reading.provenance.value)
  const anchorX = computed(() => (props.at ? (reading.anchor.value?.x ?? null) : props.x))
  const anchorY = computed(() => {
    if (!props.at) return props.y
    const y = reading.anchor.value?.y
    return y == null ? '' : y
  })
  const hasLiteralY = computed(() => props.y !== '' && props.y != null)
  const fixedPosition = computed(() => props.savedNote?.position)
  const fractionalCategory = computed(() =>
    Number.isFinite(props.savedNote?.categoryIndex) ? { categoryIndex: props.savedNote.categoryIndex } : null
  )
  const hasY = computed(() => anchorY.value !== '' && anchorY.value != null)
  // A note that asked for a reading the chart cannot support draws nothing,
  // a box reading `Peak {value}` is worse than no box. Where the author wrote
  // the value out, that is the reading; otherwise it is the series' own value
  // at the point the note pins to.
  const filled = computed(() =>
    props.savedNote
      ? { text: props.text, ok: true }
      : reading.resolveLabel(props.text, { value: !props.at && hasLiteralY.value ? Number(props.y) : undefined })
  )
  const noteText = computed(() => filled.value.text)
  // The box holds 260px of text; a longer note is cut with an ellipsis and
  // carries its full text in a <title>, like every label in the kit, or the
  // room beside its own mark, where that is less (`gridRoom`).
  // Saved note height reserves plot space. Wrap from the host's stable width
  // budget, never from the plot width that this same height can change.
  const boxMaxW = computed(() =>
    Math.min(BOX_MAX_W, gridRoom.value, props.savedNote ? (scales?.value?.noteWrapWidth ?? BOX_MAX_W) : BOX_MAX_W)
  )
  const completeLines = computed(() =>
    props.savedNote
      ? noteText.value.split('\n').flatMap(line => wrapText(line, boxMaxW.value - 16, FONT.value))
      : [fitLabel(noteText.value, boxMaxW.value - 16, FONT.value)]
  )
  const labelLines = computed(() => (props.savedNote ? completeLines.value.slice(0, 6) : completeLines.value))
  const labelComplete = computed(() =>
    props.savedNote ? completeLines.value.length <= 6 : labelLines.value[0] === noteText.value
  )
  const label = computed(() => labelLines.value.join('\n'))
  const onRight = computed(() => props.axis === 'right')
  // The series this note is about, where it names one (or the chart draws
  // only one). Grouped bars share a category's band, so the band's centre is
  // the seam between two of them: a note that names a series pins to that
  // series' own lane, and one that names the period itself keeps the centre.
  const series = computed(() => resolveSeries(reading.sided.value, props.of))
  const laneX = (s, v) =>
    fractionalCategory.value
      ? s.sourceX?.(fractionalCategory.value)
      : hasY.value && typeof s.seriesX === 'function' && series.value
        ? s.seriesX(series.value.key, v)
        : s.x(v)
  const categoryInView = s => {
    const px = laneX(s, anchorX.value),
      start = s.horizontal ? s.plot.y : s.plot.x,
      length = s.horizontal ? s.plot.h : s.plot.w
    return px != null && px >= start - 0.5 && px <= start + length + 0.5
  }
  const isCartesian = s => typeof s.x === 'function' && typeof s.y === 'function'
  // The scale `y` is read on; undefined on the right when the chart has no
  // right axis, which is what makes the note refuse rather than mis-anchor.
  const valueScale = s => (onRight.value ? s.yRight : s.y)
  const boxW = computed(() =>
    Math.min(boxMaxW.value, Math.ceil(Math.max(0, ...labelLines.value.map(line => measureText(line, FONT.value)))) + 16)
  )
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi))
  // The travel along one axis that keeps `at` inside a box of `size`, within
  // the drawing's own `[lo, hi]`.
  const reach = (at, size, lo, hi) => ({
    lo: clamp(at - size + REACH_INSET, lo, hi),
    hi: clamp(at - REACH_INSET, lo, hi),
  })

  /**
   * How wide a box beside one mark may be.
   *
   * A cartesian note slides along the band above the plot and sheds when it
   * has nowhere to go. A **grid's** note, a heatmap cell, a pie slice, has
   * one position beside one mark, no axis to slide along and no second
   * candidate, so the room beside that mark is the whole of what its words may
   * claim. Without this the clamp in `grid()` dragged a box wider than that
   * room back over its own lead and printed the anchor dot on the first
   * letter, which is what `Organic search: 412K` did at Presentation type.
   *
   * Read from the anchor and the plot alone, never from the box, so the
   * width and the placement cannot chase each other.
   */
  const gridRoom = computed(() => {
    const s = scales?.value
    if (!s || isCartesian(s)) return BOX_MAX_W
    const bx = s.xBand(anchorX.value)
    const by = bx && (s.yBand ? s.yBand(anchorY.value) : bx)
    if (!bx || !by) return BOX_MAX_W
    // Above or below, the box is centred on its mark and the lead is vertical:
    // sliding it sideways to stay in the drawing never crosses the anchor.
    const side = gridSide(s, bx, by)
    if (side !== 'left' && side !== 'right') return BOX_MAX_W
    const plot = s.plot
    const room = side === 'left' ? bx.x - plot.x : plot.x + plot.w - (bx.x + bx.w)
    return Math.max(0, Math.floor(room - LEAD))
  })

  // The side a signed point's box takes so the lead stays out of the bar:
  // past the bar's far end.
  const outwardSide = s => {
    const negative = hasY.value && Number(anchorY.value) < 0
    if (s.horizontal) return negative ? 'left' : 'right'
    return negative ? 'below' : 'above'
  }
  // The side the box takes on a cartesian chart: as asked, or by the sign of
  // the point and the way the bars run. A negative point on a line chart is
  // not under a bar, and keeps the band above, and neither is a point on the
  // right axis, which names a line running over the bars rather than a bar.
  function sideOn(s) {
    if (!hasY.value && s.horizontal) return 'left'
    if (props.placement !== 'auto') return props.placement
    if (onRight.value) return 'above'
    return s.bars || s.horizontal ? outwardSide(s) : 'above'
  }
  // The value axis' own two ends in pixels: down the plot when upright, across
  // it when the categories run down the side.
  const valueEnds = s => (s.horizontal ? [s.plot.x, s.plot.x + s.plot.w] : [s.plot.y, s.plot.y + s.plot.h])
  // Where the point sits, in SVG pixels; null when it is out of view, and null
  // when the value is not a height this axis has.
  function anchorOn(s) {
    const plot = s.plot
    const cx = laneX(s, anchorX.value)
    if (cx == null || (fractionalCategory.value && !categoryInView(s))) return null
    const value = valueScale(s)
    if (hasY.value && !value) return null
    const cy = hasY.value ? value(anchorY.value) : null
    if (hasY.value && cy == null) return null
    // A value the axis does not reach is not a height this chart has, and a
    // dot drawn there stands outside the plot, and outside the card, since
    // the SVG does not clip. The axis widens to hold the value this note
    // registers (below), so this only ever bites on the one that cannot: a
    // 100% stack's, which is the share axis and holds shares alone. It is the
    // guard `RefLine` runs, on the other tag that takes a `y`.
    if (hasY.value) {
      const [vlo, vhi] = valueEnds(s)
      if (cy < vlo - 0.5 || cy > vhi + 0.5) return null
    }
    // The category runs down a horizontal chart; without a value the note
    // stands at the end of its row instead of the top of the plot.
    return {
      ax: s.horizontal ? (hasY.value ? cy : plot.x + plot.w) : cx,
      ay: s.horizontal ? cx : hasY.value ? cy : plot.y,
    }
  }
  const fitsOn = (s, ax, ay, bw, bh) => {
    const plot = s.plot
    return {
      above: ay - LEAD - bh >= 2,
      below: ay + LEAD + bh <= plot.y + plot.h + 2,
      left: ax - LEAD - bw >= plot.x - 2,
      right: ax + LEAD + bw <= plot.x + plot.w + 2,
    }
  }
  // A bar's near end, its top on the zero line for a negative bar, its start
  // for a horizontal one, where the note holds the bar when there is no room
  // past its far end; the box then goes the other way, never through the bar.
  function nearEnd(s, ax, ay) {
    const plot = s.plot
    const zero = valueScale(s)?.(0)
    if (zero == null) return null
    return s.horizontal
      ? { ax: clamp(zero, plot.x, plot.x + plot.w), ay, side: Number(anchorY.value) < 0 ? 'right' : 'left' }
      : { ax, ay: clamp(zero, plot.y, plot.y + plot.h), side: 'above' }
  }
  // The ends of the bar this note would hold, best first, the box goes on
  // the side each of them names, so the lead never runs through the bar.
  //
  // The far end first. With no room past it there are two answers and they
  // are not equally good: on a **horizontal** chart every bar starts at the
  // same pixel column, so a box held at the near end has the whole chart's
  // ink beside it and sheds, that one stands in the strip past the value
  // axis' end instead, which is the room `endRoom` keeps (below). Upright,
  // the near end is the zero line and the band above the plot is free, which
  // is the case that rule was written for.
  function ends(s) {
    const at = anchorOn(s)
    if (!at) return []
    const { ax, ay } = at
    const side = sideOn(s)
    if (props.savedNote) return [{ ax, ay, side }]
    const outward = hasY.value && !onRight.value && s.bars && side !== 'above' && side === outwardSide(s)
    if (!outward || fitsOn(s, ax, ay, boxW.value, BOX_H.value)[side]) return [{ ax, ay, side }]
    const list = []
    if (s.horizontal && side === 'right') list.push({ ax, ay, side, past: true })
    const near = nearEnd(s, ax, ay)
    list.push(near ?? { ax, ay, side })
    return list
  }
  // The end the note draws on an empty chart: what the band registration and
  // the shed dot are read from.
  const resolve = s => ends(s)[0] ?? null
  // Does this note's own axis carry a reading at all? One rule for every tag
  // (`sideReports` in `annotationData.js`): a `y` registered on a side nothing
  // was measured on would *create* that axis, and a note anchored to a scale
  // the chart does not have is not drawn at all. A `<ref-line>` keeps the
  // exception on the **left** alone, since a reference line's own value is the
  // reading that axis marks.
  const sideReports = reading.reports
  // The lowest and the largest heights the marks reach on this note's own
  // axis, `{ lo, hi }`, read from the rows the chart drew and never from the
  // layout it computed, so what the note asks the shell to keep can never
  // chase what the shell gave it.
  const axisReach = computed(() => {
    const d = reading.sided.value
    if (!d || d.kind !== 'cartesian') return null
    const hidden = d.hidden || []
    let reach = null
    for (const s of d.series || []) {
      if (hidden.includes(s.key ?? s.name)) continue
      for (const p of s.points || []) {
        const v = p.at == null ? p.y : p.at
        if (v == null || !Number.isFinite(v)) continue
        reach = { lo: Math.min(reach?.lo ?? v, v), hi: Math.max(reach?.hi ?? v, v) }
      }
    }
    return reach
  })
  // The mark a note points at gives its outside value label to the note: the
  // chart hands its marks every pinned point, with the axis it was read on so
  // a note on the right axis never silences a bar on the left. A note naming a
  // mark rather than a value (a pie slice) carries no `y`; a cartesian shell
  // ignores a pin without one, so the note marks the period itself and no bar
  // gives anything up.
  useExtentRegistration(
    computed(() => {
      if (fixedPosition.value) {
        const position = fixedPosition.value
        const ySpace = savedAxisRef(position.yref, 'y')
        const fraction =
          ySpace?.kind !== 'data'
            ? savedPaperFraction(props.y, ySpace?.kind === 'paper' ? position.yDomain : undefined)
            : null
        const paperEndFraction =
          position.xref === 'paper' && position.yref !== 'paper'
            ? Math.max(0, (savedPaperFraction(props.x, position.xDomain) ?? 1) - 1)
            : 0
        return {
          ...savedShapeExtent({
            ...fixedPosition.value,
            horizontal: !!scales?.value?.horizontal,
            numericCoordinate: props.savedNote.numericCoordinate || props.savedNote.timeCoordinate,
            x0: props.x,
            x1: props.x,
            y0: props.y,
            y1: props.y,
          }),
          ...(paperEndFraction ? { paperEndFraction } : {}),
          ...(fraction >= 1
            ? {
                noteBand: true,
                noteBandHeight: BOX_H.value + Math.abs(position.yshift) + 8,
                noteBandFraction: fraction - 1,
              }
            : {}),
        }
      }
      const extent = {
        pin: {
          // As the chart's own x, never stringified: a time axis' categories
          // are timestamps, and `"1761955200000"` parses as no period at all,
          // so a computed note on one silently stopped taking the point's
          // value label and the peak printed twice.
          x: anchorX.value,
          y: hasY.value ? Number(anchorY.value) : null,
          axis: onRight.value ? 'right' : 'left',
        },
      }
      if (
        (props.savedNote?.numericCoordinate || props.savedNote?.timeCoordinate) &&
        Number.isFinite(Number(anchorX.value))
      )
        extent.x = Number(anchorX.value)
      // A value the author typed is a reading, and the axis widens to hold it
      // the way it holds a `<ref-line>`'s: a note pinned to a target above
      // every bar is drawn rather than dropped. A computed `at` names a point
      // the chart already drew, so it asks for nothing, and widening an axis
      // to a point outside a zoom would undo the zoom.
      if (!props.at && hasLiteralY.value && (sideReports.value || props.savedNote?.numericCoordinate)) {
        const n = Number(props.y)
        if (Number.isFinite(n)) extent[onRight.value ? 'yRight' : 'y'] = n
      }
      return extent
    })
  )
  // A box above an upright chart's point sits in the band above the plot;
  // asking for it is what makes the chart reserve one.
  useExtentRegistration(
    computed(() => {
      const s = scales?.value
      if (s && props.savedNote?.gridPeriod)
        return { ...WANTS_BAND, noteBandHeight: BOX_H.value + 8, noteBandPath: props.savedNote.path }
      if (!s || !isCartesian(s) || fixedPosition.value || (s.horizontal && !props.savedNote)) return null
      return (s.horizontal && props.savedNote) || resolve(s)?.side === 'above'
        ? props.savedNote
          ? { ...WANTS_BAND, noteBandHeight: BOX_H.value + 8, noteBandPath: props.savedNote.path }
          : WANTS_BAND
        : null
    })
  )
  // A horizontal note stands past the bar's end, and the longest bar's end is
  // the plot's own edge, so the note that names *that* bar needs room past
  // the value axis, exactly as `BarMarks` keeps room for the labels past its
  // longest bar (`endRoom`). A note under the lowest bar, below it upright or
  // left of it across, asks the same at that end (`startRoom`), which the
  // chart keeps where that end is a sliver past zero, set by the data rather
  // than a tick. The ask is read from the rows (is this the largest height,
  // or the lowest, the marks reach?) and never from the layout, so the two
  // never chase each other, and a note on any other bar costs the plot nothing.
  useExtentRegistration(
    computed(() => {
      const s = scales?.value
      if (!s || !isCartesian(s) || !hasY.value || onRight.value || !s.bars || fixedPosition.value || props.savedNote)
        return null
      const reach = axisReach.value
      const v = Number(anchorY.value)
      if (!reach || !Number.isFinite(v)) return null
      const side = sideOn(s)
      if (s.horizontal && side === 'right' && v >= reach.hi - 1e-9) return { endRoom: Math.ceil(LEAD + boxW.value + 4) }
      if (side === (s.horizontal ? 'left' : 'below') && v <= reach.lo + 1e-9)
        return { startRoom: Math.ceil(LEAD + (s.horizontal ? boxW.value + 4 : BOX_H.value)) }
      return null
    })
  )

  // The box on one side of the point, before the chart has said whether that
  // side is free. Kept inside the drawing horizontally, and, beside its
  // point, inside the plot vertically.
  function boxOn(s, ax, ay, bw, bh, side) {
    const plot = s.plot
    let bx
    let by
    if (side === 'below') {
      bx = ax - bw / 2
      by = ay + LEAD
    } else if (side === 'left') {
      bx = ax - LEAD - bw
      by = ay - bh / 2
    } else if (side === 'right') {
      bx = ax + LEAD
      by = ay - bh / 2
    } else {
      bx = ax - bw / 2
      by = ay - LEAD - bh
    }
    bx = clamp(bx, plot.x, plot.x + plot.w - bw)
    if (side === 'left' || side === 'right') by = clamp(by, plot.y, plot.y + plot.h - bh)
    return { x: bx, y: by, w: bw, h: bh }
  }
  // The axis a box on that side is free to move along, and how far: down the
  // plot for a box beside the point, across it for one above or below, and
  // only as far as the point stays inside the box's own span.
  const slideFor = (s, side, bw, bh, ax, ay) => {
    const plot = s.plot
    return side === 'left' || side === 'right'
      ? { axis: 'y', ...reach(ay, bh, plot.y, plot.y + plot.h - bh) }
      : { axis: 'x', ...reach(ax, bw, plot.x, plot.x + plot.w - bw) }
  }
  // The lead runs from the point to the edge of the box nearest it, so a box
  // the placement pass slid along its row still says which point it names.
  function leadTo(box, ax, ay, side) {
    const inX = clamp(ax, box.x + 2, box.x + box.w - 2)
    const inY = clamp(ay, box.y + 2, box.y + box.h - 2)
    if (side === 'below') return { lx: inX, ly: box.y }
    if (side === 'left') return { lx: box.x + box.w, ly: inY }
    if (side === 'right') return { lx: box.x, ly: inY }
    return { lx: inX, ly: box.y + box.h }
  }
  // That lead as the placement pass takes it, a box of no width or no height.
  // A box that slides only within `reach` draws the same lead wherever it
  // lands, so this is read once, from the box it asked for.
  function leadBox(box, ax, ay, side) {
    const { lx, ly } = leadTo(box, ax, ay, side)
    return { x: Math.min(ax, lx), y: Math.min(ay, ly), w: Math.abs(lx - ax), h: Math.abs(ly - ay) }
  }

  // Every position the note would accept, best first: the chart's placement
  // pass takes the first that is free, slides it along the axis named there,
  // or sheds the box (`annotationPlacement.js`). The first is what the note
  // draws on a chart carrying nothing else, so a chart of one annotation is
  // laid out exactly as it was before there was a pass at all.
  function cartesianOffers(s, bw, bh) {
    const plot = s.plot
    const held = ends(s)
    if (!held.length) return null
    const first = held[0]
    const marker = hasY.value
      ? null
      : s.horizontal
        ? { x1: plot.x, y1: first.ay, x2: plot.x + plot.w, y2: first.ay }
        : { x1: first.ax, y1: plot.y, x2: first.ax, y2: plot.y + plot.h }
    const list = []
    const withLead = c => ({ ...c, lead: leadBox(c.box, c.ax, c.ay, c.side) })
    for (const { ax, ay, side, past } of held) {
      // Past the value axis' own end, in the room this note asked the shell to
      // keep: the one place a note on the longest bar of a horizontal chart
      // can stand, since every other row's ink starts where its near end does.
      if (past) {
        list.push(
          withLead({
            ax,
            ay,
            side,
            box: { x: plot.x + plot.w + LEAD, y: clamp(ay - bh / 2, plot.y, plot.y + plot.h - bh), w: bw, h: bh },
            slide: { axis: 'y', ...reach(ay, bh, plot.y, plot.y + plot.h - bh) },
            clearOfInk: false,
          })
        )
        continue
      }
      const banded = s.noteBand && ((!s.horizontal && side === 'above') || (s.horizontal && props.savedNote))
      const band = []
      if (banded) {
        const box = {
          x: clamp(ax - bw / 2, plot.x, plot.x + plot.w - bw),
          y: s.noteBand.y + (s.noteBand.h - bh) / 2,
          w: bw,
          h: bh,
        }
        const slide = { axis: 'x', ...reach(ax, bw, plot.x, plot.x + plot.w - bw) }
        band.push(withLead({ ax, ay, side: 'above', box, slide, clearOfInk: false }))
        // A cluster the band's one row cannot hold takes a second row just
        // beneath it, in the plot's clear air above the marks, before any of
        // it sheds: a shed saved note sends the whole chart to Plotly. Only
        // above a point that row does not reach, or the box would cover it.
        const row = { ...box, y: box.y + bh + PLACEMENT_GAP }
        if (!s.horizontal && hasY.value && ay >= row.y + bh + PLACEMENT_GAP)
          band.push(withLead({ ax, ay, side: 'above', box: row, slide, clearOfInk: true }))
      }
      // The sides with room, in the order this note prefers them. Each is
      // inside the plot, so each must clear the marks: a box may cover another
      // box's whitespace, never a bar or a line.
      const sides = []
      const fits = fitsOn(s, ax, ay, bw, bh)
      for (const p of FALLBACKS[side] || FALLBACKS.above) {
        if (!fits[p] || (p === 'above' && banded)) continue
        sides.push(
          withLead({
            ax,
            ay,
            side: p,
            box: boxOn(s, ax, ay, bw, bh, p),
            slide: slideFor(s, p, bw, bh, ax, ay),
            clearOfInk: true,
          })
        )
      }
      // Upright, the band is where a note above its point belongs. Across a
      // horizontal chart it lies over the first rows, so a note on a row below
      // takes clear air in its own row first, and the band, whose lead runs
      // down through every row between, only where its row has none.
      list.push(...(s.horizontal ? [...sides, ...band] : [...band, ...sides]))
    }
    return { ax: first.ax, ay: first.ay, marker, list }
  }

  const offers = computed(() => {
    const s = scales?.value
    if (!s) return null
    // A computed point the chart cannot answer, no such series, several
    // series and no `of`, a series the reader took out, draws nothing.
    if (props.at && !reading.anchor.value) return null
    if (!filled.value.ok || anchorX.value == null || anchorX.value === '') return null
    const bw = boxW.value
    const bh = BOX_H.value
    if (fixedPosition.value && isCartesian(s)) {
      const position = fixedPosition.value,
        x = savedCoordinatePosition(props.x, 'x', position.xref, s, position.xDomain),
        y = savedCoordinatePosition(props.y, 'y', position.yref, s, position.yDomain)
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null
      const anchor = (axis, value) => {
        const explicit = position[axis + 'anchor']
        if (explicit !== 'auto') return { left: 0, top: 0, center: 0.5, middle: 0.5, right: 1, bottom: 1 }[explicit]
        if (savedAxisRef(position[axis + 'ref'], axis)?.kind === 'data') return 0.5
        const fraction = axis === 'x' ? value : 1 - value
        return fraction < 1 / 3 ? 0 : fraction > 2 / 3 ? 1 : 0.5
      }
      const ax = x + position.xshift,
        ay = y - position.yshift
      const box = { x: ax - bw * anchor('x', props.x), y: ay - bh * anchor('y', props.y), w: bw, h: bh }
      const paperEdge = position.xref === 'paper' && position.yref !== 'paper' && s.bounds
      const left = paperEdge ? s.bounds.x : s.plot.x,
        right = paperEdge ? s.bounds.x + s.bounds.w : s.plot.x + s.plot.w
      // A reference caption above horizontal bars keeps the value it names.
      // Its text can reflow along the header without moving that value line.
      const headerCaption =
        s.horizontal &&
        savedAxisRef(position.xref, 'x')?.kind === 'data' &&
        savedAxisRef(position.yref, 'y')?.kind !== 'data' &&
        savedPaperFraction(props.y, position.yDomain) >= 1
      if (headerCaption && bw <= right - left) box.x = clamp(box.x, left, right - bw)
      if (
        box.x < left - 0.5 ||
        box.y < (s.noteBand?.y ?? s.plot.y) - 0.5 ||
        box.x + bw > right + 0.5 ||
        box.y + bh > s.plot.y + s.plot.h + 0.5
      )
        return null
      return { ax, ay, marker: null, list: [{ box, slide: null, clearOfInk: false }] }
    }
    if (isCartesian(s)) return cartesianOffers(s, bw, bh)
    const one = grid(s, bw, bh)
    if (!one) return null
    const list = [{ side: one.side, box: one.box, slide: one.slide, lead: leadBox(one.box, one.ax, one.ay, one.side) }]
    // Beside its mark (a pie's slice) the box has one place and no row to
    // slide along, so a note on the slice next door would print over it. It
    // may step aside by its own size, clear of the marks, the lead turning to
    // follow it.
    if (!one.banded) {
      const across = one.side === 'left' || one.side === 'right' ? 'y' : 'x'
      const step = (across === 'y' ? bh : bw) + PLACEMENT_GAP
      const at = across === 'y' ? one.box.y : one.box.x
      const [lo, hi] = across === 'y' ? [s.plot.y, s.plot.y + s.plot.h - bh] : [s.plot.x, s.plot.x + s.plot.w - bw]
      list.push({
        side: one.side,
        box: one.box,
        slide: { axis: across, lo: clamp(at - step, lo, hi), hi: clamp(at + step, lo, hi) },
        clearOfInk: true,
      })
    }
    return { ax: one.ax, ay: one.ay, marker: null, list }
  })

  const placed = useAnnotationPlacement(
    computed(() => {
      const o = offers.value
      if (!o) return null
      return [
        {
          key: 'box',
          kind: 'note',
          order: o.ax,
          label: noteText.value,
          // Words fitted down to nothing but the ellipsis have no box to
          // stand in: a capsule reading `…` says less than the dot on its
          // own, so the claim offers nothing and the chart counts it shed.
          candidates:
            label.value === '…'
              ? []
              : o.list.map(c => ({ box: c.box, slide: c.slide, clearOfInk: !!c.clearOfInk, lead: c.lead })),
        },
      ]
    })
  )

  // The group's title: what the reading was over, and, where the box was
  // shed, the words the box would have carried, so the note is still
  // readable from the point it marks.
  const title = computed(() => {
    const said = geom.value?.shed ? noteText.value : ''
    return [said, provenance.value].filter(Boolean).join(' ')
  })

  const geom = computed(() => {
    const o = offers.value
    if (!o) return null
    const at = placed('box')
    // Nowhere to put the box: the point keeps its dot and its hairline, the
    // words go in the group's title, and the chart's placement host counts
    // it beside the labels it did place and in its accessible name. On a
    // chart that runs no placement pass a box of nothing but the ellipsis
    // gives the same answer.
    if (at.shed || label.value === '…') return { ax: o.ax, ay: o.ay, marker: o.marker, shed: true, backed: false }
    const chosen = o.list[at.index] ?? o.list[0]
    const box = { ...chosen.box, x: chosen.box.x + at.dx, y: chosen.box.y + at.dy }
    // The dot follows the end the chosen box holds: a box that gave up the
    // bar's far end holds its near end, and a lead from the other one would
    // run straight through the bar.
    const ax = chosen.ax ?? o.ax
    const ay = chosen.ay ?? o.ay
    return {
      ax,
      ay,
      marker: o.marker,
      bx: box.x,
      by: box.y,
      bw: box.w,
      bh: box.h,
      // The backing is earned (`backingEarned`): in the band above the plot,
      // in the axis margin, in the strip past the value axis and in the plot's
      // own clear air a note is words on the card. It takes the card with it
      // only where it had to land on the marks.
      backed: backingEarned({ onInk: at.onInk || !!fixedPosition.value }),
      ...leadTo(box, ax, ay, chosen.side),
    }
  })

  const quality = inject(CHART_QUALITY, null)
  watch(
    [geom, label],
    async (_, __, onCleanup) => {
      let stale = false
      onCleanup(() => {
        stale = true
      })
      await nextTick()
      if (stale || !props.savedNote || !scales?.value) return
      const s = scales.value
      // A note outside the viewer's zoom is intentionally out of view.
      if (
        props.savedNote?.gridPeriod
          ? !s.xBand?.(anchorX.value)
          : fractionalCategory.value
            ? !categoryInView(s)
            : !fixedPosition.value && s.x?.(anchorX.value) == null
      )
        return
      if (!geom.value || geom.value.shed || !labelComplete.value)
        quality?.unsupported({
          code: 'annotation.label_overflow',
          path: props.savedNote.path,
          message: 'This authored note cannot be shown in full at the current native chart size.',
        })
    },
    { immediate: true, flush: 'post' }
  )

  /**
   * Which side of its mark a grid's box takes.
   *
   * Read from the anchor and the plot alone, never from the box, `gridRoom`
   * fits the words to the room this leaves, and a side chosen from a width
   * that was chosen from the side is a loop. **It never flips on width**: on
   * a ring the far side of the anchor is the ring itself, so a box moved
   * there to find room is printed across the doughnut and its own readout.
   * The flip is only ever "this side leaves the drawing".
   */
  function gridSide(s, bx, by) {
    const plot = s.plot
    let side = props.placement === 'auto' ? bx.side || 'above' : props.placement
    if (side === 'above' && by.y - LEAD < plot.y) side = 'below'
    if (side === 'below' && by.y + by.h + LEAD > plot.y + plot.h) side = 'above'
    if (side === 'left' && bx.x - LEAD < plot.x) side = 'right'
    if (side === 'right' && bx.x + bx.w + LEAD > plot.x + plot.w) side = 'left'
    return side
  }

  // A grid's own box: a heatmap's cell or a pie's slice, where the note names
  // one mark rather than a row and a column.
  function grid(s, bw, bh) {
    const bx = s.xBand(anchorX.value)
    // A grid names a row and a column. A chart whose labels name one mark
    // instead, a pie slice, answers with that mark's whole anchor box in the
    // one band, and names the side whose lead points away from its ink rather
    // than across it.
    const by = props.savedNote?.gridPeriod ? { y: s.plot.y, h: 0 } : s.yBand ? s.yBand(anchorY.value) : bx
    if (!bx || !by) return null
    const ax = bx.x + bx.w / 2
    const ay = by.y + by.h / 2
    const plot = s.plot
    const wanted = props.placement === 'auto' ? bx.side || 'above' : props.placement
    // A chart with no whitespace between cells (a heatmap) offers a band above
    // the grid; notes sit there and drop a lead line to their cell.
    if (s.noteBand && (wanted === 'above' || wanted === 'below')) {
      const bxPos = Math.max(plot.x, Math.min(ax - bw / 2, plot.x + plot.w - bw))
      const byPos = s.noteBand.y + (s.noteBand.h - bh) / 2
      return {
        ax,
        ay: by.y,
        side: 'above',
        banded: true,
        box: { x: bxPos, y: byPos, w: bw, h: bh },
        slide: { axis: 'x', ...reach(ax, bw, plot.x, plot.x + plot.w - bw) },
      }
    }
    const placement = gridSide(s, bx, by)
    let bxPos
    let byPos
    if (placement === 'below') {
      bxPos = ax - bw / 2
      byPos = by.y + by.h + LEAD
    } else if (placement === 'left') {
      bxPos = bx.x - LEAD - bw
      byPos = ay - bh / 2
    } else if (placement === 'right') {
      bxPos = bx.x + bx.w + LEAD
      byPos = ay - bh / 2
    } else {
      bxPos = ax - bw / 2
      byPos = by.y - LEAD - bh
    }
    // Keep the box inside the drawing: a grid's note band holds it above the
    // plot, but a chart that reserves its room around the marks instead (the
    // pie) has the box inside the plot, and a label never leaves the SVG.
    bxPos = clamp(bxPos, plot.x, plot.x + plot.w - bw)
    if (!s.noteBand) byPos = clamp(byPos, plot.y, plot.y + plot.h - bh)
    return { ax, ay, side: placement, box: { x: bxPos, y: byPos, w: bw, h: bh }, slide: null }
  }
</script>

<style scoped>
  .dot-chart-note-marker {
    stroke: hsl(var(--foreground, 24 10% 10%));
    stroke-opacity: var(--dot-annot-trace-o, 0.4);
    stroke-width: var(--dot-annot-line-w, 1);
    stroke-dasharray: var(--dot-annot-dash, 3 3);
    pointer-events: none;
  }
  .dot-chart-note-lead {
    stroke: hsl(var(--foreground, 24 10% 10%));
    stroke-opacity: var(--dot-annot-lead-o, 0.7);
    stroke-width: var(--dot-annot-line-w, 1);
    pointer-events: none;
  }
  .dot-chart-note-dot {
    fill: var(--dot-annot-ink, hsl(var(--foreground, 24 10% 10%)));
    pointer-events: none;
  }
  /* The box is the room the label claimed in the placement pass, always. Its
     **fill** is the backing, and the backing is earned: only a note the pass
     had to put on the marks gets the card behind it. A border over nothing is
     the noise this scale exists to remove, and so is a fill in a colour the
     card does not use, which is why it is `--dot-card-bg` (what a dashboard
     card is painted with) rather than `--card`. */
  .dot-chart-note-box {
    fill: none;
    pointer-events: none;
  }
  .dot-chart-note-box.dot-annot-backed {
    fill: var(--dot-card-bg, hsl(var(--card, 0 0% 100%)));
  }
  .dot-chart-note-text {
    font-size: var(--dot-chart-annotation-size, 11px);
    font-weight: 400;
    fill: var(--dot-annot-ink, hsl(var(--foreground, 24 10% 10%)));
    pointer-events: none;
  }
  .dot-annot--loud .dot-chart-note-text {
    font-size: var(--dot-chart-annotation-loud-size, 13px);
    font-weight: 600;
  }
  /* An authored colour lifted to read on a dark card (`annotationInk.js`). */
  .dark .dot-chart-note-dot,
  .dark .dot-chart-note-text {
    fill: var(--dot-annot-ink-dark, var(--dot-annot-ink, hsl(var(--foreground, 24 10% 10%))));
  }
</style>
