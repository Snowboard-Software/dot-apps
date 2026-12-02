<template>
  <div class="dot-scatter" @pointermove="onPointerMove">
    <NumericChart
      ref="chart"
      :x-domain="tooDense ? null : xDomain"
      :empty-message="
        tooDense
          ? `This view has ${visible.length.toLocaleString()} observations. Filter the data to 10,000 or fewer to inspect individual points.`
          : undefined
      "
      :y-domain="yDomain"
      :x-label="humanizeColumn(x)"
      :y-label="humanizeColumn(y)"
      :x-fmt="resolvedXFmt"
      :fmt="resolvedFmt"
      :currency="currency"
      :name="name"
      :role-description="size ? 'bubble chart' : 'scatter plot'"
      :height="height"
      :controls="controls"
      :legend-items="legendItems"
      :hidden="hidden"
      :probe-points="probePoints"
      :mark-pads="markPads"
      :active-key="active == null ? null : String(active)"
      :announcement="announcement"
      :key-hint="`Arrow keys explore ${densityMode ? 'cells' : 'points'}; Enter: Select`"
      @update:hidden="setLegendHidden"
      @leave="active = null"
      @read="readAt"
      @key="onKey"
    >
      <template #marks="{ xScale, yScale }">
        <!-- A finger fires pointerenter on its press: it reads through `read`. -->
        <template v-if="densityMode">
          <g
            v-for="cell in bins"
            :key="cell.key"
            class="dot-scatter-bin"
            @pointerenter="isTouch($event) || (active = cell.key)"
            @click="selectCell(cell, $event)"
          >
            <defs>
              <clipPath :id="`${densityId}-${cell.key}`">
                <rect
                  :x="xScale(cell.x0) + 0.5"
                  :y="yScale(cell.y1) + 0.5"
                  :width="Math.max(0, xScale(cell.x1) - xScale(cell.x0) - 1)"
                  :height="Math.max(0, yScale(cell.y0) - yScale(cell.y1) - 1)"
                  rx="1.5"
                />
              </clipPath>
            </defs>
            <g :clip-path="`url(#${densityId}-${cell.key})`">
              <rect
                v-for="part in cell.series"
                :key="part.name"
                :x="xScale(cell.x0) + 0.5 + part.offset * Math.max(0, xScale(cell.x1) - xScale(cell.x0) - 1)"
                :y="yScale(cell.y1) + 0.5"
                :width="part.share * Math.max(0, xScale(cell.x1) - xScale(cell.x0) - 1)"
                :height="Math.max(0, yScale(cell.y0) - yScale(cell.y1) - 1)"
                :style="{ fill: colorOf(part.name) }"
                :fill-opacity="0.12 + 0.78 * Math.sqrt(cell.points.length / maxBinCount)"
                class="dot-scatter-bin-part"
              />
            </g>
            <rect
              :x="xScale(cell.x0) + 0.5"
              :y="yScale(cell.y1) + 0.5"
              :width="Math.max(0, xScale(cell.x1) - xScale(cell.x0) - 1)"
              :height="Math.max(0, yScale(cell.y0) - yScale(cell.y1) - 1)"
              rx="1.5"
              fill="transparent"
              :stroke="
                active === cell.key || cell.points.some(p => selectedKeys.has(p.key))
                  ? 'hsl(var(--foreground))'
                  : 'none'
              "
            />
            <title>
              {{ cell.points.length.toLocaleString() }} {{ cell.points.length === 1 ? 'observation' : 'observations' }}
            </title>
          </g>
        </template>
        <template v-else>
          <ScatterPoints
            :points="visible"
            :x-scale="xScale"
            :y-scale="yScale"
            :glyph="glyphOf"
            @enter="(point, event) => isTouch(event) || (active = point.key)"
            @select="selectAtPointer"
          />
          <circle
            v-for="point in highlighted"
            :key="`selected-${point.key}`"
            :cx="xScale(point.x)"
            :cy="yScale(point.y)"
            :r="radiusOf(point) + 3"
            fill="none"
            :stroke="paintOf(point)"
            stroke-width="1.5"
            pointer-events="none"
          />
        </template>
      </template>
      <template #tooltip="{ width, height: frameHeight }">
        <Transition name="dot-tip" type="transition">
          <ChartTooltip
            v-if="activeCell && chart?.layout"
            :x="chart.layout.xScale((activeCell.x0 + activeCell.x1) / 2)"
            :y="chart.layout.yScale(activeCell.y1)"
            :frame-width="width"
            :frame-height="frameHeight"
          >
            <div class="dot-tip-title">{{ observationCount(activeCell.points.length) }}</div>
            <div class="dot-tip-row">
              <span>{{ humanizeColumn(x) }}</span>
              <span class="dot-tip-value">{{ cellRange(activeCell, 'x').join(' – ') }}</span>
            </div>
            <div class="dot-tip-row">
              <span>{{ humanizeColumn(y) }}</span>
              <span class="dot-tip-value">{{ cellRange(activeCell, 'y').join(' – ') }}</span>
            </div>
            <div v-for="item in cellSeries.slice(0, 5)" :key="item.name" class="dot-tip-row">
              <span>{{ item.name }}</span>
              <span class="dot-tip-value">{{ item.count }}</span>
            </div>
            <div v-if="cellSeries.length > 5" class="dot-tip-row dot-tip-row--rest">
              + {{ cellSeries.length - 5 }} more series
            </div>
            <div class="dot-tip-hint">Select to keep or exclude these observations</div>
          </ChartTooltip>
          <ChartTooltip
            v-else-if="activePoint && activeReadings !== false && chart?.layout"
            :x="chart.layout.xScale(activePoint.x)"
            :y="chart.layout.yScale(activePoint.y)"
            :frame-width="width"
            :frame-height="frameHeight"
          >
            <template v-if="activeReadings">
              <div v-for="(line, index) in activeReadings" :key="index" class="dot-tip-authored">{{ line }}</div>
            </template>
            <template v-else>
              <div class="dot-tip-title">{{ activePoint.label }}</div>
              <div v-if="series" class="dot-tip-row">
                <span>{{ humanizeColumn(series) }}</span>
                <span class="dot-tip-value">{{ activePoint.series }}</span>
              </div>
              <div class="dot-tip-row">
                <span>{{ humanizeColumn(x) }}</span>
                <span class="dot-tip-value">{{ pointValue(activePoint.x, 'category', resolvedXFmt) }}</span>
              </div>
              <div class="dot-tip-row">
                <span>{{ humanizeColumn(y) }}</span>
                <span class="dot-tip-value">{{ pointValue(activePoint.y, 'left', resolvedFmt) }}</span>
              </div>
              <div v-if="size" class="dot-tip-row">
                <span>{{ humanizeColumn(size) }}</span>
                <span class="dot-tip-value">{{ sizeValue(activePoint) }}</span>
              </div>
            </template>
          </ChartTooltip>
        </Transition>
      </template>
      <slot />
      <template #footer>
        <div v-if="footerNote || densityMode || selected.length || included" class="dot-scatter-footer">
          <span v-if="footerNote">{{ footerNote }}</span>
          <span v-if="densityMode">
            Color intensity: 1–{{ maxBinCount }} observations per cell.
            {{ series && names.length > 1 ? 'Mixed cells split by series share.' : '' }}
            {{ size ? 'Bubble sizes are not plotted in this view.' : '' }}
          </span>
          <template v-if="selected.length">
            <span>{{ selected.length }} selected</span>
            <button type="button" class="dot-chart-focus" @click="filterSelection(true)">Keep</button>
            <button type="button" class="dot-chart-focus" @click="filterSelection(false)">Exclude</button>
            <button type="button" class="dot-chart-focus" @click="selected = []">Clear</button>
          </template>
          <button v-if="included" type="button" class="dot-chart-focus" @click="included = null">Reset filter</button>
        </div>
      </template>
    </NumericChart>
  </div>
