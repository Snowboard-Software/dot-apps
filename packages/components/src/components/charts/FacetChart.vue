<template>
  <ChartFrame
    ref="frame"
    :name="attrs.title || CHART_NAME"
    :controls="attrs.controls"
    :pin-tools="zoomRanges.size > 0"
    :exporter="exportChart"
  >
    <template #tools>
      <button
        v-if="zoomRanges.size"
        v-tooltip="'Reset zoom'"
        type="button"
        class="dt-icon-btn dot-chart-focus"
        aria-label="Reset zoom"
        data-test="chart-reset-zoom-btn"
        @click="resetZoom"
      >
        <Icon icon="lucide:rotate-ccw" class="size-4" />
      </button>
    </template>
    <!-- The grid's box: in full screen it takes what the screen leaves and
         the grid inside divides it among its rows. -->
    <div
      ref="room"
      class="dot-facet-room"
      :class="{ 'is-expanded': expanded }"
      :style="expanded ? { minHeight: `${expandedMinHeight}px` } : null"
    >
      <div ref="root" class="dot-facets" data-chart-body>
        <p v-if="refusal" class="dot-facet-empty">{{ refusal }}</p>
        <template v-else>
          <ChartLegend
            v-if="legend.length"
            holds-tools
            :items="legend"
            :hidden="hidden"
            :chart-name="attrs.title || CHART_NAME"
            @update:hidden="updateHidden"
          />
          <div
            class="dot-facet-grid"
            :class="{ 'dot-facet-grid--saved': savedPanels, 'dot-facet-grid--metrics': metrics }"
            :style="{ '--facet-columns': effectiveColumns }"
          >
            <section
              v-for="(panel, index) in panels"
              :key="panel.key"
              class="dot-facet-panel"
              :class="{
                'dot-default-card dot-kpi-card dot-card-kpi': metrics,
                'dot-facet-panel--last-row': rowOf(panel, index) === panelRows - 1,
              }"
              :style="savedPanelStyle(panel)"
            >
              <h3 v-if="panel.name" class="dot-facet-title" :class="{ 'dot-card-title': metrics }">{{ panel.name }}</h3>
              <div class="dot-facet-plot">
                <NativeChart
                  :attrs="panelAttrs.get(panel.key)"
                  :dataset="panelDatasets.get(panel.key)"
                  :children="panel.chart?.children || children"
                  :facet-context="savedContexts?.[panel.index] || null"
                  :datasets="datasets"
                  :selection-facet="facetSelection(panel)"
                  :selection-dataset="dataset"
                  :select-handler="selectHandler"
                  :drill-label="drillLabel"
                  @unsupported="emit('unsupported', $event)"
                />
              </div>
              <p v-if="panel.chart?.subtitle" class="dot-facet-caption">{{ panel.chart.subtitle }}</p>
            </section>
          </div>
          <p v-if="!savedPanels" class="dot-facet-caption">
            Shared scales across {{ panels.length }} panels
            <span v-if="plan.series.length > 1">· All {{ plan.series.length }} series</span>
          </p>
        </template>
      </div>
    </div>
  </ChartFrame>
