<template>
  <!-- A zoom keeps its reset in view, controls or not; a panel's zoom is its
       small multiples', which reset it once for every panel. -->
  <ChartFrame
    ref="frame"
    :name="name"
    :controls="controls"
    :pin-tools="!!zoom && !facet"
    :exporter="exporter || exportChart"
    :clear-reading="clearReading"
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
    <div ref="host" class="dot-numeric-content" :class="{ 'is-expanded': frame?.fullscreen }" :style="typographyStyle">
      <ChartLegend
        v-if="legendItems.length"
        holds-tools
        :items="legendItems"
        :hidden="hidden"
        :chart-name="name"
        @update:hidden="emit('update:hidden', $event)"
      />
      <div
        v-if="layout"
        ref="plotHost"
        class="dot-numeric-plot dot-chart-focus"
        :style="frame?.fullscreen ? { minHeight: `${minimumExpandedHeight}px` } : { height: `${svgHeight}px` }"
        tabindex="0"
        role="group"
        :aria-roledescription="roleDescription"
        :aria-label="ariaLabel"
        :data-dot-probe-points="probePoints"
        :data-dot-active-key="activeKey"
        @keydown="onKey"
        @pointerdown="startBrush"
        @pointermove="moveBrush"
        @pointerup="finishBrush"
        @pointercancel="cancelPointer"
        @click.capture="afterBrush"
        @dblclick="resetZoom"
        @pointerleave="leavePlot"
        @blur="emit('leave')"
      >
        <span class="sr-only" aria-live="polite">{{ announcement }}</span>
        <svg
          :width="width"
          :height="svgHeight"
          :viewBox="`0 0 ${width} ${svgHeight}`"
          data-chart-svg
          aria-hidden="true"
        >
          <g v-for="tick in layout.yTicks" :key="`y${tick.value}`">
            <line
              v-if="
                !yCategories &&
                savedAxes.left?.visible !== false &&
                savedAxes.left?.grid !== false &&
                (tick.value !== 0 || savedAxes.left?.zeroLine !== false)
              "
              :x1="layout.plot.x"
              :x2="layout.plot.x + layout.plot.w"
              :y1="tick.px"
              :y2="tick.px"
              class="dot-numeric-grid"
              :class="{ 'dot-numeric-zero': tick.value === 0 }"
            />
            <text
              v-if="savedAxes.left?.visible !== false && savedAxes.left?.tickLabels !== false"
              :x="layout.plot.x - 10"
              :y="tick.px - (((tick.lines?.length || 1) - 1) * (type.size.tick + 3)) / 2"
              text-anchor="end"
              dominant-baseline="central"
              class="dot-axis-tick"
            >
              <tspan
                v-for="(line, index) in tick.lines || [tick.text]"
                :key="index"
                :x="layout.plot.x - 10"
                :dy="index ? type.size.tick + 3 : 0"
              >
                {{ line }}
              </tspan>
              <title v-if="tick.full">{{ tick.full }}</title>
            </text>
          </g>
          <g v-if="yCategories">
            <line
              v-for="tick in layout.xTicks"
              :key="tick.value"
              :x1="tick.px"
              :x2="tick.px"
              :y1="layout.plot.y"
              :y2="layout.plot.y + layout.plot.h"
              class="dot-numeric-grid"
              :class="{ 'dot-numeric-zero': tick.value === 0 }"
            />
          </g>
          <text
            v-for="tick in savedAxes.category?.visible === false || savedAxes.category?.tickLabels === false
              ? []
              : layout.xTicks"
            :key="`x${tick.value}`"
            :x="tick.px"
            :y="layout.plot.y + layout.plot.h + 20"
            text-anchor="middle"
            class="dot-axis-tick"
          >
            {{ tick.text }}
          </text>
          <g v-if="layout.categoryLabels.length" class="dot-numeric-categories">
            <ChartCategoryLabels :labels="layout.categoryLabels" :active="activeCategory" />
          </g>
          <g class="dot-axis-titles">
            <text
              v-for="title in layout.axisTitles"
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
          <defs v-if="zoom || savedAxes.category || savedAxes.left">
            <clipPath :id="clipId">
              <rect :x="layout.clip.x" :y="layout.clip.y" :width="layout.clip.w" :height="layout.clip.h" />
            </clipPath>
          </defs>
          <g :clip-path="zoom || savedAxes.category || savedAxes.left ? `url(#${clipId})` : undefined">
            <slot name="marks" v-bind="layout" />
          </g>
          <slot />
          <ChartShedCount :mark="shedMark" />
          <rect v-if="brushRect" v-bind="brushRect" class="dot-numeric-brush" />
          <ColorRuler v-if="colorKey" :ruler="colorRuler" :layout="colorKey" :y="plotHeight" />
        </svg>
        <slot v-if="!brushRect" name="tooltip" :width="width" :height="svgHeight" />
      </div>
      <!-- Not before the width is known: an answer card measures what stands
           around the plot then (AnswerChart), and the note would count. -->
      <p v-else-if="width" class="dot-numeric-empty" data-chart-empty>{{ emptyMessage }}</p>
      <div ref="footer"><slot name="footer" /></div>
    </div>
  </ChartFrame>
