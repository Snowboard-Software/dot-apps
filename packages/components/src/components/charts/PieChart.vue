<template>
  <ChartFrame
    ref="frame"
    :name="chartName"
    :controls="showTools"
    :exporter="exportChart"
    :clear-reading="clearReading"
    class="dot-pie"
  >
    <div ref="host" class="dot-pie-host" :class="{ 'is-expanded': fullscreen }">
      <ChartSeriesExplorer
        v-if="exploringSeries && tailSeries.length"
        :id="inspectorId"
        :anchor="inspectTrigger"
        :side="inspectSide"
        :at="inspectAt"
        :series="tailSeries"
        :xs="[0]"
        :index="inspectingIndex"
        :context-label="inspectingIndex !== null ? valueName : ''"
        :show-period="false"
        :fmt="fmtOpts.fmt"
        :currency="currency"
        title="Inside Other"
        @close="closeSeriesExplorer"
      />
      <!-- The legend outlives the ring: a reader who hid every slice, or every
           slice with a value, turns them back on where they turned them off. -->
      <div v-if="layout || keepLegend" class="dot-pie-layout" :class="{ 'dot-pie-layout--side': legendPlacement.side }">
        <div
          v-if="layout"
          ref="wrap"
          class="dot-pie-wrap dot-chart-focus"
          :style="{
            width: `${layout.svgW}px`,
            ...(fullscreen ? { minHeight: `${EXPANDED_MIN_HEIGHT}px` } : { height: `${layout.svgH}px` }),
          }"
          tabindex="0"
          role="group"
          :aria-roledescription="isDonut ? 'donut chart' : 'pie chart'"
          :aria-label="ariaLabel"
          @pointermove="onPointerMove"
          @pointerup="onPointerUp"
          @pointercancel="onPointerCancel"
          @click="inspectHovered($event)"
          @pointerleave="onPointerLeave"
          @keydown="onKey"
          @blur="hover = null"
        >
          <span class="sr-only" aria-live="polite">{{ announcement }}</span>
          <svg
            :width="layout.svgW"
            :height="layout.svgH"
            :viewBox="`0 0 ${layout.svgW} ${layout.svgH}`"
            class="dot-pie-svg"
            data-chart-svg
            aria-hidden="true"
          >
            <g class="dot-pie-marks" :class="{ 'dot-pie-marks--dim': active != null }">
              <PieSlices :marks="layout.marks" />
            </g>
            <!-- The emphasised slice, redrawn over the dimmed ring: hover never re-renders the slices. -->
            <PieSlices v-if="activeMarks" :marks="activeMarks" />

            <!-- The donut's centre is the readout: the total, or what the pointer is on. -->
            <g v-if="layout.hole && centre" class="dot-pie-centre">
              <text
                :x="layout.cx"
                :y="layout.cy - 9"
                text-anchor="middle"
                dominant-baseline="central"
                class="dot-pie-total"
              >
                {{ centre.value }}
              </text>
              <text
                v-if="centre.caption"
                :x="layout.cx"
                :y="layout.cy + 11"
                text-anchor="middle"
                dominant-baseline="central"
                class="dot-pie-caption"
              >
                <title v-if="centre.caption !== centre.captionFull">{{ centre.captionFull }}</title>
                {{ centre.caption }}
              </text>
            </g>

            <!-- Annotations anchor to slices through the provided scales. -->
            <slot />
            <ChartShedCount :mark="shedMark" />
          </svg>

          <Transition name="dot-tip" type="transition">
            <ChartTooltip
              v-if="hovered"
              :x="hovered.anchor.x"
              :y="hovered.anchor.y"
              :frame-width="layout.svgW"
              :frame-height="layout.svgH"
            >
              <div class="dot-tip-title">{{ hovered.name }}</div>
              <div v-for="([caption, reading], i) in hovered.readings" :key="i" class="dot-tip-row">
                <span>{{ caption }}</span>
                <span class="dot-tip-value">{{ reading }}</span>
              </div>
              <div v-if="hovered.other" class="dot-tip-row">{{ BREAK_DOWN_OTHER }}</div>
              <!-- Columns the query returned that the ring does not draw: the
                 slice's own row, read under its value and its share. -->
              <div v-if="hovered.extras.length" class="dot-tip-extras">
                <div
                  v-for="(extra, i) in hovered.extras"
                  :key="`x${i}`"
                  class="dot-tip-row"
                  :class="{ 'dot-tip-row--missing': extra.missing }"
                >
                  <span class="dot-tip-name">
                    <span class="dot-tip-name-text">{{ extra.name }}</span>
                  </span>
                  <span class="dot-tip-value">{{ extra.value }}</span>
                </div>
              </div>
            </ChartTooltip>
          </Transition>
        </div>
        <div v-else class="dot-pie-empty dot-pie-empty--ring" data-chart-empty :style="emptyRingStyle">
          {{ message }}
        </div>

        <ChartLegend
          v-if="legendItems.length"
          :items="legendItems"
          :hidden="hidden"
          :column="legendPlacement.side"
          :name-max="legendPlacement.nameMax"
          :chart-name="chartName"
          :style="legendPlacement.style"
          :inspecting="exploringSeries"
          :inspect-id="inspectorId"
          @inspect="openSeriesExplorer"
          @update:hidden="hidden = $event"
          @highlight="emphasis = $event"
        />
      </div>
      <div v-else-if="width" class="dot-pie-empty" data-chart-empty>{{ message }}</div>
    </div>
  </ChartFrame>
</template>