</template>
<script setup>
  import { ref, computed, inject, provide, reactive, unref, watch, onBeforeUnmount } from 'vue'
  import { Icon } from '@iconify/vue'
  import ChartFrame from './ChartFrame.vue'
  import ChartLegend from './ChartLegend.vue'
  import NativeChart from './NativeChart.vue'
  import {
    partitionFacets,
    facetPlan,
    savedPanelPlan,
    restoredRulers,
    savedGroup,
    equalValues,
    CHART_FACET,
    MAX_FACETS,
  } from './facetLayout'
  import { seriesColorPlan, useCardPaint, useSeriesColorContext } from './seriesColors'
  import { CHART_NAME, colorListOf, falsy, nativeChartKind } from './chartProps'
  import { downloadFacets, facetSvg } from './facetExport'
  import { CHART_EXPORT } from './chartExport'
  import { useElementSize } from './useElementSize'
  import { SAVED_FIGURE, savedHiddenTraceIndices } from './savedFigureContext'
  import { EXPANDED_MIN_HEIGHT, MAX_NATURAL_HEIGHT } from './chartMetrics'
  // The narrowest a saved panel gets before the grid drops a column: room for
  // a bar or line plot and its rulers. A two-column grid stays two columns in
  // a 552px message image and on a 600px card; only phones stack to one.
  const MIN_PANEL_WIDTH = 250
  // The grid's column gap, `2rem` below.
  const COLUMN_GAP = 32
  const emit = defineEmits(['unsupported'])
  const props = defineProps({
    selectHandler: { type: Function, default: null },
    drillLabel: { type: String, default: '' },
    attrs: { type: Object, required: true },
    dataset: { type: Object, default: () => ({}) },
    children: { type: Array, default: () => [] },
    datasets: { type: Object, default: null },
  })
  const frame = ref(null),
    room = ref(null),
    root = ref(null),
    hidden = ref([])
  const size = useElementSize(root)
  const { height: roomHeight } = useElementSize(room)
  const extents = reactive(new Map())
  // Viewports belong to physical axis groups, just like the shared domains.
  // Matched panels explore together; independent axes keep their own view.
  const zoomRanges = reactive(new Map())
  function resetZoom() {
    zoomRanges.clear()
  }
  function viewportFor(category, value, right) {
    const groups = { category, value, right }
    return {
      viewport: computed(() =>
        Object.fromEntries(Object.entries(groups).map(([role, group]) => [role, zoomRanges.get(group)]))
      ),
      setViewport(patch) {
        for (const [role, range] of Object.entries(patch)) {
          const group = groups[role]
          if (group == null) continue
          if (range) zoomRanges.set(group, range)
          else zoomRanges.delete(group)
        }
      },
      resetViewport: resetZoom,
    }
  }
  const savedPanels = computed(() => props.attrs['saved-panels'])
  const metrics = computed(() => props.attrs.type === 'metric')
  const savedLegend = computed(() => props.attrs['saved-legend'])
  const panelHidden = index =>
    savedLegend.value
      ? savedLegend.value
          .filter(entry => hidden.value.includes(entry.key))
          .flatMap(entry => entry.targets.filter(target => target.panel === index).map(target => target.series))
      : hidden.value
  defineExpose({
    hiddenTraceIndices: () => [
      ...new Set(
        (savedPanels.value || []).flatMap((panel, index) => {
          return savedHiddenTraceIndices(panel.chart.attrs, panelHidden(index), savedPlans.value[index]?.series || [])
        })
      ),
    ],
  })
  function updateHidden(keys) {
    if (savedLegend.value) {
      const previous = new Set(hidden.value),
        next = new Set(keys)
      const changed = savedLegend.value.find(entry => previous.has(entry.key) !== next.has(entry.key))
      if (changed)
        for (const entry of savedLegend.value)
          if (entry.toggle === changed.toggle) {
            if (next.has(changed.key)) next.add(entry.key)
            else next.delete(entry.key)
          }
      hidden.value = [...next]
    } else hidden.value = keys
  }
  const panels = computed(() =>
    savedPanels.value
      ? savedPanels.value.map((panel, index) => ({
          ...panel,
          index,
          gridColumn: panel.column,
          key: JSON.stringify([
            index,
            panel.xGroup,
            panel.yGroup,
            panel.chart.attrs.orientation,
            savedGroup(panel, 'category'),
            savedGroup(panel, 'value'),
            panel.rightValueGroup,
          ]),
          name: panel.title,
          value: String(index),
          rawValues: [String(index)],
          column: props.attrs.facet,
          rows: panel.chart.dataset.rows,
        }))
      : partitionFacets(props.dataset?.rows || [], props.attrs.facet)
  )
  const facetSelection = panel => ({
    column: panel.column,
    value: panel.value,
    ...(panel.rawValues.length !== 1 || !Object.is(panel.rawValues[0], panel.value)
      ? { rawValues: panel.rawValues }
      : {}),
  })
  const savedPlans = computed(() =>
    savedPanels.value?.map((panel, index) => savedPanelPlan(panel.chart, panelHidden(index)))
  )
  const plan = computed(() =>
    savedPlans.value
      ? {
          panels: panels.value,
          series: [...new Map(savedPlans.value.flatMap(plan => plan.series.map(s => [s.key, s]))).values()],
        }
      : facetPlan(props.dataset?.rows || [], props.attrs, hidden.value)
  )
  watch(
    () => props.dataset?.rows,
    () => {
      hidden.value = []
      resetZoom()
    }
  )
  watch([savedPanels, () => props.attrs.facet], resetZoom)
  const refusal = computed(
    () =>
      plan.value.refusal ||
      (panels.value.length > MAX_FACETS
        ? `This view has ${panels.value.length} panels. Filter to ${MAX_FACETS} or fewer for a readable comparison.`
        : (props.dataset?.rows?.length || 0) > 20000
          ? 'This comparison has more than 20,000 observations. Filter the data to show fewer marks.'
          : !panels.value.length
            ? 'No facet values to compare.'
            : '')
  )
  const palette = inject('chartColorPalette', null),
    shared = inject('appSharedSeriesSlots', null)
  const paint = useCardPaint()
  // A saved grid's colours are the figure's own literals, painted for the card
  // as each panel's chart paints them, so the shared legend names what is drawn.
  const onCard = color => (paint.value ? paint.value(color) : color)
  // A reading the grid hands its panels, kept while it comes out as it was.
  // The grid computes again for reasons of its own (a new attributes object
  // from its card, a peer's margins or extent), and a new object equal in
  // every value would lay out again every panel that reads it.
  const steady = read =>
    computed(previous => {
      const next = read()
      return equalValues(previous, next) ? previous : next
    })
  const inheritedColors = useSeriesColorContext(() => plan.value.series.map(s => [s.name, colors.value.get(s.key)]))
  const colors = steady(() => {
    if (savedPlans.value)
      return new Map(
        savedPlans.value.flatMap((plan, index) =>
          plan.series.map((series, i) => [series.key, onCard(savedPanels.value[index].chart.attrs.colors[i])])
        )
      )
    const values = seriesColorPlan(
      plan.value.series.map(s => s.name),
      {
        palette: unref(palette),
        shared: unref(shared),
        override: colorListOf(props.attrs.colors),
        inherited: inheritedColors,
        paint: paint.value,
      }
    )
    return new Map(plan.value.series.map((s, i) => [s.key, values.colors[i]]))
  })
  const legend = computed(() =>
    falsy(props.attrs.legend) || (!savedPanels.value && plan.value.series.length < 2)
      ? []
      : savedLegend.value?.map(entry => ({
          ...entry,
          color: onCard(entry.color),
          ...(entry.markerColor && !entry.colorScale ? { markerColor: onCard(entry.markerColor) } : {}),
        })) ||
        plan.value.series
          .filter(
            s =>
              !savedPanels.value ||
              savedPanels.value.some(
                (panel, index) =>
                  panel.chart.attrs.legend && savedPlans.value[index].series.some(series => series.key === s.key)
              )
          )
          .map(s => ({ ...s, color: colors.value.get(s.key), shape: 'square' }))
  )
  const sharedPlan = steady(() => {
    const base = plan.value,
      extra = [...extents.values()].flatMap(e => [e.y].flat()).filter(Number.isFinite)
    return {
      ...base,
      yDomain:
        base.yDomain && !base.percent && extra.length
          ? [Math.min(base.yDomain[0], ...extra), Math.max(base.yDomain[1], ...extra)]
          : base.yDomain,
    }
  })
  provide(CHART_FACET, { plan: sharedPlan, colors, hidden, extents, ...viewportFor('category', 'value') })
  const savedExtents = new Map()
  const savedCategoryExtents = new Map()
  const savedMargins = reactive(new Map())
  const sharedMargin = (group, role, dimension) =>
    Math.max(
      0,
      ...savedPanels.value.flatMap((panel, index) =>
        savedGroup(panel, role) === group ? [savedMargins.get(index)?.[dimension] || 0] : []
      )
    )
  const valueAxes = computed(() =>
    savedPanels.value?.flatMap((panel, index) => [
      {
        group: savedGroup(panel, 'value'),
        domain: savedPlans.value[index].yDomain,
        hasValues: savedPlans.value[index].hasValues,
      },
      ...(panel.rightValueGroup
        ? [
            {
              group: panel.rightValueGroup,
              domain: savedPlans.value[index].rightDomain,
              hasValues: savedPlans.value[index].hasRightValues,
            },
          ]
        : []),
    ])
  )
  const extentGroup = group => {
    if (!savedExtents.has(group)) savedExtents.set(group, reactive(new Map()))
    return savedExtents.get(group)
  }
  const valueDomain = (group, fallback) => {
    const values = valueAxes.value
      .filter(axis => axis.group === group && axis.hasValues)
      .flatMap(axis => axis.domain || [])
      .concat([...extentGroup(group).values()].flatMap(extent => [extent?.y].flat()).filter(Number.isFinite))
    return values.length ? [Math.min(...values), Math.max(...values)] : fallback
  }
  // Numeric point panels share physical coordinates with ordinary Cartesian
  // panels; their x axis is a continuous domain rather than a category union.
  const numericCategoryGroups = computed(
    () =>
      new Set(
        savedPanels.value
          ?.filter(panel => ['scatter', 'bubble'].includes(panel.chart.attrs.type))
          .map(panel => savedGroup(panel, 'category')) || []
      )
  )
  // A Cartesian panel draws its share of an axis edge to edge, so a scatter
  // panel sharing that axis keeps the same ends rather than insetting them
  // for its markers, and the gridlines stay level across the grid.
  const edgeToEdgeAxes = computed(() => {
    const axes = new Set()
    for (const panel of savedPanels.value || []) {
      if (!['bar', 'line', 'combo'].includes(nativeChartKind(panel.chart.attrs))) continue
      axes.add(`category:${savedGroup(panel, 'category')}`)
      axes.add(`value:${savedGroup(panel, 'value')}`)
      if (panel.rightValueGroup) axes.add(`value:${panel.rightValueGroup}`)
    }
    return axes
  })
  const categoryDomain = group => {
    if (!numericCategoryGroups.value.has(group)) return undefined
    const values = savedPanels.value
      .flatMap((panel, index) => {
        if (savedGroup(panel, 'category') !== group || !savedPlans.value[index].hasValues) return []
        const own = savedPlans.value[index]
        return own.xDomain || (own.xs || []).map(Number)
      })
      .concat(
        [...(savedCategoryExtents.get(group)?.values() || [])]
          .flatMap(extent => [extent?.x].flat())
          .filter(Number.isFinite)
      )
    return values.length ? [Math.min(...values), Math.max(...values)] : undefined
  }
  // A panel's context is rebuilt whenever any panel publishes its margins. A
  // panel whose plan and colours come out as they were keeps the one it has:
  // a new object, equal in every reading, would lay it out again for nothing.
  const savedContexts = computed(previous =>
    savedPanels.value?.map((panel, index) => {
      const valueGroup = savedGroup(panel, 'value'),
        categoryGroup = savedGroup(panel, 'category'),
        horizontal = panel.chart.attrs.orientation === 'h'
      if (!savedCategoryExtents.has(categoryGroup)) savedCategoryExtents.set(categoryGroup, reactive(new Map()))
      const groupExtents = extentGroup(valueGroup)
      const rightExtents = panel.rightValueGroup ? extentGroup(panel.rightValueGroup) : null
      const categoryExtents = savedCategoryExtents.get(categoryGroup)
      const own = savedPlans.value[index]
      const hasValueTitle = savedPanels.value.some(p => p.chart.attrs['saved-axes']?.left?.title),
        hasCategoryTitle = savedPanels.value.some(p => p.chart.attrs['saved-axes']?.category?.title)
      const plan = {
          ...own,
          ...panel.categoryPlan,
          ...(numericCategoryGroups.value.has(categoryGroup) ? { xDomain: categoryDomain(categoryGroup) } : {}),
          yDomain: own.percent ? own.yDomain : valueDomain(valueGroup, own.yDomain),
          ...(panel.rightValueGroup ? { rightDomain: valueDomain(panel.rightValueGroup, own.rightDomain) } : {}),
          categoryExtent: [...categoryExtents.values()].flatMap(extent => [extent?.x].flat()).filter(Number.isFinite),
          markInset: {
            x: !edgeToEdgeAxes.value.has(`category:${categoryGroup}`),
            y: !edgeToEdgeAxes.value.has(`value:${valueGroup}`),
          },
          reserveValueTitle: horizontal ? hasCategoryTitle : hasValueTitle,
          reserveCategoryTitle: horizontal ? hasValueTitle : hasCategoryTitle,
          categoryBars: savedPanels.value.some(
            (p, i) =>
              savedGroup(p, 'category') === categoryGroup &&
              (p.chart.attrs.type === 'bar' || savedPlans.value[i].hasBars)
          ),
          categoryMargins: horizontal
            ? {
                top: sharedMargin(categoryGroup, 'category', 'top'),
                bottom: sharedMargin(categoryGroup, 'category', 'bottom'),
              }
            : {
                left: sharedMargin(categoryGroup, 'category', 'left'),
                right: sharedMargin(categoryGroup, 'category', 'right'),
              },
          valueMargins: horizontal
            ? { left: sharedMargin(valueGroup, 'value', 'left'), right: sharedMargin(valueGroup, 'value', 'right') }
            : { top: sharedMargin(valueGroup, 'value', 'top'), bottom: sharedMargin(valueGroup, 'value', 'bottom') },
        },
        colors = new Map(own.series.map((series, i) => [series.key, onCard(panel.chart.attrs.colors[i])])),
        groups = JSON.stringify([categoryGroup, valueGroup, panel.rightValueGroup])
      const kept = previous?.[index]
      if (kept?.groups === groups && equalValues(kept.plan, plan) && equalValues(kept.colors, colors)) return kept
      return {
        groups,
        ...viewportFor(categoryGroup, valueGroup, panel.rightValueGroup),
        plan,
        colors,
        // A legend click on another panel's series leaves this list as it was.
        hidden: steady(() => panelHidden(index)),
        extents: {
          set: (id, extent) => {
            groupExtents.set(id, extent)
            rightExtents?.set(id, { ...extent, y: extent?.yRight })
            categoryExtents.set(id, extent)
          },
          delete: id => {
            groupExtents.delete(id)
            rightExtents?.delete(id)
            categoryExtents.delete(id)
          },
          values: () => [...groupExtents.values(), ...(rightExtents?.values() || [])].values(),
        },
        setMargins: value => {
          if (!value) savedMargins.delete(index)
          else if (JSON.stringify(savedMargins.get(index)) !== JSON.stringify(value)) savedMargins.set(index, value)
        },
      }
    })
  )
  const columns = computed(() => Math.max(1, Math.min(4, Number(props.attrs['facet-columns']) || 2)))
  const effectiveColumns = computed(() => {
    if (metrics.value) return Math.min(columns.value, Math.max(1, Math.floor(size.width.value / 180)))
    if (!savedPanels.value) return columns.value
    const fit = Math.max(1, Math.floor((size.width.value + COLUMN_GAP) / (MIN_PANEL_WIDTH + COLUMN_GAP)))
    // A grid that loses columns spreads its panels evenly over the rows it
    // needs: four that fit three abreast stand two by two, none left alone.
    const count = panels.value.length
    return fit >= columns.value ? columns.value : Math.ceil(count / Math.ceil(count / fit))
  })
  const panelRows = computed(() =>
    savedPanels.value && effectiveColumns.value === Number(props.attrs['facet-columns'])
      ? Number(props.attrs['facet-rows']) || Math.ceil(panels.value.length / effectiveColumns.value)
      : Math.ceil(panels.value.length / effectiveColumns.value)
  )
  // A saved grid shares the height the card gives the whole chart among its
  // rows, and any grid of plots shares the screen's in full screen. App
  // panels on a card keep their own `height`.
  const expanded = computed(() => !!frame.value?.fullscreen && !refusal.value && !metrics.value)
  const divided = computed(() => expanded.value || (!!savedPanels.value && !metrics.value))
  // What the grid spends outside its panel plots: the legend, and each row's
  // headings, captions and gap. Measured from the drawn grid, so the plots
  // share exactly the height they are given; until then each row is guessed
  // at 40px.
  const gridChrome = ref(null)
  const chrome = computed(() => gridChrome.value ?? 40 * panelRows.value)
  watch(
    size.height,
    () => {
      const drawn = root.value?.getBoundingClientRect().height
      if (!divided.value || !drawn) return
      gridChrome.value = Math.round(drawn - panelRows.value * panelHeight.value)
    },
    { flush: 'post' }
  )
  // Stacked saved frames grow with their content. Dividing a short budget,
  // a card's or the full screen's, must not leave less room than an ordinary
  // numeric plot needs: the floor every shell keeps in full screen.
  const minimumPanelHeight = computed(() => {
    const rulerHeights =
      savedPanels.value?.flatMap((panel, index) => {
        const minimum = savedMargins.get(index)?.minimumPlotHeight
        if (!Number.isFinite(minimum)) return []
        const group = savedGroup(panel, 'value'),
          height = Math.ceil(minimum + sharedMargin(group, 'value', 'top') + sharedMargin(group, 'value', 'bottom'))
        // Pathological explicit tick spacing retains measured fallback rather
        // than asking the viewer/exporter for an unbounded SVG.
        return height <= MAX_NATURAL_HEIGHT ? [height] : []
      }) || []
    return Math.max(EXPANDED_MIN_HEIGHT, ...rulerHeights)
  })
  const panelHeight = computed(() => {
    const budget = expanded.value ? roomHeight.value : Number(props.attrs.height) || 320
    return Math.max(minimumPanelHeight.value, Math.floor((budget - chrome.value) / panelRows.value))
  })
  // Rows that cannot all fit keep their least height, and the overlay scrolls.
  const expandedMinHeight = computed(() => panelRows.value * minimumPanelHeight.value + chrome.value)
  const restored = computed(() =>
    savedPanels.value && Number(props.attrs['facet-columns']) > effectiveColumns.value
      ? restoredRulers(savedPanels.value, savedPlans.value, effectiveColumns.value)
      : null
  )
  const attrsOf = panel => {
    if (!panel.chart)
      return { ...childAttrs.value, title: panel.name, ...(expanded.value ? { height: panelHeight.value } : {}) }
    const attrs = {
      ...panel.chart.attrs,
      height: panel.chart.attrs.type === 'metric' ? undefined : panelHeight.value,
      // A panel the source left untitled still needs a name of its own to be
      // told apart by ear; it is never drawn as a heading.
      title: panel.name || `Panel ${panel.index + 1} of ${panels.value.length}`,
      controls: false,
      legend: false,
    }
    for (const role of restored.value?.[panel.index] || [])
      attrs['saved-axes'] = { ...attrs['saved-axes'], [role]: { ...attrs['saved-axes'][role], tickLabels: true } }
    return attrs
  }
  // Each panel's attributes and rows, kept as `steady` keeps a reading but
  // panel by panel, so a change to one panel's leaves its peers' as they were.
  const keptByPanel = read =>
    computed(
      previous =>
        new Map(
          panels.value.map(panel => {
            const next = read(panel),
              kept = previous?.get(panel.key)
            return [panel.key, kept && equalValues(kept, next) ? kept : next]
          })
        )
    )
  const panelAttrs = keptByPanel(attrsOf)
  const panelDatasets = keptByPanel(panel => panel.chart?.dataset || { ...props.dataset, rows: panel.rows })
  const savedPanelStyle = panel =>
    savedPanels.value &&
    effectiveColumns.value === Number(props.attrs['facet-columns']) &&
    Number.isInteger(panel.row) &&
    Number.isInteger(panel.gridColumn)
      ? { gridColumn: String(panel.gridColumn + 1), gridRow: `${panel.row * 3 + 1} / span 3` }
      : undefined
  // The row a panel stands in: its saved one, or its place in the flow.
  const rowOf = (panel, index) => (savedPanelStyle(panel) ? panel.row : Math.floor(index / effectiveColumns.value))
  const childAttrs = computed(() => {
    const attrs = {
      ...props.attrs,
      top: '0',
      controls: 'false',
      legend: 'false',
      sort: 'none',
      height: props.attrs.height || '280',
    }
    delete attrs.facet
    delete attrs['facet-columns']
    return attrs
  })
  // The grid's own subtitle in chat, its card's in an app (NativeChart).
  const savedFigure = inject(SAVED_FIGURE, null)
  const exportOptions = () => ({
    name: props.attrs.title || '',
    legend: legend.value.filter(s => !hidden.value.includes(s.key)),
    subtitle: unref(savedFigure)?.subtitle || '',
    captions: props.attrs['export-captions'] || [],
  })
  const exportChart = () => downloadFacets(root.value, exportOptions())
  const exporter = inject(CHART_EXPORT, null)
  const exportSvg = () => facetSvg(root.value, exportOptions())
  if (exporter) {
    exporter.value = exportSvg
    onBeforeUnmount(() => {
      if (exporter.value === exportSvg) exporter.value = null
    })
  }