</template>

<script setup>
  import { ref, computed, provide, reactive, inject, unref, useId, watch, onBeforeUnmount } from 'vue'
  import { Icon } from '@iconify/vue'
  import { SAVED_FIGURE } from './savedFigureContext'
  import { CHART_QUALITY } from './chartQuality'
  import { savedTickLabel } from '@/utils/nativeAnswerAxes'
  import ChartFrame from './ChartFrame.vue'
  import ChartLegend from './ChartLegend.vue'
  import ChartCategoryLabels from './ChartCategoryLabels.vue'
  import ColorRuler from './ColorRuler.vue'
  import { colorRulerLayout } from './colorRulerLayout'
  import { scaleLinear, resolvePartialRange, numericAxisTicks, markInsets } from './scales'
  import {
    RIGHT_PAD,
    TOOLS_GUTTER,
    NOTE_BAND_MIN,
    MAX_NATURAL_HEIGHT,
    EXPANDED_MIN_HEIGHT,
    labelColumnMax,
    fitEdgeMargins,
    X_AXIS_MAX_H,
    BRUSH_MIN_PX,
  } from './chartMetrics'
  import { CHART_NAME, falsy } from './chartProps'
  import { useChartTypography, lineBox } from './chartTypography'
  import { alikeTexts, planCategoryLabels } from './categoryLabels'
  import { measureText, fitLabel, wrapText } from './textMeasure'
  import { useElementSize } from './useElementSize'
  import { CHART_SCALES, CHART_EXTENTS, useExtentRegistration } from './chartContext'
  import { useAnnotationLayout } from './useAnnotationLayout'
  import { unplacedPhrase } from './annotationPlacement'
  import ChartShedCount from './ChartShedCount.vue'
  import { useFigureExport } from './chartExport'
  import { exportCaptionText } from './exportComposition'
  import { CHART_FACET } from './facetLayout'
  import { isTouch, isTap, pressAt, useTouchReading } from './chartPointer'
  import { dismissKey } from './chartKeys'
  const props = defineProps({
    probePoints: { type: String, default: null },
    activeKey: { type: String, default: null },
    exporter: { type: Function, default: null },
    xCategories: { type: Array, default: null },
    yCategories: { type: Array, default: null },
    xDomain: { type: Array, default: null },
    yDomain: { type: Array, default: null },
    xLabel: { type: String, default: '' },
    yLabel: { type: String, default: '' },
    xFmt: { type: String, default: '' },
    fmt: { type: String, default: '' },
    currency: { type: String, default: '' },
    name: { type: String, default: CHART_NAME },
    /** What a screen reader calls the chart, beside its name (an untitled one is only "Chart"). */
    roleDescription: { type: String, default: 'chart' },
    height: { type: Number, default: 320 },
    controls: { type: [Boolean, String], default: true },
    legendItems: { type: Array, default: () => [] },
    hidden: { type: Array, default: () => [] },
    emptyMessage: { type: String, default: 'No numeric observations to draw.' },
    /** The marks that can reach past each axis' ends, `{ x, y }` lists of `[value, reach px]` (`markExtremes`). */
    markPads: { type: Object, default: null },
    /** The reading in view as a sentence, for the plot's one polite live region. */
    announcement: { type: String, default: '' },
    /** How the keyboard reads the marks, said after the plot's name. */
    keyHint: { type: String, default: 'Arrow keys explore values' },
    /** The category the reader is on (an index into `xCategories`), its name drawn in the foreground ink. */
    activeCategory: { type: Number, default: null },
  })
  /**
   * `read` carries the plot point (svg px) a finger tapped or slid to: the
   * marks' own pointerenter fires on its press, so a family reads touch here.
   */
  const emit = defineEmits(['update:hidden', 'key', 'leave', 'read'])
  const savedFigure = inject(SAVED_FIGURE, null)
  const facet = inject(CHART_FACET, null)
  const savedAxes = computed(() => unref(savedFigure)?.axes || {})
  const categoryTitle = computed(() => (savedAxes.value.category ? savedAxes.value.category.title : props.xLabel))
  const quality = inject(CHART_QUALITY, null)
  const clipId = `numeric-clip-${useId()}`
  const host = ref(null)
  const footer = ref(null)
  const frame = ref(null)
  // The reading is the family's (`active-key`, `active-category`), which `leave` clears.
  const clearReading = () => emit('leave')
  const inlineTools = computed(() => frame.value?.inlineTools ?? !falsy(props.controls))
  const { download: exportChart } = useFigureExport(
    host,
    () => {
      const hidden = new Set(props.hidden)
      return {
        name: props.name,
        legend: props.legendItems.filter(item => !hidden.has(item.key ?? item.name)),
        captions: [...(footer.value?.children || [])].map(exportCaptionText).filter(Boolean),
      }
    },
    { register: !props.exporter }
  )
  const { width } = useElementSize(host)
  const plotHost = ref(null)
  const localZoom = ref(null)
  const zoom = computed({
    get() {
      if (!facet?.viewport) return localZoom.value
      const view = unref(facet.viewport)
      return view.category?.domain || view.value?.domain ? { x: view.category?.domain, y: view.value?.domain } : null
    },
    set(value) {
      if (facet?.setViewport)
        facet.setViewport({
          category: value?.x ? { domain: value.x } : null,
          value: value?.y ? { domain: value.y } : null,
        })
      else localZoom.value = value
    },
  })
  const brush = ref(null)
  let suppressClick = false
  let touchPress = null
  const brushRect = computed(() => {
    const b = brush.value
    if (!b || Math.hypot(b.end.x - b.start.x, b.end.y - b.start.y) < BRUSH_MIN_PX) return null
    return {
      x: Math.min(b.start.x, b.end.x),
      y: Math.min(b.start.y, b.end.y),
      width: Math.abs(b.end.x - b.start.x),
      height: Math.abs(b.end.y - b.start.y),
    }
  })
  function pointerPoint(event) {
    const svg = plotHost.value?.querySelector('svg[data-chart-svg]')
    const box = svg?.getBoundingClientRect()
    if (!box?.width || !box?.height) return null
    return {
      x: ((event.clientX - box.left) * width.value) / box.width,
      y: ((event.clientY - box.top) * svgHeight.value) / box.height,
    }
  }
  const holdTouchReading = useTouchReading(plotHost, () => emit('leave'))
  function readByTouch(event) {
    const point = pointerPoint(event)
    if (!point) return
    holdTouchReading()
    emit('read', point)
  }
  function startBrush(event) {
    suppressClick = false
    // A finger reads instead of brushing a zoom.
    touchPress = isTouch(event) ? pressAt(event) : null
    if (
      touchPress ||
      event.button !== 0 ||
      (facet && !facet.setViewport) ||
      props.xCategories ||
      props.yCategories ||
      !layout.value
    )
      return
    const point = pointerPoint(event),
      plot = layout.value.plot
    if (!point || point.x < plot.x || point.x > plot.x + plot.w || point.y < plot.y || point.y > plot.y + plot.h) return
    brush.value = { start: point, end: point, id: event.pointerId }
  }
  function moveBrush(event) {
    if (isTouch(event)) return readByTouch(event)
    if (!brush.value || brush.value.id !== event.pointerId) return
    const point = pointerPoint(event),
      plot = layout.value.plot
    if (!point) return
    brush.value.end = {
      x: Math.max(plot.x, Math.min(plot.x + plot.w, point.x)),
      y: Math.max(plot.y, Math.min(plot.y + plot.h, point.y)),
    }
    if (brushRect.value) {
      plotHost.value.setPointerCapture?.(event.pointerId)
      emit('leave')
    }
  }
  // A finger "leaves" as it lifts: its reading stays until a press elsewhere.
  function leavePlot(event) {
    if (isTouch(event)) return
    if (!brushRect.value) brush.value = null
    emit('leave')
  }
  // A finger the page took for a scroll leaves no reading behind.
  function cancelPointer(event) {
    brush.value = null
    touchPress = null
    if (isTouch(event)) emit('leave')
  }
  function finishBrush(event) {
    if (isTap(touchPress, event)) readByTouch(event)
    touchPress = null
    if (!brush.value || brush.value.id !== event.pointerId) return
    moveBrush(event)
    const rect = brushRect.value
    brush.value = null
    plotHost.value.releasePointerCapture?.(event.pointerId)
    if (!rect) return
    suppressClick = true
    const g = layout.value
    // A pointer is good to a pixel, so the domain it picks keeps the digits
    // a millionth of its span needs, not the float noise of inverting the
    // scale: a drag from the 2 mark to the 8 mark zooms to [2, 8].
    const between = (scale, a, b) => {
      const ends = [scale.invert(a), scale.invert(b)].sort((p, q) => p - q)
      const digits = Math.min(20, Math.max(0, Math.ceil(-Math.log10((ends[1] - ends[0]) / 1e6))))
      return ends.map(value => Number(value.toFixed(digits)))
    }
    zoom.value = {
      x: rect.width >= BRUSH_MIN_PX ? between(g.xScale, rect.x, rect.x + rect.width) : g.xScale.domain(),
      y: rect.height >= BRUSH_MIN_PX ? between(g.yScale, rect.y, rect.y + rect.height) : g.yScale.domain(),
    }
    emit('leave')
  }
  function afterBrush(event) {
    if (!suppressClick) return
    suppressClick = false
    event.preventDefault()
    event.stopPropagation()
  }
  function resetZoom() {
    if (facet?.resetViewport) facet.resetViewport()
    else zoom.value = null
    brush.value = null
    emit('leave')
  }
  // The family walks its marks and dismisses its reading. Under it, one
  // layer an Escape: a drag under way, then the zoom.
  function onKey(event) {
    emit('key', event)
    if (event.defaultPrevented) return
    if (dismissKey(event, brushRect.value)) brush.value = null
    else if (dismissKey(event, zoom.value)) resetZoom()
  }
  watch(
    () => [props.xDomain, props.yDomain],
    () => {
      if (!facet) resetZoom()
    }
  )
  watch(zoom, () => {
    brush.value = null
    emit('leave')
  })
  const { height: expandedPlotHeight } = useElementSize(plotHost)
  const type = useChartTypography()
  const extents = reactive(new Map())
  // A literal numeric ruler keeps its coordinates. Wrapping its complete
  // names must reserve room without turning those coordinates into categories.
  const literalRuler = computed(() => {
    const axis = savedAxes.value.left
    if (!axis?.ticks || axis.visible === false || axis.tickLabels === false || props.yCategories) return null
    const left = Math.min(
      labelColumnMax(width.value),
      Math.max(42, ...axis.ticks.map(tick => measureText(tick.text, type.value.font.tick) + 16))
    )
    return {
      left,
      rows: axis.ticks.map(tick => {
        if (tick.text == null) return { ...tick, height: type.value.size.tick }
        const lines = wrapText(tick.text, Math.max(1, left - 14), type.value.font.tick)
        return {
          ...tick,
          lines,
          height: type.value.size.tick + Math.max(0, lines.length - 1) * (type.value.size.tick + 3),
        }
      }),
    }
  })
  function literalYLayout(domain) {
    const ruler = literalRuler.value
    if (!ruler) return null
    const rows = ruler.rows.filter(tick => tick.value >= domain[0] && tick.value <= domain[1]),
      ordered = rows.filter(tick => tick.text !== '').sort((a, b) => a.value - b.value),
      span = domain[1] - domain[0],
      half = Math.max(0, ...rows.map(tick => tick.height / 2))
    let minimumPlotHeight = 0
    ordered.slice(1).forEach((tick, index) => {
      const previous = ordered[index],
        gap = tick.value - previous.value
      if (gap > 0 && span > 0)
        minimumPlotHeight = Math.max(minimumPlotHeight, (((tick.height + previous.height) / 2 + 5) * span) / gap)
    })
    return {
      ...ruler,
      rows,
      minimumPlotHeight: Math.ceil(minimumPlotHeight),
      top: Math.max(26, half + 20),
      bottom: Math.max(50, half + 10),
    }
  }
  const naturalRulerHeight = computed(() => {
    if (facet || !unref(savedFigure)?.minHeight || !literalRuler.value || !props.yDomain) return 0
    const axis = savedAxes.value.left,
      requests = [...extents.values()],
      extra = requests.flatMap(extent => [extent.y].flat()).filter(Number.isFinite)
    let domain = axis.range || [Math.min(props.yDomain[0], ...extra), Math.max(props.yDomain[1], ...extra)]
    if (!axis.range) {
      if (axis.coordinate?.zero) domain = [Math.min(0, domain[0]), Math.max(0, domain[1])]
      domain = scaleLinear(domain, [0, 1])
        .nice(5, { integer: props.fmt === 'integer' })
        .domain()
      domain = resolvePartialRange(domain, axis.partialRange) || domain
    }
    const ruler = literalYLayout(domain),
      base = ruler.minimumPlotHeight + ruler.top + ruler.bottom,
      bands = requests.filter(extent => extent.noteBand)
    let height = base
    if (bands.length) {
      height = Math.max(height, base + NOTE_BAND_MIN)
      for (const band of bands)
        height = Math.max(height, (base + (band.noteBandHeight || 0)) / (1 - (band.noteBandFraction || 0)))
    }
    // Natural cards may grow, while fixed frames and unbounded demands retain
    // the ordinary measured fallback. This matches the saved facet budget.
    return Number.isFinite(height) && height <= MAX_NATURAL_HEIGHT ? Math.ceil(height) : 0
  })
  const minimumExpandedHeight = computed(() =>
    Math.max(EXPANDED_MIN_HEIGHT, props.yCategories ? props.height : 0, naturalRulerHeight.value)
  )
  const chartHeight = computed(() =>
    frame.value?.fullscreen
      ? Math.max(minimumExpandedHeight.value, expandedPlotHeight.value)
      : Math.max(props.height, unref(savedFigure)?.minHeight || 0, naturalRulerHeight.value)
  )
  const colorRuler = computed(() => unref(savedFigure)?.colorRuler)
  const colorKey = computed(() => colorRulerLayout(colorRuler.value, width.value, type.value))
  const plotHeight = computed(() => chartHeight.value - (frame.value?.fullscreen ? colorKey.value?.height || 0 : 0))
  const svgHeight = computed(() => plotHeight.value + (colorKey.value?.height || 0))
  const typographyStyle = computed(() => ({
    '--dot-chart-tick-size': `${type.value.size.tick}px`,
    '--dot-chart-label-size': `${type.value.size.label}px`,
    '--dot-chart-value-size': `${type.value.size.value}px`,
    '--dot-chart-axis-title-size': `${type.value.size.axisTitle}px`,
    fontFamily: type.value.stack,
    '--dot-chart-legend-size': `${type.value.size.legend}px`,
    '--dot-chart-tooltip-size': `${type.value.size.tooltip}px`,
  }))
  const registry = {
    set: (id, extent) => {
      extents.set(id, extent)
      facet?.extents.set(id, extent)
    },
    remove: id => {
      extents.delete(id)
      facet?.extents.delete(id)
    },
  }
  provide(CHART_EXTENTS, registry)
  // The marks' reach goes through the registry like any child's ask, so facet
  // peers, which share one domain, inset their plots alike.
  useExtentRegistration(
    computed(() => (props.markPads ? { markPads: props.markPads } : null)),
    registry
  )
  const layout = computed(() => {
    if (!props.xDomain || !props.yDomain || width.value < 120) return null
    const requests = [...extents.values(), ...(facet?.extents?.values() || [])]
    const extra = requests.flatMap(e => [e.y].flat()).filter(Number.isFinite)
    const extraX = [...extents.values()].flatMap(e => [e.x].flat()).filter(Number.isFinite)
    const xAxis = savedAxes.value.category,
      yAxis = savedAxes.value.left
    const withZero = (domain, axis) =>
      axis?.coordinate?.zero ? [Math.min(0, domain[0]), Math.max(0, domain[1])] : domain
    const baseX = facet?.plan.value.xDomain || props.xDomain,
      baseY = facet?.plan.value.yDomain || props.yDomain
    let partialRangeInvalid = null
    const withPartialRange = (domain, axis, key) => {
      const resolved = resolvePartialRange(domain, axis?.partialRange)
      if (resolved) return resolved
      partialRangeInvalid = key
      return domain
    }
    const xDomain =
      zoom.value?.x ||
      xAxis?.range ||
      withPartialRange(withZero([Math.min(baseX[0], ...extraX), Math.max(baseX[1], ...extraX)], xAxis), xAxis, 'xaxis')
    const yDomain =
      zoom.value?.y || yAxis?.range || withZero([Math.min(baseY[0], ...extra), Math.max(baseY[1], ...extra)], yAxis)
    const bandRequests = requests.filter(extent => extent?.noteBand)
    const noteBandHeight = bandRequests.length
      ? Math.max(
          NOTE_BAND_MIN,
          ...bandRequests.map(
            extent => (extent.noteBandHeight || 0) + (extent.noteBandFraction || 0) * plotHeight.value
          )
        )
      : 0
    const availableHeight = plotHeight.value - 76 - noteBandHeight
    const yCount = facet
      ? 4
      : literalRuler.value
        ? 5
        : Math.max(2, Math.min(5, Math.floor(availableHeight / (type.value.size.tick * 2 + 12))))
    const yBase = scaleLinear(yDomain, [0, 1])
    const yAuto = zoom.value?.y || yAxis?.range ? yBase : yBase.nice(yCount, { integer: props.fmt === 'integer' })
    const yNice =
      !zoom.value?.y && yAxis?.partialRange
        ? scaleLinear(withPartialRange(yAuto.domain(), yAxis, 'yaxis'), [0, 1])
        : yAuto
    const inDomain = (values, domain) => values.filter(value => value >= domain[0] && value <= domain[1])
    const yValues = yAxis?.ticks
      ? inDomain(
          yAxis.ticks.map(tick => tick.value),
          yNice.domain()
        )
      : yNice.ticks(yCount)
    // In a workspace's locale an axis reads in the unit of its farthest tick (`reach`).
    const label = (value, axis, fmt, step, reach = null) =>
      axis?.ticks?.find(tick => tick.value === value)?.text ??
      savedTickLabel(value, axis?.number, {
        fmt: axis ? '' : fmt,
        currency: props.currency,
        locale: unref(savedFigure)?.locale || null,
        reach,
        step,
      })
    const yReach = yValues.reduce((m, value) => Math.max(m, Math.abs(value)), 0)
    const yTexts = yValues.map(value => label(value, yAxis, props.fmt, yNice.step(), yReach))
    const literalY = literalYLayout(yNice.domain())
    const left = props.yCategories
      ? Math.min(
          labelColumnMax(width.value),
          Math.max(72, ...props.yCategories.map(c => measureText(c.label, type.value.font.tick) + 20))
        )
      : yAxis?.visible === false || yAxis?.tickLabels === false
        ? 14
        : literalY
          ? Math.max(
              literalY.left,
              ...yTexts.flatMap((text, i) =>
                literalY.rows[i]?.text == null ? [measureText(text, type.value.font.tick) + 14] : []
              )
            )
          : Math.max(42, ...yTexts.map(text => measureText(text, type.value.font.tick) + 14))
    const top = (literalY?.top || 26) + noteBandHeight
    const categoryMargins = facet?.plan.value.categoryMargins,
      valueMargins = facet?.plan.value.valueMargins
    // Markers are drawn whole. An axis its data ranges (not zoomed, no
    // authored end) keeps its domain, zero-anchored and niced, and draws it
    // just far enough inside the plot that the marks at its ends fit
    // (`markPads`, `markInsets`). An authored end stays on the edge, so what
    // it cuts off stays cut off, as in Plotly; so does an axis a facet shares
    // with a Cartesian panel, which draws edge to edge.
    const pads = requests.flatMap(extent => (extent.markPads ? [extent.markPads] : []))
    const insetEnds = (key, domain, extent) => {
      const axis = key === 'x' ? xAxis : yAxis
      if (zoom.value?.[key] || axis?.range || facet?.plan.value.markInset?.[key] === false) return [0, 0]
      const ends = markInsets(
        pads.flatMap(pad => pad[key]),
        domain,
        extent
      )
      return ends.map((px, end) => (axis?.partialRange?.[end] == null ? px : 0))
    }
    const reversedX = !!xAxis?.coordinate?.reversed
    const xLabelsShown = xAxis?.visible !== false && xAxis?.tickLabels !== false
    const titleRow = categoryTitle.value ? lineBox(type.value.size.axisTitle) + 8 : 0
    const minHeight = Math.max(24, type.value.size.label + 12)
    // The bottom axis between the margins. Category names take the bar
    // charts' rule (`planCategoryLabels`), and the bottom margin is what they
    // measure, above the axis title's row; numeric ticks take the value axes'
    // (`numericAxisTicks`). Either reports how far a label reaches past the
    // SVG's edges, so the margins can grow to hold it.
    const placeX = (marginLeft, marginRight) => {
      const x0 = marginLeft,
        x1 = x0 + Math.max(20, width.value - marginLeft - marginRight)
      const [lo, hi] = props.xCategories ? [0, 0] : insetEnds('x', xDomain, x1 - x0)
      const scale = scaleLinear(xDomain, reversedX ? [x1 - lo, x0 + hi] : [x0 + lo, x1 - hi])
      if (props.xCategories) {
        if (!xLabelsShown) return { scale, ticks: [], categoryPlan: null, overflow: { left: 0, right: 0 } }
        const plan = planCategoryLabels(
          props.xCategories.map(category => category.label),
          props.xCategories.map(category => scale(category.value)),
          {
            step: scale(1) - scale(0),
            font: type.value.font.label,
            size: type.value.size.label,
            minHeight,
            maxHeight: Math.min(X_AXIS_MAX_H, Math.max(minHeight, plotHeight.value - top - 40 - titleRow)),
            width: width.value,
            straight: !!xAxis?.straight,
          }
        )
        return { scale, ticks: [], categoryPlan: { ...plan, height: plan.height + titleRow }, overflow: plan.overflow }
      }
      // Authored ticks print as they are; one without its text is written to
      // the finest step between them, so neighbours never read alike.
      const authored =
        xAxis?.ticks &&
        inDomain(
          xAxis.ticks.map(tick => tick.value).sort((a, b) => a - b),
          xDomain
        )
      const gaps = authored
        ?.slice(1)
        .map((value, i) => value - authored[i])
        .filter(gap => gap > 0)
      const xReach = Math.max(...scale.domain().map(Math.abs))
      const widthOf = (value, step) => measureText(label(value, xAxis, props.xFmt, step, xReach), type.value.font.tick)
      const { values, step } = authored
        ? { values: authored, step: gaps.length ? Math.min(...gaps) : 0 }
        : numericAxisTicks(scale, x1 - x0, widthOf)
      const ticks = values
        .map(value => ({ value, px: scale(value), text: label(value, xAxis, props.xFmt, step, xReach) }))
        .sort((a, b) => a.px - b.px)
      const overflow = { left: 0, right: 0 }
      if (xLabelsShown)
        for (const tick of ticks) {
          const half = measureText(tick.text, type.value.font.tick) / 2
          overflow.left = Math.max(overflow.left, 2 - (tick.px - half))
          overflow.right = Math.max(overflow.right, tick.px + half - (width.value - 2))
        }
      return { scale, ticks, categoryPlan: null, overflow }
    }
    // A turned first name, or a tick label at the plot's end, that would run
    // past the SVG widens its margin, as far as a label column may
    // (`fitEdgeMargins`). The chart's own needs are published before the
    // shared facet margins apply, so peers never feed the shared result back in.
    const fitted = fitEdgeMargins(placeX, left, RIGHT_PAD + (inlineTools.value ? TOOLS_GUTTER : 0), width.value)
    const own = { left: fitted.left, right: fitted.right }
    let axis = fitted.axis
    const margins = {
      left: Math.max(own.left, categoryMargins?.left || 0),
      right: Math.max(own.right, categoryMargins?.right || 0),
    }
    if (margins.left !== own.left || margins.right !== own.right) axis = placeX(margins.left, margins.right)
    const { categoryPlan } = axis
    const ownFacetMargins = {
      ...own,
      top,
      bottom: categoryPlan ? Math.max(literalY?.bottom || 0, categoryPlan.height) : literalY?.bottom || 50,
    }
    if (literalY) ownFacetMargins.minimumPlotHeight = literalY.minimumPlotHeight
    margins.top = Math.max(ownFacetMargins.top, valueMargins?.top || 0)
    margins.bottom = Math.max(ownFacetMargins.bottom, valueMargins?.bottom || 0)
    const plot = {
      x: margins.left,
      y: margins.top,
      w: Math.max(20, width.value - margins.left - margins.right),
      h: Math.max(40, plotHeight.value - margins.top - margins.bottom),
    }
    // The clip cuts what a zoom or an authored range, whole or partial,
    // leaves outside, never the ink of a mark at an end its data sets: on
    // every other axis it reaches past the plot as far as the widest mark
    // does. Where the scale is inset (`insetEnds`) that ink is already inside
    // and the pad changes nothing; a facet sharing the axis with a Cartesian
    // panel draws edge to edge, and the pad is what keeps its end marks whole.
    const clipPad = key => {
      const axis = key === 'x' ? xAxis : yAxis
      if (zoom.value?.[key] || axis?.range || axis?.partialRange) return 0
      return Math.max(0, ...pads.flatMap(pad => pad[key]).map(([, reach]) => reach))
    }
    const [padX, padY] = [clipPad('x'), clipPad('y')]
    const clip = { x: plot.x - padX, y: plot.y - padY, w: plot.w + 2 * padX, h: plot.h + 2 * padY }
    const noteBand = noteBandHeight ? { y: 26, h: noteBandHeight } : null
    const xScale = axis.scale
    const [yLo, yHi] = props.yCategories ? [0, 0] : insetEnds('y', yNice.domain(), plot.h)
    const yScale = props.yCategories
      ? scaleLinear(props.yDomain, [plot.y, plot.y + plot.h])
      : scaleLinear(
          yNice.domain(),
          yAxis?.coordinate?.reversed ? [plot.y + yLo, plot.y + plot.h - yHi] : [plot.y + plot.h - yLo, plot.y + yHi],
          { step: yNice.step() }
        )
    const xTicks = axis.ticks
    const categoryLabels = (categoryPlan?.labels || []).map(label => ({
      ...label,
      key: label.xi,
      y: plot.y + plot.h + label.y,
    }))
    // Each axis' name, fitted to its row with the full name in a <title>:
    // the value axis' above the plot from the chart's left edge, short of the
    // frame's tools, the bottom axis' centred under the plot.
    const axisTitles = []
    const addTitle = (key, full, x, y, available, anchor) => {
      if (full) axisTitles.push({ key, full, x, y, anchor, text: fitLabel(full, available, type.value.font.axisTitle) })
    }
    if (yAxis?.visible !== false)
      addTitle(
        'left',
        yAxis ? yAxis.title : props.yLabel,
        0,
        12,
        width.value - (inlineTools.value ? TOOLS_GUTTER : 0) - 2,
        'start'
      )
    if (xAxis?.visible !== false)
      addTitle('bottom', categoryTitle.value, plot.x + plot.w / 2, plotHeight.value - 5, plot.w, 'middle')
    const yTicks = props.yCategories
      ? props.yCategories.map(c => ({
          value: c.value,
          px: yScale(c.value),
          full: c.label,
          text: fitLabel(c.label, left - 18, type.value.font.tick),
        }))
      : yValues.map((value, i) => {
          const row = literalY?.rows.find(tick => tick.value === value)
          return {
            value,
            px: yScale(value),
            text: yTexts[i],
            ...(row ? { height: row.height, ...(row.lines ? { lines: row.lines } : {}) } : {}),
          }
        })
    return {
      plot,
      clip,
      xScale,
      yScale,
      xTicks,
      categoryLabels,
      yTicks,
      axisTitles,
      partialRangeInvalid,
      noteBand,
      ownFacetMargins,
      axisHeightFits: plotHeight.value - margins.top - margins.bottom >= 40,
      noteBandFits: plotHeight.value - margins.top - margins.bottom >= 40,
      noteBandPath: requests.find(extent => extent.noteBandPath)?.noteBandPath,
    }
  })
  if (facet?.setMargins) {
    watch(
      () => layout.value?.ownFacetMargins,
      value => {
        if (value) facet.setMargins(value)
      },
      { flush: 'sync' }
    )
    onBeforeUnmount(() => facet.setMargins(null))
  }
  const { placement, shedMark } = useAnnotationLayout(
    () =>
      layout.value && {
        bounds: { x: 0, y: 0, w: width.value, h: plotHeight.value },
        reserved: [{ x: 0, y: 0, w: width.value, h: 20 }],
        plot: layout.value.plot,
        noteBand: layout.value.noteBand,
        right: inlineTools.value ? width.value - TOOLS_GUTTER : width.value,
        type: type.value,
      }
  )
  // A label the placement pass could not fit is part of what the chart says.
  const ariaLabel = computed(
    () => `${[props.name, unplacedPhrase(placement.value.shed.length)].filter(Boolean).join(', ')}. ${props.keyHint}`
  )
  watch(
    layout,
    geometry => {
      if (!geometry || geometry !== layout.value || !savedAxes.value.left) return
      const { plot, xTicks, yTicks } = geometry
      if (geometry.partialRangeInvalid) {
        quality?.unsupported({
          code: 'axis.partial_range',
          path: `layout.${geometry.partialRangeInvalid}.range`,
          message: 'The supplied endpoint cannot form an increasing numeric viewport. Plotly retained.',
        })
        return
      }
      if (!geometry.noteBandFits && geometry.noteBand) {
        quality?.unsupported({
          code: 'annotation.label_overflow',
          path: geometry.noteBandPath || 'layout.annotations',
          message: 'The complete notes leave too little space for this numeric chart. Plotly retained.',
        })
        return
      }
      const x = savedAxes.value.category,
        y = savedAxes.value.left
      const horizontal = ticks =>
        ticks.some((tick, index) => {
          const half = measureText(tick.text, type.value.font.tick) / 2
          const previous = ticks[index - 1]
          return (
            tick.px - half < 0 ||
            tick.px + half > width.value ||
            (previous && tick.px - half < previous.px + measureText(previous.text, type.value.font.tick) / 2 + 6)
          )
        })
      // Category names that read alike even cut in their middles keep Plotly,
      // which prints them in full.
      const xCrowded =
        x?.visible !== false &&
        x?.tickLabels !== false &&
        (horizontal(xTicks) || alikeTexts(geometry.categoryLabels).size > 0)
      const orderedY = [...yTicks].sort((a, b) => a.px - b.px)
      const yCrowded =
        y?.visible !== false &&
        y?.tickLabels !== false &&
        orderedY.some(
          (tick, index) =>
            index &&
            tick.text &&
            orderedY[index - 1].text &&
            tick.px - orderedY[index - 1].px <
              ((tick.height || type.value.size.tick) + (orderedY[index - 1].height || type.value.size.tick)) / 2 + 4
        )
      if (xCrowded || yCrowded || !geometry.axisHeightFits || plot.w < Math.min(120, width.value * 0.4))
        quality?.unsupported({
          code: 'axis.labels_overflow',
          path: xCrowded ? 'layout.xaxis' : 'layout.yaxis',
          message: 'These authored numeric labels do not fit this chart width.',
        })
    },
    { flush: 'post' }
  )
  provide(
    CHART_SCALES,
    computed(() =>
      layout.value
        ? (() => {
            const categoryX = value => {
              const category =
                typeof value === 'string' && props.xCategories?.find(category => category.label === value)
              const coordinate = category
                ? category.value
                : value && typeof value === 'object'
                  ? value.categoryIndex
                  : value
              return layout.value.xScale(coordinate)
            }
            return {
              plot: layout.value.plot,
              bounds: { x: 0, y: 0, w: width.value, h: plotHeight.value },
              noteWrapWidth: Math.max(
                0,
                width.value - labelColumnMax(width.value) - RIGHT_PAD - (inlineTools.value ? TOOLS_GUTTER : 0)
              ),
              noteBand: layout.value.noteBand,
              x: categoryX,
              sourceX: categoryX,
              xs: props.xCategories?.map(category => category.label),
              y: layout.value.yScale,
              horizontal: false,
            }
          })()
        : null
    )
  )
  defineExpose({ layout, width, zoom, resetZoom })
