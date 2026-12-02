<template>
  <ChartFrame
    ref="frame"
    :name="name"
    :controls="showTools"
    :exporter="exportChart"
    :clear-reading="clearReading"
    class="dot-heatmap"
  >
    <div ref="host" class="dot-heatmap-host" :class="{ 'dot-heatmap-paged': layout && !slotHasContent(slots.default) }">
      <HeatmapPrintTable
        v-if="layout && !slotHasContent(slots.default)"
        :pivot="pivot"
        :layout="layout"
        :name="name"
        :row-label="rowTitle"
        :has-size="!!spec.size"
        :size-label="sizeTitle"
        :legend="legendLabels"
        :diverging="diverging"
        :opacity-of="opacityOf"
        :color-of="colorOf"
        :color-stops="colorRuler?.stops"
        :show-scale="colorRuler?.legend !== false"
        :fmt-opts="fmtOpts"
      />
      <div v-if="layout" ref="viewport" class="dot-heatmap-viewport" @scroll="onScroll">
        <div
          ref="wrap"
          class="dot-heatmap-wrap"
          :style="{ width: `${layout.width}px`, height: `${layout.height}px` }"
          tabindex="0"
          role="group"
          aria-roledescription="heatmap"
          :aria-label="ariaLabel"
          :data-dot-probe-points="probePoints"
          :data-dot-active-key="hover ? `${hover.yi}-${hover.xi}` : null"
          @pointerenter="tooltip?.cancelLeave()"
          @pointermove="onPointerMove"
          @pointerleave="leaveTooltip"
          @pointerdown="onPointerDown"
          @pointerup="onPointerUp"
          @pointercancel="cancelPointer"
          @click="onClick"
          @keydown="onKey"
          @blur="leaveTooltip"
        >
          <span class="sr-only" aria-live="polite">{{ announcement }}</span>
          <svg
            :width="layout.width"
            :height="layout.height"
            :viewBox="`0 0 ${layout.width} ${layout.height}`"
            class="dot-heatmap-svg"
            data-chart-svg
            aria-hidden="true"
          >
            <defs>
              <linearGradient :id="gradientId" x1="0" x2="1" y1="0" y2="0">
                <template v-if="colorRuler?.stops">
                  <stop
                    v-for="([offset, color], index) in colorRuler.stops"
                    :key="index"
                    :offset="offset"
                    :stop-color="color"
                  />
                </template>
                <template v-else>
                  <stop offset="0" class="dot-heat-stop-lo" />
                  <stop offset="1" class="dot-heat-stop-hi" />
                </template>
              </linearGradient>
              <linearGradient :id="`${gradientId}-neg`" x1="0" x2="1" y1="0" y2="0">
                <stop offset="0" class="dot-heat-stop-neg-hi" />
                <stop offset="1" class="dot-heat-stop-neg-lo" />
              </linearGradient>
            </defs>

            <!-- Column labels along the top: fitted, thinned, or turned when they are long. -->
            <g class="dot-heat-xlabels">
              <text
                v-for="label in layout.xLabels"
                :key="`x${label.xi}`"
                :x="label.x"
                :y="label.y"
                :text-anchor="layout.rotateX ? 'start' : 'middle'"
                :transform="layout.rotateX ? `rotate(-45 ${label.x} ${label.y})` : undefined"
                class="dot-heat-label"
                :class="{ 'dot-heat-label--active': hover && hover.xi === label.xi }"
              >
                <title>{{ label.full }}</title>
                {{ label.text }}
              </text>
            </g>

            <!-- Row labels down the left, with the optional size column beside them. -->
            <g class="dot-heat-ylabels">
              <template v-for="label in layout.yLabels" :key="`y${label.yi}`">
                <text
                  :x="layout.labelW - 8"
                  :y="label.y"
                  text-anchor="end"
                  dominant-baseline="central"
                  class="dot-heat-label"
                  :class="{ 'dot-heat-label--active': hover && hover.yi === label.yi }"
                >
                  <title>{{ label.full }}</title>
                  {{ label.text }}
                </text>
                <text
                  v-if="label.size"
                  :x="layout.labelW + layout.sizeW - 10"
                  :y="label.y"
                  text-anchor="end"
                  dominant-baseline="central"
                  class="dot-heat-size"
                >
                  {{ label.size }}
                </text>
              </template>
            </g>

            <g class="dot-heat-headers">
              <text
                v-for="header in layout.headers"
                :key="header.key"
                :x="header.x"
                :y="header.y"
                text-anchor="end"
                class="dot-heat-header"
              >
                <title v-if="header.text !== header.full">{{ header.full }}</title>
                {{ header.text }}
              </text>
            </g>

            <HeatmapCells :cells="layout.cells" />

            <!-- The hovered cell -->
            <rect v-if="hover" v-bind="cellBox(hover.xi, hover.yi)" rx="2" class="dot-heat-focus" />

            <!-- Colour legend: what is coloured, and the ramp with its bounds. -->
            <g
              v-if="layout.legend"
              class="dot-heat-legend"
              :transform="`translate(${layout.legend.x}, ${layout.legend.y})`"
            >
              <text
                v-if="layout.legend.title"
                :x="-layout.legend.loW - 20"
                :y="LEGEND_BAR_H / 2"
                text-anchor="end"
                dominant-baseline="central"
                class="dot-heat-legend-title"
              >
                {{ layout.legend.title }}
              </text>
              <text
                x="-8"
                :y="LEGEND_BAR_H / 2"
                text-anchor="end"
                dominant-baseline="central"
                class="dot-heat-legend-label"
              >
                {{ legendLabels.lo }}
              </text>
              <template v-if="diverging">
                <rect
                  x="0"
                  y="0"
                  :width="LEGEND_W / 2"
                  :height="LEGEND_BAR_H"
                  rx="2"
                  :fill="`url(#${gradientId}-neg)`"
                />
                <rect
                  :x="LEGEND_W / 2"
                  y="0"
                  :width="LEGEND_W / 2"
                  :height="LEGEND_BAR_H"
                  rx="2"
                  :fill="`url(#${gradientId})`"
                />
                <text :x="LEGEND_W / 2" :y="LEGEND_BAR_H + 12" text-anchor="middle" class="dot-heat-legend-label">
                  0
                </text>
              </template>
              <rect v-else x="0" y="0" :width="LEGEND_W" :height="LEGEND_BAR_H" rx="2" :fill="`url(#${gradientId})`" />
              <text :x="LEGEND_W + 8" :y="LEGEND_BAR_H / 2" dominant-baseline="central" class="dot-heat-legend-label">
                {{ legendLabels.hi }}
              </text>
            </g>

            <!-- Annotations anchor to data labels through the provided scales. -->
            <slot />
            <ChartShedCount :mark="shedMark" />
          </svg>
        </div>
      </div>
      <Transition name="dot-tip" type="transition">
        <ChartTooltip
          v-if="hover && layout"
          ref="tooltip"
          :extension="tooltipExtension"
          :point="previewPoint"
          :host="wrap"
          :label="detailLabel"
          :x="cellMidX(hover.xi) - scrollLeft"
          :y="cellTop(hover.yi)"
          :frame-width="width"
          :frame-height="layout.height"
          :strict-bounds="!!cellPresentation"
          @activate="activateSelection"
          @close="dismissDetail($event)"
        >
          <template v-if="hoverReading?.lines?.length">
            <div class="dot-tip-title">{{ hoverReading.lines[0] }}</div>
            <div v-for="(line, i) in hoverReading.lines.slice(1)" :key="i" class="dot-tip-authored">{{ line }}</div>
          </template>
          <template v-else>
            <div class="dot-tip-title">{{ pivot.ys[hover.yi] }}</div>
            <div class="dot-tip-row">
              <span>{{ pivot.xs[hover.xi] }}</span>
              <span class="dot-tip-value">{{ hoverValue }}</span>
            </div>
          </template>
          <div v-if="hoverSize" class="dot-tip-row">
            <span>{{ sizeTitle }}</span>
            <span class="dot-tip-value">{{ hoverSize }}</span>
          </div>
          <div v-if="canDetail && !tooltipExtension?.hasPreview" class="dot-tip-hint">
            <span>{{ detailLabel }}</span>
            <span aria-hidden="true">→</span>
          </div>
        </ChartTooltip>
      </Transition>
      <div v-if="!layout && width && rows.length" class="dot-heatmap-empty" data-chart-empty>{{ emptyMessage }}</div>
    </div>
    <ChartTooltipDetail
      v-if="detailPoint && tooltipExtension"
      :extension="tooltipExtension"
      :point="detailPoint"
      :name="name"
      :theme-style="detailTheme"
      :dark="detailDark"
      @close="dismissDetail(true)"
    />
  </ChartFrame>