</script>
<style scoped>
  @import '../dashboard/card-shared.css';
  .dot-facet-grid {
    display: grid;
    grid-template-columns: repeat(var(--facet-columns), minmax(0, 1fr));
    gap: 1.5rem 2rem;
  }
  .dot-facet-grid--saved {
    row-gap: 0;
  }
  .dot-facet-grid--saved > .dot-facet-panel {
    display: grid;
    grid-template-rows: subgrid;
    grid-row: span 3;
    row-gap: 0;
    margin-bottom: 1.5rem;
  }
  /* The margin is the gap between panel rows; the last row has none to keep,
     or a full-screen grid ends 24px short of the screen. */
  .dot-facet-grid--saved > .dot-facet-panel--last-row {
    margin-bottom: 0;
  }
  .dot-facet-grid--metrics {
    gap: var(--dot-card-stack-gap, 0.75rem);
  }
  .dot-facet-grid--metrics > .dot-facet-panel {
    margin-bottom: 0;
  }
  .dot-facet-grid--metrics .dot-facet-title {
    margin: 0 0 var(--dot-card-stack-gap, 0.625rem);
  }
  .dot-facet-grid--saved .dot-facet-title {
    grid-row: 1;
  }
  .dot-facet-grid--saved .dot-facet-plot {
    grid-row: 2;
  }
  .dot-facet-grid--saved .dot-facet-caption {
    grid-row: 3;
  }
  /* Full screen (ChartFrame): the grid's box takes what the screen leaves, at
     least its explicit min-height. Its size never comes from the panels it
     holds, which are sized from it, or the grid could only ever grow. */
  .dot-facet-room.is-expanded {
    flex: 1 0 0;
    contain: size;
  }
  .dot-facet-panel {
    min-width: 0;
  }
  .dot-facet-plot {
    min-width: 0;
  }
  .dot-facet-title {
    font-size: var(--dot-chart-legend-size, 12px);
    font-weight: 600;
    margin: 0.5rem 0 0.75rem;
    overflow-wrap: anywhere;
  }
  .dot-facet-caption {
    margin: 0.75rem 0 0;
    color: hsl(var(--muted-foreground));
    font-size: var(--dot-chart-legend-size, 12px);
  }
  .dot-facet-empty {
    padding: 2rem;
    text-align: center;
    color: hsl(var(--muted-foreground));
  }
  @media (max-width: 640px) {
    .dot-facet-grid:not(.dot-facet-grid--saved) {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