<script setup>
  import { ref, computed, provide, inject, reactive, unref, nextTick, watch } from 'vue'
  import { arc } from 'd3-shape'
  import ChartFrame from './ChartFrame.vue'
  import ChartLegend from './ChartLegend.vue'
  import ChartSeriesExplorer from './ChartSeriesExplorer.vue'
  import { useFigureExport } from './chartExport'
  import ChartTooltip from './ChartTooltip.vue'
  import PieSlices from './PieSlices.vue'
  import { isTouch, useTouchReading } from './chartPointer'
  import { stepKey, dismissKey, actionKey } from './chartKeys'
  import { useElementSize } from './useElementSize'
  import { CHART_SCALES, CHART_EXTENTS, nextChartId } from './chartContext'
  import { useAnnotationLayout } from './useAnnotationLayout'
  import { unplacedPhrase } from './annotationPlacement'
  import ChartShedCount from './ChartShedCount.vue'
  import { resolvePieColumns } from './pieLayout'
  import { toNumber, textValueColumns } from './cartesianLayout'
  import {
    BLANK,
    compactValue,
    fixedShareText,
    humanizeColumn,
    preciseShareText,
    repeatsShare,
    resolvePercentFmt,
    shareTexts,
  } from './format'
  import { seriesColorSlots, useSeriesColorContext, collapsedSeriesColor, inkOn, useCardPaint } from './seriesColors'
  import { CHART_NAME, truthy, falsy, colorListOf } from './chartProps'
  import { parseExtras, rowExtras } from './tooltipSpec'
  import { measureText, fitLabel } from './textMeasure'
  import { useChartTypography, inkBox, lineBox } from './chartTypography'
  import { preciseValueLabel } from '@/utils/kpiFormat'
  import { chartRadius } from './chartShape'
  import { TOOLS_GUTTER, EXPANDED_MIN_HEIGHT } from './chartMetrics'

  /**
   * A share of a total: one category column, one value column, one ring. The
   * only chart in the kit that is not cartesian, no axes, no zoom, but the
   * same frame, tooltip, legend, palette, formatter and annotation contract as
   * every other. A donut by default, because its hole is the readout: the
   * total while the pointer is away, the slice's own value and share while it
   * is on one.
   *
   * Slices run in `sort` order from 12 o'clock, clockwise, or the way a saved
   * Plotly pie runs (`direction`), the tail past `top` gathered into one
   * honest `Other`, and shares of 4% and up are labelled on the ring, inside
   * where the slice holds the reading, outside on a leader where it does not.
   * Negative values are refused by name: a share of a total is not a thing a
   * negative has.
   */
  const props = defineProps({
    rows: { type: Array, required: true },
    columns: { type: Array, default: null },
    /** The category column: one slice per distinct value. The first column when not named. */
    label: { type: String, default: '' },
    /** The value column: the first numeric column that is not the label when not named. */
    value: { type: String, default: '' },
    fmt: { type: String, default: '' },
    currency: { type: String, default: '' },
    /** A hole in the middle, which carries the reading; `false` draws a full pie. */
    donut: { type: [Boolean, String], default: true },
    /** A saved figure's hole, as a share of the radius; the kit's own when not given. */
    hole: { type: Number, default: null },
    /** Rounded donut slice corners, clamped to the ring thickness and each slice's actual span. */
    radius: { type: Number, default: 0 },
    /** How many named slices to keep; the rest become one `Other`. 0 keeps every category. */
    top: { type: [Number, String], default: 8 },
    /** `desc` (default) | `asc` by value, or `none` for the query's order. */
    sort: { type: String, default: 'desc' },
    /**
     * `clockwise`, the kit's own, or `counterclockwise`, a saved Plotly pie's
     * default: the first slice starts right of 12 o'clock either way.
     */
    direction: { type: String, default: 'clockwise' },
    /** A saved Plotly pie's `rotation`: how far clockwise from 12 o'clock, in degrees, its first slice starts. */
    rotation: { type: Number, default: 0 },
    /** 'auto' labels the slices at 4% and up; true labels every slice, false none. */
    showValues: { type: [Boolean, String], default: 'auto' },
    /** A saved template's `%{percent:.N%}`: every share at N decimals, as Plotly prints it; null for the ring's own. */
    shareDecimals: { type: Number, default: null },
    /** CSV or array of hex colours overriding the palette, positionally. */
    colors: { type: [String, Array], default: null },
    name: { type: String, default: CHART_NAME },
    /** The frame's tools gutter; `[Boolean, String]` like `donut`, so markup's `controls="false"` is false. */
    controls: { type: [Boolean, String], default: true },
    /** SVG height in px; the ring sizes itself inside it. */
    height: { type: Number, default: 320 },
    /** 'auto' shows the legend for two or more slices; true/false force it (a bare attribute is true). */
    legend: { type: [Boolean, String], default: 'auto' },
    /**
     * Columns the query returned that the ring does not draw, read on hover:
     * `conversion:percent-ratio,owner`. A pie's card is one slice, one row by
     * construction, so it is the one part of the tooltip surface a ring takes;
     * there is nothing to order, to cap or to total (`tooltipSpec.js`).
     */
    tooltipExtra: { type: String, default: '' },
    /** A saved figure's own decimals for an extra reading, by column (`,.0f` is 0). */
    extraDecimals: { type: Object, default: null },
    /** What the hover card calls a slice's share of the total: a saved figure's own name for it. */
    shareLabel: { type: String, default: '' },
    /** What to say instead of drawing when the rows cannot be drawn; the chart says what it saw otherwise. */
    emptyMessage: { type: String, default: '' },
    selectHandler: { type: Function, default: null },
  })

  const TAU = Math.PI * 2
  // The kit's type, one source for what the ring measures and what it draws.
  const chartText = useChartTypography()
  const PAD = 8
  // Below this the card is too narrow to stand a legend beside the ring.
  const LEGEND_SIDE_MIN = 420
  const LEGEND_MAX_W = 210
  const LEGEND_NAME_MAX = 150
  // What a legend row spends beside its name and its reading, as
  // ChartLegend's stylesheet spends it: the swatch, the gap after it, and
  // before the reading the row's flex gap and `.dot-legend-value`'s padding.
  const LEGEND_CHROME = 14 + 6 + 6 + 8
  // The kit's own hole, as a share of the radius: room for the readout in
  // the middle, and a band still thick enough to hold a share inside it.
  const DONUT_INNER = 0.62
  // Where a share sits inside a full pie: far enough out for the chord to hold
  // the reading, near enough in to belong to its slice.
  const PIE_LABEL_R = 0.68
  // Under this share of the total a slice is too thin for its own reading;
  // the legend and the tooltip still carry it.
  const LABEL_MIN_SHARE = 4
  // A label outside the ring: radially out to the bend, then along to the text.
  const LEADER_OUT = 12
  const LEADER_ARM = 12
  const LEADER_GAP = 4
  // The hole must hold a reading before it is given one.
  const CENTRE_MIN_R = 38
  // How much of the hole's width, in radii, a centre reading may take: a
  // chord short of the diameter, so the text clears the ring.
  const CENTRE_ROOM = 1.55
  const MIN_RADIUS = 24
  // A note's box stands outside the ring: the room one needs (its lead, its
  // box and the anchor's own offset), kept around the ring while a note names
  // a slice in view.
  const NOTE_ROOM = 42
  const ANCHOR_OUT = 5
  // Past this the box may point away from the vertical rather than the
  // horizontal: a box beside a point near 12 o'clock would cut the ring's
  // shoulder, one beside a point on its flank never can.
  const SIDE_SPLIT = 0.38
  const OTHER_KEY = '__other__'
  // What a click or Enter on the gathered tail does, on its card and in its sentence.
  const BREAK_DOWN_OTHER = 'Break down Other by category'

  const frame = ref(null)
  const host = ref(null)
  const wrap = ref(null)
  // The reader is on a slice, not on a position in a list: `hover` reads as an
  // index but is held as the slice's own key (below).
  const hoverKey = ref(null)
  const clearReading = () => (hoverKey.value = null)
  const emphasis = ref(null)
  const hidden = ref([])
  const exploringSeries = ref(false)
  const inspectingIndex = ref(null)
  const inspectorId = nextChartId('pie-series-detail')
  const inspectTrigger = ref(null)
  const inspectAt = ref(null)
  function openSeriesExplorer(event, index = null, at = null) {
    if (exploringSeries.value) return closeSeriesExplorer(false)
    inspectTrigger.value = event?.currentTarget
    inspectingIndex.value = index
    inspectAt.value = at
    exploringSeries.value = true
  }
  // The Other slice opens its members beside that slice, on the ring's own
  // side of it, rather than beside the whole ring and over its legend.
  function inspectHovered(event) {
    const i = hover.value
    const slice = visible.value[i]
    if (!slice) return
    if (slice.other) {
      openSeriesExplorer(event, 0, layout.value.marks[i].anchor)
    } else if (props.selectHandler) {
      props.selectHandler({
        x: slice.name,
        label: slice.name,
        title: slice.name,
        value: slice.value,
        row: slice.row || null,
      })
    }
  }
  const inspectSide = computed(() => {
    if (inspectAt.value) return inspectAt.value.x >= (layout.value?.cx ?? 0) ? 'right' : 'left'
    return legendPlacement.value.side ? 'right' : 'bottom'
  })
  async function closeSeriesExplorer(restoreFocus = true) {
    exploringSeries.value = false
    await nextTick()
    if (restoreFocus) inspectTrigger.value?.focus()
  }
  const { width, height: hostHeight } = useElementSize(host)
  const palette = inject('chartColorPalette', null)
  const sharedSlots = inject('appSharedSeriesSlots', null)
  const paint = useCardPaint()
  const chartName = computed(() => props.name || CHART_NAME)
  // Other is no category of its own, so a drill or tooltip chart inside this
  // one never inherits its wash.
  const inheritedColors = useSeriesColorContext(() =>
    slices.value.filter(s => !s.other).map(s => [s.name, colorOf.value.get(s.key)])
  )

  // What the children ask the chart to keep. A `ChartNote` registers the slice
  // it is pinned to: that slice gives up its outside label the way a bar gives
  // up the label past its end, and the ring keeps room for the note's box.
  const extents = reactive(new Map())
  provide(CHART_EXTENTS, { set: (id, extent) => extents.set(id, extent), remove: id => extents.delete(id) })
  const pinned = computed(() => new Set([...extents.values()].map(e => e?.pin?.x).filter(x => x != null)))

  const fullscreen = computed(() => !!frame.value?.fullscreen)
  // In full screen the ring fills its measured box, beside or above the legend.
  const { height: ringHeight } = useElementSize(wrap)
  const svgHeight = computed(() => (fullscreen.value ? Math.max(EXPANDED_MIN_HEIGHT, ringHeight.value) : props.height))
  const fmtOpts = computed(() => ({
    fmt: resolvePercentFmt(
      props.fmt,
      read.value.map(s => s.value)
    ),
    currency: props.currency,
  }))
  // `donut` is one of the kit's `[Boolean, String]` attributes, so the app
  // markup's `donut="false"` is false rather than a truthy string.
  const isDonut = computed(() => !falsy(props.donut))
  // And so is `controls`, so the gutter the ring leaves for the frame's tools
  // is reserved only where those tools are actually drawn.
  const showTools = computed(() => !falsy(props.controls))
  const inlineTools = computed(() => frame.value?.inlineTools ?? showTools.value)
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi))
  const round = n => Math.round(n * 100) / 100

  const columnNames = computed(() =>
    props.columns?.length ? props.columns.map(column => column.name) : Object.keys(props.rows?.[0] || {})
  )

  /**
   * The two columns a pie reads. A named column missing from the rows is never
   * guessed around, and a named value column holding no numbers at all is
   * refused rather than drawn as a ring of nothing; unnamed, the value is the
   * first column of numbers (or blanks) and the label the first column that is
   * not it.
   */
  const spec = computed(() => resolvePieColumns(props.rows, props.columns, props))

  const valueName = computed(() => (spec.value ? humanizeColumn(spec.value.value) : ''))
  const shareName = computed(() => humanizeColumn(props.shareLabel) || 'Share')

  // Rows as slices: one per category, a repeated category a query without its
  // GROUP BY (the last row wins in the first row's place, as everywhere in the
  // kit), a row with no value no slice at all. A category nobody named is
  // still a share of the total, so it reads as `(blank)` rather than vanishing
  // and quietly inflating every other slice.
  //
  // NULL and the empty string are two rows of that one nameless category, not
  // one category reported twice, `GROUP BY` hands both back, so their values
  // add. Overwriting would drop a row's value from the total and inflate every
  // share by what it held, which is the whole reason `(blank)` exists.
  const read = computed(() => {
    const s = spec.value
    if (!s) return []
    const index = new Map()
    const out = []
    for (const r of props.rows) {
      const v = toNumber(r[s.value])
      if (v == null) continue
      const raw = r[s.label]
      const nameless = raw == null || raw === ''
      const name = nameless ? BLANK : String(raw)
      const at = index.get(name)
      // The row behind the slice, for the readings its own columns carry.
      // A nameless category is several rows whose values add, so no one row
      // describes it and it carries none.
      const row = nameless ? null : r
      if (at == null) {
        index.set(name, out.length)
        out.push({ key: name, name, value: v, row })
      } else if (nameless) out[at].value += v
      else {
        out[at].value = v
        out[at].row = row
      }
    }
    return out
  })

  const negatives = computed(() => read.value.filter(s => s.value < 0))
  const allBlankLabels = computed(() => read.value.length > 0 && read.value.every(s => s.name === BLANK))

  // Slices in their reading order, the tail past `top` gathered into one
  // `Other` that always sits last. A tail of one category keeps its own name:
  // hiding a single named thing behind `Other` tells the reader less, not more.
  const slices = computed(() => {
    if (negatives.value.length || allBlankLabels.value) return []
    const list = [...read.value]
    if (props.sort === 'desc') list.sort((a, b) => b.value - a.value)
    else if (props.sort === 'asc') list.sort((a, b) => a.value - b.value)
    const top = Number(props.top)
    if (!Number.isFinite(top) || top < 1 || list.length - top < 2) return list
    const tail = list.slice(top)
    const rest = tail.reduce((sum, s) => sum + s.value, 0)
    return [
      ...list.slice(0, top),
      { key: OTHER_KEY, name: `Other (${tail.length})`, value: rest, other: true, members: tail },
    ]
  })

  const tailSeries = computed(() =>
    (slices.value.find(s => s.other)?.members || []).map(s => ({
      key: s.key,
      name: s.name,
      points: [{ x: 0, y: s.value }],
    }))
  )
  watch(tailSeries, () => {
    exploringSeries.value = false
  })
  const { download: exportChart } = useFigureExport(host, () => ({
    name: chartName.value,
    legend: legendItems.value
      .filter(s => !hiddenSet.value.has(s.key))
      .map(s => ({ ...s, name: `${s.name} · ${s.value}` })),
  }))

  // The named slices take palette slots, and Other the collapsed tail's wash,
  // as it does on every chart (`collapsedSeriesColor` in seriesColors.js): a
  // slot spent on the leftovers is one colour fewer for the ranked slices.
  const colorOf = computed(() => {
    const ranked = slices.value.filter(s => !s.other)
    const override = colorListOf(props.colors)
    const colors = seriesColorSlots(
      ranked.map(s => s.name),
      { palette, shared: unref(sharedSlots), override, inherited: inheritedColors, single: true, paint: paint.value }
    )
    const map = new Map(ranked.map((s, i) => [s.key, colors[i]]))
    for (const s of slices.value) if (s.other) map.set(s.key, collapsedSeriesColor())
    return map
  })

  const hiddenSet = computed(() => new Set(hidden.value))
  const visible = computed(() => slices.value.filter(s => !hiddenSet.value.has(s.key)))
  // Hiding a slice re-bases the shares on what is left, and the centre's total
  // says so, the reader took the slice out of the question.
  const total = computed(() => visible.value.reduce((sum, s) => sum + s.value, 0))
  // Each drawn slice's share as the ring, the legend and the hole print it,
  // every one at the ring's one precision.
  const shares = computed(() => {
    const sum = total.value
    if (!(sum > 0)) return new Map()
    const list = visible.value.map(s => (s.value / sum) * 100)
    const texts =
      props.shareDecimals == null ? shareTexts(list) : list.map(share => fixedShareText(share, props.shareDecimals))
    return new Map(visible.value.map((s, i) => [s.key, texts[i]]))
  })

  // Which slice the pointer or the keyboard is on, read as its place in the
  // ring but held as the slice's own key: rows that change under a stationary
  // pointer, a dashboard filter, a refresh, would otherwise leave the
  // tooltip naming whichever slice took that place, and an arrow key followed
  // by a shorter query would dim the whole ring for a slice that is gone.
  const hover = computed({
    get: () => {
      const i = visible.value.findIndex(s => s.key === hoverKey.value)
      return i >= 0 ? i : null
    },
    set: i => {
      hoverKey.value = i == null ? null : (visible.value[i]?.key ?? null)
    },
  })

  const legendItems = computed(() => {
    const forced = truthy(props.legend)
    if (falsy(props.legend) || (!forced && slices.value.length < 2)) return []
    return slices.value.map(s => ({
      key: s.key,
      name: s.name,
      color: colorOf.value.get(s.key),
      shape: 'square',
      inspect: !!s.other,
      value: shares.value.get(s.key) ?? '',
    }))
  })

  // Where each slice starts and ends, as angles clockwise from 12 o'clock.
  // Angles are the data's, not the layout's: the radius never moves a
  // boundary.
  const spans = computed(() => {
    const sum = total.value
    if (!(sum > 0)) return []
    const out = []
    let acc = 0
    for (const s of visible.value) {
      const sweep = (s.value / sum) * TAU
      out.push({ a0: acc, a1: acc + sweep, sweep })
      acc += sweep
    }
    // Rounding must never leave a hairline of card between the last slice and
    // the first: the ring is closed by construction.
    out[out.length - 1].a1 = TAU
    // Counterclockwise is the same ring reflected across the first slice's
    // centre line, as Plotly draws it: that slice keeps its place right of
    // 12 o'clock and every later one follows it round the other way.
    if (props.direction === 'counterclockwise') {
      const first = out[0].a1
      for (const sp of out.slice(1)) [sp.a0, sp.a1] = [TAU + first - sp.a1, TAU + first - sp.a0]
    }
    // A rotation turns the whole ring, so a slice may run on past 12
    // o'clock: what reads these angles reads them round the circle.
    const turn = (props.rotation * Math.PI) / 180
    if (turn) for (const sp of out) [sp.a0, sp.a1] = [sp.a0 + turn, sp.a1 + turn]
    return out
  })

  // A note stands outside the ring, so the ring keeps room for one, and only
  // for one that names a slice actually in view.
  const noteRoom = computed(() => (visible.value.some(s => pinned.value.has(s.name)) ? NOTE_ROOM : 0))

  /**
   * Where the legend stands and how much of a name it prints. Its own
   * computed, apart from the ring's: the legend is drawn whether or not the
   * ring is, so it must not wait on a layout that does not exist while
   * every slice is hidden.
   */
  const legendPlacement = computed(() => {
    const w = width.value
    const font = chartText.value.font.legend
    // The frame's hover tools live in a gutter on the right; beside the ring
    // that is the legend's own right padding, above it the corner a circle
    // leaves empty.
    const pad = inlineTools.value ? TOOLS_GUTTER : 0
    // The legend column is as wide as its own longest name and reading, so a
    // share stands beside the slice it belongs to rather than at the card's
    // far edge.
    const widest = texts => Math.min(LEGEND_NAME_MAX, Math.ceil(Math.max(0, ...texts.map(t => measureText(t, font)))))
    const nameW = widest(legendItems.value.map(i => i.name))
    // With nothing drawn no share prints, and the column keeps the width of
    // the `100%` the last slice standing read, so the legend stays put. A
    // reading is drawn in tabular figures, every digit as wide as Inter's
    // `0`, so it is measured that way: measured as written, a long row
    // overflowed the column and its reading left the column's right edge.
    const readings = shares.value.size ? legendItems.value.map(i => i.value) : ['100%']
    const valueW = widest(readings.map(t => t.replace(/\d/g, '0')))
    const legendW = Math.min(LEGEND_MAX_W, LEGEND_CHROME + nameW + valueW) + pad
    // A column at its cap cuts the names, never the readings: a name gets what
    // the column leaves beside the widest reading. Cut only to its own cap, a
    // long name pushed its row's reading past the column's right edge.
    const nameRoom = Math.min(nameW, LEGEND_MAX_W - LEGEND_CHROME - valueW)
    // The legend stands beside the ring only where that costs the ring
    // nothing, where the width left over still lets it fill the card's
    // height. On a card no wider than it is tall the legend goes below, where
    // the ring keeps the whole width and is twice the size it would be beside
    // a column of names. In full screen that height is the whole chart's, as
    // the screen gives it: the ring's own box changes with where the legend
    // goes, so reading it here would send the legend back and forth.
    //
    // **And a card carrying a note keeps its whole width too**: a note's box
    // is as wide as its words, it stands on one side of the ring with nowhere
    // to slide, and a legend column on that side leaves it 130px where it
    // wants 150, so the words are cut to the room and the reading the note
    // was written for is the part that goes. The legend reads the same below.
    const side =
      legendItems.value.length > 0 &&
      !noteRoom.value &&
      w >= LEGEND_SIDE_MIN &&
      w - legendW >= (fullscreen.value ? hostHeight.value : svgHeight.value)
    return {
      side,
      width: legendW,
      nameMax: side ? Math.max(48, nameRoom) : Math.floor(Math.min(240, w * 0.5)),
      // In full screen a column taller than the room scrolls, and a scrollbar
      // is drawn inside its box: there the column takes its rows' own width,
      // which the browser widens by the scrollbar's, rather than a width the
      // scrollbar would narrow the rows within.
      style: side
        ? { ...(fullscreen.value ? {} : { width: `${legendW}px` }), paddingRight: `${pad}px` }
        : { paddingTop: '0.5rem', width: '100%' },
    }
  })
  // Hidden slices are what keeps the legend up without a ring: a pie whose
  // own rows hold nothing to draw says so, and has nothing to turn back on.
  const keepLegend = computed(() => !!width.value && legendItems.value.length > 0 && hidden.value.length > 0)
  // The width the ring is centred in, beside the legend or above it.
  const ringRoom = computed(() => {
    const { side, width: legendW } = legendPlacement.value
    return Math.max(2 * MIN_RADIUS, width.value - (side ? legendW : 0))
  })
  // The message takes the ring's place at the ring's size, never the row's
  // spare width: a ring of one slice is as wide as the card is tall, so the
  // legend beside it stays under the pointer that turned the last slice off.
  const emptyRingStyle = computed(() => ({
    minHeight: `${svgHeight.value}px`,
    ...(legendPlacement.value.side ? { flex: 'none', width: `${Math.min(ringRoom.value, svgHeight.value)}px` } : {}),
  }))

  /**
   * Geometry for the measured width: the ring centred in what is left beside
   * the legend, every slice's path, and the share labels, inside the slice
   * that holds one, else outside on a leader, stacked down their own side so
   * two readings never overlap. Computed once per width, data, legend or
   * child's room request, and never on hover.
   */
  const layout = computed(() => {
    const type = chartText.value
    const LABEL_FONT = type.font.value
    const LABEL_H = inkBox(type.size.value)
    const LINE_H = lineBox(type.size.value)
    const w = width.value
    const list = visible.value
    const sum = total.value
    if (!w || !list.length || !(sum > 0)) return null
    const svgH = svgHeight.value
    const annot = noteRoom.value
    const { side: legendSide, width: legendW } = legendPlacement.value
    const availW = ringRoom.value
    const cy = svgH / 2
    let cx = availW / 2
    const pt = (r, a) => ({ x: cx + r * Math.sin(a), y: cy - r * Math.cos(a) })
    const cornerRadius = chartRadius(props.radius)
    const roundedArc = arc().cornerRadius(cornerRadius)

    // A ring segment as a real arc; a lone slice covering the whole circle has
    // no two ends to draw between, so its ring closes through two half arcs.
    const ringPath = (r0, r1) => {
      const arc = (r, flag) => {
        const a = pt(r, 0)
        const b = pt(r, Math.PI)
        return `M${round(a.x)} ${round(a.y)}A${round(r)} ${round(r)} 0 1 ${flag} ${round(b.x)} ${round(b.y)}A${round(r)} ${round(r)} 0 1 ${flag} ${round(a.x)} ${round(a.y)}Z`
      }
      return r0 > 0 ? `${arc(r1, 1)}${arc(r0, 0)}` : arc(r1, 1)
    }
    const arcPath = (a0, a1, r0, r1) => {
      if (a1 - a0 >= TAU - 1e-6) return ringPath(r0, r1)
      const large = a1 - a0 > Math.PI ? 1 : 0
      const o0 = pt(r1, a0)
      const o1 = pt(r1, a1)
      const head = `M${round(o0.x)} ${round(o0.y)}A${round(r1)} ${round(r1)} 0 ${large} 1 ${round(o1.x)} ${round(o1.y)}`
      if (r0 <= 0) return `${head}L${round(cx)} ${round(cy)}Z`
      const i1 = pt(r0, a1)
      const i0 = pt(r0, a0)
      return `${head}L${round(i1.x)} ${round(i1.y)}A${round(r0)} ${round(r0)} 0 ${large} 0 ${round(i0.x)} ${round(i0.y)}Z`
    }

    const off = falsy(props.showValues)
    const forced = truthy(props.showValues)
    const readings = list.map(s => shares.value.get(s.key))
    const widths = readings.map(t => measureText(t, LABEL_FONT))
    const widestReading = off ? 0 : Math.max(0, ...widths)
    const labelRoom = off ? 0 : LEADER_OUT + LEADER_ARM + LEADER_GAP + Math.ceil(widestReading)

    // How close a straight run passes to the middle of the drawing. A lead
    // that comes nearer than the ring's own radius cuts back across the slices
    // beside its own, which is ink over data.
    const clearsRing = (a, b, r) => {
      const dx = b.x - a.x
      const dy = b.y - a.y
      const len2 = dx * dx + dy * dy
      const t = len2 > 0 ? clamp(((cx - a.x) * dx + (cy - a.y) * dy) / len2, 0, 1) : 0
      return Math.hypot(a.x + t * dx - cx, a.y + t * dy - cy) >= r
    }

    // A saved figure's hole is the share of the radius it asked for, but
    // never so small that a ring whose own hole would hold the centre's
    // readout loses it: that readout also stands in for the centred total
    // note a saved donut carried, which the compiler drops for it
    // (`totalDonutCenter`). A ring too small for any readout draws the hole
    // as authored, short of the whole radius, which would leave no ring.
    const readoutR = Math.max(
      CENTRE_MIN_R,
      measureText(compactValue(sum, fmtOpts.value), type.font.readout) / CENTRE_ROOM
    )
    const holeOf = outer => {
      const kit = outer * DONUT_INNER
      if (props.hole == null) return kit
      return Math.max(outer * Math.min(props.hole, 0.95), kit >= readoutR ? readoutR : 0)
    }

    // One pass at full size to learn which readings the slices cannot hold,
    // then, only if one of them wants the margin, one more with the room
    // reserved. Reserving first would be self-fulfilling: a ring shrunk for a
    // label pushes the next label out too. The room is the widest reading of
    // all, so a slice that only loses its place in the second pass still has
    // somewhere to print, and the second pass is the last.
    // `at` is the centre this pass draws on: the path builders above read it,
    // so a pass sets it once rather than threading it through five signatures.
    // `outsideOk` is false where the ring had to keep a radius it cannot spare
    // the room for: the readings then stay in the legend rather than standing
    // outside an SVG that has no outside.
    const place = (outer, at, outsideOk) => {
      cx = at
      const inner = isDonut.value ? holeOf(outer) : 0
      const labelR = inner ? (inner + outer) / 2 : outer * PIE_LABEL_R
      const band = inner ? outer - inner : outer * 0.75
      const outside = []
      let wantedOutside = 0
      const marks = list.map((s, i) => {
        const sp = spans.value[i]
        const mid = (sp.a0 + sp.a1) / 2
        const mark = {
          key: s.key,
          color: colorOf.value.get(s.key),
          d:
            sp.sweep > 0
              ? cornerRadius > 0
                ? roundedArc({ startAngle: sp.a0, endAngle: sp.a1, innerRadius: inner, outerRadius: outer })
                : arcPath(sp.a0, sp.a1, inner, outer)
              : '',
          transform: cornerRadius > 0 ? `translate(${round(cx)} ${round(cy)})` : undefined,
          anchor: pt(outer, mid),
          label: null,
          leader: '',
        }
        const share = (s.value / sum) * 100
        const due = !off && (forced ? sp.sweep > 0 : share >= LABEL_MIN_SHARE)
        if (!due) return mark
        // Whether the slice holds the reading, with the reading lying flat and
        // the slice at whatever angle it stands: the room across the slice is
        // its chord, the room along it the ring's band, and a level label
        // spends both in the proportions of its own angle. A slice at three
        // o'clock holds a wide reading in its band and a tall one in its
        // chord, the other way round from one at twelve.
        const across = Math.abs(Math.sin(mid))
        const along = Math.abs(Math.cos(mid))
        const chord = 2 * labelR * Math.sin(Math.min(sp.sweep, Math.PI) / 2)
        const halfW = widths[i] / 2 + 3
        const halfH = LABEL_H / 2 + 2
        const needsBand = halfW * across + halfH * along
        const needsChord = halfW * along + halfH * across
        if (chord / 2 >= needsChord && band / 2 >= needsBand) {
          const spot = pt(labelR, mid)
          mark.label = { x: round(spot.x), y: round(spot.y), anchor: 'middle', text: readings[i], inside: true }
          return mark
        }
        // Where there is nowhere outside to print, this card, or this slice,
        // whose place past its arc belongs to the note pinned to it, the
        // share keeps to the legend and no lead runs through a reading.
        if (!outsideOk || pinned.value.has(s.name)) return mark
        wantedOutside += 1
        // Out from the slice's own arc, along its own radius, to a bend the
        // ring has kept the room for. Clamping the bend into the box instead
        // dropped it into the ring at six and twelve o'clock, where the lead
        // then ran flat across the slices beside it.
        outside.push({ mark, bend: pt(outer + LEADER_OUT, mid), right: Math.sin(mid) >= 0, text: readings[i] })
        return mark
      })

      // Outside readings stack down their own side by their line height, and a
      // side whose column cannot hold them all prints none: two shares must
      // never sit on top of each other.
      const top = PAD + LINE_H / 2
      const bottom = svgH - PAD - LINE_H / 2
      for (const right of [true, false]) {
        const items = outside.filter(o => o.right === right).sort((a, b) => a.bend.y - b.bend.y)
        if (!items.length) continue
        let prev = top - LINE_H
        for (const it of items) {
          it.y = Math.max(it.bend.y, prev + LINE_H)
          prev = it.y
        }
        let next = bottom + LINE_H
        for (let k = items.length - 1; k >= 0; k--) {
          items[k].y = Math.min(items[k].y, next - LINE_H)
          next = items[k].y
        }
        if (items[0].y < top - 0.01) continue
        for (const it of items) {
          const armX = cx + (it.right ? 1 : -1) * (outer + LEADER_OUT + LEADER_ARM)
          // A reading stacked far from its own slice, a clutch of slivers at
          // one o'clock, would reach its column straight through the ring.
          // That reading has no honest lead, so it keeps to the legend.
          if (!clearsRing(it.bend, { x: armX, y: it.y }, outer)) continue
          const tx = armX + (it.right ? LEADER_GAP : -LEADER_GAP)
          it.mark.leader = [
            `${round(it.mark.anchor.x)},${round(it.mark.anchor.y)}`,
            `${round(it.bend.x)},${round(it.bend.y)}`,
            `${round(armX)},${round(it.y)}`,
            `${round(tx)},${round(it.y)}`,
          ].join(' ')
          it.mark.label = {
            x: round(tx + (it.right ? 2 : -2)),
            y: round(it.y),
            anchor: it.right ? 'start' : 'end',
            text: it.text,
            inside: false,
          }
        }
      }
      for (const m of marks) if (m.label?.inside) m.label.ink = inkOn(m.color)
      return { outer, inner, marks, wantedOutside }
    }

    // A leader takes room beside the ring for its column, and above and below
    // it for the stub its bend stands on: at twelve and six o'clock that bend
    // is the top and bottom of the drawing, so the ring gives up those pixels
    // rather than pulling the bend back inside itself.
    const radiusFor = (roomX, roomY) => Math.min(availW / 2 - PAD - roomX, svgH / 2 - PAD - roomY) - annot
    let placed = place(Math.max(MIN_RADIUS, radiusFor(0, 0)), cx, true)
    // A card too small to hold a ring and the room a leader needs keeps the
    // ring at its floor and prints no outside readings, the way a side whose
    // column cannot hold them all prints none: a reading past the SVG's own
    // edge is one nobody can read, and the legend still carries every share.
    let outsideOk = true
    if (placed.wantedOutside) {
      const room = radiusFor(labelRoom, LEADER_OUT + LINE_H / 2)
      outsideOk = room >= MIN_RADIUS
      placed = place(Math.max(MIN_RADIUS, room), cx, outsideOk)
    }
    // The ring takes the width it needs and the legend stands beside it,
    // rather than a column of names marooned at the card's edge. A card
    // carrying a note has no side legend at all (above), so it keeps the whole
    // width its note's box needs.
    const room = placed.wantedOutside ? labelRoom : 0
    const svgW = legendSide ? Math.min(availW, 2 * (placed.outer + room + PAD)) : availW
    if (svgW !== availW) placed = place(placed.outer, svgW / 2, outsideOk)
    const area = { x: PAD, y: PAD, w: svgW - 2 * PAD, h: svgH - 2 * PAD }

    return {
      svgW,
      svgH,
      cx,
      cy,
      area,
      legendSide,
      legendW,
      outer: placed.outer,
      inner: placed.inner,
      hole: isDonut.value && placed.inner >= CENTRE_MIN_R,
      marks: placed.marks,
    }
  })

  // Which slice the reader is on: the pointer's, or the legend item under it.
  const active = computed(() => {
    if (hover.value != null) return hover.value
    if (emphasis.value == null) return null
    const i = visible.value.findIndex(s => s.key === emphasis.value)
    return i >= 0 ? i : null
  })
  const activeMarks = computed(() => {
    const g = layout.value
    const i = active.value
    return g && i != null && g.marks[i] ? [g.marks[i]] : null
  })

  // A ring of shares, values that sum to 100 or to 1 at the decimals they are
  // written with, already reads each slice's share as its value. Hiding a
  // slice re-bases the shares on what is left, and the share reads again.
  // Other is read through its members: their sum carries floating point
  // noise its members do not.
  const valuesAreShares = computed(() => {
    const values = visible.value.flatMap(s => (s.other ? s.members : [s]).map(m => m.value))
    return repeatsShare(values, values)
  })

  const extraSpec = computed(() =>
    parseExtras(props.tooltipExtra).map(spec => ({ ...spec, decimals: props.extraDecimals?.[spec.column] ?? null }))
  )

  const hovered = computed(() => {
    const g = layout.value
    const i = hover.value
    const s = i == null ? null : visible.value[i]
    if (!g || !s) return null
    return {
      name: s.name,
      other: !!s.other,
      // The value and its share, labelled as the card prints them and the
      // sentence says them. The share is a decimal finer than the ring's, as
      // Plotly prints a hovered share, and is left out where the value
      // already reads it, unless the figure asked for it by name.
      readings: [
        [valueName.value, preciseValueLabel(s.value, fmtOpts.value)],
        ...(props.shareLabel || !valuesAreShares.value
          ? [[shareName.value, preciseShareText((s.value / total.value) * 100)]]
          : []),
      ],
      // A gathered tail is the leftovers rather than a row, so it has none.
      extras: rowExtras(s.row, {
        extras: extraSpec.value,
        currency: props.currency,
        drawn: [spec.value?.label, spec.value?.value],
      }),
      anchor: g.marks[i].anchor,
    }
  })

  // The donut's hole: the total until the pointer is on a slice, then that
  // slice's own reading, which is what a hole is for.
  const centre = computed(() => {
    const TOTAL_FONT = chartText.value.font.readout
    const CAPTION_FONT = chartText.value.font.value
    const g = layout.value
    if (!g?.hole) return null
    const room = g.inner * CENTRE_ROOM
    const fit = (text, font) => {
      const s = fitLabel(text, room, font)
      return s === '…' ? '' : s
    }
    const s = hover.value == null ? null : visible.value[hover.value]
    if (!s) {
      // What the number is, never the chart's name: the card's title already
      // carries that, right above the ring.
      return {
        value: fit(compactValue(total.value, fmtOpts.value), TOTAL_FONT),
        caption: 'Total',
        captionFull: 'Total',
      }
    }
    // Hovering, the share is the reading and the name is what it belongs to:
    // the share is never cut, the name is fitted to what is left.
    const share = shares.value.get(s.key)
    const nameRoom = room - measureText(`${share} · `, CAPTION_FONT)
    const captionFull = `${share} · ${s.name}`
    return {
      value: fit(compactValue(s.value, fmtOpts.value), TOTAL_FONT),
      caption: nameRoom > 24 ? `${share} · ${fitLabel(s.name, nameRoom, CAPTION_FONT)}` : share,
      captionFull,
    }
  })

  const message = computed(() => {
    // `emptyMessage` stands in where the chart has nothing of its own to say;
    // it never covers a diagnosis the chart actually made about the rows.
    if (!props.rows?.length) return props.emptyMessage || 'Nothing to draw: the query returned no rows.'
    if (spec.value) {
      const neg = negatives.value
      if (neg.length) {
        const named = neg.slice(0, 3).map(s => `${s.name} (${compactValue(s.value, fmtOpts.value)})`)
        const more = neg.length > 3 ? `, and ${neg.length - 3} more` : ''
        return `A share of a total needs values of one sign: ${named.join(', ')}${more} ${neg.length === 1 ? 'is' : 'are'} negative. Draw these as bars.`
      }
      if (allBlankLabels.value) return `Nothing to draw: every category is empty (${humanizeColumn(spec.value.label)}).`
      if (!read.value.length) return `Nothing to draw: every value is empty (${valueName.value}).`
      if (!slices.value.some(s => s.value > 0)) {
        return `Nothing to draw: every value is zero, so no slice has a share (${valueName.value}).`
      }
      if (!visible.value.length) return 'Nothing to draw: every slice is hidden.'
      return `Nothing to draw: the visible slices sum to zero (${valueName.value}).`
    }
    const text = textValueColumns(props.rows, props.columns, { y: props.value })
    if (text.length) {
      const held = text.map(t => `${t.name} holds text (${t.sample})`).join('; ')
      return `This pie chart needs numbers in its value column: ${held}.`
    }
    return (
      props.emptyMessage ||
      `This pie chart needs a category column and a value column. The query returned: ${columnNames.value.join(', ')}.`
    )
  })

  const ariaLabel = computed(() => {
    const shed = unplacedPhrase(placement.value.shed.length)
    return `${chartName.value}: ${visible.value.length} slices of ${valueName.value || 'a total'}${shed ? `, ${shed}` : ''}. Arrow keys explore slices`
  })
  // The card is hidden from a screen reader, so this says all of it, Other's
  // way in included.
  const announcement = computed(() => {
    const h = hovered.value
    if (!h) return ''
    const said = [...h.readings, ...h.extras.map(e => [e.name, e.value])].map(r => r.join(' ')).join(', ')
    return `${h.name}: ${said}${h.other ? `. Enter: ${BREAK_DOWN_OTHER}` : ''}`
  })

  // Hover the slice under a pointer; off the ring, nothing.
  function readAt(event) {
    const g = layout.value
    if (!g || !wrap.value) return
    const rect = wrap.value.getBoundingClientRect()
    const dx = event.clientX - rect.left - g.cx
    const dy = event.clientY - rect.top - g.cy
    const r = Math.hypot(dx, dy)
    if (r > g.outer || r < g.inner) {
      hover.value = null
      return
    }
    let a = Math.atan2(dx, -dy)
    if (a < 0) a += TAU
    const i = spans.value.findIndex(sp => (((a - sp.a0) % TAU) + TAU) % TAU < sp.a1 - sp.a0)
    if (hover.value !== (i >= 0 ? i : null)) hover.value = i >= 0 ? i : null
  }
  const holdTouchReading = useTouchReading(wrap, () => (hover.value = null))
  function onPointerMove(event) {
    // A finger reads a slice by tapping it: its slides belong to the page.
    if (!isTouch(event)) readAt(event)
  }
  // A tap's pointerup comes before the click that may open Other.
  function onPointerUp(event) {
    if (!isTouch(event)) return
    readAt(event)
    holdTouchReading()
  }
  function onPointerLeave(event) {
    if (!isTouch(event)) hover.value = null
  }
  // A finger the page took for a scroll leaves no reading behind.
  function onPointerCancel(event) {
    if (isTouch(event)) hover.value = null
  }

  // The keyboard walks the ring, and a ring has no end: the last slice's
  // neighbour is the first.
  function onKey(event) {
    if (dismissKey(event, hover.value != null)) {
      hover.value = null
      return
    }
    if (actionKey(event) && visible.value[hover.value]?.other) {
      event.preventDefault()
      inspectHovered(event)
      return
    }
    const next = stepKey(event, hover.value, visible.value.length, { wrap: true })
    if (next === undefined) return
    event.preventDefault()
    hover.value = next
  }

  // Notes beside the ring go through the same pass as on every chart: two
  // on neighbouring slices must not print over each other, and the shares
  // printed outside the ring are the data's own readings, which no note may
  // cover. The ring is the marks' ink, and the frame's tools sit in the
  // corner above it when no legend stands beside it.
  const { placement, shedMark } = useAnnotationLayout(() => {
    const g = layout.value
    if (!g) return null
    const type = chartText.value
    const lineH = lineBox(type.size.value)
    const reserved = g.marks
      .filter(m => m.label && !m.label.inside)
      .map(({ label }) => {
        const w = measureText(label.text, type.font.value)
        return { x: label.anchor === 'end' ? label.x - w : label.x, y: label.y - lineH / 2, w, h: lineH }
      })
    const toolsHere = inlineTools.value && !g.legendSide
    if (toolsHere) reserved.push({ x: g.svgW - TOOLS_GUTTER, y: 0, w: TOOLS_GUTTER, h: TOOLS_GUTTER })
    return {
      bounds: { x: 0, y: 0, w: g.svgW, h: g.svgH },
      reserved,
      hitsInk: box =>
        Math.hypot(clamp(g.cx, box.x, box.x + box.w) - g.cx, clamp(g.cy, box.y, box.y + box.h) - g.cy) < g.outer,
      plot: g.area,
      noteBand: null,
      right: toolsHere ? g.svgW - TOOLS_GUTTER : g.svgW,
      type,
    }
  })

  // Scales for annotation children, keyed by the slice's own label: a note
  // anchors just outside its slice's arc and takes the side whose lead points
  // away from the ring rather than across it. The plot is the whole drawing,
  // so a box is clamped inside the SVG and not into the ring.
  provide(
    CHART_SCALES,
    computed(() => {
      const g = layout.value
      if (!g) return null
      const index = new Map(visible.value.map((s, i) => [s.name, i]))
      return {
        plot: g.area,
        // What a computed anchor reads. A ring is one series of slices in the
        // order it draws them, so `at="max"` is the largest slice and
        // `at="first"` the one at twelve o'clock; there is only ever one
        // series, so `of` names nothing and the build refuses it.
        data: {
          kind: 'pie',
          series: [
            {
              name: valueName.value || 'value',
              key: '__slices__',
              points: slices.value.map(sl => ({ x: sl.name, y: sl.value })),
            },
          ],
          hidden: [],
          left: fmtOpts.value,
        },
        xBand: label => {
          const i = index.get(String(label))
          if (i == null) return null
          const sp = spans.value[i]
          const mid = (sp.a0 + sp.a1) / 2
          const dx = Math.sin(mid)
          const at = { x: g.cx + (g.outer + ANCHOR_OUT) * dx, y: g.cy - (g.outer + ANCHOR_OUT) * Math.cos(mid) }
          const side = dx > SIDE_SPLIT ? 'right' : dx < -SIDE_SPLIT ? 'left' : at.y < g.cy ? 'above' : 'below'
          return { x: at.x, w: 0, y: at.y, h: 0, side }
        },
      }
    })
  )

  defineExpose({ spec, slices, visible, total, layout, hover, message })
