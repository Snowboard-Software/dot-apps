<template>
  <!-- A zoom keeps its reset in view, controls or not; a panel's zoom is its
       small multiples', which reset it once for every panel. -->
  <ChartFrame
    ref="frame"
    :name="name"
    :controls="showTools"
    :pin-tools="!!zoom && !facet"
    :exporter="exportChart"
    :clear-reading="clearReading"
    class="dot-cartesian"
  >
    <template #tools>
      <button
        v-if="zoom"
        v-tooltip="'Reset zoom'"
        class="dt-icon-btn dot-chart-focus"
        type="button"
        aria-label="Reset zoom"
        data-test="chart-reset-zoom-btn"
        @click="resetZoom"
      >
        <Icon icon="lucide:rotate-ccw" class="size-4" />
      </button>
    </template>
    <div ref="host" class="dot-cartesian-host" :class="{ 'is-expanded': fullscreen }">
      <ChartLegend
        v-if="legendItems.length && !axisLegend"
        holds-tools
        :items="legendItems"
        :hidden="hidden"
        :chart-name="name"
        :style="legendStyle"
        :inspecting="exploringSeries"
        :inspect-id="inspectorId"
        @update:hidden="setLegendHidden"
        @highlight="emphasis = $event"
        @inspect="openSeriesExplorer"
      />
      <ChartSeriesExplorer
        v-if="exploringSeries && tailSeries.length"
        :id="inspectorId"
        :anchor="inspectTrigger"
        :series="tailSeries"
        :title="collapsed ? 'Series not drawn' : 'Inside Other'"
        @close="closeSeriesExplorer"
      />
      <div
        v-if="layout"
        ref="wrap"
        class="dot-cartesian-wrap dot-chart-focus"
        :style="fullscreen ? { minHeight: `${layout.minHeight}px` } : { height: `${layout.height}px` }"
        tabindex="0"
        role="group"
        :aria-roledescription="roleDescription"
        :aria-label="ariaLabel"
        :data-dot-probe-points="probePoints"
        :data-dot-active-key="hover?.xi"
        @pointerenter="tooltip?.cancelLeave()"
        @pointermove="onPointerMove"
        @pointerdown="onPointerDown"
        @pointerup="onPointerUp"
        @pointercancel="cancelPointer"
        @pointerleave="leaveTooltip"
        @click="onClick"
        @dblclick="resetZoom"
        @keydown="onKey"
        @blur="leaveTooltip"
      >
        <span class="sr-only" aria-live="polite">{{ announcement }}</span>
        <!-- Native buttons share the legend's selection state. The key itself
             stays in the SVG so downloads carry the same axis association. -->
        <button
          v-for="item in axisLegend || []"
          :key="item.key"
          type="button"
          class="dot-axis-key-control dot-chart-focus"
          :style="axisKeyStyle(item)"
          :aria-label="item.label"
          :aria-pressed="!hiddenSet.has(item.key)"
          :title="item.name"
          @click.stop="toggleAxisKey(item.key)"
          @pointerdown.stop
          @pointermove.stop
          @mouseenter="emphasis = item.key"
          @mouseleave="emphasis = null"
          @focus="emphasis = item.key"
          @blur="emphasis = null"
        />
        <svg
          :width="width"
          :height="layout.height"
          :viewBox="`0 0 ${width} ${layout.height}`"
          class="dot-cartesian-svg"
          data-chart-svg
          aria-hidden="true"
        >
          <defs v-if="fixedClip">
            <clipPath :id="plotClipId">
              <rect
                :x="layout.plot.x - (horizontal ? valueClipPad : categoryClipPad)"
                :y="layout.plot.y - (horizontal ? categoryClipPad : valueClipPad)"
                :width="layout.plot.w + 2 * (horizontal ? valueClipPad : categoryClipPad)"
                :height="layout.plot.h + 2 * (horizontal ? categoryClipPad : valueClipPad)"
              />
            </clipPath>
            <clipPath v-for="id in markClips" :id="id" :key="id">
              <rect
                :x="layout.plot.x - markClipPad"
                :y="layout.plot.y - markClipPad"
                :width="layout.plot.w + 2 * markClipPad"
                :height="layout.plot.h + 2 * markClipPad"
              />
            </clipPath>
          </defs>
          <g class="dot-annotations dot-annotations--below-grid">
            <Nodes :nodes="annotationLayers().below" />
          </g>
          <!-- One hairline per tick of the axis that carries the gridlines,
               the zero line over them, each cut where a label's words stand. -->
          <g class="dot-axis-grid">
            <template v-for="px in layout.gridPx.filter(px => px !== layout.zeroPx)" :key="`g${px}`">
              <line v-for="(seg, i) in gridLine(px)" :key="i" v-bind="seg" class="dot-gridline" />
            </template>
            <template v-if="layout.zeroPx != null">
              <line
                v-for="(seg, i) in gridLine(layout.zeroPx)"
                :key="`z${i}`"
                v-bind="seg"
                class="dot-zeroline"
                :class="{
                  'dot-zeroline--edge':
                    layout.zeroPx === (horizontal ? layout.plot.x : layout.plot.y + layout.plot.h) ||
                    layout.zeroPx === (horizontal ? layout.plot.x + layout.plot.w : layout.plot.y),
                }"
              />
            </template>
          </g>

          <!-- Category labels or calendar ticks along the category axis. Axes come
               before the annotations, so a pill standing at a value covers its tick. -->
          <g v-if="categoryNamesShown" class="dot-axis dot-axis--x">
            <ChartCategoryLabels :labels="categoryLabels" :active="hover?.xi ?? null" />
          </g>

          <!-- Value ticks, and the right axis when there is one. -->
          <g
            v-if="savedAxes.left?.visible !== false && savedAxes.left?.tickLabels !== false"
            class="dot-axis dot-axis--y"
          >
            <text
              v-for="t in valueTickLabels"
              :key="`v${t.value}`"
              :x="t.lx"
              :y="t.ly"
              :text-anchor="t.anchor"
              :dominant-baseline="t.baseline"
              :visibility="t.underCount ? 'hidden' : undefined"
              :data-under-count="t.underCount ? '' : undefined"
              class="dot-axis-tick"
            >
              {{ t.text }}
            </text>
          </g>
          <g v-if="layout.rightTicks && savedAxes.right?.visible !== false" class="dot-axis dot-axis--right">
            <text
              v-for="t in savedAxes.right?.tickLabels === false ? [] : rightTickLabels"
              :key="`r${t.value}`"
              :x="t.lx"
              :y="t.ly"
              :text-anchor="t.anchor"
              :dominant-baseline="t.baseline"
              :visibility="t.underCount ? 'hidden' : undefined"
              :data-under-count="t.underCount ? '' : undefined"
              class="dot-axis-tick"
            >
              {{ t.text }}
            </text>
            <!-- The title has a row of its own above the plot, and ends short
                 of the frame's tools, so it is never above the SVG nor under them. -->
            <text
              v-if="layout.rightTitle && !axisLegend"
              :x="layout.rightTitle.x"
              :y="layout.rightTitle.y"
              text-anchor="end"
              class="dot-axis-title"
            >
              <title v-if="layout.rightTitle.text !== rightLabel">{{ rightLabel }}</title>
              {{ layout.rightTitle.text }}
            </text>
          </g>
          <g class="dot-axis-titles">
            <text
              v-for="title in layout.axisTitles.filter(title => !axisLegend || title.key !== 'left')"
              :key="title.key"
              :x="title.x"
              :y="title.y"
              :text-anchor="title.anchor"
              class="dot-axis-title"
            >
              <title v-if="title.text !== title.full">{{ title.full }}</title>
              {{ title.text }}
            </text>
          </g>
          <g v-if="axisLegend" class="dot-axis-keys">
            <g v-for="item in axisLegend" :key="item.key" :opacity="hiddenSet.has(item.key) ? 0.4 : 1">
              <ChartLegendSwatch :item="item" :x="axisKeyX(item)" :y="axisKeyY - 10" />
              <text :x="axisKeyX(item) + 20" :y="axisKeyY" class="dot-axis-title">
                <title>{{ item.name }}</title>
                {{ item.label }}
              </text>
            </g>
          </g>

          <!-- Reference lines and bands lie beneath the marks: a wash never tints them. -->
          <g class="dot-annotations dot-annotations--under">
            <Nodes :nodes="annotationLayers().under" />
          </g>

          <!-- The hovered category's band, behind the marks; hover never re-renders the marks. -->
          <rect v-if="hoverBand" v-bind="hoverBand" class="dot-hover-band" />
          <g class="dot-plot">
            <slot name="marks" v-bind="marksProps" />
          </g>
          <!-- The marks' value labels, over every mark (useMarkLabelLayer). -->
          <g ref="markLabels" class="dot-mark-labels" />
          <line v-if="hoverLine" v-bind="hoverLine" class="dot-hover-line" />
          <!-- A dot per markerless line at the hovered x, drawn here so the marks stay as they are. -->
          <g v-if="hoverDots" class="dot-hover-dots">
            <circle
              v-for="d in hoverDots"
              :key="d.key"
              :cx="d.x"
              :cy="d.y"
              r="3.5"
              class="dot-hover-dot"
              :style="{ fill: d.color }"
            />
          </g>

          <!-- Notes and highlights anchor to data through the provided scales, over the marks. -->
          <g class="dot-annotations dot-annotations--over">
            <Nodes :nodes="annotationLayers().over" />
          </g>

          <ChartShedCount :mark="shedMark" />

          <rect v-if="brushRect" v-bind="brushRect" class="dot-brush" />
          <ColorRuler
            v-if="layout.colorKey"
            :ruler="savedFigure.colorRuler"
            :layout="layout.colorKey"
            :y="layout.colorKeyY"
          />
        </svg>

        <Transition name="dot-tip" type="transition">
          <ChartTooltip
            v-if="tip && !pinned && !exploringSeries"
            ref="tooltip"
            :extension="tooltipExtension"
            :point="tip?.point"
            :host="wrap"
            :label="detailLabel"
            :x="tip.x"
            :y="tip.y"
            :avoid="tip.avoid"
            :frame-width="width"
            :frame-height="layout.height"
            :strict-bounds="!!savedHover?.length || numericAxis"
            @activate="activateSelection"
            @close="dismissDetail($event)"
          >
            <div class="dot-tip-title">
              <i
                v-if="tip.titleColor"
                class="dot-tip-swatch"
                :style="{ background: tip.titleColor, display: 'inline-block', marginRight: '6px' }"
              />
              {{ tip.title }}
            </div>
            <!-- What happened at this period, from a `<markers>` dataset: the
               answer to a pill above the plot that folded several into one
               label and a count. -->
            <div v-if="tip.markers.length" class="dot-tip-markers">
              <div v-for="(marker, i) in tip.markers" :key="`k${i}`" class="dot-tip-marker">
                <span class="dot-tip-marker-name">{{ marker.label }}</span>
                <span v-if="marker.kind" class="dot-tip-marker-kind">{{ marker.kind }}</span>
              </div>
              <div v-if="tip.markersMore" class="dot-tip-marker dot-tip-marker--rest">+ {{ tip.markersMore }} more</div>
            </div>
            <template v-for="row in tip.rows" :key="row.key">
              <div
                v-if="row.name || row.value"
                class="dot-tip-row"
                :class="{
                  'dot-tip-row--missing': row.missing,
                }"
              >
                <span class="dot-tip-name">
                  <!-- A tail the chart did not draw has no ink to promise, so its
                     row carries no swatch, as its legend entry carries none. -->
                  <i v-if="row.color" class="dot-tip-swatch" :style="{ background: row.color }" />
                  <span class="dot-tip-name-text">{{ row.name }}</span>
                </span>
                <span class="dot-tip-value">{{ row.value }}</span>
              </div>
              <div v-for="(line, i) in row.authored || []" :key="`authored-${i}`" class="dot-tip-authored">
                {{ line }}
              </div>
              <!-- The collapsed band names the largest series inside it, so a
                 band worth more than every other is never anonymous; an undrawn
                 tail names them with their values at this x, which is the only
                 place those readings appear. -->
              <div v-for="(member, i) in row.members || []" :key="`${i}:${member.name}`" class="dot-tip-member">
                <span class="dot-tip-member-name">{{ member.name }}</span>
                <span v-if="member.value" class="dot-tip-member-value">{{ member.value }}</span>
              </div>
              <div v-if="row.more" class="dot-tip-member dot-tip-member--rest">+ {{ row.more }} more</div>
            </template>
            <!-- A card never grows past its own chart: the rows it could not
               hold are counted, the way a collapsed band counts its own. -->
            <div v-if="tip.more" class="dot-tip-row dot-tip-row--rest">+ {{ tip.more }} more</div>
            <!-- Columns the query returned that the chart does not plot: a
               reading of the period the reader is on, under the series drawn
               from it and above the sum of them. -->
            <div v-if="tip.extras.length" class="dot-tip-extras">
              <div
                v-for="(extra, i) in tip.extras"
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
            <div v-if="tip.total" class="dot-tip-row dot-tip-row--total">
              <span>{{ tip.totalLabel }}</span>
              <span class="dot-tip-value">{{ tip.total }}</span>
            </div>
            <div v-if="(tooltipExtension || selectHandler) && !tooltipExtension?.hasPreview" class="dot-tip-hint">
              <span>{{ detailLabel }}</span>
              <span aria-hidden="true">→</span>
            </div>
          </ChartTooltip>
        </Transition>
      </div>
      <div v-else-if="width" class="dot-cartesian-empty" data-chart-empty>{{ message }}</div>
      <p v-if="intervalLabel" class="dot-interval-caption">{{ intervalLabel }}</p>
    </div>
    <ChartTooltipDetail
      v-if="pinned && tooltipExtension && detailPoint"
      :extension="tooltipExtension"
      :point="detailPoint"
      :name="name"
      :theme-style="detailTheme"
      :dark="detailDark"
      @series="selectSeries"
      @close="dismissDetail(true)"
    />
  </ChartFrame>
</template>