</template>

<script setup>
  import { ref, shallowRef, computed, provide, useSlots, watch, nextTick, inject, unref, reactive } from 'vue'
  import ChartFrame from './ChartFrame.vue'
  import ChartTooltip from './ChartTooltip.vue'
  import ChartTooltipDetail from './ChartTooltipDetail.vue'
  import { useChartProbe, probeSelection, probeData } from './chartProbe'
  import { chartDetailTheme } from './chartDetailTheme'
  import { buildHeatmapDrillSelection } from './drillSelection'
  import { isTouch, isTap, pressAt, useTouchReading } from './chartPointer'
  import { gridKey, dismissKey, actionKey } from './chartKeys'
  import HeatmapCells from './HeatmapCells.vue'
  import HeatmapPrintTable from './HeatmapPrintTable.vue'
  import { useFigureExport } from './chartExport'
  import { useElementSize } from './useElementSize'
  import { CHART_SCALES, CHART_EXTENTS, nextChartId, slotHasContent } from './chartContext'
  import { useAnnotationLayout } from './useAnnotationLayout'
  import { overlaps, unplacedPhrase } from './annotationPlacement'
  import ChartShedCount from './ChartShedCount.vue'
  import {
    resolveHeatmapColumns,
    pivotHeatmap,
    labelStep,
    cellOpacity,
    rampShape,
    compactValue,
    humanizeColumn,
  } from './heatmapLayout'
  import { measureText, fitLabel } from './textMeasure'
  import { alikeTexts } from './categoryLabels'
  import { useChartTypography, turnedStep } from './chartTypography'
  import { CHART_NAME, falsy } from './chartProps'
  import { formatKpi, preciseValueLabel } from '@/utils/kpiFormat'
  import { SAVED_FIGURE } from './savedFigureContext'
  import { CHART_QUALITY } from './chartQuality'
  import { continuousColorScale } from './continuousColor'
  import { inkOn, contrastRatio } from './seriesColors'
  import {
    RIGHT_PAD,
    TOOLS_GUTTER,
    NOTE_BAND_MIN,
    LABEL_COLUMN,
    labelColumnMax,
    TURN,
    HEATMAP,
    heatmapRowHeight,
  } from './chartMetrics'

  /**
   * A matrix of one value over two categories: cohort retention, weekday ×
   * hour activity, product × region. Long rows (x, y, value) or wide rows
   * (one label column, the rest numeric); roles are inferred when not named.
   */
  const props = defineProps({
    rows: { type: Array, required: true },
    columns: { type: Array, default: null },
    x: { type: String, default: '' },
    y: { type: String, default: '' },
    value: { type: String, default: '' },
    /** Optional per-row count shown beside the row label (a cohort's size). */
    sizeCol: { type: String, default: '' },
    /** The size column's header; the column's own name when not given. */
    sizeLabel: { type: String, default: '' },
    fmt: { type: String, default: '' },
    currency: { type: String, default: '' },
    /** 'auto' prints values when every one fits its cell; true/false force it. */
    showValues: { type: [Boolean, String], default: 'auto' },
    /** 'auto' diverges when any value is negative; 'sequential' | 'diverging' force it. */
    colorScale: { type: String, default: 'auto' },
    name: { type: String, default: CHART_NAME },
    /**
     * The height a card holds for the grid. A card that keeps a minimum height
     * (an answer: `saved-min-height`) has its rows fill it, between the cell
     * bounds, so the card ends where the colour key does; anywhere else, an
     * image included, the grid takes the height its rows give it.
     */
    height: { type: Number, default: 0 },
    /** The frame's tools gutter; `[Boolean, String]` like `show-values`, so markup's `controls="false"` is false. */
    controls: { type: [Boolean, String], default: true },
    tooltipExtension: { type: Object, default: null },
    selectHandler: { type: Function, default: null },
    drillLabel: { type: String, default: '' },
    drillContext: { type: Object, default: null },
  })

  // The kit's type, one source for what the grid measures and what it draws.
  const chartText = useChartTypography()
  const savedFigure = inject(SAVED_FIGURE, null)
  const savedAxes = computed(() => unref(savedFigure)?.axes)
  const colorRuler = computed(() => unref(savedFigure)?.colorRuler)
  const colorOf = computed(() => (colorRuler.value?.stops ? continuousColorScale(colorRuler.value) : null))
  const quality = inject(CHART_QUALITY, null)
  const cellPresentation = computed(() => {
    const cells = unref(savedFigure)?.cellReadings
    return cells ? new Map(cells.map(cell => [JSON.stringify([cell.x, cell.y]), cell])) : null
  })
  // A figure's label colour (`textfont.color`) is kept on every cell it reads
  // on, at the AA ratio for text; a cell it would vanish into takes the ink
  // that contrasts with its own fill.
  const cellInk = fill => {
    const authored = unref(savedFigure)?.labelColor
    return authored && contrastRatio(authored, fill) >= 4.5 ? authored : inkOn(fill)
  }
  const presentationAt = (xi, yi) =>
    cellPresentation.value?.get(JSON.stringify([pivot.value.xs[xi], pivot.value.ys[yi]]))
  const CELL_GAP = 2
  const X_HEADER_MAX_H = 150
  const LEGEND_W = 120
  const LEGEND_BAR_H = 8
  const SIZE_COL_W = 52
  const noteExtents = reactive(new Map())
  provide(CHART_EXTENTS, {
    set: (id, value) => noteExtents.set(id, value),
    remove: id => noteExtents.delete(id),
  })
  // Past this, cells are a few pixels and the reader needs an aggregate, not a grid.
  const MAX_CELLS = 5000

  const gradientId = nextChartId('dot-heat-grad')
  const slots = useSlots()
  const frame = ref(null)
  const host = ref(null)
  const { download: exportChart } = useFigureExport(host, () => ({ name: props.name }))
  const wrap = ref(null)
  const viewport = ref(null)
  const scrollLeft = ref(0)
  const hover = ref(null)
  const clearReading = () => (hover.value = null)
  const detailPoint = shallowRef(null)
  const detailTheme = shallowRef({})
  const detailDark = ref(false)
  let pointerStart = null
  // The cell a tap selected, activated by the click that ends it.
  let tapped = null
  let lastPointer = null
  let dismissedAt = null
  watch(viewport, element => {
    scrollLeft.value = element?.scrollLeft || 0
  })
  const { width } = useElementSize(host)
  const showTools = computed(() => !falsy(props.controls))
  const inlineTools = computed(() => frame.value?.inlineTools ?? showTools.value)

  const spec = computed(() =>
    resolveHeatmapColumns(props.rows, props.columns, {
      x: props.x,
      y: props.y,
      value: props.value,
      size: props.sizeCol,
    })
  )
  const pivot = computed(() =>
    spec.value ? pivotHeatmap(props.rows, spec.value) : { xs: [], ys: [], cells: [], sizes: [], min: 0, max: 0 }
  )
  const sizeTitle = computed(() => props.sizeLabel || humanizeColumn(spec.value?.size))
  // A saved figure's rows are named by its y axis title, when it has one; its
  // row column otherwise carries a placeholder name, never drawn.
  const rowTitle = computed(() => (savedAxes.value ? savedAxes.value.left?.title || '' : humanizeColumn(spec.value?.y)))
  watch(pivot, () => {
    dismissDetail()
  })
  watch([() => props.tooltipExtension, () => props.tooltipExtension?.selectionRevision, () => props.drillContext], () =>
    dismissDetail()
  )
  const diverging = computed(() => {
    if (colorRuler.value) return false
    if (props.colorScale === 'diverging') return true
    if (props.colorScale === 'sequential') return false
    return pivot.value.min < 0
  })
  const shape = computed(() => (colorRuler.value ? 'linear' : rampShape(pivot.value.cells)))
  const fmtOpts = computed(() => ({ fmt: props.fmt, currency: props.currency }))
  const opacityOf = v =>
    colorOf.value
      ? v == null
        ? 0
        : 1
      : cellOpacity(v, {
          min: colorRuler.value?.min ?? pivot.value.min,
          max: colorRuler.value?.max ?? pivot.value.max,
          diverging: diverging.value,
          shape: shape.value,
        })

  const legendLabels = computed(() => {
    const { min, max } = colorRuler.value || pivot.value
    if (diverging.value) {
      const m = Math.max(Math.abs(min), Math.abs(max))
      return { lo: compactValue(-m, fmtOpts.value), hi: compactValue(m, fmtOpts.value) }
    }
    return { lo: compactValue(min, fmtOpts.value), hi: compactValue(max, fmtOpts.value) }
  })

  // Geometry for the measured width, computed once per width or data change:
  // cells as square as the width allows between a floor and a cap, labels
  // fitted or turned, every cell's box, tint and reading.
  const layout = computed(() => {
    const type = chartText.value
    const LABEL_FONT = type.font.label
    const VALUE_FONT = type.font.value
    // The column header holds one straight label and its gap.
    const X_HEADER_H = Math.max(26, type.size.label + 14)
    const w = width.value
    const s = spec.value
    const p = pivot.value
    if (!s || !w || !p.xs.length || !p.ys.length) return null
    const colCount = p.xs.length
    const rowCount = p.ys.length
    if (colCount * rowCount > MAX_CELLS) return null

    const rulerLabels = (values, axis) => {
      if (axis?.visible === false || axis?.tickLabels === false) return []
      if (axis?.ticks) {
        const indices = new Map(values.map((value, index) => [value, index]))
        const labels = axis.ticks.map(tick => ({ index: indices.get(tick.value), full: tick.text }))
        return axis.tickPolicy === 'adaptive' ? labels.sort((a, b) => a.index - b.index) : labels
      }
      return values.map((full, index) => ({ index, full }))
    }
    const xReadings = rulerLabels(p.xs, savedAxes.value?.category),
      yReadings = rulerLabels(p.ys, savedAxes.value?.left)
    const automaticX = savedAxes.value?.category?.tickPolicy === 'adaptive',
      automaticY = savedAxes.value?.left?.tickPolicy === 'adaptive',
      strictX = savedAxes.value?.category?.ticks && !automaticX
    const columnFor = textW => Math.min(labelColumnMax(w), Math.max(LABEL_COLUMN.min, Math.ceil(textW) + 16))
    let labelW = columnFor(yReadings.reduce((m, label) => Math.max(m, measureText(label.full, LABEL_FONT)), 0))
    let sizeW = s.size ? SIZE_COL_W : 0
    const rightPad = RIGHT_PAD + (inlineTools.value ? TOOLS_GUTTER : 0)
    // The row names and the size column are headed by their own names in the
    // column labels' band, as the print table heads them. A header widens its
    // column with whatever the cells can spare above full size; a narrow grid
    // keeps its cells, and its headers make do with the band.
    const HEADER_FONT = type.font.axisTitle
    const rowHeader = yReadings.length ? rowTitle.value : ''
    let spare = Math.max(0, w - labelW - sizeW - rightPad - HEATMAP.cellMax * colCount)
    const widen = (column, wanted) => {
      const extra = Math.min(spare, Math.max(0, wanted - column))
      spare -= extra
      return column + extra
    }
    labelW = widen(labelW, columnFor(measureText(rowHeader, HEADER_FONT)))
    if (s.size) sizeW = widen(sizeW, Math.ceil(measureText(sizeTitle.value, HEADER_FONT)) + 18)
    const plotX = labelW + sizeW
    const noteBandH = slotHasContent(slots.default)
      ? Math.max(NOTE_BAND_MIN, ...[...noteExtents.values()].map(extent => extent.noteBandHeight || 0))
      : 0
    let cellW = Math.max(HEATMAP.cellMin, (w - plotX - rightPad) / colCount)
    let effRightPad = rightPad

    // Column labels: straight when they fit their cell, turned 45° when they
    // don't, thinned only when even a turned label has no room. Labels the
    // author kept straight never turn.
    const xWidths = xReadings.map(label => measureText(label.full, LABEL_FONT))
    const straightStep = labelStep(cellW)
    const fitsStraight = xWidths.filter(x => x <= cellW * straightStep - 6).length >= xReadings.length * 0.7
    const rotateX = !fitsStraight && !savedAxes.value?.category?.straight
    if (rotateX && xReadings.length) {
      // Turned -45° labels extend up-right from their column center; reserve
      // bounded right padding so the rightmost header isn't truncated at the edge.
      const maxExtraRight = Math.floor(w * 0.25)
      for (let pass = 0; pass < 2; pass++) {
        const step = strictX ? 1 : Math.max(1, Math.ceil(turnedStep(type.size.label) / Math.max(1, cellW)))
        let overhang = 0
        for (let index = 0; index < xReadings.length; index += step) {
          const { index: xi } = xReadings[index]
          const x = plotX + xi * cellW + cellW / 2 + 4
          const rightEnd = x + xWidths[index] * TURN + 4
          const edge = plotX + cellW * colCount + effRightPad
          if (rightEnd > edge) overhang = Math.max(overhang, rightEnd - edge)
        }
        if (overhang <= 0) break
        const room = Math.max(0, maxExtraRight - (effRightPad - rightPad))
        const grow = Math.min(Math.ceil(overhang), room)
        if (grow <= 0) break
        const nextCellW = (w - plotX - (effRightPad + grow)) / colCount
        if (nextCellW < HEATMAP.cellMin) break
        effRightPad += grow
        cellW = nextCellW
      }
    }
    const contentWidth = plotX + cellW * colCount + effRightPad
    const xStep = strictX
      ? 1
      : rotateX
        ? Math.max(1, Math.ceil(turnedStep(type.size.label) / Math.max(1, cellW)))
        : straightStep
    const headerH = rotateX ? Math.min(X_HEADER_MAX_H, Math.ceil(Math.max(...xWidths) * TURN) + 18) : X_HEADER_H
    const authoredLabels =
      cellPresentation.value && [...cellPresentation.value.values()].some(cell => Object.hasOwn(cell, 'label'))
    // A card that keeps a height for the grid gets rows that fill it: grown
    // up to the cap, or eased down as far as a printed reading allows, so the
    // card ends at the colour key with no band under it.
    const fill =
      unref(savedFigure)?.minHeight && props.height > 0
        ? (props.height - noteBandH - headerH - HEATMAP.key) / rowCount
        : null
    const cellH =
      fill == null
        ? heatmapRowHeight(cellW, rowCount)
        : Math.min(HEATMAP.cellMax, Math.max(HEATMAP.cellMin, authoredLabels ? type.size.value + 4 : 0, fill))
    const plot = { x: plotX, y: noteBandH + headerH, w: cellW * colCount, h: cellH * rowCount }
    const noteBand = noteBandH ? { y: 0, h: noteBandH } : null
    const xLabels = []
    let axisOverflowPath
    const rulerPath = (axis, ref) =>
      `layout.${ref}${axis?.tickSource === 'axis' ? '' : `.${axis?.tickSource || 'ticktext'}`}`
    if (strictX && rotateX && turnedStep(type.size.label) > cellW)
      axisOverflowPath = rulerPath(savedAxes.value?.category, 'xaxis')
    // A label the author kept straight has the cells to the nearest label
    // shown beside it, so sparse authored ticks keep the room between them.
    // It never reaches past the chart's right edge, nor left past the plot
    // where the row or size header stands on its line.
    const leftEdge = rowHeader || s.size ? plotX : 0
    // Neighbours by column, since authored ticks may come in any order.
    const shownColumns = xReadings
      .filter((_, index) => index % xStep === 0)
      .map(reading => reading.index)
      .sort((a, b) => a - b)
    const straightRoom = (index, x) => {
      const at = shownColumns.indexOf(xReadings[index].index)
      const near = [shownColumns[at - 1], shownColumns[at + 1]]
        .filter(column => column != null)
        .map(column => Math.abs(column - xReadings[index].index))
      return (
        Math.min(cellW * (near.length ? Math.min(...near) : colCount), 2 * Math.min(x - leftEdge, contentWidth - x)) - 6
      )
    }
    for (let index = 0; index < xReadings.length; index += xStep) {
      const { index: xi, full } = xReadings[index]
      const x = rotateX ? plotX + xi * cellW + cellW / 2 + 4 : plotX + xi * cellW + cellW / 2
      // A turned label runs up and to the right: it may use the header's
      // height, but never leave the chart's right edge.
      const maxPx = rotateX
        ? Math.min((headerH - 12) / TURN, (contentWidth - x - 2) / TURN)
        : savedAxes.value?.category?.straight
          ? straightRoom(index, x)
          : cellW * xStep - 6
      const text = fitLabel(full, maxPx, LABEL_FONT)
      if (automaticX && text !== full) continue
      if (savedAxes.value?.category?.ticks && text !== full)
        axisOverflowPath = rulerPath(savedAxes.value?.category, 'xaxis')
      xLabels.push({ xi, full, text, x, y: plot.y - 8 })
    }
    if (automaticX && xReadings.length && !xLabels.length)
      axisOverflowPath = rulerPath(savedAxes.value?.category, 'xaxis')
    if (savedAxes.value?.category?.straight && alikeTexts(xLabels).size)
      axisOverflowPath = rulerPath(savedAxes.value.category, 'xaxis')
    const yStep = automaticY ? Math.max(1, Math.ceil((type.size.label + 4) / cellH)) : 1
    const yLabels = yReadings
      .filter((_, index) => index % yStep === 0)
      .map(({ index: yi, full }) => {
        const text = fitLabel(full, labelW - 12, LABEL_FONT)
        if (savedAxes.value?.left?.ticks && text !== full) axisOverflowPath = rulerPath(savedAxes.value?.left, 'yaxis')
        return {
          yi,
          full,
          text,
          y: plot.y + yi * cellH + cellH / 2,
          size: s.size && p.sizes[yi] != null ? formatKpi(p.sizes[yi], { fmt: 'integer' }) : '',
        }
      })

    // The size header may run left over the row names, as it must on a phone;
    // the row header then shows only where the two do not meet.
    const header = (key, full, right, room) => ({
      key,
      full,
      text: fitLabel(full, room, HEADER_FONT),
      x: right,
      y: plot.y - 8,
    })
    const sizeHeader = s.size ? header('size', sizeTitle.value, labelW + sizeW - 10, labelW + sizeW - 14) : null
    const sizeLeft = sizeHeader ? sizeHeader.x - measureText(sizeHeader.text, HEADER_FONT) : Infinity
    const rowsHeader = rowHeader ? header('rows', rowHeader, labelW - 8, labelW - 12) : null
    const headers = [rowsHeader?.text !== '…' && labelW <= sizeLeft && rowsHeader, sizeHeader].filter(Boolean)

    // Values print only when every one fits its cell, so a column is never
    // half-labelled; the tooltip carries the precise number regardless.
    const forced = props.showValues === true || props.showValues === 'true'
    const hidden = props.showValues === false || props.showValues === 'false'
    const readings = p.cells.map((row, yi) =>
      row.map((v, xi) =>
        authoredLabels ? presentationAt(xi, yi)?.label || '' : v == null ? '' : compactValue(v, fmtOpts.value)
      )
    )
    const widest = readings.reduce((m, row) => row.reduce((mm, t) => Math.max(mm, measureText(t, VALUE_FONT)), m), 0)
    const labelsFit = widest <= cellW - 4 && cellH >= type.size.value + 4
    const labelOverflowPath = readings.flatMap((row, yi) =>
      row.flatMap((text, xi) =>
        text && (measureText(text, VALUE_FONT) > cellW - 4 || cellH < type.size.value + 4)
          ? [presentationAt(xi, yi)?.labelPath || 'data[0].texttemplate']
          : []
      )
    )[0]
    const showValues = authoredLabels || forced || (!hidden && cellW >= 28 && cellH >= 18 && widest <= cellW - 4)
    const cells = []
    p.cells.forEach((row, yi) =>
      row.forEach((v, xi) => {
        if (v == null && !readings[yi][xi]) return
        cells.push({
          key: `${yi}-${xi}`,
          x: plotX + xi * cellW + CELL_GAP / 2,
          y: plot.y + yi * cellH + CELL_GAP / 2,
          w: Math.max(0, cellW - CELL_GAP),
          h: Math.max(0, cellH - CELL_GAP),
          opacity: v == null ? 0 : opacityOf(v),
          missing: v == null,
          neg: diverging.value && v < 0,
          ...(v != null && colorOf.value ? { fill: colorOf.value(v), ink: cellInk(colorOf.value(v)) } : {}),
          label: showValues ? readings[yi][xi] : '',
        })
      })
    )

    // Legend, right-aligned under the grid: the coloured column's name, the
    // low bound, the ramp, the high bound, dropping the name, then itself,
    // when the width has no room.
    const loW = measureText(legendLabels.value.lo, type.font.tick)
    const hiW = measureText(legendLabels.value.hi, type.font.tick)
    // A saved figure's key is named by its colour bar, as its rows are by
    // the y axis: the value column only carries a placeholder name there.
    const title = colorRuler.value ? colorRuler.value.title || '' : s.wide ? '' : humanizeColumn(s.value)
    // The ramp's name is drawn at 600 (`.dot-heat-legend-title`); measuring
    // it at 400 made the legend narrower than the words it stands.
    const titleW = title ? measureText(title, type.font.axisTitle) + 20 : 0
    const legendX = contentWidth - effRightPad - LEGEND_W - hiW - 8
    let legend = null
    if (colorRuler.value?.legend !== false && legendX - loW - 8 >= plotX) {
      legend = { x: legendX, y: plot.y + plot.h + 14, loW, title: legendX - loW - 8 - titleW >= plotX ? title : '' }
    }
    return {
      width: contentWidth,
      labelW,
      sizeW,
      cellW,
      cellH,
      plot,
      noteBand,
      legend,
      rotateX,
      xLabels,
      yLabels,
      headers,
      axisOverflowPath,
      xAliases:
        savedAxes.value?.category?.ticks &&
        Object.fromEntries(savedAxes.value.category.ticks.map(tick => [tick.value, tick.text])),
      yAliases:
        savedAxes.value?.left?.ticks &&
        Object.fromEntries(savedAxes.value.left.ticks.map(tick => [tick.value, tick.text])),
      cells,
      showValues,
      readings,
      authoredLabels,
      labelsFit,
      labelOverflowPath,
      height: plot.y + plot.h + HEATMAP.key,
      rowCount,
      colCount,
    }
  })

  let reportedLabelOverflow = false
  let reportedAxisOverflow = false
  watch(
    layout,
    geometry => {
      if (
        geometry?.axisOverflowPath &&
        !reportedAxisOverflow &&
        host.value &&
        Math.abs(host.value.getBoundingClientRect().width - width.value) <= 1
      ) {
        reportedAxisOverflow = true
        quality?.unsupported({
          code: 'axis.labels_overflow',
          path: geometry.axisOverflowPath,
          message: 'The authored heatmap ruler does not fit this viewport. Plotly retained.',
        })
      }
      if (!geometry?.authoredLabels || geometry.labelsFit || reportedLabelOverflow) return
      // Fullscreen changes the tools gutter before ResizeObserver reports
      // the new host width. Judge labels against that settled width.
      if (!host.value || Math.abs(host.value.getBoundingClientRect().width - width.value) > 1) return
      reportedLabelOverflow = true
      quality?.unsupported({
        code: 'text.labels_overflow',
        path: geometry.labelOverflowPath || 'data[0].texttemplate',
        message: 'The authored cell labels do not fit this viewport. Plotly retained.',
      })
    },
    { flush: 'post' }
  )

  const emptyMessage = computed(() => {
    const p = pivot.value
    if (spec.value && p.xs.length * p.ys.length > MAX_CELLS) {
      return `Too dense to read: ${p.ys.length} rows by ${p.xs.length} columns. Aggregate to about 30 by 30.`
    }
    const names = props.columns?.length ? props.columns.map(c => c.name) : Object.keys(props.rows[0] || {})
    return `This heatmap needs a row column, a column column and a value. The query returned: ${names.join(', ')}.`
  })

  // Cell geometry, read by the hover outline and the tooltip anchor.
  const cellLeft = xi => layout.value.plot.x + xi * layout.value.cellW
  const cellTop = yi => layout.value.plot.y + yi * layout.value.cellH
  const cellMidX = xi => cellLeft(xi) + layout.value.cellW / 2
  function cellBox(xi, yi) {
    return {
      x: cellLeft(xi) + CELL_GAP / 2,
      y: cellTop(yi) + CELL_GAP / 2,
      width: Math.max(0, layout.value.cellW - CELL_GAP),
      height: Math.max(0, layout.value.cellH - CELL_GAP),
    }
  }

  const hoverValue = computed(() => {
    if (!hover.value) return ''
    const v = pivot.value.cells[hover.value.yi]?.[hover.value.xi]
    return v == null ? '\u2014' : preciseValueLabel(v, fmtOpts.value)
  })
  const hoverReading = computed(() => (hover.value ? presentationAt(hover.value.xi, hover.value.yi) : null))
  // The hovered row's own count (a cohort's size), on the card under the cell.
  const hoverSize = computed(() => {
    const n = hover.value && spec.value?.size ? pivot.value.sizes[hover.value.yi] : null
    return n == null ? '' : formatKpi(n, { fmt: 'integer' })
  })
  // The card is hidden from a screen reader, so this says all of it.
  const announcement = computed(() => {
    if (!hover.value) return ''
    const cell =
      hoverReading.value?.lines?.join(', ') ||
      `${pivot.value.ys[hover.value.yi]}, ${pivot.value.xs[hover.value.xi]}: ${hoverValue.value}`
    return hoverSize.value ? `${cell}, ${sizeTitle.value} ${hoverSize.value}` : cell
  })
  const ariaLabel = computed(() => {
    const shed = unplacedPhrase(placement.value.shed.length)
    const detail =
      props.tooltipExtension || props.selectHandler
        ? `; Enter: ${props.drillLabel || props.tooltipExtension?.drillLabel || 'View details'}`
        : ''
    return `${props.name}: ${pivot.value.ys.length} rows by ${pivot.value.xs.length} columns${shed ? `, ${shed}` : ''}. Arrow keys explore cells${detail}`
  })
  const detailLabel = computed(() =>
    hover.value && pivot.value.cells[hover.value.yi]?.[hover.value.xi] == null
      ? 'View missing observation'
      : props.drillLabel || props.tooltipExtension?.drillLabel || 'View details'
  )
  function selectionAt(cell) {
    return buildHeatmapDrillSelection({
      ...props.drillContext,
      rows: props.drillContext?.rows || props.rows,
      spec: spec.value,
      x: pivot.value.xs[cell.xi],
      y: pivot.value.ys[cell.yi],
    })
  }
  // Cache source occupancy; ordinary pointer movement does not build a full
  // provenance snapshot for every cell it crosses.
  const cellKey = (x, y) => JSON.stringify([String(x), String(y)])
  const observedCells = computed(() => {
    const s = spec.value
    const cells = new Set()
    if (!s) return cells
    for (const row of props.rows) {
      if (row[s.y] == null) continue
      if (s.wide) {
        for (const column of s.xColumns) if (Object.hasOwn(row, column)) cells.add(cellKey(column, row[s.y]))
      } else if (row[s.x] != null) cells.add(cellKey(row[s.x], row[s.y]))
    }
    return cells
  })
  const canDetail = computed(
    () =>
      !!(
        hover.value &&
        (props.tooltipExtension || props.selectHandler) &&
        observedCells.value.has(cellKey(pivot.value.xs[hover.value.xi], pivot.value.ys[hover.value.yi]))
      )
  )

  function cellAt(event) {
    const geom = layout.value
    if (!geom || !wrap.value) return null
    const rect = wrap.value.getBoundingClientRect()
    const xi = Math.floor((event.clientX - rect.left - geom.plot.x) / geom.cellW)
    const yi = Math.floor((event.clientY - rect.top - geom.plot.y) / geom.cellH)
    return xi < 0 || yi < 0 || xi >= geom.colCount || yi >= geom.rowCount ? null : { xi, yi }
  }

  const tooltip = ref(null)
  const holdTouchReading = useTouchReading(wrap, () => (hover.value = null))
  function leaveTooltip(event) {
    if (isTouch(event)) return
    if (tooltip.value?.interactive) tooltip.value?.leave()
    else hover.value = null
  }
  function onPointerMove(event) {
    lastPointer = [event.clientX, event.clientY]
    // A finger reads a cell by tapping it: its slides scroll the grid or the page.
    if (detailPoint.value || isTouch(event)) return
    if (dismissedAt?.[0] === event.clientX && dismissedAt?.[1] === event.clientY) return
    dismissedAt = null
    if (tooltip.value?.transit(event)) return
    const cell = cellAt(event)
    if (cell?.xi !== hover.value?.xi || cell?.yi !== hover.value?.yi) hover.value = cell
    nextTick(() => tooltip.value?.seed(event))
  }
  function onPointerDown(event) {
    tapped = null
    if (event.button !== 0 || detailPoint.value) return
    pointerStart = { ...pressAt(event), cell: cellAt(event) }
  }
  function onPointerUp(event) {
    const start = pointerStart
    pointerStart = null
    if (event.button !== 0 || !isTap(start, event)) return
    const cell = cellAt(event)
    // A mouse released over another cell has chosen neither. A fingertip
    // rolls as it lifts, so its tap counts where it lifts, across an edge too.
    if (!cell || (!isTouch(event) && (cell.xi !== start.cell?.xi || cell.yi !== start.cell?.yi))) return
    tapped = cell
    // A finger reads the cell it lifts from, unless the click that ends the
    // tap opens its details: nothing may appear under it before that click.
    if (isTouch(event) && !props.tooltipExtension) {
      hover.value = cell
      holdTouchReading()
    }
  }
  // A drill opens on the click that ends a tap, never on its pointerup: on
  // touch that click is hit-tested after pointerup, on whatever opened there.
  function onClick() {
    const cell = tapped
    tapped = null
    if (!cell) return
    hover.value = cell
    activateSelection()
  }
  // A finger the page or the grid took for a scroll leaves no reading behind.
  function cancelPointer(event) {
    pointerStart = null
    tapped = null
    if (isTouch(event)) hover.value = null
  }
  function selectedPoint() {
    if (!canDetail.value) return null
    const cell = hover.value
    const value = pivot.value.cells[cell.yi][cell.xi]
    const selected = {
      key: spec.value.wide ? pivot.value.xs[cell.xi] : spec.value.value,
      name: spec.value.wide ? pivot.value.xs[cell.xi] : humanizeColumn(spec.value.value),
      value,
      formatted: hoverValue.value,
      missing: value == null,
    }
    const point = {
      x: pivot.value.xs[cell.xi],
      y: pivot.value.ys[cell.yi],
      index: cell.yi * pivot.value.xs.length + cell.xi,
      title: `${humanizeColumn(spec.value.y)} ${pivot.value.ys[cell.yi]} · ${spec.value.wide ? '' : `${humanizeColumn(spec.value.x)} `}${pivot.value.xs[cell.xi]}`,
      selected,
      values: [selected],
      selection: selectionAt(cell),
    }
    return point
  }
  const previewPoint = computed(() => (props.tooltipExtension?.hasPreview ? selectedPoint() : null))
  const verifyInteractions = useChartProbe()
  const probePoints = computed(() => {
    if (!verifyInteractions.value) return null
    const points = (layout.value?.cells || []).slice(0, 60).map(cell => {
      const [yi, xi] = cell.key.split('-').map(Number)
      return {
        key: cell.key,
        label: `${pivot.value.ys[yi]} · ${pivot.value.xs[xi]}`,
        x: cell.x + cell.w / 2,
        y: cell.y + cell.h / 2,
        context: probeSelection(selectionAt({ xi, yi })),
      }
    })
    return probeData(points, !!(props.tooltipExtension || props.selectHandler), layout.value?.cells.length || 0)
  })
  function activateSelection() {
    const point = selectedPoint()
    if (!point) return
    if (props.tooltipExtension) {
      const { themeStyle, dark } = chartDetailTheme(wrap.value)
      detailTheme.value = themeStyle
      detailDark.value = dark
      detailPoint.value = point
      hover.value = null
    }
    // A select handler reports its own errors, as chartDetails.select does.
    props.selectHandler?.(point)
  }
  async function dismissDetail(restoreFocus = false) {
    cancelPointer()
    dismissedAt = lastPointer
    detailPoint.value = null
    hover.value = null
    if (restoreFocus) {
      await nextTick()
      wrap.value?.focus({ preventScroll: true })
    }
  }

  function onScroll(event) {
    const left = event.target.scrollLeft
    // Keyboard navigation synchronizes the offset before its scroll event.
    // A manual scroll clears a reading that no longer belongs under the pointer.
    if (left !== scrollLeft.value) {
      hover.value = null
      pointerStart = null
    }
    scrollLeft.value = left
  }

  async function onKey(event) {
    if (event.target !== wrap.value || detailPoint.value) return
    if (event.key === 'Tab' && !event.shiftKey && tooltip.value?.interactive && hover.value) {
      event.preventDefault()
      tooltip.value?.focus()
      return
    }
    const colCount = pivot.value.xs.length
    const rowCount = pivot.value.ys.length
    if (!colCount || !rowCount) return
    if (dismissKey(event, hover.value)) {
      // The inline preview would close on the same press.
      if (tooltip.value?.interactive) event.stopPropagation()
      dismissDetail()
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
      if (!hover.value) hover.value = { xi: 0, yi: 0 }
      activateSelection()
      return
    }
    const next = gridKey(event, hover.value, colCount, rowCount)
    if (!next) return
    event.preventDefault()
    hover.value = next
    // A focused grid keeps the inspected column visible as arrow keys move it.
    const scroller = viewport.value
    if (scroller) {
      const left = cellLeft(hover.value.xi)
      const right = left + layout.value.cellW
      const visibleWidth = scroller.clientWidth || width.value
      if (left < scroller.scrollLeft) scroller.scrollLeft = left
      else if (right > scroller.scrollLeft + visibleWidth) scroller.scrollLeft = right - visibleWidth
      scrollLeft.value = scroller.scrollLeft
    }
    const inspected = hover.value
    await nextTick()
    if (hover.value !== inspected) return
    // Reveal both the cell and its reading in the nearest scrolling ancestors,
    // including the page or the expanded chart, without moving visible content.
    const options = { block: 'nearest', inline: 'nearest', behavior: 'instant' }
    host.value?.querySelector('.dot-heat-focus')?.scrollIntoView?.(options)
    host.value?.querySelector('.dot-tip')?.scrollIntoView?.(options)
  }

  // Scales for annotation children, keyed by data label, so a note follows
  // every resize. The cells fill the grid edge to edge, so the whole grid is
  // the marks' ink, and the count stands at the end of what the card shows
  // before any scroll.
  const { placement, shedMark } = useAnnotationLayout(() => {
    const g = layout.value
    if (!g) return null
    return {
      bounds: { x: 0, y: 0, w: g.width, h: g.height },
      hitsInk: box => overlaps(box, g.plot),
      plot: g.plot,
      noteBand: g.noteBand,
      right: Math.min(g.plot.x + g.plot.w, width.value || Infinity),
      type: chartText.value,
    }
  })
  provide(
    CHART_SCALES,
    computed(() => {
      const geom = layout.value
      if (!geom) return null
      const xIndex = new Map(pivot.value.xs.map((l, i) => [String(l), i]))
      const yIndex = new Map(pivot.value.ys.map((l, i) => [String(l), i]))
      return {
        plot: geom.plot,
        noteBand: geom.noteBand,
        noteWrapWidth: Math.min(260, geom.plot.w),
        sourceX: value => {
          const i = xIndex.get(String(value))
          return i == null ? null : geom.plot.x + (i + 0.5) * geom.cellW
        },
        sourceY: value => {
          const i = yIndex.get(String(value))
          return i == null ? null : geom.plot.y + (i + 0.5) * geom.cellH
        },
        // What a computed anchor reads. A grid is one series of cells, each
        // carrying the row it is in, so `at="max"` names one cell. Its column
        // is the x and its row the y. There is only ever one series here, so
        // `of` names nothing and the build refuses it.
        data: {
          kind: 'grid',
          series: [
            {
              name: spec.value && !spec.value.wide ? humanizeColumn(spec.value.value) : '',
              key: '__cells__',
              grid: true,
              // Row-major, the order the grid reads in, so `first` is the top
              // left cell and `last` the bottom right.
              points: pivot.value.ys
                .flatMap((row, yi) => pivot.value.xs.map((col, xi) => ({ x: col, y: pivot.value.cells[yi][xi], row })))
                .filter(c => c.y != null),
            },
          ],
          hidden: [],
          left: fmtOpts.value,
        },
        xBand: label => {
          const i = xIndex.get(String(label))
          return i == null ? null : { x: geom.plot.x + i * geom.cellW, w: geom.cellW }
        },
        yBand: label => {
          const i = yIndex.get(String(label))
          return i == null ? null : { y: geom.plot.y + i * geom.cellH, h: geom.cellH }
        },
      }
    })
  )

  defineExpose({ pivot, spec, layout })
