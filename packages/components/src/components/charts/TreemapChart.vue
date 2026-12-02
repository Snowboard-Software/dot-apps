<template>
  <ChartFrame ref="frame" :name="name" :controls="controls" :exporter="exportChart" :clear-reading="clearReading">
    <div ref="host" class="dot-treemap" :class="{ 'is-expanded': fullscreen }">
      <p v-if="sample.error || !layout.total" class="dot-treemap-caption" data-chart-empty>
        {{ sample.error || 'No positive values to size.' }}
      </p>
      <template v-else>
        <!-- Colour stands for the top-level group, so a treemap of more than
             one level names each group's colour, largest first, as the tiles lie. -->
        <ChartLegend
          v-if="legendItems.length"
          holds-tools
          :items="legendItems"
          :chart-name="name"
          :style="inlineTools ? { paddingRight: `${TOOLS_GUTTER}px` } : null"
        />
        <div ref="plot" class="dot-treemap-plot" :style="fullscreen ? { minHeight: `${EXPANDED_MIN_HEIGHT}px` } : null">
          <svg
            ref="svg"
            data-chart-svg
            :width="width"
            :height="plotHeight"
            :viewBox="`0 0 ${width} ${plotHeight}`"
            role="group"
            aria-roledescription="treemap"
            :aria-label="`${name}: ${nodes.length} tiles. Arrow keys explore tiles`"
            :data-dot-probe-points="probePoints"
            :data-dot-active-key="hover?.data.key"
            :style="{ fontFamily: type.stack }"
            @mouseleave="hover = null"
          >
            <g
              v-for="(node, index) in nodes"
              :key="node.data.key"
              :data-node-key="node.data.key"
              role="button"
              :tabindex="index === active ? 0 : -1"
              :aria-label="accessible(node)"
              class="dot-treemap-node"
              :class="{ 'is-active': hover?.data.key === node.data.key }"
              @mouseenter="hover = node"
              @focus="focusNode(node, index)"
              @blur="hover = null"
              @click="activate(node)"
              @keydown="onKey($event, index)"
            >
              <!-- Opaque, so a tile is the colour its legend swatch shows and
                   its ink is picked on what is drawn. The card's colour parts
                   the tiles, or the page's on a transparent card (a report's),
                   which has none. -->
              <rect
                :x="node.x0"
                :y="node.y0"
                :width="Math.max(0, node.x1 - node.x0)"
                :height="Math.max(0, node.y1 - node.y0)"
                :rx="chartRadius(radius)"
                :fill="color(node)"
                stroke="var(--dot-card-solid-bg, var(--dot-card-bg, hsl(var(--card, 0 0% 100%))))"
                stroke-width="1"
              />
              <title>{{ accessible(node) }}</title>
              <text
                v-if="labelFits(node)"
                :x="node.x0 + 8"
                :y="node.y0 + type.size.label + 6"
                :font-size="type.size.label"
                :font-weight="400"
                :fill="inkOn(color(node))"
              >
                {{ fitted(node) }}
              </text>
              <text
                v-if="!falsy(showValues) && valueFits(node)"
                :x="node.x0 + 8"
                :y="node.y0 + type.size.label + type.size.value + 12"
                :font-size="type.size.value"
                :fill="inkOn(color(node))"
              >
                {{ format(node.value) }}
              </text>
            </g>
          </svg>
          <Transition name="dot-tip" type="transition">
            <ChartTooltip
              v-if="hover"
              :x="(hover.x0 + hover.x1) / 2"
              :y="hover.y0"
              :frame-width="width"
              :frame-height="plotHeight"
            >
              <div class="dot-tip-title">{{ pathOf(hover) }}</div>
              <div class="dot-tip-row">
                <span>{{ valueName }}</span>
                <span class="dot-tip-value">{{ format(hover.value) }} · {{ share(hover) }}</span>
              </div>
            </ChartTooltip>
          </Transition>
        </div>
      </template>
      <div v-if="sample.excluded.length" class="dot-treemap-footer">
        <div class="dot-treemap-actions">
          <Button variant="ghost" size="sm" @click="showExcluded">
            {{ excludedCaption }}
          </Button>
        </div>
      </div>
    </div>
  </ChartFrame>
  <ChartTooltipDetail
    v-if="detail"
    :extension="detail.extension"
    :point="detail.point"
    :name="name"
    v-bind="detail.theme"
    @close="detail = null"
  />