<script setup>
  import {
    ref,
    shallowRef,
    computed,
    provide,
    inject,
    reactive,
    shallowReactive,
    unref,
    watch,
    useSlots,
    nextTick,
    onBeforeUnmount,
  } from 'vue'
  import { Icon } from '@iconify/vue'
  import ChartFrame from './ChartFrame.vue'
  import { useFigureExport } from './chartExport'
  import ChartLegend from './ChartLegend.vue'
  import ChartCategoryLabels from './ChartCategoryLabels.vue'
  import ChartLegendSwatch from './ChartLegendSwatch.vue'
  import ChartSeriesExplorer from './ChartSeriesExplorer.vue'
  import ChartTooltip from './ChartTooltip.vue'
  import ChartTooltipDetail from './ChartTooltipDetail.vue'
  import { useChartProbe, probeSelection, probeData } from './chartProbe'
  import { chartDetailTheme } from './chartDetailTheme'
  import RefLine from './RefLine.vue'
  import RefBand from './RefBand.vue'
  import ChartTrend from './ChartTrend.vue'
  import ChartInterval from './ChartInterval.vue'
  import { CHART_FACET } from './facetLayout'
  import { CHART_INTERVAL } from './intervalLayout'
  import ChartMarkers from './ChartMarkers.vue'
  import { useElementSize } from './useElementSize'
  import {
    CHART_SCALES,
    CHART_EXTENTS,
    CHART_HOVER_DOTS,
    CHART_MARK_INK,
    CHART_MARK_LABELS,
    CHART_UNDRAWN_LABELS,
    CHART_STILL,
    splitNodes,
    nextChartId,
  } from './chartContext'
  import { overlaps, unplacedPhrase, leftOutPhrase, cutLine, labelText } from './annotationPlacement'
  import { useAnnotationLayout } from './useAnnotationLayout'
  import ChartShedCount from './ChartShedCount.vue'
  import {
    scaleLinear,
    resolvePartialRange,
    scaleLog,
    positiveLogDomain,
    scaleBand,
    scaleTime,
    periodClock,
    alignedDomain,
    ticksFor,
    parseTime,
    numericAxisTicks,
  } from './scales'
  import { barSeriesLanes, domainOf, MAX_BARS, MAX_POINTS, OTHER_KEY } from './cartesianLayout'
  import { compactValue, formatPeriod, resolvePercentFmt } from './format'
  import { CHART_NAME, falsy } from './chartProps'
  import {
    resolveTooltipSort,
    resolveTooltipTotal,
    resolveTooltipMax,
    partialLabel,
    fitTooltip,
    capRows,
    titleLines,
    tipRow,
    MAX_TIP_MARKERS,
    TIP_MAX_W,
    TIP_PAD_X,
  } from './tooltipSpec'
  import {
    planCategoryLabels,
    turnedBox,
    turnedReach,
    rowSpans,
    straightSpan,
    rowNameLines,
    alikeTexts,
  } from './categoryLabels'
  import {
    RIGHT_PAD,
    TOOLS_GUTTER,
    NOTE_BAND_MIN,
    MAX_NATURAL_HEIGHT,
    stillNaturalMax,
    EXPANDED_MIN_HEIGHT,
    LABEL_COLUMN,
    labelColumnMax,
    fitEdgeMargins,
    X_AXIS_MAX_H,
    TURN,
    TICK_SPACING,
    TICK_LABEL_GAP,
    BRUSH_MIN_PX,
  } from './chartMetrics'
  import { measureText, fitLabel, endCut, wrapText } from './textMeasure'
  import ColorRuler from './ColorRuler.vue'
  import { colorRulerLayout } from './colorRulerLayout'
  import { useChartTypography, lineBox, pillBox, scaledPx, turnedStep } from './chartTypography'
  import { seriesColorPlan, useSeriesColorContext, collapsedSeriesColor, useCardPaint } from './seriesColors'
  import { markerInkRadius } from './savedMarkerShape'
  import { preciseValueLabel } from '@/utils/kpiFormat'
  import { savedNumberLabel, savedTickLabel, savedCoordinateNumber } from '@/utils/nativeAnswerAxes'
  import { savedBarPositions } from './savedBarObservations'
  import { savedLegendSelection, SAVED_FIGURE, savedLineRuns } from './savedFigureContext'
  import { CHART_QUALITY } from './chartQuality'
  import { buildDrillSelection } from './drillSelection'
  import { isTouch, isTap, pressAt, useTouchReading } from './chartPointer'
  import { stepKey, dismissKey, shortcut, actionKey } from './chartKeys'

  /**
   * The shell every bar, line and combo chart draws inside: measured margins,
   * value axes with hairline gridlines and a zero line, category labels that
   * fit, turn or thin, calendar ticks for time, a legend that toggles series,
   * one tooltip per hovered x, keyboard walking, and a drag-to-zoom on x. The
   * marks themselves come from the `marks` slot, which receives the scales and
   * every series with its pixel coordinates; the default slot holds
   * annotations, which read the same scales through `CHART_SCALES`.
   *
   * `series` are aligned to `xs` (one point per x, `y` null where there was
   * none), the shape `buildSeries` returns, each with a `kind`
   * (`bar` | `line` | `area`), an optional `axis` (`right`) and `dash`. A
   * series is identified by its `key` (its name when it has none): the hidden
   * set, the colour map and the legend's emphasis all speak in keys, and the
   * name is what the reader sees, so two columns that humanise to one name
   * stay two series.
   */
  const props = defineProps({
    /** Bounded, already parsed readings from a saved Plotly figure. */
    savedHover: { type: Array, default: null },
    tooltipExtension: { type: Object, default: null },
    selectHandler: { type: Function, default: null },
    drillLabel: { type: String, default: '' },
    drillContext: { type: Object, default: null },
    /** Categories in order, or ms timestamps ascending when `timeX`. */
    xs: { type: Array, required: true },
    timeX: { type: Boolean, default: false },
    /** The data's own cadence (hour … year), for tooltip titles. */
    xGrain: { type: String, default: '' },
    series: { type: Array, required: true },
    stacked: { type: Boolean, default: false },
    /** Stacks scaled to 100 (`stacked-bar-100`); implies `stacked`. */
    percent: { type: Boolean, default: false },
    /** Categories down the left, values along the bottom. */
    horizontal: { type: Boolean, default: false },
    /**
     * The marks hold each value until the next x (a step line): a time axis
     * then keeps one period past the last point, the period that value covers,
     * so the newest level has a tread to stand on instead of a bare riser at
     * the plot's edge, the room bars get on both sides.
     */
    stepX: { type: Boolean, default: false },
    fmt: { type: String, default: '' },
    currency: { type: String, default: '' },
    rightFmt: { type: String, default: '' },
    rightCurrency: { type: String, default: '' },
    rightLabel: { type: String, default: '' },
    /** SVG height in px, axes included; full screen takes the viewport. */
    height: { type: Number, default: 320 },
    name: { type: String, default: CHART_NAME },
    /** What a screen reader calls the chart, beside its name (an untitled one is only "Chart"). */
    roleDescription: { type: String, default: 'chart' },
    /** The frame's tools gutter; `[Boolean, String]` like `legend`, so markup's `controls="false"` is false. */
    controls: { type: [Boolean, String], default: true },
    /** 'auto' shows the legend for two or more series; true/false force it. */
    legend: { type: [Boolean, String], default: 'auto' },
    /** Hold zero in the value axis; bars and areas always do. */
    yZero: { type: Boolean, default: false },
    /** Passed to the marks: 'auto' | true | false. */
    showValues: { type: [Boolean, String], default: 'auto' },
    /** Hex colours overriding the palette, positionally. */
    colors: { type: Array, default: null },
    /**
     * A tail the wrapper ranked away and did **not** draw (grouped bars, plain
     * lines): `{ name, count, members, points }`. It takes a quiet legend entry
     * of its own that toggles nothing, there is nothing drawn to toggle, so
     * the reader always sees how many series the chart set aside, and the
     * largest reading it holds in view, so a month carried by an undrawn
     * series is never a month that reads as ordinary. `points` are its own
     * readings aligned to `xs`, which the tooltip names at the hovered x. A
     * tail that was summed into a band is one of `series` instead, marked
     * `other`.
     */
    collapsed: { type: Object, default: null },
    /**
     * Readings from columns the chart does not plot, aligned to `xs`, one
     * `[{ name, value, missing }]` per x, which the wrapper read off the rows
     * (`alignExtras`). The shell has no rows, so it takes the readings rather
     * than the column names.
     */
    tooltipExtras: { type: Array, default: null },
    /** `value` (default), `series` (as ordered), `stack` (as the stack reads, top first). */
    tooltipSort: { type: String, default: '' },
    /** Rows before a `+ N more` line; unwritten is what the chart is tall enough for, `0` every row. */
    tooltipMax: { type: [Number, String], default: '' },
    /** The sum: `auto` | `false` | `true` | the word it goes by. */
    tooltipTotal: { type: [Boolean, String], default: 'auto' },
    /** What to say instead of drawing when there is nothing to draw. */
    emptyMessage: { type: String, default: '' },
  })

  const TOP_PAD = 12
  const AXIS_GAP = 8
  // A label in this kit holds 260px of text; past that it is fitted with an
  // ellipsis and carries its full text in a <title>.
  const LABEL_MAX_W = 260
  // How far a line's ink reaches past its own path: its marker's radius and
  // its stroke, so a label clears the dot rather than the centre of it.
  const MARK_INK_PAD = 5
  // The kit's type, one source for what the layout measures and what the
  // stylesheet draws: a chart that reserves room for 11px and prints 14px
  // clips its labels. Every font and every row height below comes from here.
  const chartText = useChartTypography()
  // A still image (the export page) bounds its own height.
  const still = inject(CHART_STILL, false)
  const MIN_PLOT = 40
  const DAY_MS = 86400e3
  // How much wider each try makes a column whose names read alike, about a
  // character of the label's type.
  const NAME_COLUMN_STEP = 8

  const frame = ref(null)
  const host = ref(null)
  const wrap = ref(null)
  const { width } = useElementSize(host)
  const facet = inject(CHART_FACET, null)
  const savedFigure = inject(SAVED_FIGURE, null)
  const intervals = inject(CHART_INTERVAL, null)
  const facetViewport = computed(() => unref(facet?.viewport) || {})
  const quality = inject(CHART_QUALITY, null)
  // How far past the plot the clip reaches so a marker at an axis' end stays
  // whole: the widest ink a series draws past its points.
  const markClipPad = computed(() =>
    Math.max(
      8,
      ...Object.values(savedFigure?.value?.seriesStyles || {}).map(
        style =>
          Math.max(
            markerInkRadius(style.markerSymbol, (style.size || 0) / 2) + (style.markerStroke?.width || 0) / 2,
            (style.width || 0) / 2
          ) + 1
      )
    )
  )
  // A continuous category axis with a range, or zoomed to a domain, cuts its
  // edge marks instead: a bar past the edge would cover the tick labels
  // beside the plot.
  const categoryClipPad = computed(() =>
    continuousViewport.value && (savedAxes.value.category?.range || zoom.value?.domain) ? 0 : markClipPad.value
  )
  // A value axis whose ends were set, by an authored range, whole or
  // partial, or a zoomed viewport, rather than by its data.
  const valueEndsFixed = computed(
    () =>
      !!(
        savedAxes.value.left?.range ||
        savedAxes.value.left?.partialRange ||
        savedAxes.value.right?.range ||
        savedAxes.value.right?.partialRange ||
        facetViewport.value.value?.domain ||
        facetViewport.value.right?.domain
      )
  )
  // The value axis keeps the pad while its data sets its ends: a marker on
  // the zero line, or on a top the niced domain leaves tight, would be half
  // under the clip. An authored or a zoomed value range cuts its edge marks,
  // as Plotly does.
  const valueClipPad = computed(() => (valueEndsFixed.value ? 0 : markClipPad.value))
  const savedAxes = computed(() => unref(savedFigure)?.axes || {})
  // How a saved figure's numbers are written, every axis of one figure alike:
  // its separators (Plotly's `layout.separators`) and the workspace's locale
  // where it has one (`withReadingStyle`). The chart's own readings, value
  // labels and tooltips, take them as its ticks do.
  const readingStyle = computed(() => ({
    separators: (savedAxes.value.left || savedAxes.value.category)?.number?.separators,
    locale: unref(savedFigure)?.locale || null,
  }))
  const categoryNamesShown = computed(
    () => savedAxes.value.category?.visible !== false && savedAxes.value.category?.tickLabels !== false
  )
  // A saved funnel: its bars stand centred on the value axis it hides.
  const funnel = computed(() => !!unref(savedFigure)?.funnel)
  const numericAxis = computed(() => savedAxes.value.category?.coordinate?.kind === 'linear')
  const fixedDateAxis = computed(() => props.timeX && !!savedAxes.value.category?.range)
  const continuousViewport = computed(
    () => numericAxis.value || fixedDateAxis.value || (facet?.viewport && props.timeX)
  )
  const fixedClip = computed(() => valueEndsFixed.value || !!continuousViewport.value)
  const plotClipId = nextChartId('saved-plot-clip')
  // The clip a series Plotly leaves unclipped (cliponaxis false) draws in,
  // when one does: none, or this one. Plotly draws the marks of its points
  // on the authored ranges' ends whole, so its clip reaches as far as its
  // widest mark, and hides those of its points outside them (LineMarks). A
  // zoom cuts it like the rest.
  const markClipId = nextChartId('saved-mark-clip')
  const markClips = computed(() =>
    fixedClip.value &&
    !zoom.value &&
    !facetViewport.value.value?.domain &&
    !facetViewport.value.right?.domain &&
    Object.values(savedFigure?.value?.seriesStyles || {}).some(style => style.clipMarks === false)
      ? [markClipId]
      : []
  )
  const hidden = facet?.hidden || ref([])
  const exploringSeries = ref(false)
  const inspectorId = nextChartId('series-detail')
  const inspectTrigger = shallowRef(null)
  const tailSeries = computed(
    () => props.collapsed?.sourceSeries ?? props.series.find(s => s.other)?.sourceSeries ?? []
  )
  watch([tailSeries, () => props.xs], () => {
    exploringSeries.value = false
  })
  function openSeriesExplorer(event) {
    if (exploringSeries.value) return closeSeriesExplorer(false)
    inspectTrigger.value = event?.currentTarget
    exploringSeries.value = true
  }
  async function closeSeriesExplorer(restoreFocus = true) {
    exploringSeries.value = false
    await nextTick()
    if (restoreFocus) inspectTrigger.value?.focus()
  }
  const emphasis = ref(null)
  const hover = ref(null)
  const clearReading = () => (hover.value = null)
  const pinned = ref(false)
  const detailPoint = shallowRef(null)
  const detailTheme = shallowRef({})
  const detailDark = ref(false)
  const activating = ref(false)
  // Dismissal should not immediately reopen a reading under a still pointer.
  let dismissedAt = null
  let lastPointer = null
  let pointerStart = null
  // The point a tap selected, activated by the click that ends it.
  let tapped = null
  const localZoom = ref(null)
  const zoom = computed({
    get() {
      if (!facet?.viewport) return localZoom.value
      const view = facetViewport.value.category
      if (!view) return null
      if (view.domain) return { i0: 0, i1: props.xs.length - 1, domain: view.domain }
      const [i0, i1] = view.categories.map(value => props.xs.indexOf(value))
      return i0 >= 0 && i1 >= i0 ? { i0, i1 } : null
    },
    set(value) {
      if (facet?.setViewport)
        facet.setViewport({
          category: !value
            ? null
            : value.domain
              ? { domain: value.domain }
              : { categories: [props.xs[value.i0], props.xs[value.i1]] },
        })
      else localZoom.value = value
    },
  })
  const brush = ref(null)
  const markLabels = ref(null)
  provide(CHART_MARK_LABELS, markLabels)
  const extents = reactive(new Map())
  provide(CHART_EXTENTS, {
    set: (id, extent) => {
      extents.set(id, extent)
      facet?.extents.set(id, extent)
    },
    remove: id => {
      extents.delete(id)
      facet?.extents.delete(id)
    },
  })
  const hoverDotKeys = reactive(new Map())
  provide(CHART_HOVER_DOTS, { set: (id, keys) => hoverDotKeys.set(id, keys), remove: id => hoverDotKeys.delete(id) })
  // Shallow: a line's ink is every point it draws, read whole, never watched point by point.
  const markInk = shallowReactive(new Map())
  provide(CHART_MARK_INK, {
    set: (id, ink) => markInk.set(id, ink),
    remove: id => markInk.delete(id),
    others: id => [...markInk].flatMap(([key, ink]) => (key === id ? [] : [ink])),
  })
  const undrawnLabels = reactive(new Map())
  provide(CHART_UNDRAWN_LABELS, {
    set: (id, labels) => undrawnLabels.set(id, labels),
    remove: id => undrawnLabels.delete(id),
  })
  // The words of the labels the marks had no place for, by series and
  // category, then observation: the reading at that point says them instead.
  const undrawnAt = computed(() => {
    const out = new Map()
    for (const labels of undrawnLabels.values())
      for (const [series, xi, observation, text] of labels) {
        const key = JSON.stringify([series, xi])
        if (!out.has(key)) out.set(key, [])
        out.get(key).push({ observation, text })
      }
    return out
  })
  // A reading's lines with each undrawn label of that point it does not say
  // already, in those lines or as the row's own name or value (`shown`).
  const withUndrawn = (lines, shown, series, xi, observation = null) => {
    const said = new Set([...(lines || []), ...shown])
    const more = (undrawnAt.value.get(JSON.stringify([series, xi])) || [])
      .filter(label => (observation == null || label.observation === observation) && !said.has(label.text))
      .map(label => label.text)
    return more.length ? [...(lines || []), ...more] : lines
  }
  // The words left out with no note standing in their place, which the count
  // of what had no room stands for too (`shedMark`).
  const undrawnWords = () =>
    [...undrawnLabels.values()].flatMap(labels => labels.flatMap(([, , , text, pinned]) => (pinned ? [] : [text])))

  const palette = inject('chartColorPalette', null)
  const sharedSlots = inject('appSharedSeriesSlots', null)
  const paint = useCardPaint()
  const inheritedColors = useSeriesColorContext(() =>
    props.series.filter(s => !s.other).map(s => [s.name, colorOf.value.get(keyOf(s))])
  )

  // The default slot holds annotations. A reference line, a band, a trend or
  // the markers read off a dataset lie beneath the marks (a wash never tints a
  // bar or a line, a hairline never strikes through one); a note, a highlight
  // or a delta, each of which reads the marks rather than standing behind
  // them, sits over them. The slot is read once per layer and each annotation
  // mounted once, in its layer.
  //
  // With one exception, and it is the reason the split exists rather than a
  // hole in it: a **100% stack's** marks fill the plot floor to ceiling, so
  // there is no whitespace left underneath for a hairline or a wash to lie in
  // and every one of them is hidden behind an opaque bar, a `<ref-line>` at
  // the mean drew a line no reader could see, leaving a pill in the margin as
  // the only evidence of the level it names. Over the marks a hairline hides
  // nothing and a wash at 0.06 is the faintest mark in the kit, so there the
  // whole set moves over. Seen beats untinted.
  const slots = useSlots()
  const UNDER = new Set([RefLine, RefBand, ChartTrend, ChartMarkers, ChartInterval])
  const marksFillPlot = () => props.percent
  const annotationLayers = () => {
    const { under: below, over: remaining } = splitNodes(
      slots.default?.() ?? [],
      (type, node) => node.props?.savedShape?.layer === 'below'
    )
    return {
      below,
      ...splitNodes(remaining, (type, node) =>
        node.props?.savedShape
          ? node.props.savedShape.layer === 'between'
          : !marksFillPlot() && UNDER.has(type) && !(type === ChartInterval && node.props?.mode === 'error')
      ),
    }
  }
  const Nodes = props => props.nodes
  Nodes.props = { nodes: { type: Array, default: () => [] } }

  // New rows: a zoom into the old ones no longer means anything.
  watch(
    () => props.xs,
    () => {
      if (!facet) zoom.value = null
      hover.value = null
      dismissDetail()
      brush.value = null
    }
  )

  watch([zoom, facetViewport], () => {
    hover.value = null
    brush.value = null
    dismissDetail()
  })

  const keyOf = s => s.key ?? s.name
  const showTools = computed(() => !falsy(props.controls))
  const inlineTools = computed(() => frame.value?.inlineTools ?? showTools.value)
  watch(
    () => props.tooltipExtension,
    () => dismissDetail()
  )
  watch(hidden, () => {
    if (pinned.value) dismissDetail()
  })
  watch(
    () => props.tooltipExtension?.selectionRevision,
    () => dismissDetail()
  )
  // Only tools inside the frame need room beside the plot and legend.
  const legendStyle = computed(() => (inlineTools.value ? { paddingRight: `${TOOLS_GUTTER}px` } : null))
  // What the hover card was asked for, read once rather than per hover.
  const rowOrder = computed(() => resolveTooltipSort(props.tooltipSort))
  const totalSpec = computed(() => resolveTooltipTotal(props.tooltipTotal))
  // The author's own row count, where they wrote one; null lets the card's
  // chart answer instead (`fitTooltip`).
  const rowCap = computed(() => resolveTooltipMax(props.tooltipMax))
  const fullscreen = computed(() => !!frame.value?.fullscreen)
  // What the plot host measures: the chart's height in full screen, where
  // the screen sizes the host.
  const { height: expandedHeight } = useElementSize(wrap)
  function setLegendHidden(next) {
    hidden.value = savedLegendSelection(next, hidden.value, unref(savedFigure)?.seriesStyles, props.series)
  }
  const hiddenSet = computed(() => new Set(hidden.value))
  const hasBars = computed(() => props.series.some(s => s.kind === 'bar'))
  const view = computed(() => zoom.value ?? { i0: 0, i1: props.xs.length - 1 })
  const visible = computed(() => props.series.filter(s => !hiddenSet.value.has(keyOf(s))))
  const stacked = computed(() => props.stacked || props.percent)
  const stackable = s => s.kind === 'bar' || s.kind === 'area'
  // The second value axis stands right of an upright plot and over a
  // horizontal one, which only a saved figure asks for (ComboChart refuses
  // an authored horizontal one).
  const axisOf = s => (s.axis === 'right' ? 'right' : 'left')

  /**
   * The format each value axis reads in, settled once per chart. `percent`
   * decides ratio or units from the largest reading, so it is decided over
   * every value the chart carries, hidden series and the whole x range
   * included: settled per zoom window or per legend selection, a churn of
   * 1.2% read as 120% the moment the window held nothing above 1.5, beside a
   * target line still saying 1.2%. The axis, the marks, the tooltip, the tail
   * and the annotations all read this one answer.
   */
  const settledFmt = computed(() => {
    const valuesOn = side =>
      props.series.filter(s => axisOf(s) === side).flatMap(s => (s.sourcePoints || s.points).map(p => p.y))
    return {
      left: facet?.plan.value.fmt || resolvePercentFmt(props.fmt, valuesOn('left')),
      right: facet?.plan.value.rightFmt || resolvePercentFmt(props.rightFmt, valuesOn('right')),
    }
  })

  /**
   * The bars and areas of each axis piled the way the marks draw them, one
   * pass over the visible series and the whole x range, keyed by series. The
   * layout slices it to the zoom and the annotations read it whole, so a
   * reading and the geometry it stands on come from the same pile. Stacking
   * is per category, which is why a slice of the pile is the window's pile.
   */
  const piled = computed(() => {
    const out = new Map()
    if (!stacked.value && !funnel.value && !props.series.some(s => s.points.some(p => p.observations))) return out
    const keyed = visible.value.map(s => ({ ...s, key: keyOf(s), axis: axisOf(s) }))
    for (const side of ['left', 'right'])
      for (const s of savedBarPositions(
        keyed.filter(t => t.axis === side && stackable(t)),
        {
          stacked: stacked.value,
          percent: props.percent,
          signed: savedFigure?.value?.stackMode === 'signed',
          overlay: savedFigure?.value?.barMode === 'overlay',
          centred: funnel.value,
        }
      ))
        out.set(s.key, s)
    return out
  })
  // Series without a single value draw nothing, and the chart says so rather
  // than showing an empty 0–1 axis. Hiding every series is the reader's
  // choice and keeps the axis.
  const noValues = computed(
    () => visible.value.length > 0 && !visible.value.some(s => s.points.some(p => p && Number.isFinite(p.y)))
  )

  // One colour per series key, the app-wide rule; a lone series is the theme
  // primary via CSS, so it follows the theme where no palette is provided. A
  // collapsed tail takes the quiet neutral and claims no slot, so the ranked
  // series keep every colour the palette can tell apart.
  // `repeated` is how many of them had to take a colour another one already
  // has, zero unless the palette ran out of colours to derive from itself
  // (`extendPalette`). The collapsed band is in neither: its wash is not a
  // palette slot. One pass, because the count and the colours are one reading.
  const colorPlan = computed(() => {
    if (facet) return { map: facet.colors.value, repeated: 0 }
    const ranked = props.series.filter(s => !s.other)
    const keys = ranked.map(keyOf)
    const map = new Map()
    const names = ranked.map(s => s.name)
    const options = {
      palette,
      shared: unref(sharedSlots),
      override: props.colors,
      inherited: inheritedColors,
      single: true,
    }
    const plan = seriesColorPlan(names, { ...options, paint: paint.value })
    // A series whose colours a numeric scale chose keeps its colour as
    // written, as its marks do (`paintSavedSeriesStyles`): a lifted swatch
    // would be a colour no mark of it shows. The plan without the card's
    // paint is the light card's, whose paint changes nothing.
    const scaled = ranked.some(s => s.savedStyle?.colorScale) ? seriesColorPlan(names, options).colors : null
    keys.forEach((key, i) => map.set(key, ranked[i].savedStyle?.colorScale ? scaled[i] : plan.colors[i]))
    for (const s of props.series) if (s.other) map.set(keyOf(s), collapsedSeriesColor())
    return { map, repeated: plan.repeated }
  })
  const colorOf = computed(() => colorPlan.value.map)
  const repeatedColors = computed(() => colorPlan.value.repeated)

  // What an undrawn tail holds in the window on screen: its own readings at
  // each visible x and the largest of them. The tail is not drawn, a grouped
  // bar or a plain line worth ninety-one products is a different quantity in
  // the same row, but it is not hidden either: the legend prints the largest
  // reading it holds and the tooltip names the tail at the hovered x, so a
  // month one undrawn series carried never reads as an ordinary month.
  const collapsedInView = computed(() => {
    const points = props.collapsed?.points
    if (!points?.length) return null
    const { i0, i1 } = view.value
    const inView = points.slice(i0, i1 + 1)
    let peak = null
    for (const p of inView) {
      const largest = p?.largest?.[0]
      if (largest && (peak == null || Math.abs(largest.y) > Math.abs(peak.y))) peak = largest
    }
    return { points: inView, peak }
  })
  // The tail is the left axis' quantity, so it reads in that axis' format.
  const tailOpts = computed(() => ({
    fmt: settledFmt.value.left,
    currency: props.currency,
    ...readingStyle.value,
  }))

  // The extras in the window on screen. `hover.xi` indexes the view, the
  // layout slices `xs` and every series' points to the zoom, so a per-x
  // reading aligned to the whole chart has to be sliced with them, or a zoomed
  // card reads the wrong period's numbers.
  const extrasInView = computed(() => {
    const all = props.tooltipExtras
    if (!all?.length) return null
    const { i0, i1 } = view.value
    return all.slice(i0, i1 + 1)
  })

  const legendItems = computed(() => {
    const forced = props.legend === true || props.legend === 'true'
    const off = props.legend === false || props.legend === 'false'
    // A chart that set a tail aside always shows the legend, whatever it kept:
    // the count of what is not drawn has nowhere else to be said.
    if (off || (!forced && props.series.length < 2 && !props.collapsed)) return []
    const items = props.series
      .filter(s => s.savedStyle?.legend !== false)
      .map(s => ({
        key: keyOf(s),
        name: s.name,
        color: colorOf.value.get(keyOf(s)),
        shape:
          s.kind === 'line' && !(s.savedStyle?.mode?.includes('markers') && !s.savedStyle.mode.includes('lines'))
            ? 'line'
            : 'square',
        dash: s.dash || '',
        ...(s.savedStyle?.mode?.includes('markers')
          ? {
              marker: s.savedStyle.markerSymbol || 'circle',
              markerColor: s.savedStyle.markerColor || colorOf.value.get(keyOf(s)),
            }
          : {}),
        inspect: s.other && !!s.sourceSeries?.length,
        // In a 100% stack the summed band is the rest of the whole the shares
        // are of: taking it out would rebase every reading on the ones it kept,
        // which is the very thing summing the tail into the stack prevents. It
        // keeps its swatch, it is drawn, and gives up its toggle.
        ...(s.other && props.percent
          ? { static: true, title: `${s.name}. The shares are of the whole, so this band cannot be taken out.` }
          : {}),
      }))
    // An undrawn tail is a count, not a series: no swatch promising ink that
    // is not there, nothing to toggle, the largest reading it holds in view
    // after the count, and the names of its largest on hover.
    if (props.collapsed) {
      const peak = collapsedInView.value?.peak
      const reach = peak ? `, ${peak.y < 0 ? 'down' : 'up'} to ${compactValue(peak.y, tailOpts.value)}` : ''
      const largest = peak
        ? ` Largest value not drawn: ${preciseValueLabel(peak.y, tailOpts.value)} (${peak.name}).`
        : ''
      items.push({
        key: OTHER_KEY,
        name: `+ ${props.collapsed.count} more${reach}`,
        static: true,
        inspect: !!props.collapsed.sourceSeries?.length,
        title: `${props.collapsed.count} series not drawn. Largest: ${props.collapsed.members.join(', ')}.${largest}`,
      })
    }
    // A chart never draws two visible series in the same colour, and past the
    // palette's own slots the colours are derived from it rather than wrapped
    // (`extendPalette`). A palette of one colour, or of greys, which have no
    // colour to re-light, can still run out, and then some series do share
    // one. A count, like the tail's: the reader can already see two swatches
    // match, and this says it was the palette and not a mistake of theirs.
    if (repeatedColors.value) {
      items.push({
        key: '__repeated__',
        name: `${repeatedColors.value} sharing a colour`,
        static: true,
        title: `This palette holds fewer colours than the chart draws series, so ${repeatedColors.value} of them repeat one another's. Give the chart more colours (colors=) or fewer series (top=).`,
      })
    }
    return items
  })

  // One series per value axis can label itself beside its ruler. More complex
  // legends retain the ordinary row; never fold grouped or missing keys away.
  const axisLegend = computed(() => {
    if (props.horizontal || facet || props.series.length !== 2 || legendItems.value.length !== 2) return null
    const axes = savedAxes.value
    if (!axes.left?.title || !props.rightLabel || axes.left.visible === false || axes.right?.visible === false)
      return null
    const items = ['left', 'right'].map(axis => {
      const series = props.series.filter(series => (series.axis || 'left') === axis)
      if (series.length !== 1) return null
      const item = legendItems.value.find(item => item.key === keyOf(series[0]))
      if (!item || item.static || item.inspect) return null
      const title = axis === 'left' ? axes.left.title : props.rightLabel
      // A title that is the series' name, or that name with only its unit
      // after it ('Spend (USD)', 'Margin %'), says it once. Any other title
      // names something else ('Orders · Order count'), and both are kept in
      // the visible key and the downloaded image.
      const name = item.name.trim().toLowerCase()
      const full = title.trim().toLowerCase()
      const unitOnly = full.startsWith(name) && /^\s*(\(.*\)|\[.*\]|,.*|%|in\s.*)$/.test(full.slice(name.length))
      const label = full === name || unitOnly ? title : `${item.name} · ${title}`
      return { ...item, axis, label, width: 20 + measureText(label, chartText.value.font.axisTitle) }
    })
    if (items.some(item => !item)) return null
    const available = width.value - (inlineTools.value ? TOOLS_GUTTER : 0) - 2
    return items[0].width + items[1].width + 24 <= available ? items : null
  })
  const axisKeyY = computed(() => layout.value?.axisTitles.find(title => title.key === 'left')?.y || 0)
  const axisKeyX = item =>
    item.axis === 'left' ? 0 : width.value - (inlineTools.value ? TOOLS_GUTTER : 0) - 2 - item.width
  const axisKeyStyle = item => ({
    left: `${axisKeyX(item)}px`,
    top: `${axisKeyY.value - 16}px`,
    width: `${item.width}px`,
    height: '24px',
  })
  function toggleAxisKey(key) {
    const next = new Set(hidden.value)
    next.has(key) ? next.delete(key) : next.add(key)
    setLegendHidden([...next])
  }

  /**
   * What a computed annotation reads from: the series this chart **drew**,
   * across the **whole chart**. Not the query's rows, a tail `rankSeries`
   * ranked away never reached these props, and a mean including it would be a
   * level nothing in the plot can be read against, and not the window in
   * view, so a reading printed on the face is the same number after a zoom or
   * a legend click. `hidden` travels with it so an annotation on a series the
   * reader took out draws nothing while its value stays what it was.
   * `annotationData.js` states the rule; this is the one place that feeds it.
   *
   * Each point carries **two** numbers, because on a stack they are not the
   * same one: `y` is the reading, the series' own value, and on a 100% stack
   * the share the chart actually drew, while `at` is the height it was drawn
   * at, the top of its own segment. A note that marked the level instead of
   * the segment put its dot in the middle of the band it named; a reading in
   * euros on a share axis was a number from a different chart.
   *
   * And the two answer to different things. The reading is the data, so it
   * never moves with the legend; the drawn height is a **position**, so it
   * always does, hiding one member of a stack drops every segment above it,
   * and an annotation left at the old height points above the plot at a stack
   * nobody is looking at. So the pile here is of the **visible** series, the
   * one `layout` draws, while the reading stays whole-chart.
   */
  const annotationData = computed(() => {
    // A 100% stack is the one place the reading itself is rebased by a legend
    // click: every share is a share of the mix that is drawn, so taking one
    // member out makes every share on the chart a different number. Nothing
    // computed is drawn there, the rule that refuses an annotation on a
    // hidden series, applied to the chart that series changed.
    const rebased = props.percent && props.series.some(s => stackable(s) && hiddenSet.value.has(keyOf(s)))
    // Stacked the way the marks are (`piled`), over the whole chart rather
    // than the window: a reading must not move with a zoom, so neither may
    // the geometry it is read off.
    const series = props.series.map(s => {
      const key = keyOf(s)
      const drawn = piled.value.get(key)
      return {
        name: s.name,
        key,
        axis: axisOf(s),
        points: drawn
          ? drawn.points.map(p => ({
              ...p,
              // A 100% stack's axis is the share axis, so the share is the
              // reading; everywhere else the series' own value is.
              y: props.percent ? (p.y1 == null ? null : p.y1 - p.y0) : p.y,
              at: p.y1,
            }))
          : s.points,
      }
    })
    // A share is read in percent units whatever the rows' own format, the
    // same settlement the axis itself makes (`leftAxisOpts`).
    const reading = side => (props.percent ? 'percent-unit' : settledFmt.value[side])
    return {
      kind: 'cartesian',
      timeX: props.timeX,
      xGrain: props.xGrain,
      // The categories or periods the chart drew, whole chart, what a marker
      // read from a dataset is matched against, at this axis' own grain.
      xs: props.xs,
      stacked: stacked.value,
      percent: props.percent,
      rebased,
      series,
      hidden: hidden.value,
      left: { fmt: reading('left'), currency: props.currency, ...readingStyle.value },
      right: { fmt: reading('right'), currency: props.rightCurrency || props.currency, ...readingStyle.value },
    }
  })

  const extentValues = key => {
    const out = []
    for (const extent of extents.values()) {
      const v = extent?.[key]
      if (v == null) continue
      for (const n of Array.isArray(v) ? v : [v]) if (Number.isFinite(n)) out.push(n)
    }
    return out
  }
  const widen = (domain, values) =>
    values.length ? [Math.min(domain[0], ...values), Math.max(domain[1], ...values)] : domain
  // Pixels a child asked the layout to keep (`endRoom`, `xEndRoom`, …), and
  // whether a note wants the band above the plot.
  const roomFor = key =>
    Math.max(
      0,
      ...extentValues(key),
      ...[...(facet?.extents?.values() || [])].flatMap(e => [e?.[key]].flat()).filter(Number.isFinite)
    )
  const wantsNoteBand = () => [...extents.values(), ...(facet?.extents?.values() || [])].some(e => e?.noteBand)
  // Rows the marks have already named in the strip past the plot's end: a
  // line's last values (`xEndRows`).
  const namedRows = () => {
    const out = []
    for (const extent of extents.values()) {
      for (const px of extent?.xEndRows ?? []) if (Number.isFinite(px)) out.push(px)
    }
    return out
  }

  // Numeric horizontal/reversed axes can have descending pixel positions.
  function nearestIndex(pxs, pos) {
    const direction = pxs.length > 1 && pxs[0] > pxs[pxs.length - 1] ? -1 : 1
    let lo = 0
    let hi = pxs.length - 1
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (pxs[mid] * direction < pos * direction) lo = mid + 1
      else hi = mid
    }
    if (lo > 0 && Math.abs(pxs[lo - 1] - pos) <= Math.abs(pxs[lo] - pos)) return lo - 1
    return lo
  }

  const isMidnight = t => t % DAY_MS === 0
  // A calendar tick reads at its grain; on an hourly axis midnight names the day.
  const tickText = (t, grain) => (grain === 'hour' && isMidnight(t) ? formatPeriod(t, 'day') : formatPeriod(t, grain))
  const categoryText = (x, full = false) => {
    const axis = savedAxes.value.category
    if (numericAxis.value) return savedNumberLabel(Number(x), full ? axis?.reading : axis?.number, () => String(x))
    if (props.timeX || props.xGrain)
      return formatPeriod(props.timeX ? x : parseTime(x), props.xGrain || 'day', { full })
    // A literal ruler names its ticks independently of the source reading.
    if (full && axis?.ticks) return String(x)
    return `${axis?.affixes?.prefix || ''}${x}${axis?.affixes?.suffix || ''}`
  }
  const isInteger = opts => (opts.fmt || '').toLowerCase() === 'integer'

  // Geometry for the measured width, computed once per width, data, legend,
  // zoom or child's room request (a note's band, the labels past the bars, a
  // reference's value kept on its axis) and never on hover: margins from
  // measured tick and label widths, the scales, every series' pixel
  // coordinates, the labels.
  const layout = computed(() => {
    const w = width.value
    if (!w || !props.xs.length || !props.series.length) return null
    if (props.xs.length * props.series.length > (hasBars.value ? MAX_BARS : MAX_POINTS)) return null
    if (noValues.value) return null
    const horizontal = props.horizontal
    const reversedCategories = !horizontal && !numericAxis.value && !props.timeX && savedAxes.value.category?.reversed
    const { i0, i1 } = view.value
    const xs = props.xs.slice(i0, i1 + 1)
    // Wrapped card headings must not spend the plot's last pixels. Saved
    // Cartesian readings retain a usable chart even in a narrow chat pane.
    const type = chartText.value
    const colorKey = colorRulerLayout(savedFigure?.value?.colorRuler, w, type)
    const keyHeight = colorKey?.height || 0
    // Natural saved cards give horizontal categories readable rows. Explicit
    // canvas heights remain fixed, and pathological counts keep the normal
    // measured fallback rather than creating an unbounded export.
    const naturalCategories =
      savedFigure?.value?.minHeight && !facet && horizontal && !numericAxis.value && !props.timeX
    const naturalLabelWidth = naturalCategories
      ? Math.min(
          LABEL_COLUMN.max,
          Math.max(
            LABEL_COLUMN.min,
            ...props.xs.map(x => Math.ceil(measureText(categoryText(x), type.font.label)) + 16)
          ),
          Math.floor(w * 0.45)
        )
      : 0
    const naturalLineHeight = lineBox(type.size.label)
    const naturalLines =
      naturalCategories && !savedAxes.value.category?.ticks
        ? props.xs.map(x => wrapText(categoryText(x), naturalLabelWidth - 12, type.font.label))
        : null
    const rowHeight = Math.max(
      pillBox(type.size.annotation) + 4,
      naturalLines ? Math.max(...naturalLines.map(lines => lines.length)) * naturalLineHeight + 8 : 0
    )
    const naturalMax = still ? stillNaturalMax(type.scale) : MAX_NATURAL_HEIGHT
    const wrapCategories = naturalLines && props.xs.length * rowHeight + 90 <= naturalMax
    const naturalRows = naturalCategories
      ? props.xs.length * (wrapCategories ? rowHeight : pillBox(type.size.annotation) + 4) + 90
      : 0
    const rowsHeight = naturalRows <= naturalMax ? naturalRows : 0
    // The least the SVG is drawn at. A card's plot is the height it was given
    // and its colour key goes below that. Full screen fills the measured plot
    // host, key included, and is never shorter than a readable plot or its
    // category rows.
    const minHeight = fullscreen.value
      ? Math.max(EXPANDED_MIN_HEIGHT, rowsHeight)
      : Math.max(props.height, savedFigure?.value?.minHeight || 0, rowsHeight) + keyHeight
    const h = (fullscreen.value ? Math.max(minHeight, expandedHeight.value) : minHeight) - keyHeight
    const TICK_FONT = type.font.tick
    const LABEL_FONT = type.font.label
    const TITLE_FONT = type.font.axisTitle
    // The right axis' title takes a row of its own above the plot.
    const AXIS_TITLE_H = lineBox(type.size.axisTitle)
    // The bottom axis holds one straight category label and its gap.
    const X_AXIS_H = Math.max(24, type.size.label + 12)
    // One line of the kit's text. Two readings this far apart are the closest
    // two readings ever stand in this kit (it is the step `LineMarks` pushes
    // its last values apart by), so a tick closer than this to a reading is
    // sharing that reading's row.
    const TICK_ROW_H = lineBox(type.size.lastValue)
    // The band scales with the kit's type like every other row that holds a
    // line of it: a `loud` annotation stands a rung up the scale, and at the
    // largest text level its capsule is taller than a bare 30px.
    const noteBandH = wantsNoteBand()
      ? Math.max(
          scaledPx(NOTE_BAND_MIN, type.scale),
          ...[...extents.values(), ...(facet?.extents?.values() || [])].map(
            e => (e?.noteBandHeight || 0) + (e?.noteBandFraction || 0) * h
          )
        )
      : 0
    // What the marks print past their longest bar: room above the plot when
    // upright, right of it when horizontal.
    const endRoom = roomFor('endRoom')
    // What they print past their lowest end (a negative bar's value, a note
    // under it), kept inside the plot where that end is a sliver past zero.
    const startRoom = roomFor('startRoom')
    // What they print past their last point (a line's last values), in the
    // strip right of an upright plot, which the right axis then stands past,
    // so a combo's last values and its right ticks never share a column.
    const xEndRoom = horizontal ? 0 : roomFor('xEndRoom')

    // The series in view, keyed, sliced out of the chart's one pile: when
    // stacking, the bars and areas of an axis pile up and a line keeps its
    // own value among them.
    const windowed = visible.value.map(s => {
      const drawn = piled.value.get(keyOf(s)) ?? { ...s, key: keyOf(s), axis: axisOf(s) }
      return {
        ...drawn,
        points: drawn.points.slice(i0, i1 + 1),
        sourcePoints: s.sourcePoints || (savedFigure?.value?.axes || s.savedStyle?.xOrder ? drawn.points : null),
      }
    })
    const left = windowed.filter(s => s.axis === 'left')
    const right = windowed.filter(s => s.axis === 'right')
    // An axis exists for the readings in view, not for the series that were
    // assigned to it. A side whose series are all hidden or hold nothing has
    // no domain of its own, `domainOf([])` is 0 to 1, a range nobody
    // reported, so it takes no ticks, no gridlines, no zero line, no title
    // and no margin. A reference line's own value is a reading too, and keeps
    // its axis.
    const carries = s => (s.sourcePoints || s.points).some(p => p && Number.isFinite(p.y))
    const hasLeft = left.some(carries) || extentValues('y').length > 0
    const hasRight = right.some(carries) || extentValues('yRight').length > 0
    const barsInView = windowed.some(s => s.kind === 'bar')

    // Formats settle per axis, once per chart (`settledFmt`), for the data's
    // own reading (tooltips, value labels); a 100% stack's axis reads in
    // percent units whatever the data's format.
    //
    // **The right axis never borrows the left's format.** A right axis exists
    // because a second quantity was measured, revenue bars with a margin
    // line, volume with a price, so the left axis' units are, by the shape of
    // the chart, the units the right one is *not* in: a margin ratio printed
    // as `€0.31` because `fmt="currency"` fell through is the chart stating
    // something false. With no `right-fmt` the right axis prints the plain
    // number the rows hold, which claims nothing. The currency **symbol** is
    // the one thing that does carry over, since it is the workspace's money
    // rather than a claim about what this axis measures, and it is read only
    // when `right-fmt="currency"` asks for one.
    const { left: leftFmt, right: rightFmt } = settledFmt.value
    const leftOpts = { fmt: leftFmt, currency: props.currency, ...readingStyle.value }
    const rightOpts = { fmt: rightFmt, currency: props.rightCurrency || props.currency, ...readingStyle.value }
    const percentOpts = { fmt: 'percent-unit', ...readingStyle.value }
    const leftAxisOpts = props.percent ? percentOpts : leftOpts
    const rightAxisOpts = props.percent ? percentOpts : rightOpts

    // Each axis holds zero for its bars and areas, for both signs, or when
    // asked, and whatever an annotation registered (a target above every bar).
    // A side whose series read nothing is the annotation's alone: its marks
    // are the domain, since `domainOf([])` would answer 0 to 1.
    const axes = savedAxes.value
    const zeroFor = (list, key) =>
      (key === 'yRight' && axes.right ? axes.right.zero : props.yZero) || list.some(stackable)
    // A saved figure's value axis spans its whole source, as Plotly's does,
    // so a zoom along x never rescales it; everything else fits the window.
    const domainFrom = (list, key) => {
      // A 100% stack's axis **is** the share axis: every height on it is a
      // share of that column's whole. A value that is not a share is not a
      // height this axis has, so nothing a child registers may widen it, a
      // raw euro mean let in here once took the ticks to 200,000% and crushed
      // every bar to sub-pixel, drawing a chart with no data on it.
      const marks = props.percent ? [] : extentValues(key)
      const read = list.map(s => (s.sourcePoints ? { ...s, points: s.sourcePoints } : s))
      if (key === 'y' && axes.left?.scale === 'log')
        return positiveLogDomain([...read.flatMap(s => s.points.map(p => p.y)), ...marks])
      // A funnel's widest pile spans nine tenths of its plot, centred, as
      // Plotly pads the value axis it hides.
      if (list.some(carries) && funnel.value)
        return widen(
          domainOf(read, { stacked: true }).map(end => end / 0.9),
          marks
        )
      if (list.some(carries))
        return widen(
          domainOf(read, {
            stacked: stacked.value || list.some(s => s.points.some(p => p.observations)),
            zero: zeroFor(list, key),
          }),
          marks
        )
      return marks.length ? domainOf([{ points: marks.map(y => ({ y })) }], { zero: zeroFor(list, key) }) : [0, 1]
    }
    const leftView = facetViewport.value.value?.domain,
      rightView = facetViewport.value.right?.domain
    const leftDomain = leftView || axes.left?.range || facet?.plan.value.yDomain || domainFrom(left, 'y')
    const rightDomain = rightView || axes.right?.range || facet?.plan.value.rightDomain || domainFrom(right, 'yRight')

    const leftTitle = axes.left?.visible !== false ? axes.left?.title || '' : ''
    const categoryTitle = axes.category?.visible !== false ? axes.category?.title || '' : ''
    const titleH =
      (hasRight && props.rightLabel) ||
      (!horizontal && leftTitle) ||
      (horizontal && categoryTitle) ||
      facet?.plan.value.reserveValueTitle
        ? AXIS_TITLE_H
        : 0
    const bottomTitleH =
      (horizontal ? leftTitle : categoryTitle) || facet?.plan.value.reserveCategoryTitle ? AXIS_TITLE_H + 8 : 0
    // A label over the highest point stands just above it, so the strip kept
    // for it (`endRoom`) is the one next to an upright plot, and the titles'
    // row and the note band stand above that strip. Kept at the top of the
    // chart, it was room no label reached, and the row a label did reach was
    // the axis title's.
    const labelStrip = horizontal ? 0 : endRoom
    // A horizontal plot's second value axis prints its ticks in a row of its
    // own over the plot, under the titles' row and the note band, as the
    // first axis prints them in the row under it.
    const topTickH =
      horizontal && hasRight && axes.right?.visible !== false && axes.right?.tickLabels !== false ? X_AXIS_H : 0
    const headH = titleH + noteBandH
    let plotY = (headH ? TOP_PAD + headH + labelStrip : Math.max(TOP_PAD, labelStrip)) + topTickH

    // Ticks: about one per 50px of the value axis, from the straight-label
    // estimate of its length; the right axis shares the count so gridlines
    // align, and an integer axis stays on whole steps on both sides.
    const valueExtentEstimate = horizontal ? w - LABEL_COLUMN.min - RIGHT_PAD : h - plotY - X_AXIS_H
    // A shared raw domain must also be niced identically in every panel.
    const tickCount = facet
      ? 4
      : Math.max(2, Math.min(horizontal ? 8 : 6, Math.round(valueExtentEstimate / (horizontal ? 80 : 50))))
    const integer = isInteger(leftAxisOpts)
    const valueScale = axes.left?.scale === 'log' ? scaleLog : scaleLinear
    let partialRangeInvalid = null
    const withPartialRange = (scale, axis, key) => {
      if (!axis?.partialRange) return scale
      const domain = resolvePartialRange(scale.domain(), axis.partialRange)
      // Do not swap or move an authored endpoint when the automatic side
      // cannot form an increasing viewport, including after a legend toggle.
      if (!domain) {
        partialRangeInvalid = key
        return scale
      }
      return scaleLinear(domain, [0, 1])
    }
    const leftScale = valueScale(leftDomain, [0, 1])
    const leftNice = leftView
      ? leftScale
      : withPartialRange(
          axes.left?.range || funnel.value ? leftScale : leftScale.nice(tickCount, { integer }),
          axes.left,
          'left'
        )
    const inDomain = (ticks, domain) => ticks.filter(tick => tick >= Math.min(...domain) && tick <= Math.max(...domain))
    const leftTicks = hasLeft
      ? axes.left?.ticks
        ? inDomain(
            axes.left.ticks.map(tick => tick.value),
            leftNice.domain()
          )
        : leftNice.ticks(tickCount, { integer })
      : []
    let rightDom = null
    let rightTicks = []
    let rightStep = 0
    // The right axis' end that is a sliver past zero (`niceWithStep`); an
    // axis aligned to the left's gridlines follows the left's.
    let rightSliver = null
    if (hasRight) {
      if (axes.right || rightView) {
        const scale = scaleLinear(rightDomain, [0, 1])
        const drawn = rightView
          ? scale
          : withPartialRange(
              axes.right.range ? scale : scale.nice(tickCount, { integer: isInteger(rightAxisOpts) }),
              axes.right,
              'right'
            )
        rightDom = drawn.domain()
        rightSliver = drawn.sliver
        rightTicks = axes.right?.ticks
          ? inDomain(
              axes.right.ticks.map(tick => tick.value),
              rightDom
            )
          : drawn.ticks(tickCount, { integer: isInteger(rightAxisOpts) })
        rightStep = rightTicks.length > 1 ? rightTicks[1] - rightTicks[0] : 0
      } else {
        // The right axis mirrors the left's intervals so the gridlines align;
        // with no left axis in the chart it is nice on its own count, since
        // there is nothing to align to.
        const aligned = alignedDomain(rightDomain, Math.max(1, (hasLeft ? leftTicks.length : tickCount + 1) - 1), {
          integer: isInteger(rightAxisOpts),
        })
        rightStep = aligned.step
        rightTicks = aligned.step ? ticksFor(aligned.domain[0], aligned.domain[1], aligned.step) : aligned.domain
        rightDom = aligned.domain
        // A left axis whose ends are not its first and last ticks, a sliver
        // past zero or a range that ends between two, reaches past them by a
        // share of its step; the right reaches as far past its own, so every
        // right tick stands on a left gridline.
        const leftStep = leftTicks.length > 1 ? leftTicks[1] - leftTicks[0] : 0
        if (hasLeft && leftStep && rightStep) {
          const [l0, l1] = leftNice.domain()
          const past = (end, tick) => ((end - tick) / leftStep) * rightStep
          rightDom = [rightDom[0] + past(l0, leftTicks[0]), rightDom[1] + past(l1, leftTicks.at(-1))]
          rightSliver = leftNice.sliver
        }
      }
    }
    // The step decides the decimals, so neighbouring ticks never read alike;
    // in a locale the farthest tick (`reach`) decides the unit of them all.
    const reachOf = ticks => ticks.reduce((m, t) => Math.max(m, Math.abs(t)), 0)
    const tickOpts = (saved, kit) => (saved?.number ? { locale: readingStyle.value.locale } : kit)
    const leftReach = reachOf(leftTicks)
    const rightReach = reachOf(rightTicks)
    const leftTexts = leftTicks.map(t =>
      axes.left?.visible === false || axes.left?.tickLabels === false
        ? ''
        : (axes.left?.ticks?.find(tick => tick.value === t)?.text ??
          savedTickLabel(t, axes.left?.number, {
            ...tickOpts(axes.left, leftAxisOpts),
            reach: leftReach,
            step: leftTicks[1] - leftTicks[0] || leftNice.step(),
          }))
    )
    const rightTexts = rightTicks.map(t =>
      axes.right?.visible === false || axes.right?.tickLabels === false
        ? ''
        : (axes.right?.ticks?.find(tick => tick.value === t)?.text ??
          savedTickLabel(t, axes.right?.number, {
            ...tickOpts(axes.right, rightAxisOpts),
            reach: rightReach,
            step: rightStep,
          }))
    )
    const widest = texts => texts.reduce((m, t) => Math.max(m, measureText(t, TICK_FONT)), 0)
    const toolsGutter = inlineTools.value ? TOOLS_GUTTER : 0
    const rightPad = RIGHT_PAD + toolsGutter

    // Margins from what will be printed in them: the ticks, and the labels
    // past the longest bar (`endRoom`).
    let plotX
    let rightM
    let labelColW = 0
    // The last pixel the marks may print on, short of the right axis' ticks
    // and the tools gutter.
    let xEndLimit = w - rightPad
    if (horizontal) {
      const longest = Math.max(
        xs.reduce((m, x) => Math.max(m, measureText(categoryText(x), LABEL_FONT)), 0),
        ...(axes.category?.ticks || []).map(tick => measureText(tick.text || '', LABEL_FONT))
      )
      labelColW = wrapCategories
        ? naturalLabelWidth
        : Math.min(labelColumnMax(w), Math.max(LABEL_COLUMN.min, Math.ceil(longest) + 16))
      plotX = labelColW
      // Value-axis labels are centered on their ticks, including the last
      // tick at the plot edge, below the plot and over it when a second axis
      // prints there. Keep that label inside a clipped parent too.
      const halfLabel = texts => Math.ceil(widest(texts) / 2) + 2
      rightM = Math.max(RIGHT_PAD, endRoom, halfLabel(leftTexts), hasRight ? halfLabel(rightTexts) : 0) + toolsGutter
    } else {
      // A value axis' margin is its ticks' alone: a reference names its
      // value inside the plot (`refValueOffers`).
      const gutter = texts => Math.ceil(widest(texts)) + AXIS_GAP + 2
      const leftW = gutter(leftTexts)
      const rightW = hasRight ? gutter(rightTexts) : 0
      plotX = Math.max(leftW, AXIS_GAP + 4)
      // What the marks print past their last point (a line's last value)
      // takes the strip right of the plot, short of the tools gutter.
      rightM = rightW + xEndRoom + rightPad
      xEndLimit = w - rightPad - rightW
    }
    // A global paper edge can sit beyond a subplot's own domain. Keep its
    // proportional margin inside the SVG, using source-only note extents.
    const paperEndFraction = roomFor('paperEndFraction')
    rightM += (Math.max(0, w - plotX - rightM) * paperEndFraction) / (1 + paperEndFraction)

    // Unlike units need distinct headings. Give them separate rows when the
    // measured titles cannot share the available width without colliding.
    // The row's first title is the category axis' over a horizontal plot,
    // whose own column starts it at the card's edge.
    const headTitle = horizontal ? categoryTitle : leftTitle
    const separateTitleRows =
      hasRight &&
      headTitle &&
      props.rightLabel &&
      axes.right?.visible !== false &&
      measureText(headTitle, TITLE_FONT) + measureText(props.rightLabel, TITLE_FONT) + 12 >
        w - toolsGutter - 2 - (horizontal ? 0 : plotX)
    if (separateTitleRows) plotY += AXIS_TITLE_H

    // The category axis between the margins: a band scale, or a time scale
    // padded so end bars fit, and its labels, straight when they fit, turned
    // 45° when they don't, thinned only when even a turned label has no room;
    // calendar ticks for time. Also reports how far a label would reach past
    // the SVG's edges, so the margins can grow to hold it.
    const placeCategoryAxis = (plotX, plotW, extraBottom = 0) => {
      const catExtent = horizontal ? h - plotY - X_AXIS_H - bottomTitleH - extraBottom : plotW
      // The plot's bottom corners where a value axis prints a tick within a
      // line of the category labels below, the plot as tall as straight
      // labels leave it: a first or last straight label stands on the edge
      // there rather than reach past it towards the tick (`rowSpans`).
      const straightPlotH = h - plotY - X_AXIS_H - extraBottom - bottomTitleH
      const corner = (ticks, texts, fraction, reversed) =>
        ticks.some(
          (t, i) => texts[i] && (reversed ? 1 - fraction(t) : fraction(t)) * straightPlotH < lineBox(type.size.tick)
        )
      const rightFraction = t => (t - rightDom[0]) / (rightDom[1] - rightDom[0])
      const ends = {
        left: !horizontal && corner(leftTicks, leftTexts, leftNice, axes.left?.reversed) ? plotX : null,
        right:
          !horizontal && rightDom && corner(rightTicks, rightTexts, rightFraction, axes.right?.reversed)
            ? plotX + plotW
            : null,
      }
      const catStart = horizontal ? plotY : plotX
      const catRange = [catStart, catStart + catExtent]
      let cat
      let bandOf
      let bandStep
      let bandwidth
      let hoverStep
      let timeScale = null
      let coordinateScale = null
      let tickGrain = props.xGrain || 'day'
      if (numericAxis.value) {
        const values = xs.map(Number)
        const gaps = values
          .slice(1)
          .map((value, i) => value - values[i])
          .filter(value => value > 0)
        const minGap = gaps.length ? Math.min(...gaps) : 1
        const categoryBars = facet?.plan.value.categoryBars ?? barsInView
        let domain = zoom.value?.domain || savedAxes.value.category.range || facet?.plan.value.xDomain
        if (!domain) {
          domain = [Math.min(...values), Math.max(...values)]
          if (!zoom.value) domain = widen(domain, [...extentValues('x'), ...(facet?.plan.value.categoryExtent || [])])
          if (categoryBars) domain = [domain[0] - minGap / 2, domain[1] + minGap / 2]
          else if (domain[0] === domain[1]) {
            const pad = Math.max(1, Math.abs(domain[0]) * 0.05)
            domain = [domain[0] - pad, domain[1] + pad]
          }
          if (savedAxes.value.category.coordinate.zero) domain = widen(domain, [0])
        }
        const reversed = !!savedAxes.value.category.coordinate.reversed !== horizontal
        coordinateScale = scaleLinear(domain, reversed ? [...catRange].reverse() : catRange)
        cat = value => coordinateScale(value)
        bandStep = Math.abs(coordinateScale(domain[0] + minGap) - coordinateScale(domain[0]))
        bandwidth = bandStep * 0.8
        hoverStep = bandStep
        bandOf = value => {
          const center = coordinateScale(value)
          if (center == null) return null
          const start = Math.max(catRange[0], center - bandwidth / 2)
          const end = Math.min(catRange[1], center + bandwidth / 2)
          return { x: start, w: Math.max(0, end - start) }
        }
      } else if (props.timeX) {
        // Padded in the axis' own units (`periodClock`), so a monthly bar's
        // half period either end is half a month, not half of February.
        const clock = periodClock(props.xGrain)
        const units = xs.map(clock.units)
        const gaps = units.slice(1).map((u, i) => u - units[i])
        const minGap = gaps.length ? Math.min(...gaps) : 0
        let d0 = xs[0]
        let d1 = xs[xs.length - 1]
        if ((facet?.plan.value.categoryBars ?? barsInView) && minGap) {
          d0 = clock.time(units[0] - minGap / 2)
          d1 = clock.time(units[units.length - 1] + minGap / 2)
        } else if (props.stepX && minGap) {
          // A step's last value covers the period after its point, like a bar
          // covers its band: the axis keeps that period so the tread fits.
          d1 = clock.time(units[units.length - 1] + minGap)
        }
        const timeExtents = !zoom.value ? [...extentValues('x'), ...(facet?.plan.value.categoryExtent || [])] : []
        if (!fixedDateAxis.value) [d0, d1] = widen([d0, d1], timeExtents)
        const bounds = zoom.value?.domain || (fixedDateAxis.value ? savedAxes.value.category.range : [d0, d1])
        timeScale = scaleTime(bounds, catRange, {
          grain: props.xGrain || null,
          points: fixedDateAxis.value || zoom.value?.domain || timeExtents.length ? null : xs,
        })
        cat = v => timeScale(v)
        const gapPx = minGap ? timeScale(clock.time(units[0] + minGap)) - timeScale(xs[0]) : 24
        bandwidth = gapPx * 0.8
        bandStep = gapPx
        hoverStep = gapPx
        // A point's band, clipped to the plot: the first point of a line sits
        // on the plot's edge, and its band must not reach into the axis.
        bandOf = v => {
          const px = timeScale(v)
          if (px == null) return null
          const x = Math.max(catRange[0], px - bandwidth / 2)
          const end = Math.min(catRange[1], px + bandwidth / 2)
          return { x, w: Math.max(0, end - x) }
        }
      } else {
        const categoryBars = facet?.plan.value.categoryBars ?? barsInView
        const inner = categoryBars ? 0.25 : 1
        const bandScale = scaleBand(
          xs,
          catRange,
          savedAxes.value.category?.fullRange
            ? { paddingInner: inner, paddingOuter: inner / 2 }
            : categoryBars
              ? { paddingInner: 0.25, paddingOuter: 0.15 }
              : { paddingInner: 1, paddingOuter: 0 }
        )
        cat = v => {
          const pixel = bandScale(v)
          return pixel == null || !reversedCategories ? pixel : catRange[0] + catRange[1] - pixel
        }
        bandOf = v => {
          const band = bandScale.band(v)
          return band && reversedCategories ? { x: catRange[0] + catRange[1] - band.x - band.w, w: band.w } : band
        }
        bandStep = bandScale.step()
        bandwidth = bandScale.bandwidth()
        hoverStep = bandStep
      }
      const catPx = xs.map(x => cat(x))

      const categoryLabels = []
      let bottomH = X_AXIS_H + extraBottom
      let overflowL = 0
      let overflowR = 0
      const reaches = (x0, x1) => {
        overflowL = Math.max(overflowL, 2 - x0)
        overflowR = Math.max(overflowR, x1 - (w - 2))
      }
      // A horizontal chart's names, as `draw(column, cut)` fits them to a
      // column that wide. Names a cut leaves reading alike (`alikeTexts`) no
      // longer tell their rows apart: the column they need, the first width
      // up to `LABEL_COLUMN.apart` of the chart that tells them apart, is
      // reported (`nameColumn`) for the axis to be placed again beside it.
      // Where even that leaves them alike, those keep their ends (`endCut`).
      let nameColumn = labelColW
      const distinctNames = draw => {
        const names = draw(labelColW, fitLabel)
        if (!categoryNamesShown.value) return names
        const alike = alikeTexts(names)
        if (!alike.size) return names
        const most = Math.max(labelColW, Math.min(Math.floor(w * LABEL_COLUMN.apart), w - rightM - MIN_PLOT))
        if (labelColW >= most) {
          const ends = draw(labelColW, endCut)
          return names.map((name, i) => (alike.has(name.text) ? ends[i] : name))
        }
        nameColumn = most
        for (let column = labelColW + NAME_COLUMN_STEP; column < most; column += NAME_COLUMN_STEP)
          if (!alikeTexts(draw(column, fitLabel)).size) {
            nameColumn = column
            break
          }
        return names
      }
      if (savedAxes.value.category?.ticks) {
        const ticks = savedAxes.value.category.ticks
          .flatMap(tick => {
            const pixel = coordinateScale
              ? coordinateScale(tick.value)
              : timeScale
                ? timeScale(tick.value)
                : typeof tick.value === 'object'
                  ? cat(xs[0]) + (tick.value.categoryIndex - i0) * bandStep * (reversedCategories ? -1 : 1)
                  : cat(tick.value)
            if (!Number.isFinite(pixel) || pixel < catRange[0] - 0.5 || pixel > catRange[1] + 0.5) return []
            const text =
              tick.text ??
              (coordinateScale
                ? savedNumberLabel(tick.value, savedAxes.value.category.number, () => String(tick.value))
                : timeScale
                  ? tickText(tick.value, tickGrain)
                  : String(tick.value))
            return [{ ...tick, pixel, text, xi: nearestIndex(catPx, pixel) }]
          })
          .sort((a, b) => a.pixel - b.pixel)
        const widths = ticks.map(tick => measureText(tick.text, LABEL_FONT))
        const crowded =
          !horizontal &&
          ticks.some(
            (tick, i) => i && tick.pixel - widths[i] / 2 < ticks[i - 1].pixel + widths[i - 1] / 2 + TICK_LABEL_GAP
          )
        // Crowded labels turn, unless the author kept them straight. Those
        // stand straight, every one in full, while a space parts each from the
        // next; where they would touch, the chart keeps Plotly, which prints
        // them as authored (`axis.labels_overflow`).
        const rotate = crowded && !savedAxes.value.category.straight
        if (rotate)
          bottomH = Math.min(
            X_AXIS_MAX_H,
            Math.ceil(Math.max(...widths, 0) * TURN) + 16,
            Math.max(X_AXIS_H, h - plotY - MIN_PLOT)
          )
        for (const [index, tick] of ticks.entries()) {
          const cap = horizontal ? labelColW - 12 : rotate ? (bottomH - 10) / TURN : Infinity
          const text = fitLabel(tick.text, cap, LABEL_FONT)
          if (!horizontal)
            reaches(
              rotate
                ? tick.pixel + 3 - turnedReach(Math.min(widths[index], cap), type.size.label)
                : tick.pixel - widths[index] / 2,
              tick.pixel + (rotate ? 3 : widths[index] / 2)
            )
          categoryLabels.push({
            key: index,
            xi: tick.xi,
            full: tick.text,
            text,
            literal: true,
            x: horizontal ? plotX - AXIS_GAP : tick.pixel + (rotate ? 3 : 0),
            y: horizontal ? tick.pixel : h - bottomH + (rotate ? 10 : 7),
            anchor: horizontal || rotate ? 'end' : 'middle',
            baseline: horizontal ? 'central' : rotate ? undefined : 'hanging',
            rotate,
          })
        }
        if (horizontal) {
          const drawn = categoryLabels.splice(0)
          categoryLabels.push(
            ...distinctNames((column, cut) =>
              drawn.map(label => ({ ...label, text: cut(label.full, column - 12, LABEL_FONT) }))
            )
          )
        }
      } else if (coordinateScale) {
        // A numeric category axis is a value axis: its ticks are the value
        // axes' (`numericAxisTicks`), in their type.
        const textOf = (tick, step) =>
          savedTickLabel(tick, savedAxes.value.category.number, { step, locale: readingStyle.value.locale })
        const { values, step } = numericAxisTicks(
          coordinateScale,
          catExtent,
          (tick, step) => (horizontal ? TICK_ROW_H : measureText(textOf(tick, step), TICK_FONT)),
          { spacing: horizontal ? TICK_ROW_H * 2 : TICK_SPACING }
        )
        const ticks = values
          .map(tick => ({ tick, text: textOf(tick, step), pixel: coordinateScale(tick) }))
          .sort((a, b) => a.pixel - b.pixel)
        const spans = rowSpans(
          ticks.map(tick => tick.pixel),
          ticks.map(tick => measureText(tick.text, TICK_FONT)),
          ends,
          TICK_LABEL_GAP,
          { ruler: true }
        )
        for (const [i, { tick, text, pixel }] of ticks.entries()) {
          if (!spans[i]) continue
          if (!horizontal) reaches(spans[i].x0, spans[i].x1)
          categoryLabels.push({
            key: tick,
            xi: nearestIndex(catPx, pixel),
            full: text,
            text,
            tick: true,
            x: horizontal ? plotX - AXIS_GAP : spans[i].x,
            y: horizontal ? pixel : h - bottomH + 7,
            anchor: horizontal ? 'end' : spans[i].anchor,
            baseline: horizontal ? 'central' : 'hanging',
          })
        }
      } else if (props.timeX && !horizontal) {
        // A line takes about one tick per 90px; bars ask for one per bar, so
        // each band is named whenever its label fits. Either way the scale
        // picks the calendar interval whose labels, centred and measured,
        // keep their air, never finer than the data's grain. A calendar is a
        // ruler (`rowSpans`): an end label that cannot stand on the plot's
        // edge beside a corner tick is left out, so the interval every other
        // label keeps never depends on that one corner.
        const count =
          (facet?.plan.value.categoryBars ?? barsInView)
            ? xs.length
            : Math.max(2, Math.min(8, catExtent / TICK_SPACING))
        const widthOf = (t, grain) => measureText(tickText(t, grain), LABEL_FONT)
        const fits = (ticks, grain) => {
          const spans = ticks.map(t => straightSpan(timeScale(t), widthOf(t, grain)))
          return spans.every((span, i) => !i || span.x0 >= spans[i - 1].x1 + TICK_LABEL_GAP)
        }
        const ticks = timeScale.ticks(count, { fits })
        tickGrain = timeScale.grain
        const spans = rowSpans(
          ticks.map(t => timeScale(t)),
          ticks.map(t => widthOf(t, tickGrain)),
          ends,
          TICK_LABEL_GAP,
          { ruler: true }
        )
        for (const [i, t] of ticks.entries()) {
          if (!spans[i]) continue
          const { x, x0, x1, anchor } = spans[i]
          reaches(x0, x1)
          if (x0 < 0 || x1 > w) continue
          const text = tickText(t, tickGrain)
          categoryLabels.push({
            key: t,
            xi: nearestIndex(catPx, timeScale(t)),
            full: text,
            text,
            x,
            y: h - bottomH + 7,
            anchor,
            baseline: 'hanging',
          })
        }
      } else if (horizontal) {
        // Hundreds of categories can be less than one pixel apart. Keep the
        // real spacing here: rounding it up to one leaves overlapping labels.
        const labelGap = lineBox(type.size.label) + scaledPx(4, type.scale)
        const thin = Math.max(1, Math.ceil(labelGap / Math.max(Number.EPSILON, Math.abs(bandStep))))
        // A bar's row with room for more than one line of the label's type
        // wraps its name between words and cuts only where it runs past
        // those lines (`rowNameLines`). A dense axis keeps one line a row, and
        // so do the points of a horizontal line, whose end rows sit on the
        // plot's edges.
        const rowLines =
          thin > 1 || !(facet?.plan.value.categoryBars ?? barsInView)
            ? 1
            : Math.floor((Math.abs(bandStep) - scaledPx(4, type.scale)) / naturalLineHeight)
        const rowNames = (column, cut) => {
          const labelW = column - 12
          const names = []
          for (let xi = 0; xi < xs.length; xi += thin) {
            const full = categoryText(xs[xi])
            const named = rowLines > 1 && !wrapCategories ? rowNameLines(full, labelW, LABEL_FONT, rowLines, cut) : []
            const lines = wrapCategories ? naturalLines[i0 + xi] : named.length > 1 ? named : null
            names.push({
              key: xi,
              xi,
              full,
              text: wrapCategories ? full : lines ? lines.join(' ') : cut(full, labelW, LABEL_FONT),
              ...(lines ? { lines, lineHeight: naturalLineHeight } : {}),
              x: plotX - AXIS_GAP,
              y: catPx[xi],
              anchor: 'end',
              baseline: 'central',
            })
          }
          return names
        }
        categoryLabels.push(...distinctNames(rowNames))
      } else {
        // Straight, wrapped, turned, then thinned (`planCategoryLabels`).
        // Wrapped and turned labels take a taller axis, but never the plot's
        // last pixels: a short card fits them to what is left above its edge.
        const plan = planCategoryLabels(
          xs.map(x => categoryText(x)),
          catPx,
          {
            step: bandStep,
            font: LABEL_FONT,
            size: type.size.label,
            minHeight: X_AXIS_H,
            maxHeight: Math.min(X_AXIS_MAX_H, Math.max(X_AXIS_H, h - plotY - MIN_PLOT)),
            width: w,
            ends,
            straight: !!savedAxes.value.category?.straight,
          }
        )
        bottomH = plan.height
        overflowL = plan.overflow.left
        overflowR = plan.overflow.right
        const bottom = h - bottomH
        for (const label of plan.labels) categoryLabels.push({ ...label, key: label.xi, y: bottom + label.y })
      }
      return {
        plotW,
        catExtent,
        catRange,
        cat,
        bandOf,
        bandStep,
        bandwidth,
        hoverStep,
        catPx,
        categoryLabels,
        bottomH,
        tickGrain,
        coordinateScale,
        timeScale,
        overflow: { left: overflowL, right: overflowR },
        nameColumn,
      }
    }

    // A label at the plot's edge that would reach past the SVG widens its
    // margin, within its share of the width (`fitEdgeMargins`).
    const fitted = fitEdgeMargins(
      (left, right) => placeCategoryAxis(left, Math.max(MIN_PLOT, w - left - right)),
      plotX,
      rightM,
      w
    )
    let axis = fitted.axis
    plotX = fitted.left
    rightM = fitted.right
    if (horizontal && axis.nameColumn > labelColW) {
      labelColW = axis.nameColumn
      plotX = labelColW
      axis = placeCategoryAxis(plotX, Math.max(MIN_PLOT, w - plotX - rightM))
    }
    // Publish the chart's own measured needs before applying shared margins;
    // otherwise peers would feed the shared result back into its own input.
    const ownFacetMargins = { left: plotX, right: rightM, top: plotY, bottom: axis.bottomH + bottomTitleH }
    const categoryMargins = facet?.plan.value.categoryMargins,
      valueMargins = facet?.plan.value.valueMargins
    if (horizontal && (categoryMargins || valueMargins)) {
      plotX = Math.max(plotX, valueMargins?.left || 0)
      rightM = Math.max(rightM, valueMargins?.right || 0)
      plotY = Math.max(plotY, categoryMargins?.top || 0)
      const extraBottom = Math.max(0, (categoryMargins?.bottom || 0) - axis.bottomH - bottomTitleH)
      axis = placeCategoryAxis(plotX, Math.max(MIN_PLOT, w - plotX - rightM), extraBottom)
    } else if (categoryMargins && !horizontal) {
      plotX = Math.max(plotX, categoryMargins.left)
      rightM = Math.max(rightM, categoryMargins.right)
      axis = placeCategoryAxis(plotX, Math.max(MIN_PLOT, w - plotX - rightM))
    }
    if (!horizontal) ownFacetMargins.bottom = axis.bottomH + bottomTitleH
    if (valueMargins && !horizontal) {
      plotY = Math.max(plotY, valueMargins.top)
      const extra = Math.max(0, valueMargins.bottom - axis.bottomH - bottomTitleH)
      axis.bottomH += extra
      axis.categoryLabels.forEach(label => {
        label.y -= extra
      })
    }
    const {
      plotW,
      catRange,
      cat,
      bandOf,
      bandStep,
      bandwidth,
      hoverStep,
      catPx,
      categoryLabels,
      bottomH,
      tickGrain,
      coordinateScale,
      timeScale,
    } = axis
    const plotH = Math.max(MIN_PLOT, horizontal ? axis.catExtent : h - plotY - bottomH - bottomTitleH)
    if (!horizontal && bottomTitleH)
      categoryLabels.forEach(label => {
        label.y -= bottomTitleH
      })
    const plot = { x: plotX, y: plotY, w: plotW, h: plotH }
    // The titles' row and the note band end where the labels' strip, or the
    // top axis' ticks, begin.
    const headBottom = plotY - labelStrip - topTickH
    // The most the strip past the plot's end can ever hold while the plot
    // keeps its minimum width: what the marks ask for beyond this cannot be
    // reserved, so on a card that narrow they print nothing there rather than
    // borrowing the margin and leaving the SVG. It does not depend on what
    // they asked for, so asking never moves the answer.
    const xEndRoomMax = Math.max(0, xEndLimit - plotX - MIN_PLOT)

    // Value scales over the plot, ticks placed beside it. A sliver past zero
    // ends at its data rather than on a tick (`niceWithStep`), so the marks
    // printing past it (`startRoom`) are given their pixels there, at most a
    // quarter of the plot, as a share of the axis.
    const valueRange = horizontal ? [plotX, plotX + plotW] : [plotY + plotH, plotY]
    const valueExtent = horizontal ? plotW : plotH
    const sliverRoom = Math.min(startRoom, valueExtent / 4)
    const padSliver = (domain, sliver) => {
      if (sliver !== 'low' || !sliverRoom) return domain
      return [domain[0] - (sliverRoom * (domain[1] - domain[0])) / (valueExtent - sliverRoom), domain[1]]
    }
    const yScale = valueScale(
      padSliver(leftNice.domain(), leftNice.sliver),
      axes.left?.reversed ? [...valueRange].reverse() : valueRange
    )
    const yRightScale = rightDom
      ? scaleLinear(padSliver(rightDom, rightSliver), axes.right?.reversed ? [...valueRange].reverse() : valueRange)
      : null
    let valueTicks = leftTicks.map((value, i) => {
      const px = yScale(value)
      const text = leftTexts[i]
      return horizontal
        ? {
            value,
            px,
            text,
            literal: !!axes.left?.ticks,
            lx: px,
            ly: plotY + plotH + 7,
            anchor: 'middle',
            baseline: 'hanging',
          }
        : {
            value,
            px,
            text,
            literal: !!axes.left?.ticks,
            lx: plotX - AXIS_GAP,
            ly: px,
            anchor: 'end',
            baseline: 'central',
          }
    })
    // Automatic ruler density follows the actual formatted labels. Keep the
    // scale and its endpoints fixed, including shared facet scales; changing
    // tick density must never move observations or change a common domain.
    const thinned = all => {
      if (all.length <= 2) return all
      const fits = ticks => {
        const ordered = [...ticks].sort((a, b) => a.px - b.px)
        return ordered.every(
          (tick, i) =>
            !i ||
            tick.px - measureText(tick.text, TICK_FONT) / 2 >=
              ordered[i - 1].px + measureText(ordered[i - 1].text, TICK_FONT) / 2 + TICK_LABEL_GAP
        )
      }
      let ticks = all
      for (let stride = 2; !fits(ticks) && stride < all.length; stride++)
        ticks = all.filter((_, i) => i % stride === 0 || i === all.length - 1)
      return ticks
    }
    if (horizontal && !axes.left?.ticks) valueTicks = thinned(valueTicks)
    // The right axis stands past whatever the marks print in the strip right
    // of the plot, so a combo's last values keep their own column. Its title
    // ends where the frame's tools begin, fitted to the row it has: a name
    // wider than the ticks below it would otherwise sit under them.
    const rightAxisX = plotX + plotW + AXIS_GAP + xEndRoom
    const titleEnd = w - toolsGutter - 2
    const titleText =
      hasRight && props.rightLabel && axes.right?.visible !== false
        ? fitLabel(props.rightLabel, Math.min(LABEL_MAX_W, Math.max(0, titleEnd - plotX)), TITLE_FONT)
        : ''
    // A row with room for nothing but the ellipsis carries no title at all.
    const rightTitle =
      titleText && titleText !== '…'
        ? {
            x: titleEnd,
            y: headBottom - noteBandH - 12,
            text: titleText,
            w: Math.ceil(measureText(titleText, TITLE_FONT)),
            h: AXIS_TITLE_H,
          }
        : null
    // A tick never shares a row with a reading. The right axis stands beside
    // the strip where the marks print their own numbers (a line's last value),
    // so a tick on one of those rows gives up its text: two numbers at one
    // height that disagree, "38%" beside "37.5%", are one number too many,
    // and the reading is the data while the tick is one rung of the ruler. Its
    // gridline stays, so the row is still there to be read against, and the
    // margin is measured from every tick above, so a dropped one never moves
    // the plot and the layout settles in one pass. An annotation's own label
    // takes a tick the same way, from where the placement pass put it
    // (`valueTickLabels`).
    const taken = namedRows()
    const sharesRow = px => taken.some(row => Math.abs(row - px) < TICK_ROW_H)
    // Over a horizontal plot the second axis' ticks stand in the row above
    // it, centred on their values and thinned the way the first axis' are.
    let rightTickGeom = yRightScale
      ? rightTicks.map((value, i) => {
          const px = yRightScale(value)
          return horizontal
            ? {
                value,
                px,
                text: rightTexts[i],
                literal: !!axes.right?.ticks,
                lx: px,
                ly: plotY - 7 - lineBox(type.size.tick) / 2,
                anchor: 'middle',
                baseline: 'central',
              }
            : {
                value,
                px,
                text: !axes.right?.ticks && sharesRow(px) ? '' : rightTexts[i],
                literal: !!axes.right?.ticks,
                lx: rightAxisX,
                ly: px,
                anchor: 'start',
                baseline: 'central',
              }
        })
      : null
    if (horizontal && rightTickGeom && !axes.right?.ticks) rightTickGeom = thinned(rightTickGeom)
    const [l0, l1] = yScale.domain()
    // The zero line is the left axis', the baseline its bars stand on, so
    // an unread left axis draws none.
    const zeroPx =
      hasLeft && axes.left?.visible !== false && axes.left?.zeroLine !== false && l0 <= 0 && l1 >= 0 ? yScale(0) : null
    // The gridlines stand on the left axis' ticks; with no left axis they
    // stand on the right's, so the marks still have rows to be read against.
    const gridAxis = hasLeft ? axes.left : axes.right
    const gridPx =
      gridAxis?.visible === false || gridAxis?.grid === false
        ? []
        : (hasLeft ? valueTicks : (rightTickGeom ?? [])).map(t => t.px)

    // Every series with its pixels: `c` along the category axis, `v` (and the
    // stack's `v0`/`v1`, or the zero baseline for bars) along the value axis,
    // `px`/`py` where the point sits on screen.
    const globalIndex = new Map(props.xs.map((x, i) => [String(x), i]))
    const sourceX = value => {
      if (numericAxis.value) return coordinateScale(savedCoordinateNumber(value))
      if (props.timeX) return cat(typeof value === 'number' ? value : parseTime(value))
      const index =
        typeof value === 'object' && Number.isFinite(value?.categoryIndex)
          ? value.categoryIndex
          : globalIndex.get(String(value))
      return index == null || !xs.length ? null : cat(xs[0]) + (index - i0) * bandStep * (reversedCategories ? -1 : 1)
    }
    const series = windowed.map(s => {
      // A right-axis series that reported nothing has no right axis to read;
      // every point of it is null anyway, so it falls back to the left scale.
      const vs = (s.axis === 'right' ? yRightScale : null) ?? yScale
      const base = vs(0) ?? vs(vs.domain()[0])
      return {
        ...s,
        color: colorOf.value.get(s.key),
        sourcePoints: s.savedStyle?.xOrder
          ? s.sourcePoints?.map(p => {
              const c = sourceX(p.x),
                v = p.y == null ? null : vs(p.y)
              return {
                ...p,
                c,
                v0: base,
                v1: v,
                px: horizontal ? v : c,
                py: horizontal ? c : v,
                clipped:
                  c < catRange[0] ||
                  c > catRange[1] ||
                  (fixedClip.value && (v < Math.min(...valueRange) || v > Math.max(...valueRange))),
              }
            })
          : null,
        points: s.points.map((p, i) => {
          const c = catPx[i]
          const v = p.y == null ? null : vs(p.observations ? p.y1 : p.y)
          const v0 = p.y0 == null ? (v == null ? null : base) : vs(p.y0)
          const v1 = p.y1 == null ? v : vs(p.y1)
          const lo = Math.min(...valueRange),
            hi = Math.max(...valueRange)
          const outsideCoordinate =
            continuousViewport.value &&
            (s.kind === 'bar'
              ? c + bandwidth / 2 < catRange[0] || c - bandwidth / 2 > catRange[1]
              : c < catRange[0] || c > catRange[1])
          const clipped =
            outsideCoordinate ||
            (fixedClip.value && (s.kind === 'bar' ? Math.max(v0, v1) < lo || Math.min(v0, v1) > hi : v < lo || v > hi))
          return {
            ...p,
            c,
            v,
            v0,
            v1,
            clipped,
            px: horizontal ? v : c,
            py: horizontal ? c : v,
            ...(p.observations
              ? {
                  observations: p.observations.map(observation => ({
                    ...observation,
                    c,
                    v0: observation.y0 == null ? null : vs(observation.y0),
                    v1: observation.y1 == null ? null : vs(observation.y1),
                  })),
                }
              : {}),
          }
        }),
      }
    })

    // Where the marks have ink, per category one interval along the value
    // axis for each series: a bar's whole body, a line's segment through its
    // point (to the midpoint of each neighbour, which is the half of each
    // segment that lies in this band) with the marker's own radius around it,
    // and an error whisker, drawn over its bar on the left axis and never on a
    // stack. An annotation's label may cover another label's whitespace; it
    // may never cover one of these, and this is what `hitsInk` asks
    // (`annotationPlacement.js`). Each series keeps its own interval, so the
    // air between two lines is air: one interval per category spanning every
    // series had a target between them nowhere clear to stand.
    const interval = unref(intervals)
    const whiskersOf = key =>
      interval && interval.mode !== 'band' && !stacked.value ? interval.bounds?.get(key) : null
    const ink = xs.map(() => [])
    let sourceInkBudget = 50000
    for (const s of series) {
      const own = xs.map(() => null)
      const take = (i, lo, hi, half) => {
        const was = own[i]
        own[i] = was ? [Math.min(was[0], lo), Math.max(was[1], hi), Math.max(was[2], half)] : [lo, hi, half]
      }
      if (sourceInkBudget >= 0 && s.sourcePoints && s.savedStyle.mode !== 'markers') {
        savedInk: for (const run of savedLineRuns(s.sourcePoints, s.savedStyle)) {
          for (let j = 1; j < run.length; j++) {
            const a = s.sourcePoints[run[j - 1]],
              b = s.sourcePoints[run[j]]
            const start = Math.min(a.c, b.c),
              end = Math.max(a.c, b.c)
            // Reserve the whole segment envelope for steps and backtracking
            // too. A label must not hide a connection across an absent x.
            const vals =
              s.savedStyle.shape === 'spline' ? valueRange : [a.v1, b.v1, ...(s.kind === 'area' ? [a.v0, b.v0] : [])]
            const lo = Math.min(...vals) - MARK_INK_PAD,
              hi = Math.max(...vals) + MARK_INK_PAD
            const ends = [nearestIndex(catPx, start), nearestIndex(catPx, end)]
            const first = Math.max(0, Math.min(...ends) - 1)
            const last = Math.min(catPx.length - 1, Math.max(...ends) + 1)
            sourceInkBudget -= last - first + 1
            if (sourceInkBudget < 0) {
              // Pathological backtracking can cover every category repeatedly.
              // Reserve the plot conservatively instead of doing quadratic work.
              const whole = Math.max(bandStep, ...catPx.slice(1).map((c, i) => c - catPx[i])) / 2
              xs.forEach((_, i) => take(i, Math.min(...valueRange), Math.max(...valueRange), whole))
              break savedInk
            }
            for (let i = first; i <= last; i++) {
              const c = catPx[i]
              const half = Math.max(
                bandStep / 2,
                Math.abs(c - (catPx[i - 1] ?? c)) / 2,
                Math.abs((catPx[i + 1] ?? c) - c) / 2
              )
              if (c + half < start || c - half > end) continue
              take(i, lo, hi, half)
            }
          }
        }
      }
      // A bar and an area fill their band's own width, which is narrower than
      // its step; a line's segments run all the way to its neighbours, so
      // theirs is the whole step. That difference is the air above the first
      // bar of a horizontal chart, which is the only place a label there can
      // stand.
      const solid = s.kind === 'bar' || s.kind === 'area'
      const halfCat = (solid ? bandwidth : bandStep) / 2
      const whiskers = whiskersOf(s.key)
      s.points.forEach((p, i) => {
        if (p.v == null) return
        let lo = p.v
        let hi = p.v
        if (solid) {
          const a = p.v0 ?? p.v
          const b = p.v1 ?? p.v
          lo = Math.min(a, b)
          hi = Math.max(a, b)
        } else {
          for (const n of s.savedStyle ? [] : [s.points[i - 1], s.points[i + 1]]) {
            if (!n || n.v == null) continue
            const mid = (p.v + n.v) / 2
            lo = Math.min(lo, mid)
            hi = Math.max(hi, mid)
          }
          const pointInk = Math.max(
            MARK_INK_PAD,
            markerInkRadius(s.savedStyle?.markerSymbol, (s.savedStyle?.size || 0) / 2) +
              (s.savedStyle?.markerStroke?.width || 0) / 2
          )
          lo -= pointInk
          hi += pointInk
        }
        const whisker = whiskers?.get(p.x)
        const ends = whisker ? [yScale(whisker.lower), yScale(whisker.upper)].filter(Number.isFinite) : []
        if (ends.length) {
          lo = Math.min(lo, ...ends)
          hi = Math.max(hi, ...ends)
        }
        take(i, lo, hi, halfCat)
      })
      own.forEach((span, i) => span && ink[i].push(span))
    }

    // Scales for annotations, by data value; a value outside the zoom returns
    // null, or the nearest edge when asked to clamp.
    const resolveCat = (value, clamp) => {
      if (numericAxis.value) {
        const number = savedCoordinateNumber(value),
          [min, max] = coordinateScale.domain()
        if (number == null) return null
        return number >= min && number <= max ? number : clamp ? Math.max(min, Math.min(max, number)) : null
      }
      if (props.timeX) {
        const t = typeof value === 'number' ? value : parseTime(value)
        if (t == null) return null
        const [lo, hi] = timeScale.domain()
        if (t >= lo && t <= hi) return t
        return clamp ? Math.max(lo, Math.min(hi, t)) : null
      }
      const gi = globalIndex.get(String(value))
      if (gi == null) return null
      if (gi >= i0 && gi <= i1) return props.xs[gi]
      return clamp ? props.xs[Math.max(i0, Math.min(i1, gi))] : null
    }
    const x = (value, { clamp = false } = {}) => {
      const resolved = resolveCat(value, clamp)
      return resolved == null ? null : cat(resolved)
    }
    const xBand = (value, { clamp = false } = {}) => {
      const resolved = resolveCat(value, clamp)
      return resolved == null ? null : bandOf(resolved)
    }
    // Where one series was actually drawn along the category axis. Grouped
    // bars sit side by side in their category's band, so the band's centre is
    // the seam between two of them and not either: an annotation that names a
    // series (`of`) pins to that series' own lane. A stack, a single series
    // and every line share the band's centre, which is where they are drawn.
    const lanes = barSeriesLanes(series, {
      bandwidth,
      bandStep,
      stacked: stacked.value,
      overlay: unref(savedFigure)?.barMode === 'overlay',
      axisGroups: unref(savedFigure)?.barLanes === 'axis',
    })
    const seriesX = (key, value, opts) => {
      const c = x(value, opts)
      if (c == null) return null
      return c + (lanes.get(key)?.offset || 0)
    }
    // The band that series' own mark stands in, `seriesX` with the width it
    // was drawn at, for an annotation that outlines a mark rather than
    // pointing at it. Only grouped bars split their band; everything else
    // fills it, and there the answer is the category's band itself.
    const seriesBand = (key, value, opts) => {
      const band = xBand(value, opts)
      const lane = lanes.get(key)
      if (!band || !lane?.grouped) return band
      const centre = seriesX(key, value, opts)
      return centre == null ? band : { x: centre - lane.thick / 2, w: lane.thick }
    }
    const y = v => yScale(v)
    const yRight = yRightScale ? v => yRightScale(v) : undefined

    // Points notes are pinned to, as indexes into the categories in view.
    // A pin carries the axis it was read on, so a note on the right axis
    // never takes a bar's label away from the bar beneath it.
    const pins = []
    for (const extent of extents.values()) {
      const pin = extent?.pin
      if (!pin || !Number.isFinite(pin.y)) continue
      const xi = xs.indexOf(resolveCat(pin.x, false))
      if (xi >= 0) pins.push({ xi, y: pin.y, axis: pin.axis === 'right' ? 'right' : 'left' })
    }

    const axisTitles = []
    const addTitle = (key, full, x, y, available, anchor) => {
      if (full) axisTitles.push({ key, full, x, y, anchor, text: fitLabel(full, available, TITLE_FONT) })
    }
    addTitle(
      'left',
      horizontal ? categoryTitle : leftTitle,
      0,
      headBottom - noteBandH - 12 - (separateTitleRows ? AXIS_TITLE_H : 0),
      separateTitleRows ? titleEnd : titleEnd / (hasRight ? 2 : 1),
      'start'
    )
    addTitle('bottom', horizontal ? leftTitle : categoryTitle, plotX + plotW / 2, h - 2, plotW, 'middle')
    return {
      height: h + keyHeight,
      minHeight,
      colorKey,
      colorKeyY: h,
      axisTitles,
      partialRangeInvalid,
      pins,
      ink,
      plot,
      ownFacetMargins,
      rightAxisX,
      rightTitle,
      xEndRoomMax,
      horizontal,
      noteBand: noteBandH ? { y: headBottom - noteBandH, h: noteBandH } : null,
      xs,
      catPx,
      bandStep,
      bandwidth,
      hoverStep,
      hasBars: barsInView,
      indexAt: pos => (xs.length ? nearestIndex(catPx, pos) : null),
      catRange,
      valueTicks,
      rightTicks: rightTickGeom,
      gridPx,
      zeroPx,
      series,
      leftFmt,
      rightFmt,
      leftOpts,
      rightOpts,
      tickGrain,
      categoryLabels,
      x,
      sourceX,
      coordinateScale,
      timeScale,
      xBand,
      seriesX,
      seriesBand,
      y,
      yRight,
    }
  })

  if (facet?.setMargins) {
    watch(
      () => layout.value?.ownFacetMargins,
      value => {
        if (value) facet.setMargins(value)
      },
      { flush: 'post' }
    )
    onBeforeUnmount(() => facet.setMargins(null))
  }

  // Long literal units can consume a narrow chart despite valid source values.
  // Retain the saved renderer when the measured ruler leaves no readable plot.
  let reportedAxisOverflow = false
  watch(
    [layout, width],
    async ([geometry, frameWidth]) => {
      if (!savedAxes.value.left || !geometry || !frameWidth || reportedAxisOverflow) return
      if (geometry.partialRangeInvalid) {
        reportedAxisOverflow = true
        quality?.unsupported({
          code: 'axis.partial_range',
          path:
            geometry.partialRangeInvalid === 'right'
              ? geometry.horizontal
                ? 'layout.xaxis2.range'
                : 'layout.yaxis2.range'
              : geometry.horizontal
                ? 'layout.xaxis.range'
                : 'layout.yaxis.range',
          message: 'The automatic endpoint cannot preserve this authored viewport. Plotly retained.',
        })
        return
      }
      const overflows = ticks =>
        ticks.some(tick => {
          if (!tick.text) return false
          const size = measureText(tick.text, chartText.value.font.tick)
          const start = tick.lx - (tick.anchor === 'end' ? size : tick.anchor === 'middle' ? size / 2 : 0)
          return start < -1 || start + size > frameWidth + 1
        })
      const crowded = ticks => {
        const labels = ticks
          .filter(tick => tick.text && (tick.literal || geometry.horizontal))
          .sort((a, b) => a.px - b.px)
        return labels.some(
          (tick, i) =>
            i &&
            (geometry.horizontal
              ? tick.px - measureText(tick.text, chartText.value.font.tick) / 2 <
                labels[i - 1].px + measureText(labels[i - 1].text, chartText.value.font.tick) / 2 + TICK_LABEL_GAP
              : tick.px - labels[i - 1].px < lineBox(chartText.value.size.lastValue))
        )
      }
      const left = overflows(geometry.valueTicks) || crowded(geometry.valueTicks)
      const right = overflows(geometry.rightTicks || []) || crowded(geometry.rightTicks || [])
      const coordinateLabels =
        (numericAxis.value || savedAxes.value.category?.ticks) && categoryNamesShown.value
          ? geometry.categoryLabels
          : []
      const boxes = coordinateLabels
        .map(label => {
          // A label is checked in the type it prints in: a numeric axis' ticks in the ticks'.
          const role = label.tick ? 'tick' : 'label'
          const size = chartText.value.size[role]
          if (geometry.horizontal) return { center: label.y, half: lineBox(size) / 2, text: label.text }
          // Turned names are parallel runs: the air between two is their step
          // read through the angle, so they need the planner's step apart.
          if (label.rotate) return { center: label.x, step: turnedStep(size), text: label.text }
          return { center: label.x, half: measureText(label.text, chartText.value.font[role]) / 2, text: label.text }
        })
        .sort((a, b) => a.center - b.center)
      // Ticks the author kept straight need only a space between them, as
      // words do; the kit keeps a ruler's air between the ones it places.
      const air =
        !geometry.horizontal && savedAxes.value.category?.straight
          ? measureText(' ', chartText.value.font.label)
          : TICK_LABEL_GAP
      // Names that read alike even cut in their middles name no row or band
      // a reader can find: Plotly prints them in full.
      const category =
        (categoryNamesShown.value && alikeTexts(geometry.categoryLabels).size > 0) ||
        coordinateLabels.some(label => label.literal && label.text !== label.full) ||
        overflows(coordinateLabels.filter(label => !label.rotate).map(label => ({ ...label, lx: label.x }))) ||
        boxes.some(
          (box, i) =>
            i &&
            (box.text === boxes[i - 1].text ||
              (box.step
                ? box.center - boxes[i - 1].center < box.step
                : box.center - box.half < boxes[i - 1].center + boxes[i - 1].half + air))
        )
      const plot = geometry.plot
      const cramped = plot.x < 0 || plot.x + plot.w > frameWidth + 1 || plot.w < Math.min(120, frameWidth * 0.4)
      if (!left && !right && !category && !cramped) return
      if (facet) {
        // Ancestor and child ResizeObservers can report separate grid states.
        // Check the same geometry after that frame, retaining real overflow.
        await new Promise(resolve => requestAnimationFrame(resolve))
        if (!host.value || geometry !== layout.value || frameWidth !== width.value) return
      }
      reportedAxisOverflow = true
      quality?.unsupported({
        code: 'axis.labels_overflow',
        path: category
          ? geometry.horizontal
            ? 'layout.yaxis'
            : 'layout.xaxis'
          : right
            ? geometry.horizontal
              ? 'layout.xaxis2'
              : 'layout.yaxis2'
            : geometry.horizontal
              ? 'layout.xaxis'
              : 'layout.yaxis',
        message: 'The authored numeric axes do not fit this viewport. Plotly retained.',
      })
    },
    { flush: 'post' }
  )

  const message = computed(() => {
    if (
      props.xs.length &&
      props.series.length &&
      props.xs.length * props.series.length > (hasBars.value ? MAX_BARS : MAX_POINTS)
    ) {
      const unit = props.timeX ? 'periods' : 'categories'
      const limit = hasBars.value
        ? `${MAX_BARS.toLocaleString('en-US')} bars`
        : `${MAX_POINTS.toLocaleString('en-US')} points`
      return `Too dense to read: ${props.xs.length} ${unit} by ${props.series.length} series. Aggregate to fewer than ${limit}.`
    }
    if (props.xs.length && noValues.value) {
      const names = visible.value.map(s => s.name).join(', ')
      return `Nothing to draw: every value is empty (${names}).`
    }
    return props.emptyMessage || 'Nothing to draw: the query returned no rows.'
  })

  const ariaLabel = computed(() => {
    const unit = props.timeX ? 'periods' : 'categories'
    // A tail set aside is part of what the chart is, so it is read out too.
    const aside = props.collapsed ? `, ${props.collapsed.count} more not drawn` : ''
    // So is a label the placement pass could not fit, or one the marks left to
    // the reading at its point: the count is the sighted reader's evidence,
    // and this is the same evidence.
    const unplaced = [unplacedPhrase(placement.value.shed.length), leftOutPhrase(undrawnWords().length)]
      .filter(Boolean)
      .map(phrase => `, ${phrase}`)
      .join('')
    // Every chart says how to read it; one with a drill also says how to open it.
    const detail = props.tooltipExtension || props.selectHandler ? `; Enter: ${detailLabel.value}` : ''
    return `${props.name}: ${props.series.length} series over ${props.xs.length} ${unit}${aside}${unplaced}. Arrow keys explore ${unit}${detail}`
  })

  const detailLabel = computed(() => props.drillLabel || props.tooltipExtension?.drillLabel || 'View details')

  // What the marks draw from. Hover is deliberately absent, so moving the
  // pointer never re-diffs the marks; legend emphasis (a series key) is rare
  // enough to.
  const marksProps = computed(() => {
    const g = layout.value
    if (!g) return {}
    return {
      plot: g.plot,
      clipPath: fixedClip.value ? `url(#${plotClipId})` : undefined,
      markClipPath: markClips.value.length ? `url(#${markClipId})` : undefined,
      bounds: { x: 0, y: 0, w: width.value, h: g.colorKeyY },
      xEndRoomMax: g.xEndRoomMax,
      xs: g.xs,
      timeX: props.timeX,
      horizontal: g.horizontal,
      series: g.series,
      bandStep: g.bandStep,
      bandwidth: g.bandwidth,
      x: g.x,
      xBand: g.xBand,
      y: g.y,
      yRight: g.yRight,
      zeroPx: g.zeroPx,
      stacked: stacked.value,
      percent: props.percent,
      fmt: g.leftFmt,
      currency: props.currency,
      rightFmt: g.rightFmt,
      rightCurrency: props.rightCurrency || props.currency,
      separators: readingStyle.value.separators,
      locale: readingStyle.value.locale,
      showValues: props.showValues,
      pins: g.pins,
      // A hidden series has no bars to keep: hovering its legend item dims nothing.
      emphasis:
        emphasis.value != null && !hiddenSet.value.has(emphasis.value)
          ? emphasis.value
          : pinned.value
            ? (hover.value?.seriesKey ?? null)
            : null,
      zoomed: !!zoom.value,
    }
  })

  // The ink a box lies on: which of the marks it would cover, and how far
  // that ink reaches along each axis. Every annotation's label may lie over
  // another label's whitespace; over the ink of a bar or a line it may not, so
  // a candidate that said it would be inside the plot is tested against the
  // interval the marks cover in each band it spans (`layout.ink`), and the
  // reach is what tells the placement pass where the clear air begins.
  function inkUnder(box) {
    const g = layout.value
    if (!g?.ink?.length) return null
    const { plot, horizontal, catPx, bandStep, ink } = g
    if (box.x + box.w <= plot.x || box.x >= plot.x + plot.w) return null
    if (box.y + box.h <= plot.y || box.y >= plot.y + plot.h) return null
    const [c0, c1] = horizontal ? [box.y, box.y + box.h] : [box.x, box.x + box.w]
    const [v0, v1] = horizontal ? [box.x, box.x + box.w] : [box.y, box.y + box.h]
    let value = null
    let cat = null
    for (let i = 0; i < catPx.length; i += 1) {
      const c = catPx[i]
      for (const span of ink[i] || []) {
        const half = span[2] ?? bandStep / 2
        if (c + half <= c0 || c - half >= c1) continue
        if (span[0] >= v1 || v0 >= span[1]) continue
        value = value ? [Math.min(value[0], span[0]), Math.max(value[1], span[1])] : [span[0], span[1]]
        cat = cat ? [Math.min(cat[0], c - half), Math.max(cat[1], c + half)] : [c - half, c + half]
      }
    }
    if (!value) return null
    const valueAxis = horizontal ? 'x' : 'y'
    return { valueAxis, value, cat }
  }
  const hitsInk = box => !!inkUnder(box)
  // Where the ink a box sits on ends, along the axis the box may move: the
  // near side of the clear air, so a reading beside a bracket steps past the
  // bars rather than searching for a gap it has no way to find.
  function inkReach(box, axis) {
    const under = inkUnder(box)
    if (!under) return null
    const span = axis === under.valueAxis ? under.value : under.cat
    return span ? { lo: span[0], hi: span[1] } : null
  }

  // The box an axis' own words fill: a value tick's text, and a category's
  // name, straight, wrapped or turned.
  function tickBox(t) {
    const type = chartText.value
    const w = measureText(t.text, type.font.tick)
    const h = lineBox(type.size.lastValue)
    const x = t.anchor === 'middle' ? t.lx - w / 2 : t.anchor === 'start' ? t.lx : t.lx - w
    return { x, y: t.baseline === 'hanging' ? t.ly : t.ly - h / 2, w, h }
  }
  function nameBox(l) {
    const type = chartText.value
    if (l.rotate) return turnedBox(l.x, l.y, measureText(l.text, type.font.label), type.size.label)
    // A wrapped name is the box of its lines: its widest, as many as it has.
    const lines = l.lines || [l.text]
    const w = Math.max(...lines.map(line => measureText(line, type.font.label)))
    const h = lineBox(type.size.label) * lines.length
    const x = l.anchor === 'middle' ? l.x - w / 2 : l.anchor === 'start' ? l.x : l.x - w
    return { x, y: l.baseline === 'hanging' ? l.y : l.y - h / 2, w, h }
  }

  // Every label the annotations want to draw, and the boxes the marks have
  // already taken for their own readings. One pass over both decides where
  // each label goes and what has nowhere to go (`useAnnotationLayout`);
  // nothing there ever reaches the layout, which is why the two registries
  // settle instead of chasing each other. The shell adds what only it knows:
  // the colour key, the frame's tools in their gutter at the top right (a
  // label that slid under them would be unreadable and unclickable both),
  // the right axis' name on its own row above the plot (the row a note's band
  // offers), the ink of its marks, and its axes' words, which the count of
  // what had no room keeps off wherever it can (`axisWords`).
  const { placement, shedMark, claims } = useAnnotationLayout(() => {
    const g = layout.value
    if (!g) return null
    const reserved = []
    if (g.colorKey) reserved.push({ x: 0, y: g.colorKeyY, w: width.value, h: g.colorKey.height })
    if (inlineTools.value) reserved.push({ x: width.value - TOOLS_GUTTER, y: 0, w: TOOLS_GUTTER, h: TOOLS_GUTTER })
    if (g.rightTitle) {
      const { x, y, w, h } = g.rightTitle
      reserved.push({ x: x - w, y: y - h, w, h })
    }
    return {
      bounds: { x: 0, y: 0, w: width.value, h: g.height },
      reserved,
      hitsInk,
      inkReach,
      plot: g.plot,
      noteBand: g.noteBand,
      right: inlineTools.value ? width.value - TOOLS_GUTTER : width.value,
      type: chartText.value,
      axisText: () =>
        [...(g.valueTicks ?? []), ...(g.rightTicks ?? [])]
          .filter(t => t.text)
          .map(tickBox)
          .concat((g.categoryLabels ?? []).map(nameBox)),
    }
  }, undrawnWords)

  // What an axis' words give up their place to. An annotation's own label
  // that covers them takes it, unless the author set them (`literal`). The
  // count, which stands over the axis only where it has nowhere else, hides
  // the words it stands on (`underCount`): an image drops the count for a
  // caption and shows them again (`exportComposition`).
  const axisWords = (list, boxOf) => {
    const boxes = placement.value.boxes
    const count = shedMark.value
    if (!boxes.length && !count) return list
    return list.flatMap(item => {
      const box = boxOf(item)
      if (!item.literal && boxes.some(b => overlaps(box, b))) return []
      return count && overlaps(box, count) ? [{ ...item, underCount: true }] : [item]
    })
  }
  // The ticks that kept their text. One whose row a reading has already named
  // has none, and neither has one an annotation's own label covers: two
  // numbers at one height that disagree are one number too many. It is read
  // from where the labels **ended up**, so a pill the placement pass moved
  // takes the tick it actually stands on rather than the one it asked for.
  const tickLabels = ticks => {
    if (!layout.value) return []
    const kept = ticks.filter(t => t.text)
    return axisWords(kept, tickBox)
  }
  // The same rule along the category axis: a calendar tick or a category name
  // an annotation's own label covers gives its text up, because two readings
  // at one place are one too many and the reading is the data. A **turned**
  // name is the box its run fills.
  const categoryLabels = computed(() => axisWords(layout.value?.categoryLabels ?? [], nameBox))
  const valueTickLabels = computed(() => tickLabels(layout.value?.valueTicks ?? []))
  const rightTickLabels = computed(() => tickLabels(layout.value?.rightTicks ?? []))

  // A gridline gives way to an annotation label's words, as a category's rule
  // does to its own pill: a line through a label's text reads as a strike
  // through it. It is cut at the words, not at the capsule around them, so a
  // gridline that only passes a label's padding runs on. A reading, the marks'
  // own or a saved figure's, is the data the gridline measures and is not cut.
  const labelTexts = computed(() => placement.value.annotations.map(labelText))
  const gridLine = px => {
    const g = layout.value
    const line = g.horizontal
      ? { x1: px, x2: px, y1: g.plot.y, y2: g.plot.y + g.plot.h }
      : { x1: g.plot.x, x2: g.plot.x + g.plot.w, y1: px, y2: px }
    return cutLine(line, labelTexts.value)
  }

  // Passive geometry for Dot's signed draft verifier. The verifier moves a
  // real pointer to these coordinates and reads the resulting viewer UI.
  function selectionSeriesKeys(selectedKey, g) {
    return selectedKey === OTHER_KEY && g.series.find(series => series.key === selectedKey)?.other
      ? tailSeries.value.map(keyOf)
      : selectedKey == null
        ? null
        : [selectedKey]
  }
  const verifyInteractions = useChartProbe()
  const probePoints = computed(() => {
    if (!verifyInteractions.value) return null
    const g = layout.value
    if (!g) return null
    const points = []
    for (let xi = 0; xi < g.xs.length && points.length < 60; xi += 1) {
      const xValue = g.xs[xi]
      const s = g.series.find(series => series.savedStyle?.hover !== false && visibleReadingPoints(series, xi).length)
      if (!s) continue
      const point = visibleReadingPoints(s, xi)[0]
      const band = s.kind === 'bar' ? g.seriesBand(s.key, xValue) : null
      const cat = band ? band.x + band.w / 2 : g.catPx[xi]
      // Stay just inside the segment's outer end. A rich preview anchored at
      // that end can cover the middle of a bar after hover.
      const value =
        s.kind === 'bar'
          ? point.v1 + Math.sign(point.v0 - point.v1) * Math.min(6, Math.abs(point.v0 - point.v1) / 2)
          : s.kind === 'area'
            ? (point.v0 + point.v1) / 2
            : g.horizontal
              ? point.px
              : point.py
      if (!Number.isFinite(cat) || !Number.isFinite(value)) continue
      points.push({
        key: String(xi),
        label: `${categoryText(xValue, true)} · ${s.name}`,
        x: g.horizontal ? value : cat,
        y: g.horizontal ? cat : value,
        context: probeSelection(
          buildDrillSelection({
            ...props.drillContext,
            x: xValue,
            timeX: props.timeX,
            xGrain: props.timeX ? props.xGrain || g.tickGrain : null,
            selectedKey: s.key,
            seriesKeys: selectionSeriesKeys(s.key, g),
          })
        ),
      })
    }
    return probeData(points, !!(props.tooltipExtension || props.selectHandler), g.xs.length)
  })

  const hoverBand = computed(() => {
    const g = layout.value
    const hv = hover.value
    if (!g || !hv || !g.hasBars) return null
    const c = g.catPx[hv.xi]
    const half = g.hoverStep / 2
    return g.horizontal
      ? { x: g.plot.x, y: c - half, width: g.plot.w, height: g.hoverStep }
      : { x: c - half, y: g.plot.y, width: g.hoverStep, height: g.plot.h }
  })

  const hoverLine = computed(() => {
    const g = layout.value
    const hv = hover.value
    if (!g || !hv || g.hasBars) return null
    const c = g.catPx[hv.xi]
    return g.horizontal
      ? { x1: g.plot.x, x2: g.plot.x + g.plot.w, y1: c, y2: c }
      : { x1: c, x2: c, y1: g.plot.y, y2: g.plot.y + g.plot.h }
  })

  // The series that asked for a dot at the hovered x (lines without markers),
  // each on its own top edge: `v1` is the stack's top, or the value itself.
  // A stack top that is missing a series beneath it is not a height anybody
  // can read, so the marks break there and the dot stays away too.
  const hoverDots = computed(() => {
    const g = layout.value
    const hv = hover.value
    if (!g || !hv) return null
    const wanted = new Set([...hoverDotKeys.values()].flat())
    if (!wanted.size) return null
    const dots = []
    for (const s of g.series) {
      if (!wanted.has(s.key)) continue
      for (const [i, p] of readingPoints(s, hv.xi).entries()) {
        if (!p || p.y == null || p.v1 == null || p.c == null || p.partial || p.clipped) continue
        dots.push({ key: `${s.key}-${i}`, x: g.horizontal ? p.v1 : p.c, y: g.horizontal ? p.c : p.v1, color: s.color })
      }
    }
    return dots.length ? dots : null
  })

  // What happened at a period, from the markers a `<markers>` annotation read
  // off its own dataset and registered here. A pill above the plot may have
  // folded several of them into one label and a count; this is where the
  // reader gets at what it folded, beside that period's own values. Indexes
  // are into the whole chart's categories, so a zoom does not move them.
  const markersAt = xi => {
    const gi = view.value.i0 + xi
    const said = []
    for (const extent of extents.values()) {
      for (const pin of extent?.markers ?? []) {
        if (gi >= pin.from && gi <= pin.to) said.push(...pin.items)
      }
    }
    return said
  }

  const intervalLabel = computed(() => unref(intervals)?.label || '')
  const boundedIntervalSeries = computed(() => {
    const bounded = new Set()
    for (const [key, points] of unref(intervals)?.bounds || []) if ([...points.values()].some(Boolean)) bounded.add(key)
    return bounded
  })

  const { download: exportChart } = useFigureExport(host, () => {
    const visibleLegend = axisLegend.value ? [] : legendItems.value.filter(item => !hidden.value.includes(item.key))
    const captions = [intervalLabel.value]
    // A swatch cannot explain an undrawn tail. Preserve the full disclosure
    // even when the interactive legend has been explicitly switched off.
    if (props.collapsed) {
      const peak = collapsedInView.value?.peak
      captions.push(
        `${props.collapsed.count} series not drawn. Largest: ${props.collapsed.members.join(', ')}.` +
          (peak ? ` Largest value not drawn: ${preciseValueLabel(peak.y, tailOpts.value)} (${peak.name}).` : '')
      )
    }
    const other = props.series.find(series => series.other)
    if (other)
      captions.push(
        `${other.count} series ${hidden.value.includes(keyOf(other)) ? 'hidden in' : 'combined into'} ${other.name}.`
      )
    captions.push(
      ...visibleLegend.filter(item => !item.color && item.key !== OTHER_KEY).map(item => item.title || item.name)
    )
    return {
      name: props.name,
      legend: visibleLegend.filter(item => item.color),
      captions: captions.filter(Boolean),
    }
  })
  // A series' interval at one category, as `ChartInterval` draws it: on the
  // left scale, and never on a stack.
  const intervalAt = (key, x) =>
    stacked.value || !boundedIntervalSeries.value.has(key) ? null : unref(intervals).bounds.get(key)?.get(x) || null
  function intervalMembers(key, x, opts, axis = 'left') {
    if (stacked.value || !boundedIntervalSeries.value.has(key)) return null
    const reported = unref(intervals)
    const b = intervalAt(key, x)
    const descriptor = savedAxes.value[axis]?.literalUnits ? savedAxes.value[axis].number : null
    const reading = value =>
      descriptor
        ? savedNumberLabel(value, { ...descriptor, format: null }, () => String(value))
        : preciseValueLabel(value, opts)
    return [
      {
        name: reported.label,
        value: b ? `${reading(b.lower)} – ${reading(b.upper)}` : 'no interval',
      },
    ]
  }
  // The box the marks at one category are drawn in, which the card that
  // reads them stands beside rather than on: a bar's lane from its end to its
  // baseline, a line's or an area's edge at its point (an area's fill runs
  // through every period, so no side of it is clear). `v0`/`v1` are where the
  // marks are *drawn*, never `v`, the value read on the axis: on a 100%
  // stack that axis is in shares while `p.y` is still the raw euro. A
  // series' interval at that category is one of its marks too, and its
  // upper whisker reaches past the bar's end, where the card would stand.
  function markBox(g, xi, series) {
    let c0 = Infinity,
      c1 = -Infinity,
      v0 = Infinity,
      v1 = -Infinity
    for (const s of series) {
      const lane = s.kind === 'bar' ? g.seriesBand(s.key, g.xs[xi]) : null
      const bound = intervalAt(s.key, g.xs[xi])
      for (const p of visibleReadingPoints(s, xi)) {
        const ends = lane ? [p.v0, p.v1] : [p.v1]
        if (bound) ends.push(g.y(bound.lower), g.y(bound.upper))
        for (const v of ends) {
          if (v == null) continue
          v0 = Math.min(v0, v)
          v1 = Math.max(v1, v)
        }
        c0 = Math.min(c0, lane ? lane.x : p.c)
        c1 = Math.max(c1, lane ? lane.x + lane.w : p.c)
      }
    }
    if (!Number.isFinite(v0) || !Number.isFinite(c0)) return null
    return g.horizontal ? { x: v0, y: c0, w: v1 - v0, h: c1 - c0 } : { x: c0, y: v0, w: c1 - c0, h: v1 - v0 }
  }
  // A saved reading's lines as the card lays them out. Its category and
  // series lines are the card's own title and row name. Express's line for
  // the measure is the row's value, read as the kit reads it unless the
  // author fixed its format, and each other Express field (`orders=95`) is a
  // name and value under the row. Every other line stays as authored.
  function savedReadingRow(lines, roles, y, opts) {
    const row = { value: '', authored: [], fields: [] }
    lines?.forEach((line, i) => {
      const role = roles?.[i]
      const at = line.indexOf('=')
      if (role === 'value') row.value = y == null ? line.slice(at + 1) : preciseValueLabel(y, opts)
      else if (role === 'value-text') row.value = line.slice(at + 1)
      else if (role === 'field') row.fields.push({ name: line.slice(0, at), value: line.slice(at + 1) })
      else if (role !== 'category' && role !== 'series') row.authored.push(line)
    })
    return row
  }
  // The card hangs off the marks' outer end, centred on the category: the
  // top of a column's tallest mark, the far end of a row's longest.
  function tipAnchor(g, xi, box) {
    const c = g.catPx[xi]
    if (g.horizontal) return { x: box ? box.x + box.w : g.plot.x, y: c, avoid: box }
    return { x: c, y: box ? box.y : g.plot.y, avoid: box }
  }
  const tip = computed(() => {
    const g = layout.value
    const hv = hover.value
    if (!g || !hv) return null
    const xValue = g.xs[hv.xi]
    const title = categoryText(xValue, true)
    const readable = g.series.filter(series => series.savedStyle?.hover !== false)
    if (!readable.length) return null
    if (props.savedHover?.length || readable.some(s => s.points[hv.xi]?.observations)) {
      const shared = unref(savedFigure)?.sharedHover
      const selected = readable.find(s => s.key === hv.seriesKey) || readable[0]
      const series = shared ? readable : [selected].filter(Boolean)
      const key = value =>
        props.timeX ? parseTime(value) : numericAxis.value ? String(savedCoordinateNumber(value)) : String(value)
      const rows = series.flatMap(s => {
        const point = s.points[hv.xi]
        const reading = props.savedHover?.find(r => r.series === s.key && key(r.x) === xValue)
        const authored = reading?.lines
        const opts = s.axis === 'right' ? g.rightOpts : g.leftOpts
        const observations = s.savedStyle?.lineObservations ? readingPoints(s, hv.xi) : point?.observations
        if (observations)
          return observations.map((observation, index) => {
            const parts = savedReadingRow(observation.lines, observation.roles, observation.y, opts)
            const value = observation.lines
              ? parts.value
              : observation.y == null
                ? 'no data'
                : preciseValueLabel(observation.y, opts)
            return {
              key: JSON.stringify(['observation', s.key, index]),
              name: s.name,
              color: observation.color || s.color,
              value,
              missing: observation.y == null,
              authored: withUndrawn(observation.lines && parts.authored, [s.name, value], s.key, hv.xi, index),
              members: parts.fields,
            }
          })
        // The category and series identity belong to the native card. Literal
        // readings stay inert text. Only fields parsed as category/series
        // headings are omitted, never unrelated readings with the same value.
        const parts = savedReadingRow(authored, reading?.roles, point?.y, opts)
        const interval = point?.y == null ? null : intervalMembers(s.key, xValue, opts, s.axis)
        const value = authored ? parts.value : point?.y == null ? 'no data' : preciseValueLabel(point.y, opts)
        const row = {
          key: JSON.stringify(['series', s.key]),
          name: s.name,
          color: s.pointColors?.get(xValue) || s.color,
          value,
          missing: point?.y == null,
          authored: withUndrawn(authored && parts.authored, [s.name, value], s.key, hv.xi),
          members: interval || parts.fields.length ? [...(interval || []), ...parts.fields] : null,
        }
        // Folded confidence boundaries still own their names and readings.
        // Keep their bounded rows whole; the tooltip's strict fit check
        // retains Plotly when the complete card cannot fit this viewport.
        const groups = point?.y == null ? [] : reading?.groups || []
        return [
          row,
          ...groups.map(group => {
            const parts = savedReadingRow(group.lines, group.roles, null, opts)
            return {
              key: JSON.stringify(['boundary', s.key, group.key]),
              name: group.name,
              color: null,
              value: parts.value,
              authored: parts.authored,
              members: parts.fields,
            }
          }),
        ]
      })
      const point = selected && (visibleReadingPoints(selected, hv.xi)[0] || selected.points[hv.xi])
      return {
        title,
        point: null,
        markers: [],
        markersMore: 0,
        rows,
        more: 0,
        extras: [],
        total: '',
        totalLabel: '',
        x: point?.px ?? g.plot.x,
        y: point?.py ?? g.plot.y,
        avoid: markBox(g, hv.xi, series),
      }
    }
    const rows = []
    const missing = []
    let stackTotal = 0
    let stackedRows = 0
    let stackHole = false
    for (const s of readable) {
      const p = s.points[hv.xi]
      // A series with nothing at this x is named with `no data`, so a reader
      // can tell a period nobody reported from a column they misread. When
      // that series is part of the stack it is also why the total is short.
      if (!p || p.y == null) {
        missing.push({ key: s.key, name: s.name, color: s.color, value: 'no data', missing: true })
        if (stacked.value && stackable(s) && s.axis === 'left') stackHole = true
        continue
      }
      const opts = s.axis === 'right' ? g.rightOpts : g.leftOpts
      // The share is the number the bar's own label reads: signed, so a negative segment says so.
      const share =
        props.percent && p.y1 != null
          ? ` (${compactValue(p.y1 - p.y0, { fmt: 'percent-unit', ...readingStyle.value })})`
          : ''
      const value = preciseValueLabel(p.y, opts) + share
      rows.push({
        key: s.key,
        name: s.name,
        color: s.pointColors?.get(xValue) || s.color,
        y: p.y,
        value,
        authored: withUndrawn(null, [s.name, value], s.key, hv.xi),
        // A collapsed band says what it is made of: its largest series by
        // name, and how many more it holds beyond them.
        members: s.other ? s.members.map(name => ({ name })) : intervalMembers(s.key, xValue, opts),
        more: s.other ? s.count - (s.members?.length ?? 0) : 0,
      })
      // The Total is the stack's: the left axis' bars and areas, not a line
      // running through them nor a value on the right axis.
      if (s.axis === 'left' && stackable(s)) {
        stackTotal += p.y
        stackedRows += 1
        // A band some of whose own members reported nothing here is a sum with
        // a hole in it: one missing of ninety-one is still a missing series.
        if (stacked.value && p.holes) stackHole = true
      }
    }
    // By value is the default reading; `series` keeps the order the author
    // wrote or the query returned, and `stack` reads the picture down from its
    // top, which is that order reversed, since a stack piles the first series
    // at the bottom. On a chart with no stack there is no top, so it is the
    // order itself.
    if (rowOrder.value === 'value') rows.sort((a, b) => b.y - a.y)
    else if (rowOrder.value === 'stack' && stacked.value) rows.reverse()
    // A tail the chart set aside reads after the series it drew and before the
    // ones that reported nothing: its largest few here by name and value, and
    // how many more of it reported at this x. It is the only place those
    // numbers appear, since the marks and the axis never saw them.
    const tail = collapsedInView.value
    if (tail) {
      const at = tail.points[hv.xi]
      const largest = at?.largest ?? []
      rows.push({
        key: OTHER_KEY,
        name: props.collapsed.name,
        undrawnTail: true,
        missing: true,
        value: at?.reported ? 'not drawn' : 'no data',
        members: largest.map(r => ({ name: r.name, value: preciseValueLabel(r.y, g.leftOpts) })),
        more: Math.max(0, (at?.reported ?? 0) - largest.length),
      })
    }
    // The series that reported nothing come last: they have no value to sort by.
    rows.push(...missing)
    // The sum is the stack's, the left axis' bars and areas, and `auto` shows
    // it where the marks add up, as it always has. `true` asks for it where
    // they stand side by side (grouped bars), and prints nothing where there
    // is nothing that adds: no reading on a line chart says lines sum.
    const sum = totalSpec.value
    const summed = sum.show !== false && stackedRows > 1 && (sum.show === true || stacked.value)
    const extras = extrasInView.value?.[hv.xi] ?? []
    // What happened at this period, named. It is the answer to a folded pill,
    // so it is never shed: the card's series rows give way to it, the way they
    // give way to the sum.
    const marks = markersAt(hv.xi)
    const marked = capRows(marks, MAX_TIP_MARKERS)
    // The card is fitted whole: every line it will draw is in the budget,
    // the title (which wraps where the category is an ERP name), the markers,
    // the extras, the sum, and the names a collapsed band lists under its own
    // row, and each is measured at the height it is actually drawn at. Series
    // give way first, counted; only a card too short for three of them sheds a
    // reading.
    const type = chartText.value
    const held = fitTooltip(rows, {
      max: rowCap.value,
      height:
        g.height -
        (props.tooltipExtension || props.selectHandler
          ? titleLines(
              detailLabel.value,
              type.font.tooltip,
              Math.min(TIP_MAX_W, width.value - 8) - 2 * TIP_PAD_X - 2 - 8 - measureText('→', type.font.tooltip)
            ) *
              tipRow(type.size.tooltip) +
            13
          : 0),
      rowPx: tipRow(type.size.tooltip),
      memberPx: tipRow(type.size.tooltipRow),
      titleRows: titleLines(title, type.font.tooltip),
      extras: extras.length,
      markers: marked.rows.length + (marked.more ? 1 : 0),
      total: summed ? 1 : 0,
    })
    const detailRows = rows.filter(row => !row.undrawnTail)
    if (props.collapsed && (activating.value || pinned.value || props.tooltipExtension?.hasPreview)) {
      for (const series of tailSeries.value) {
        const point = series.points.find(point => point.x === xValue)
        detailRows.push({
          key: keyOf(series),
          name: series.name,
          y: point?.y ?? null,
          value: point?.y == null ? 'no data' : preciseValueLabel(point.y, g.leftOpts),
          missing: point?.y == null,
        })
      }
    }
    return {
      ...tipAnchor(g, hv.xi, markBox(g, hv.xi, readable)),
      title,
      point:
        (pinned.value && props.tooltipExtension) || activating.value || props.tooltipExtension?.hasPreview
          ? {
              x: props.timeX ? new Date(xValue).toISOString() : xValue,
              index: view.value.i0 + hv.xi,
              title,
              selected:
                hover.value?.seriesKey == null
                  ? null
                  : (() => {
                      const row = detailRows.find(row => row.key === hover.value.seriesKey)
                      return row
                        ? {
                            key: row.key,
                            name: row.name,
                            value: row.y ?? null,
                            formatted: row.value,
                            missing: !!row.missing,
                          }
                        : null
                    })(),
              selection: buildDrillSelection({
                ...props.drillContext,
                x: xValue,
                timeX: props.timeX,
                xGrain: props.timeX ? props.xGrain || g.tickGrain : null,
                selectedKey: hover.value?.seriesKey ?? null,
                seriesKeys: selectionSeriesKeys(hover.value?.seriesKey ?? null, g),
              }),
              values: detailRows.map(row => ({
                key: row.key,
                name: row.name,
                value: row.y ?? null,
                formatted: row.value,
                missing: !!row.missing,
              })),
            }
          : null,
      markers: marked.rows,
      markersMore: marked.more,
      // A band's member names are a detail of one row: on a card with no room
      // for three readings they go before a reading does.
      rows: held.showMembers ? held.rows : held.rows.map(r => (r.members ? { ...r, members: null, more: 0 } : r)),
      more: held.more,
      extras: held.showExtras ? extras : [],
      total: summed ? preciseValueLabel(stackTotal, g.leftOpts) : '',
      // A total missing one of its own series is a partial sum, and never
      // reads as the total; a line that reported nothing is not in it.
      totalLabel: stackHole ? partialLabel(sum) : sum.label,
    }
  })

  // What the card says, said, in the card's order: the card is hidden from a
  // screen reader, so a line on it this leaves out is out of reach. A band's
  // members follow its own reading, then the count of the rows the card could
  // not hold, the extras and the sum.
  const announcement = computed(() => {
    const t = tip.value
    if (!t) return ''
    const reading = r => [r.name, r.value, ...(r.authored || [])].filter(Boolean).join(' ')
    const said = t.rows.map(r => {
      const members = (r.members || []).map(reading)
      if (r.more) members.push(`${r.more} more`)
      return members.length ? `${reading(r)} (${members.join(', ')})` : reading(r)
    })
    if (t.more) said.push(`${t.more} more`)
    said.push(...t.extras.map(reading))
    if (t.total) said.push(`${t.totalLabel} ${t.total}`)
    // What happened at this period is read out too: it is on the card, and a
    // reader who cannot see the pill above the plot has no other way to it.
    const marked = t.markers.map(m => (m.kind ? `${m.label} (${m.kind})` : m.label))
    if (t.markersMore) marked.push(`${t.markersMore} more`)
    const events = marked.length ? `${marked.join(', ')}. ` : ''
    return `${t.title}: ${events}${said.join(', ') || 'no value'}`
  })

  const brushRect = computed(() => {
    const g = layout.value
    const b = brush.value
    if (!g || !b || !b.active) return null
    const lo = Math.min(b.p0, b.p1)
    const hi = Math.max(b.p0, b.p1)
    return g.horizontal
      ? { x: g.plot.x, y: lo, width: g.plot.w, height: hi - lo }
      : { x: lo, y: g.plot.y, width: hi - lo, height: g.plot.h }
  })

  function localPoint(event) {
    const rect = wrap.value.getBoundingClientRect()
    return { x: event.clientX - rect.left, y: event.clientY - rect.top }
  }

  function hoverIndexAt(p) {
    const g = layout.value
    const { plot } = g
    if (p.x < plot.x - 4 || p.x > plot.x + plot.w + 4 || p.y < plot.y - 4 || p.y > plot.y + plot.h + 4) return null
    const index = g.indexAt(g.horizontal ? p.y : p.x)
    if (
      continuousViewport.value &&
      !g.series.some(series => series.savedStyle?.hover !== false && visibleReadingPoints(series, index).length)
    )
      return null
    return index
  }

  const tooltip = ref(null)
  const holdTouchReading = useTouchReading(wrap, () => (hover.value = null))
  function leaveTooltip(event) {
    if (isTouch(event)) return
    if (tooltip.value?.interactive) tooltip.value?.leave()
    else hover.value = null
  }
  function onPointerMove(event) {
    const g = layout.value
    if (!g || !wrap.value) return
    lastPointer = [event.clientX, event.clientY]
    if (pinned.value) return
    if (dismissedAt && dismissedAt[0] === event.clientX && dismissedAt[1] === event.clientY) return
    dismissedAt = null
    // A finger's reading holds until a press elsewhere, and a finger never
    // travels to the card, so it needs none of the corridor a mouse keeps.
    if (isTouch(event)) holdTouchReading()
    else if (!brush.value && tooltip.value?.transit(event)) return
    const p = localPoint(event)
    if (brush.value) {
      const [lo, hi] = g.catRange
      const pos = Math.max(lo, Math.min(hi, g.horizontal ? p.y : p.x))
      brush.value = { ...brush.value, p1: pos, active: Math.abs(pos - brush.value.p0) >= BRUSH_MIN_PX }
    }
    const xi = hoverIndexAt(p)
    if (xi == null) {
      if (hover.value) hover.value = null
    } else {
      const nearest = props.savedHover?.length
        ? g.series.reduce((best, series) => {
            if (series.savedStyle?.hover === false) return best
            const points = visibleReadingPoints(series, xi)
            const distance = Math.min(...points.map(point => Math.hypot(p.x - point.px, p.y - point.py)))
            if (!Number.isFinite(distance)) return best
            return !best || distance < best.distance ? { key: series.key, distance } : best
          }, null)
        : null
      const seriesKey = props.savedHover?.length ? seriesAt(p, xi) || nearest?.key : undefined
      if (props.savedHover?.length && !seriesKey) {
        hover.value = null
        return
      }
      if (!hover.value || hover.value.xi !== xi || hover.value.seriesKey !== seriesKey) hover.value = { xi, seriesKey }
    }
    nextTick(() => tooltip.value?.seed(event))
  }

  function onPointerDown(event) {
    const g = layout.value
    tapped = null
    if (!g || !wrap.value || event.button !== 0) return
    const p = localPoint(event)
    const { plot } = g
    if (p.x < plot.x || p.x > plot.x + plot.w || p.y < plot.y || p.y > plot.y + plot.h) return
    pointerStart = pressAt(event)
    // A finger scrubs the readings instead of brushing a zoom.
    if (pinned.value || (facet && !facet.setViewport) || isTouch(event)) return
    const pos = g.horizontal ? p.y : p.x
    brush.value = { p0: pos, p1: pos, active: false }
    wrap.value.setPointerCapture?.(event.pointerId)
  }

  function onPointerUp(event) {
    if (event.button !== 0) return
    const start = pointerStart
    pointerStart = null
    if (!wrap.value || !layout.value || !start || start.id !== event.pointerId) return
    const b = brush.value
    brush.value = null
    wrap.value?.releasePointerCapture?.(event.pointerId)
    if (b?.active) applyZoom(Math.min(b.p0, b.p1), Math.max(b.p0, b.p1))
    else if (isTap(start, event)) {
      const p = localPoint(event)
      const xi = props.tooltipExtension || props.selectHandler ? hoverIndexAt(p) : null
      if (xi != null) tapped = { xi, seriesKey: seriesAt(p, xi) }
      // A finger reads where it lifts, unless the click that ends the tap
      // opens the details: nothing may appear under it before that click.
      if (isTouch(event) && !(tapped && props.tooltipExtension)) onPointerMove(event)
    }
  }
  // A drill opens on the click that ends a tap, as a treemap's does. On touch
  // that click is hit-tested after pointerup, so a dialog opened there would
  // take it: on the backdrop, or on a control in its panel.
  function onClick() {
    const point = tapped
    tapped = null
    if (!point) return
    hover.value = point
    activateSelection()
  }
  // A finger the page took for a scroll leaves no reading behind.
  function cancelPointer(event) {
    pointerStart = null
    tapped = null
    brush.value = null
    if (isTouch(event)) hover.value = null
  }
  // Use the same lanes and stacked spans that drew the marks. Whitespace
  // selects the whole category rather than guessing a nearby series.
  function readingPoints(series, xi) {
    return series.savedStyle?.lineObservations
      ? series.sourcePoints.filter(point => point.x === layout.value.xs[xi])
      : [series.points[xi]]
  }
  function visibleReadingPoints(series, xi) {
    return readingPoints(series, xi).filter(point => point?.y != null && !point.clipped)
  }
  function seriesAt(p, xi) {
    const g = layout.value
    const category = g.horizontal ? p.y : p.x
    const value = g.horizontal ? p.x : p.y
    let nearest = null
    let distance = Infinity
    for (const s of [...g.series].reverse()) {
      const points = visibleReadingPoints(s, xi)
      const point = points[0]
      if (s.savedStyle?.hover === false || !point) continue
      if (s.kind === 'bar') {
        const band = g.seriesBand(s.key, g.xs[xi])
        if (
          band &&
          category >= band.x &&
          category <= band.x + band.w &&
          value >= Math.min(point.v0, point.v1) - 2 &&
          value <= Math.max(point.v0, point.v1) + 2
        )
          return nearest ?? s.key
      } else if (s.kind === 'area' && stacked.value) {
        if (point.partial) continue
        if (value >= Math.min(point.v0, point.v1) && value <= Math.max(point.v0, point.v1)) return nearest ?? s.key
      } else {
        const next = Math.min(...points.map(point => Math.hypot(p.x - point.px, p.y - point.py)))
        // Close lines share a hit radius; choose the nearest point. Exact
        // ties keep the foreground trace, as do filled bar/area hit regions.
        if (next <= 10 && next < distance) {
          nearest = s.key
          distance = next
        }
      }
    }
    return nearest
  }
  function activateSelection() {
    activating.value = true
    const point = tip.value?.point
    activating.value = false
    if (!point) return
    if (props.tooltipExtension) {
      detailPoint.value = point
      // The shared dialog owns its chrome. Carry only visualization tokens
      // across its teleport so chart and table styling still matches the app.
      const { themeStyle, dark } = chartDetailTheme(wrap.value)
      detailTheme.value = themeStyle
      detailDark.value = dark
      pinned.value = true
      hover.value = null
    }
    if (props.selectHandler) {
      try {
        Promise.resolve(props.selectHandler(point)).catch(error => window.reportError?.(error))
      } catch (error) {
        window.reportError?.(error)
      }
    }
  }
  function selectSeries(key) {
    const point = detailPoint.value
    if (!point) return
    hover.value = { xi: point.index - view.value.i0, seriesKey: key }
    activateSelection()
  }

  // Zoom to the categories under a drag; a time axis keeps the points inside
  // it, and a drag holding fewer than two of them is not a zoom.
  function applyZoom(lo, hi) {
    const g = layout.value
    if (!g) return
    if (continuousViewport.value) {
      const scale = numericAxis.value ? g.coordinateScale : g.timeScale
      const bounds = [scale.invert(lo), scale.invert(hi)].sort((a, b) => a - b)
      if (!bounds.every(Number.isFinite) || bounds[0] === bounds[1]) return
      zoom.value = { i0: 0, i1: props.xs.length - 1, domain: bounds }
      hover.value = null
      dismissDetail()
      return
    }
    let i0
    let i1
    if (props.timeX) {
      i0 = g.catPx.findIndex(px => px >= lo)
      i1 = -1
      g.catPx.forEach((px, i) => {
        if (px <= hi) i1 = i
      })
    } else {
      const indices = [g.indexAt(lo), g.indexAt(hi)].sort((a, b) => a - b)
      i0 = indices[0]
      i1 = indices[1]
    }
    if (i0 < 0 || i1 < 0 || i1 - i0 < 1) return
    zoom.value = { i0: view.value.i0 + i0, i1: view.value.i0 + i1 }
    hover.value = null
    dismissDetail()
  }

  function resetZoom() {
    dismissDetail()
    if (facet?.resetViewport) facet.resetViewport()
    else zoom.value = null
    brush.value = null
  }

  function onKey(event) {
    if (event.target !== wrap.value || pinned.value) return
    if (event.key === 'Tab' && !event.shiftKey && tooltip.value?.interactive && hover.value) {
      event.preventDefault()
      tooltip.value?.focus()
      return
    }
    const g = layout.value
    if (!g) return
    // One layer a press: the reading (and a drag under way), then the zoom,
    // then the frame's own.
    if (dismissKey(event, hover.value || brush.value?.active)) {
      // The inline preview would close on the same press.
      if (tooltip.value?.interactive) event.stopPropagation()
      dismissDetail()
      return
    }
    if (dismissKey(event, zoom.value)) {
      resetZoom()
      return
    }
    const act = actionKey(event)
    if (act && tooltip.value?.interactive && !props.tooltipExtension && !props.selectHandler) {
      event.preventDefault()
      tooltip.value.focus()
      return
    }
    if (act && (props.tooltipExtension || props.selectHandler)) {
      event.preventDefault()
      if (!hover.value) hover.value = { xi: 0 }
      activateSelection()
      return
    }
    const n = g.xs.length
    const readingsAt = xi => g.series.filter(s => s.savedStyle?.hover !== false && visibleReadingPoints(s, xi).length)
    if (props.savedHover?.length && ['ArrowUp', 'ArrowDown'].includes(event.key) && !shortcut(event)) {
      event.preventDefault()
      const xi = hover.value?.xi ?? g.xs.findIndex((_, i) => readingsAt(i).length)
      const available = readingsAt(xi)
      if (!available.length) return
      const current = available.findIndex(s => s.key === hover.value?.seriesKey)
      const index = (Math.max(0, current) + (event.key === 'ArrowDown' ? 1 : -1) + available.length) % available.length
      hover.value = { xi, seriesKey: available[index].key }
      return
    }
    let xi = stepKey(event, hover.value?.xi, n)
    if (xi === undefined) return
    event.preventDefault()
    if (props.savedHover?.length || continuousViewport.value) {
      // A position with nothing to read is passed over, on in the key's direction.
      const direction = ['ArrowLeft', 'ArrowUp', 'End'].includes(event.key) ? -1 : 1
      while (xi >= 0 && xi < n && !readingsAt(xi).length) xi += direction
      if (xi < 0 || xi >= n) return
      const available = readingsAt(xi)
      hover.value = { xi, seriesKey: available.find(s => s.key === hover.value?.seriesKey)?.key || available[0].key }
      return
    }
    hover.value = { xi }
  }

  async function dismissDetail(restoreFocus = false) {
    cancelPointer()
    dismissedAt = lastPointer
    pinned.value = false
    detailPoint.value = null
    hover.value = null
    if (restoreFocus) {
      await nextTick()
      wrap.value?.focus({ preventScroll: true })
    }
  }
  provide(
    CHART_SCALES,
    computed(() => {
      const g = layout.value
      if (!g) return null
      return {
        plot: g.plot,
        bounds: { x: 0, y: 0, w: width.value, h: g.colorKeyY },
        noteWrapWidth: Math.max(
          0,
          width.value - labelColumnMax(width.value) - RIGHT_PAD - (inlineTools.value ? TOOLS_GUTTER : 0)
        ),
        clipPath: fixedClip.value ? `url(#${plotClipId})` : undefined,
        noteBand: g.noteBand,
        horizontal: g.horizontal,
        // What a computed anchor reads: the drawn series, whole chart.
        data: annotationData.value,
        seriesColors: new Map(g.series.map(s => [s.key, s.color])),
        // The categories or periods on screen. A reading is never refitted to
        // a zoom, but a line drawn across the plot is clipped to it.
        xsInView: g.xs,
        // The most the strip past the plot's end can ever hold: an annotation
        // printing there asks for no more than this, and prints nothing where
        // the card is too narrow to keep it (`ChartTrend`).
        xEndRoomMax: g.xEndRoomMax,
        // The marks in view are bars: a note keeps its lead out of them.
        bars: g.hasBars,
        x: g.x,
        sourceX: g.sourceX,
        // Where one series' own mark stands along the category axis: the
        // grouped bar's lane, the band's centre for everything else, and the
        // band that mark was drawn in, for an outline around it.
        seriesX: g.seriesX,
        seriesBand: g.seriesBand,
        // The step from one category to the next, so a label that must leave
        // the row it is on can step to the neighbouring one.
        bandStep: g.bandStep,
        y: g.y,
        yRight: g.yRight,
        // Where the right axis' labels stand, so a pill marking a value on it
        // sits in that column rather than over what the marks print before it.
        yRightAxisX: g.yRight ? g.rightAxisX : undefined,
        xBand: g.xBand,
      }
    })
  )

  defineExpose({ layout, claims, placement, shedMark, hidden, zoom, hover, pinned, brush, emphasis, resetZoom })