</script>

<style scoped>
  /* Full screen (ChartFrame): the plot takes what the legend leaves, at
     least its explicit min-height. Its size never comes from the SVG it
     holds, or the measured height could only ever grow. */
  .dot-numeric-content.is-expanded {
    flex: 1 0 auto;
    display: flex;
    flex-direction: column;
  }
  .dot-numeric-content.is-expanded .dot-numeric-plot {
    flex: 1 0 0;
    contain: size;
  }
  .dot-numeric-plot {
    position: relative;
    /* A sideways finger scrubs the readings; the page keeps vertical scroll and pinch-zoom. */
    touch-action: pan-y pinch-zoom;
  }
  .dot-numeric-plot > svg {
    user-select: none;
  }
  .dot-numeric-brush {
    fill: hsl(var(--primary, 36 92% 47%) / 0.12);
    stroke: hsl(var(--primary, 36 92% 47%) / 0.5);
    pointer-events: none;
  }
  .dot-numeric-plot:focus-visible {
    border-radius: 0.5rem;
  }
  svg {
    display: block;
    overflow: visible;
  }
  text {
    fill: hsl(var(--muted-foreground, 24 5% 45%));
    font-size: var(--dot-chart-tick-size, 11px);
    font-family: inherit;
  }
  .dot-numeric-grid {
    stroke: hsl(var(--border, 24 6% 90%));
    stroke-width: 1;
    shape-rendering: crispEdges;
  }
  .dot-numeric-zero {
    stroke: hsl(var(--muted-foreground, 24 5% 45%));
    stroke-opacity: 0.5;
  }
  /* Digits of one width, as the Cartesian shell's ticks, so a scatter's and a
     bar chart's rulers line their numbers up alike. */
  .dot-axis-tick {
    font-variant-numeric: tabular-nums;
  }
  .dot-axis-title {
    font-size: var(--dot-chart-axis-title-size, 11px);
    font-weight: 600;
    pointer-events: none;
  }
  .dot-numeric-empty {
    padding: 3rem 1rem;
    text-align: center;
    color: hsl(var(--muted-foreground, 24 5% 45%));
  }
</style>