</template>
<script setup>
  import { computed, ref, inject, unref, nextTick, watch } from 'vue'
  import ChartFrame from './ChartFrame.vue'
  import ChartLegend from './ChartLegend.vue'
  import ChartTooltip from './ChartTooltip.vue'
  import ChartTooltipDetail from './ChartTooltipDetail.vue'
  import { useChartProbe, probeSelection, probeData } from './chartProbe'
  import Button from '@/components/ui/button/Button.vue'
  import { treemapData, layoutTreemap, treemapSelection, colorSlotOrder } from './treemapLayout'
  import { useElementSize } from './useElementSize'
  import { useChartTypography } from './chartTypography'
  import { seriesColorSlots, useSeriesColorContext, inkOn, useCardPaint } from './seriesColors'
  import { CHART_NAME, colorListOf, falsy } from './chartProps'
  import { categoryName, humanizeColumn, shareText } from './format'
  import { TOOLS_GUTTER, EXPANDED_MIN_HEIGHT } from './chartMetrics'
  import { fitLabel, measureText } from './textMeasure'
  import { preciseValueLabel } from '@/utils/kpiFormat'
  import { chartDetailTheme } from './chartDetailTheme'
  import { useFigureExport } from './chartExport'
  import { datasetMetadata } from './drillSelection'
  import { chartRadius, DEFAULT_CHART_RADIUS } from './chartShape'
  import { stepKey, dismissKey, actionKey } from './chartKeys'

  const props = defineProps({
    radius: { type: Number, default: DEFAULT_CHART_RADIUS },
    rows: { type: Array, default: () => [] },
    path: { type: [String, Array], default: '' },
    x: { type: String, default: '' },
    series: { type: String, default: '' },
    y: { type: String, default: '' },
    fmt: { type: String, default: 'number' },
    currency: { type: String, default: '' },
    name: { type: String, default: CHART_NAME },
    height: { type: Number, default: 380 },
    controls: { type: [Boolean, String], default: true },
    colors: { type: [String, Array], default: null },
    tooltipExtension: { type: Object, default: null },
    selectHandler: { type: Function, default: null },
    drillLabel: { type: String, default: '' },
    drillContext: { type: Object, default: null },
    /** False leaves each tile its name only; the value is read on hover, focus and in the tile's title. */
    showValues: { type: [Boolean, String], default: true },
  })
  const frame = ref(null),
    host = ref(null),
    plot = ref(null),
    svg = ref(null),
    active = ref(0),
    hover = ref(null),
    detail = ref(null)
  // The tile being read takes the outline from the reading, not from :hover,
  // so a download that clears the reading draws every tile at rest even with
  // the pointer still on one.
  const clearReading = () => (hover.value = null)
  const size = useElementSize(host),
    type = useChartTypography(),
    palette = inject('chartColorPalette', null)
  const width = computed(() => Math.max(1, size.width.value))
  // In full screen the tiles fill the plot's measured box, below the legend.
  const fullscreen = computed(() => !!frame.value?.fullscreen)
  const { height: expandedHeight } = useElementSize(plot)
  const plotHeight = computed(() =>
    fullscreen.value ? Math.max(EXPANDED_MIN_HEIGHT, expandedHeight.value) : Math.max(180, props.height)
  )
  const sample = computed(() => treemapData(props.rows, props))
  const excludedCaption = computed(
    () => `${sample.value.excluded.length} ${sample.value.excluded.length === 1 ? 'item' : 'items'} without area`
  )
  const layout = computed(() => layoutTreemap(sample.value, width.value, plotHeight.value))
  const nodes = computed(() => layout.value.leaves)
  const sharedSlots = inject('appSharedSeriesSlots', null)
  const paint = useCardPaint()
  const inheritedColors = useSeriesColorContext(() =>
    sample.value.root.children.map(node => [node.label, colors.value.get(node.key)])
  )
  watch(
    () => nodes.value.length,
    length => {
      active.value = Math.max(0, Math.min(active.value, length - 1))
    }
  )
  const colors = computed(() => {
    const groups = colorSlotOrder(sample.value.root.children)
    const slots = seriesColorSlots(
      groups.map(node => node.label),
      {
        palette: unref(palette),
        shared: unref(sharedSlots),
        override: colorListOf(props.colors),
        inherited: inheritedColors,
        paint: paint.value,
      }
    )
    return new Map(groups.map((node, index) => [node.key, slots[index]]))
  })
  const pathOf = node => node.data.path.map(categoryName).join(' / ')
  const format = value => preciseValueLabel(value, { fmt: props.fmt, currency: props.currency })
  const valueName = computed(() => humanizeColumn(sample.value.measure))
  const inlineTools = computed(() => frame.value?.inlineTools ?? !falsy(props.controls))
  // The key to the colours: one square per top-level group, in the order the
  // layout gave them their area. A one-level treemap names every tile on the
  // tile itself, so a key there would only repeat it.
  const legendItems = computed(() => {
    const groups = layout.value.root.children ?? []
    if (sample.value.columns.length < 2 || groups.length < 2) return []
    return groups.map(group => ({
      key: group.data.key,
      name: group.data.label,
      title: group.data.label,
      color: colors.value.get(group.data.key),
      shape: 'square',
      static: true,
    }))
  })
  // A tile wears its top-level group's colour, found by that group's own key
  // rather than one rebuilt from the tile's path, which drifts from the
  // layout's identity (a nameless group is NULL and '' at once).
  function color(node) {
    return colors.value.get(node.ancestors().at(-2)?.data.key) || 'hsl(var(--primary))'
  }
  function fitted(node) {
    return fitLabel(node.data.label, Math.max(0, node.x1 - node.x0 - 16), type.value.font.label)
  }
  function labelFits(node) {
    return node.x1 - node.x0 > 38 && node.y1 - node.y0 > type.value.size.label + 6
  }
  function valueFits(node) {
    return (
      node.y1 - node.y0 > type.value.size.label + type.value.size.value + 20 &&
      measureText(format(node.value), type.value.font.value) < node.x1 - node.x0 - 16
    )
  }
  const share = node => `${shareText((node.value / layout.value.total) * 100)} of total`
  // A tile's label is what its card shows, the measure's name included, which
  // a screen reader cannot reach; the source rows behind it are the drill's
  // to describe.
  function accessible(node) {
    const reading = [valueName.value, format(node.value)].filter(Boolean).join(' ')
    return `${pathOf(node)}: ${reading}, ${share(node)}. ${props.drillLabel || props.tooltipExtension?.drillLabel || 'View records'}`
  }
  function pointFor(node) {
    const selected = { key: node.data.key, name: node.data.label, value: node.value, formatted: format(node.value) }
    return {
      x: node.data.path.at(-1),
      title: pathOf(node),
      index: nodes.value.indexOf(node),
      selected,
      values: [selected],
      selection: treemapSelection(sample.value, node, props.rows, props.drillContext),
    }
  }
  const verifyInteractions = useChartProbe()
  const probePoints = computed(() => {
    if (!verifyInteractions.value) return null
    return probeData(
      nodes.value.slice(0, 60).map(node => ({
        key: node.data.key,
        label: accessible(node),
        x: (node.x0 + node.x1) / 2,
        y: (node.y0 + node.y1) / 2,
        context: probeSelection(pointFor(node).selection),
      })),
      true,
      nodes.value.length
    )
  })
  function recordsExtension(rows, title, description) {
    const metadata = datasetMetadata(props.drillContext?.dataset, props.rows)
    return {
      read: () => ({
        status: 'ready',
        content: {
          title,
          description,
          records: { rows, columns: [...new Set(rows.flatMap(Object.keys))], truncated: metadata.truncated },
        },
      }),
    }
  }
  function activate(node) {
    const point = pointFor(node)
    if (props.selectHandler) {
      // A select handler reports its own errors, as chartDetails.select does.
      props.selectHandler(point)
      return
    }
    detail.value = {
      point,
      theme: chartDetailTheme(host.value),
      extension:
        props.tooltipExtension ||
        recordsExtension(
          point.selection.rows,
          point.title,
          'Positive source rows contributing to this rectangle. Duplicate hierarchy paths are summed.'
        ),
    }
  }
  function showExcluded() {
    const occupied = new Set(props.rows.flatMap(row => Object.keys(row || {})))
    const unique = label => {
      let key = label
      while (occupied.has(key)) key += ' (treemap)'
      occupied.add(key)
      return key
    }
    const sourceKey = unique('Source row'),
      reasonKey = unique('Area omitted')
    const rows = sample.value.excluded.map(({ index, row, reason }) => ({
      ...row,
      [sourceKey]: index + 1,
      [reasonKey]: reason,
    }))
    detail.value = {
      point: { title: 'Items without area', index: -1, values: [] },
      theme: chartDetailTheme(host.value),
      extension: recordsExtension(
        rows,
        'Items without area',
        'Zero, negative, missing or invalid readings cannot own positive area. Original values are preserved.'
      ),
    }
  }
  function focusNode(node, index) {
    active.value = index
    hover.value = node
  }
  function onKey(event, index) {
    if (dismissKey(event, hover.value)) {
      hover.value = null
      return
    }
    if (actionKey(event)) {
      event.preventDefault()
      activate(nodes.value[index])
      return
    }
    const next = stepKey(event, index, nodes.value.length, { wrap: true })
    if (next === undefined) return
    event.preventDefault()
    active.value = next
    nextTick(() => svg.value?.querySelector('[tabindex="0"]')?.focus())
  }
  const { download: exportChart } = useFigureExport(host, () => ({
    name: props.name,
    legend: legendItems.value,
    captions: sample.value.excluded.length ? [excludedCaption.value] : [],
  }))
  watch(
    [sample, () => props.tooltipExtension, () => props.tooltipExtension?.selectionRevision, () => props.drillContext],
    () => {
      detail.value = null
    }
  )
  watch(
    () => [props.rows, props.path, props.x, props.series, props.y],
    () => {
      active.value = 0
      hover.value = null
      detail.value = null
    }
  )