</script>

<style scoped>
  .dot-axis-key-control {
    position: absolute;
    z-index: 1;
    padding: 0;
    border: 0;
    border-radius: 4px;
    background: transparent;
    cursor: pointer;
  }
  .dot-axis-key-control:hover {
    background: hsl(var(--foreground, 24 10% 10%) / 0.04);
  }
  .dot-interval-caption {
    margin: 0.5rem 0 0;
    font-size: var(--dot-chart-legend-size, 12px);
    color: hsl(var(--muted-foreground));
  }
  .dot-cartesian-host {
    width: 100%;
    min-width: 0;
  }
  /* Full screen (ChartFrame): the plot takes what the legend leaves, at
     least its explicit min-height. Its size never comes from the SVG it
     holds, or the measured height could only ever grow. */
  .dot-cartesian-host.is-expanded {
    flex: 1 0 auto;
    display: flex;
    flex-direction: column;
  }
  .dot-cartesian-host.is-expanded > .dot-cartesian-wrap {
    flex: 1 0 0;
    contain: size;
  }
  .dot-cartesian-wrap {
    position: relative;
    width: 100%;
    /* A sideways finger scrubs the readings; the page keeps vertical scroll and pinch-zoom. */
    touch-action: pan-y pinch-zoom;
  }
  .dot-cartesian-wrap:focus-visible {
    border-radius: 4px;
  }
  .dot-cartesian-svg {
    display: block;
    overflow: visible;
    font-family: inherit;
    user-select: none;
  }
  .dot-gridline {
    stroke: hsl(var(--border, 24 6% 90%));
    stroke-width: 1;
    shape-rendering: crispEdges;
  }
  .dot-zeroline {
    stroke: hsl(var(--muted-foreground, 24 5% 45%));
    stroke-opacity: 0.5;
    stroke-width: 1;
    shape-rendering: crispEdges;
  }
  .dot-zeroline--edge {
    stroke: hsl(var(--border, 24 6% 90%));
    stroke-opacity: 0.55;
  }
  .dot-hover-band {
    fill: hsl(var(--foreground, 24 10% 10%));
    fill-opacity: 0.05;
    pointer-events: none;
  }
  .dot-hover-line {
    stroke: hsl(var(--border, 24 6% 90%));
    stroke-width: 1;
    pointer-events: none;
  }
  /* A ring separating the dot from the marks under it, so it is the card the
     chart stands on, `--card` is the *outline* style's surface and paints a
     white ring on a filled card. */
  .dot-hover-dot {
    stroke: var(--dot-card-bg, hsl(var(--card, 0 0% 100%)));
    stroke-width: 1.5;
    pointer-events: none;
  }
  .dot-axis-tick {
    font-size: var(--dot-chart-tick-size, 11px);
    font-variant-numeric: tabular-nums;
    fill: hsl(var(--muted-foreground, 24 5% 45%));
    pointer-events: none;
  }
  .dot-axis-title {
    font-size: var(--dot-chart-axis-title-size, 11px);
    font-weight: 600;
    fill: hsl(var(--muted-foreground, 24 5% 45%));
    pointer-events: none;
  }
  .dot-brush {
    fill: hsl(var(--primary, 36 92% 47%));
    fill-opacity: 0.12;
    pointer-events: none;
  }
  .dot-cartesian-empty {
    padding: 1.5rem 0;
    font-size: var(--dot-chart-message-size, 13px);
    color: hsl(var(--muted-foreground, 24 5% 45%));
  }
</style>