</script>

<style scoped>
  .dot-pie-host {
    width: 100%;
    min-width: 0;
  }
  .dot-pie-layout {
    display: flex;
    flex-direction: column;
    align-items: stretch;
  }
  .dot-pie-layout--side {
    flex-direction: row;
    align-items: center;
    justify-content: center;
  }
  .dot-pie-wrap {
    position: relative;
    flex: none;
  }
  /* Full screen (ChartFrame): the ring's box takes the height the legend
     leaves, below it or beside it, at least its explicit min-height. Its size
     never comes from the SVG it holds, or the measured height could only
     ever grow. */
  .dot-pie-host.is-expanded {
    flex: 1 0 auto;
    display: flex;
    flex-direction: column;
  }
  .dot-pie-host.is-expanded > .dot-pie-layout {
    flex: 1 0 auto;
  }
  .dot-pie-host.is-expanded .dot-pie-wrap {
    contain: size;
  }
  .dot-pie-host.is-expanded .dot-pie-layout:not(.dot-pie-layout--side) > .dot-pie-wrap {
    flex: 1 0 0;
  }
  /* Beside the ring the row is the room's height, whatever the legend holds,
     and a legend taller than that scrolls inside it: sized by its legend, the
     row made the ring as tall as eighteen names, past a short screen. */
  .dot-pie-host.is-expanded > .dot-pie-layout--side {
    flex: 1 0 0;
    contain: size;
  }
  .dot-pie-host.is-expanded .dot-pie-layout--side > .dot-pie-wrap {
    align-self: stretch;
  }
  .dot-pie-host.is-expanded .dot-pie-layout--side > .dot-legend {
    max-height: 100%;
    overflow-y: auto;
  }
  .dot-pie-wrap:focus-visible {
    border-radius: 4px;
  }
  .dot-pie-svg {
    display: block;
    overflow: visible;
    font-family: inherit;
    user-select: none;
  }
  /* Emphasis dims the fills, never the readings. A share dimmed with the
     slice it stands on is ink that is neither readable nor gone, worst of all
     where `inkOn` picked near-white for a dark fill, since that fill fades to
     a pale wash and the white goes with it. So the dim is the slices' own
     fill-opacity, and an inside reading, standing on a wash the card now shows
     through, takes the page's own ink: the rule `inkOn` already applies to the
     collapsed band's wash on a cartesian chart. The leaders keep their weight
     too, a leader belongs to the reading it carries, not to the fill. */
  .dot-pie-marks--dim :deep(.dot-pie-slice) {
    fill-opacity: 0.35;
  }
  .dot-pie-marks--dim :deep(.dot-pie-value--inside) {
    fill: hsl(var(--foreground, 24 10% 10%));
  }
  .dot-pie-total {
    font-size: var(--dot-chart-readout-size, 20px);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    fill: hsl(var(--foreground, 24 10% 10%));
    pointer-events: none;
  }
  .dot-pie-caption {
    font-size: var(--dot-chart-value-size, 11px);
    fill: hsl(var(--muted-foreground, 24 5% 45%));
    pointer-events: none;
  }
  .dot-pie-empty {
    padding: 1.5rem 0;
    font-size: var(--dot-chart-message-size, 13px);
    color: hsl(var(--muted-foreground, 24 5% 45%));
  }
  /* Where the ring was, so the legend beside or below it does not move. */
  .dot-pie-empty--ring {
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 1.5rem;
    text-align: center;
  }
</style>