</script>
<style scoped>
  .dot-treemap {
    position: relative;
    min-width: 0;
  }
  .dot-treemap-plot {
    position: relative;
  }
  /* Full screen (ChartFrame): the plot takes what the legend and footer
     leave, at least its explicit min-height. Its size never comes from the
     SVG it holds, or the measured height could only ever grow. */
  .dot-treemap.is-expanded {
    flex: 1 0 auto;
    display: flex;
    flex-direction: column;
  }
  .dot-treemap.is-expanded .dot-treemap-plot {
    flex: 1 0 0;
    contain: size;
  }
  .dot-treemap svg {
    display: block;
    max-width: 100%;
  }
  .dot-treemap-footer,
  .dot-treemap-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
  }
  .dot-treemap-footer {
    justify-content: space-between;
    margin-top: 10px;
    padding-right: 32px;
  }
  .dot-treemap-caption {
    font-size: var(--dot-chart-label-size, 12px);
    color: hsl(var(--muted-foreground));
  }
  .dot-treemap-node {
    cursor: pointer;
    outline: none;
  }
  .dot-treemap-node:focus-visible rect,
  .dot-treemap-node.is-active rect {
    stroke: hsl(var(--foreground));
    stroke-width: 2px;
  }
  .dot-treemap-node text {
    pointer-events: none;
  }
  @media print {
    .dot-treemap-path button {
      color: inherit;
    }
    .dot-treemap-footer button {
      pointer-events: none;
    }
  }
</style>