</script>

<style scoped>
  @media print {
    .dot-heatmap-paged > .dot-heatmap-viewport,
    .dot-heatmap-host > :deep(.dot-tip) {
      display: none;
    }
    .dot-heatmap-viewport {
      overflow: visible;
    }
    .dot-heatmap-wrap {
      width: 100% !important;
      height: auto !important;
    }
    .dot-heatmap-svg {
      width: 100%;
      height: auto;
    }
  }
  .dot-heatmap-host {
    position: relative;
    width: 100%;
    min-width: 0;
  }
  .dot-heatmap-viewport {
    width: 100%;
    overflow-x: auto;
  }
  .dot-heatmap-wrap {
    position: relative;
    width: 100%;
    outline: none;
  }
  /* The kit's ring, drawn inside the grid: the scrolling viewport around it
     clips anything outside. The transparent outline is what forced colours
     draw. */
  .dot-heatmap-wrap:focus-visible {
    outline: 2px solid transparent;
    outline-offset: -2px;
    box-shadow:
      inset 0 0 0 2px hsl(var(--ring, 36 92% 47%)),
      inset 0 0 0 3px hsl(var(--foreground, 24 10% 10%));
    border-radius: 4px;
  }
  .dot-heatmap-svg {
    display: block;
    overflow: visible;
    font-family: inherit;
  }
  .dot-heat-stop-lo {
    stop-color: hsl(var(--primary, 36 92% 47%));
    stop-opacity: 0.08;
  }
  .dot-heat-stop-hi {
    stop-color: hsl(var(--primary, 36 92% 47%));
    stop-opacity: 1;
  }
  .dot-heat-stop-neg-lo {
    stop-color: hsl(var(--destructive, 0 84% 60%));
    stop-opacity: 0.1;
  }
  .dot-heat-stop-neg-hi {
    stop-color: hsl(var(--destructive, 0 84% 60%));
    stop-opacity: 1;
  }
  .dot-heat-label {
    font-size: var(--dot-chart-label-size, 12px);
    fill: hsl(var(--muted-foreground, 24 5% 45%));
    pointer-events: none;
  }
  .dot-heat-label--active {
    fill: hsl(var(--foreground, 24 10% 10%));
    font-weight: 600;
  }
  .dot-heat-size {
    font-size: var(--dot-chart-value-size, 11px);
    font-variant-numeric: tabular-nums;
    fill: hsl(var(--muted-foreground, 24 5% 45%));
    pointer-events: none;
  }
  .dot-heat-focus {
    fill: none;
    stroke: hsl(var(--foreground, 24 10% 10%));
    stroke-width: 1.5;
    pointer-events: none;
  }
  .dot-heat-legend-label {
    font-size: var(--dot-chart-tick-size, 11px);
    font-variant-numeric: tabular-nums;
    fill: hsl(var(--muted-foreground, 24 5% 45%));
  }
  .dot-heat-header,
  .dot-heat-legend-title {
    font-size: var(--dot-chart-axis-title-size, 11px);
    font-weight: 600;
    fill: hsl(var(--muted-foreground, 24 5% 45%));
  }
  .dot-heatmap-empty {
    padding: 1.5rem 0;
    font-size: var(--dot-chart-message-size, 13px);
    color: hsl(var(--muted-foreground, 24 5% 45%));
  }
</style>