</template>

<script setup>
  import { computed, ref, inject, unref, watch, useId } from 'vue'
  import NumericChart from './NumericChart.vue'
  import ScatterPoints from './ScatterPoints.vue'
  import { markerInkRadius } from './savedMarkerShape'
  import { CHART_FACET } from './facetLayout'
  import ChartTooltip from './ChartTooltip.vue'
  import { SAVED_FIGURE } from './savedFigureContext'
  import { savedLegendSelection } from './savedFigureContext'
  import { savedPreciseLabel } from '@/utils/nativeAnswerAxes'
  import { useChartProbe, probeData } from './chartProbe'
  import { scatterObservations, scatterBins, numericExtent, bubbleRadius, markExtremes } from './scatterLayout'
  import { seriesColorPlan, useSeriesColorContext, useCardPaint } from './seriesColors'
  import { CHART_NAME, colorListOf, falsy } from './chartProps'
  import { humanizeColumn, resolvePercentFmt } from './format'
  import { preciseValueLabel } from '@/utils/kpiFormat'
  import { isTouch } from './chartPointer'
  import { stepKey, dismissKey, actionKey } from './chartKeys'
  const props = defineProps({
    rows: { type: Array, required: true },
    x: { type: String, required: true },
    y: { type: String, required: true },
    size: { type: String, default: '' },
    sizeFmt: { type: String, default: '' },
    series: { type: String, default: '' },
    label: { type: String, default: '' },
    name: { type: String, default: CHART_NAME },
    height: { type: Number, default: 340 },
    fmt: { type: String, default: '' },
    xFmt: { type: String, default: '' },
    currency: { type: String, default: '' },
    colors: { type: [Array, String], default: null },
    controls: { type: [Boolean, String], default: true },
    legend: { type: [Boolean, String], default: 'auto' },
    density: { type: String, default: 'auto' },
    pointRadius: { type: Number, default: 4 },
    pointOpacity: { type: Number, default: 0.65 },
  })
  const savedFigure = inject(SAVED_FIGURE, null)
  const chart = ref(null)
  const densityId = `scatter-density-${useId()}`
  const palette = inject('chartColorPalette', null)
  const shared = inject('appSharedSeriesSlots', null)
  const paint = useCardPaint()
  const inheritedColors = useSeriesColorContext(() => [...colorsByName.value])
  const facet = inject(CHART_FACET, null)
  const hidden = facet?.hidden || ref([]),
    active = ref(null),
    selected = ref([]),
    included = ref(null)
  const observations = computed(() => scatterObservations(props.rows, props))
  watch(observations, () => {
    active.value = null
    selected.value = []
    included.value = null
    if (!facet) hidden.value = []
  })
  const names = computed(() => [...new Set(observations.value.points.map(p => p.series))])
  const colorsByName = computed(() => {
    if (facet) return facet.colors.value
    const plan = seriesColorPlan(names.value, {
      palette: unref(palette),
      shared: unref(shared),
      override: colorListOf(props.colors),
      inherited: inheritedColors,
      single: true,
      paint: paint.value,
    })
    return new Map(names.value.map((name, index) => [name, plan.colors[index]]))
  })
  const colorOf = name => colorsByName.value.get(name)
  const pointStyle = point => unref(savedFigure)?.pointStyles?.[point.key]
  const paintOf = point => pointStyle(point)?.color ?? colorOf(point.series)
  const legendItems = computed(() =>
    falsy(props.legend) || !props.series
      ? []
      : names.value
          .filter(name => unref(savedFigure)?.seriesStyles?.[name]?.legend !== false)
          .map(name => ({
            key: name,
            name,
            color: colorOf(name),
            shape: 'square',
            marker: pointStyle(observations.value.points.find(point => point.series === name))?.symbol,
            markerColor: paintOf(observations.value.points.find(point => point.series === name)),
          }))
  )
  function setLegendHidden(next) {
    hidden.value = savedLegendSelection(
      next,
      hidden.value,
      unref(savedFigure)?.seriesStyles,
      names.value.map(name => ({ name }))
    )
  }
  const filtered = computed(() => observations.value.points.filter(p => !included.value || included.value.has(p.key)))
  const visible = computed(() => {
    const hiddenNames = new Set(hidden.value)
    return filtered.value.filter(p => !hiddenNames.has(p.series))
  })
  const densityMode = computed(
    () => props.density === 'bins' || (props.density === 'auto' && visible.value.length > 1500)
  )
  const tooDense = computed(() => !densityMode.value && visible.value.length > 10000)
  // The count is news only when the chart draws less than the data holds. A
  // saved figure's size column is the adapter's own, so it names nothing.
  const footerNote = computed(() => {
    const total = observations.value.points.length,
      { skipped } = observations.value
    const parts = []
    if (visible.value.length < total || skipped)
      parts.push(`${visible.value.length.toLocaleString()} of ${total.toLocaleString()} observations`)
    if (skipped) parts.push(`${skipped} invalid or missing omitted`)
    if (props.size && !densityMode.value && !unref(savedFigure)) parts.push(`Area: ${humanizeColumn(props.size)}`)
    return parts.join(' · ')
  })
  const xDomain = computed(
    () =>
      facet?.plan.value.xDomain ||
      numericExtent(
        visible.value.map(p => p.x),
        false,
        0.1
      )
  )
  const yDomain = computed(
    () =>
      facet?.plan.value.yDomain ||
      numericExtent(
        visible.value.map(p => p.y),
        false,
        0.1
      )
  )
  const maxSize = computed(
    () =>
      facet?.plan.value.maxSize ?? observations.value.points.reduce((max, point) => Math.max(max, point.size || 0), 0)
  )
  const radiusOf = point =>
    pointStyle(point)?.radius ??
    (!props.size
      ? Math.max(0.5, Math.min(12, props.pointRadius))
      : point.size === 0
        ? 2
        : bubbleRadius(
            point.size,
            maxSize.value,
            Math.min(22, (chart.value?.layout?.plot.h || 240) * 0.07, (chart.value?.layout?.plot.w || 400) * 0.07)
          ))
  // What a point is drawn with (ScatterPoints): its saved style where the
  // figure has one. Nothing here reads the hover, so a hover redraws no point.
  const glyphOf = (point, xScale, yScale) => {
    const style = pointStyle(point)
    return {
      x: xScale(point.x),
      y: yScale(point.y),
      radius: radiusOf(point),
      symbol: style?.symbol || 'circle',
      fill: style ? paintOf(point) : props.size && point.size === 0 ? 'none' : paintOf(point),
      stroke: style?.strokeColor ?? colorOf(point.series),
      opacity: style?.opacity,
      'fill-opacity': style ? 1 : props.pointOpacity,
      'stroke-width':
        style?.strokeWidth ?? (props.size && point.size === 0 ? 0.8 : visible.value.length > 500 ? 0 : 0.8),
    }
  }
  // How far the marks at each axis' ends reach past their centres (ink,
  // stroke and a pixel of air), so the chart draws its data far enough
  // inside the plot that the largest bubble stays whole.
  const markPads = computed(() => {
    if (densityMode.value || tooDense.value || !visible.value.length) return null
    const marks = visible.value.map(point => {
      const style = pointStyle(point)
      const reach = markerInkRadius(style?.symbol, radiusOf(point)) + (style?.strokeWidth ?? 0.8) / 2 + 1
      return { x: point.x, y: point.y, reach }
    })
    return { x: markExtremes(marks, 'x'), y: markExtremes(marks, 'y') }
  })
  const resolvedFmt = computed(
    () =>
      facet?.plan.value.fmt ||
      resolvePercentFmt(
        props.fmt,
        observations.value.points.map(p => p.y)
      )
  )
  const resolvedXFmt = computed(
    () =>
      facet?.plan.value.xFmt ||
      resolvePercentFmt(
        props.xFmt,
        observations.value.points.map(p => p.x)
      )
  )
  const resolvedSizeFmt = computed(
    () =>
      facet?.plan.value.sizeFmt ||
      resolvePercentFmt(
        props.sizeFmt,
        observations.value.points.map(p => p.size)
      )
  )
  const bins = computed(() =>
    scatterBins(
      visible.value,
      xDomain.value,
      yDomain.value,
      chart.value?.layout?.plot.w,
      chart.value?.layout?.plot.h,
      names.value
    )
  )
  const maxBinCount = computed(() => Math.max(1, ...bins.value.map(cell => cell.points.length)))
  const viewBins = computed(() => {
    const g = chart.value?.layout
    if (!g) return bins.value
    return bins.value.filter(cell => {
      const x = [g.xScale(cell.x0), g.xScale(cell.x1)],
        y = [g.yScale(cell.y0), g.yScale(cell.y1)]
      return (
        Math.max(...x) > g.plot.x &&
        Math.min(...x) < g.plot.x + g.plot.w &&
        Math.max(...y) > g.plot.y &&
        Math.min(...y) < g.plot.y + g.plot.h
      )
    })
  })
  // Keep the complete source dataset while exploring only marks inside the viewport.
  const viewPoints = computed(() => {
    const g = chart.value?.layout
    if (!g) return visible.value
    return visible.value.filter(point => {
      const x = g.xScale(point.x),
        y = g.yScale(point.y)
      return (
        unref(savedFigure)?.pointReadings?.[point.key] !== false &&
        radiusOf(point) > 0 &&
        x >= g.plot.x &&
        x <= g.plot.x + g.plot.w &&
        y >= g.plot.y &&
        y <= g.plot.y + g.plot.h
      )
    })
  })
  const hitPoints = computed(() => {
    const g = chart.value?.layout
    return g
      ? viewPoints.value.map(point => {
          const style = pointStyle(point)
          return {
            point,
            x: g.xScale(point.x),
            y: g.yScale(point.y),
            radius: Math.max(
              6,
              markerInkRadius(style?.symbol, radiusOf(point)) * Math.SQRT2 + (style?.strokeWidth || 0) / 2
            ),
          }
        })
      : []
  })
  function pointAtPointer(event) {
    const svg = event.target?.closest?.('svg[data-chart-svg]')
    if (!svg) return null
    const rect = svg.getBoundingClientRect()
    if (!rect.width || !rect.height) return null
    return pointAt({
      x: ((event.clientX - rect.left) * Number(svg.getAttribute('width'))) / rect.width,
      y: ((event.clientY - rect.top) * Number(svg.getAttribute('height'))) / rect.height,
    })
  }
  const inPlot = (g, { x, y }) => x >= g.plot.x && x <= g.plot.x + g.plot.w && y >= g.plot.y && y <= g.plot.y + g.plot.h
  function pointAt({ x, y }) {
    const g = chart.value?.layout
    if (!g || !inPlot(g, { x, y })) return null
    let closest = null,
      distance = Infinity
    for (let i = hitPoints.value.length - 1; i >= 0; i--) {
      const hit = hitPoints.value[i],
        delta = Math.hypot(x - hit.x, y - hit.y)
      if (delta <= hit.radius && delta < distance) {
        closest = hit.point
        distance = delta
      }
    }
    return closest
  }
  function binAt({ x, y }) {
    const g = chart.value?.layout
    if (!g || !inPlot(g, { x, y })) return null
    const within = (v, a, b) => v >= Math.min(a, b) && v <= Math.max(a, b)
    return viewBins.value.find(
      cell => within(x, g.xScale(cell.x0), g.xScale(cell.x1)) && within(y, g.yScale(cell.y0), g.yScale(cell.y1))
    )
  }
  function onPointerMove(event) {
    if (isTouch(event) || densityMode.value || !event.target?.closest?.('svg[data-chart-svg]')) return
    active.value = pointAtPointer(event)?.key ?? null
  }
  // What a finger tapped or slid to (NumericChart's `read`).
  function readAt(point) {
    active.value = (densityMode.value ? binAt(point) : pointAt(point))?.key ?? null
  }
  const verifyInteractions = useChartProbe()
  const probePoints = computed(() => {
    if (!verifyInteractions.value) return null
    const g = chart.value?.layout
    if (!g) return null
    const source = densityMode.value ? viewBins.value : viewPoints.value
    const points = source.slice(0, 60).map(point =>
      densityMode.value
        ? {
            key: String(point.key),
            label: `${point.points.length} observations · ${props.x}: ${point.x0} to ${point.x1} · ${props.y}: ${point.y0} to ${point.y1}`,
            x: g.xScale((point.x0 + point.x1) / 2),
            y: g.yScale((point.y0 + point.y1) / 2),
            context: { x: [point.x0, point.x1], y: [point.y0, point.y1], count: point.points.length },
          }
        : {
            key: String(point.key),
            label: `${point.label} · ${props.x}: ${point.x} · ${props.y}: ${point.y}`,
            x: g.xScale(point.x),
            y: g.yScale(point.y),
            context: { x: point.x, y: point.y, series: point.series, key: point.key },
          }
    )
    // Scatter selection is a keep/exclude workflow, rather than a chart-detail
    // drill. Until that workflow is exercised here, advertise hover only.
    return probeData(points, false, source.length)
  })
  const activeCell = computed(() => (densityMode.value ? bins.value.find(cell => cell.key === active.value) : null))
  const cellSeries = computed(() => {
    if (!props.series || !activeCell.value) return []
    return [...activeCell.value.series].sort((a, b) => b.count - a.count)
  })
  const activePoint = computed(() => (densityMode.value ? null : visible.value.find(p => p.key === active.value)))
  const activeReadings = computed(() => unref(savedFigure)?.pointReadings?.[activePoint.value?.key])
  // How a saved figure's numbers are written: its separators, as its axes
  // read them, and the workspace's locale where it has one.
  const readingStyle = computed(() => ({
    separators: unref(savedFigure)?.axes?.left?.number?.separators,
    locale: unref(savedFigure)?.locale || null,
  }))
  const pointValue = (value, axis, fmt) => {
    const reading = unref(savedFigure)?.axes?.[axis]?.reading
    return savedPreciseLabel(value, reading, {
      fmt: reading ? '' : fmt,
      currency: props.currency,
      locale: readingStyle.value.locale,
    })
  }
  const sizeValue = point =>
    preciseValueLabel(point.size, { fmt: resolvedSizeFmt.value, currency: props.currency, ...readingStyle.value })
  const cellRange = (cell, axis) =>
    [cell[`${axis}0`], cell[`${axis}1`]].map(value =>
      preciseValueLabel(value, {
        fmt: axis === 'x' ? resolvedXFmt.value : resolvedFmt.value,
        currency: props.currency,
        ...readingStyle.value,
      })
    )
  const observationCount = n => `${n.toLocaleString()} ${n === 1 ? 'observation' : 'observations'}`
  // What the card says, as one sentence for the live region NumericChart keeps.
  const announcement = computed(() => {
    const cell = activeCell.value
    if (cell) {
      const said = [
        `${humanizeColumn(props.x)} ${cellRange(cell, 'x').join(' to ')}`,
        `${humanizeColumn(props.y)} ${cellRange(cell, 'y').join(' to ')}`,
        ...cellSeries.value.slice(0, 5).map(item => `${item.name} ${item.count}`),
      ]
      if (cellSeries.value.length > 5) said.push(`${cellSeries.value.length - 5} more series`)
      return `${observationCount(cell.points.length)}: ${said.join(', ')}`
    }
    const point = activePoint.value
    if (!point || activeReadings.value === false) return ''
    if (activeReadings.value) return activeReadings.value.join(', ')
    const said = [
      ...(props.series ? [`${humanizeColumn(props.series)} ${point.series}`] : []),
      `${humanizeColumn(props.x)} ${pointValue(point.x, 'category', resolvedXFmt.value)}`,
      `${humanizeColumn(props.y)} ${pointValue(point.y, 'left', resolvedFmt.value)}`,
      ...(props.size ? [`${humanizeColumn(props.size)} ${sizeValue(point)}`] : []),
    ]
    return `${point.label}: ${said.join(', ')}`
  })
  const selectedKeys = computed(() => new Set(selected.value))
  const highlighted = computed(() => visible.value.filter(p => selectedKeys.value.has(p.key) || p.key === active.value))
  function select(point, event) {
    const next = new Set(event.shiftKey ? selected.value : [])
    if (next.has(point.key)) next.delete(point.key)
    else next.add(point.key)
    selected.value = [...next]
  }
  function selectAtPointer(point, event) {
    // Keyboard and programmatic clicks identify their target without a pointer.
    const selectedPoint = event.detail === 0 ? point : pointAtPointer(event)
    if (selectedPoint) select(selectedPoint, event)
  }
  function selectCell(cell, event) {
    const next = new Set(event.shiftKey ? selected.value : [])
    const remove = cell.points.every(p => next.has(p.key))
    for (const point of cell.points) {
      if (remove) next.delete(point.key)
      else next.add(point.key)
    }
    selected.value = [...next]
  }
  function filterSelection(keep) {
    included.value = new Set(filtered.value.filter(p => selectedKeys.value.has(p.key) === keep).map(p => p.key))
    selected.value = []
    active.value = null
  }
  // The keyboard reads the marks in view left to right, as the eye does, and
  // a column of them bottom to top: never in the order the rows arrived.
  const keyWalk = computed(() => {
    const g = chart.value?.layout
    if (!g) return []
    const at = densityMode.value
      ? cell => [g.xScale((cell.x0 + cell.x1) / 2), g.yScale((cell.y0 + cell.y1) / 2)]
      : point => [g.xScale(point.x), g.yScale(point.y)]
    return (densityMode.value ? viewBins.value : viewPoints.value)
      .map(mark => ({ key: mark.key, px: at(mark) }))
      .sort((a, b) => a.px[0] - b.px[0] || b.px[1] - a.px[1])
      .map(mark => mark.key)
  })
  function onKey(event) {
    if (dismissKey(event, active.value != null || selected.value.length)) {
      active.value = null
      selected.value = []
      return
    }
    if (actionKey(event) && (activePoint.value || activeCell.value)) {
      event.preventDefault()
      if (activeCell.value) selectCell(activeCell.value, event)
      else select(activePoint.value, event)
      return
    }
    const walk = keyWalk.value
    const next = stepKey(event, walk.indexOf(active.value), walk.length)
    if (next === undefined) return
    event.preventDefault()
    active.value = walk[next]
  }
  defineExpose({ observations, visible, selected, chart, bins, densityMode, hidden })
</script>

<style scoped>
  .dot-scatter-bin {
    cursor: crosshair;
  }
  .dot-scatter-footer {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem 0.875rem;
    align-items: center;
    margin-top: 0.375rem;
    color: hsl(var(--muted-foreground, 24 5% 45%));
    font-size: var(--dot-chart-legend-size, 12px);
  }
  .dot-scatter-footer button {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
</style>
