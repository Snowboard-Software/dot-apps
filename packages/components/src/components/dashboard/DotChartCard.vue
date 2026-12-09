<template>
  <CardWrapper
    :node="node"
    :dataset="dataset"
    :artifact="effectiveArtifact"
    :app-params="appParams"
    :param-values="paramValues"
    default-pane="chart"
    :pane-labels="PANE_LABELS"
    :default-panes="['chart', 'data', 'query']"
    :show-tabs-override="showTabs"
    error-fallback="Chart failed to render"
    :table-html="tableHtml"
    :table-note="tableNote"
    :data-pane-source="sparkPaneSource"
    :data-rows-per-page="isKpiChart ? 5 : 10"
    :query-body="queryBody"
    :query-meta="queryMeta"
    :root-classes="chartRootClasses"
    :content-transition="true"
    :intrinsic-content-height="drawsNative || savedFigureNative || stackedPlotHeight > 0"
    :chart-toolbar="drawsNative || canControlFigure"
    :actions="cardActions"
    :fold-tools="isKpiChart"
    @update:param-values="$emit('update:paramValues', $event)"
  >
    <template #skeleton>
      <!-- KPI: number placeholder instead of chart bars, over the trend's place when it has one -->
      <div v-if="isKpiChart" class="dot-kpi-skeleton">
        <div class="flex items-center justify-center py-2">
          <Skeleton class="h-9 w-28 rounded-lg" />
        </div>
        <div
          v-if="hasSpark"
          class="dot-kpi-skeleton-trend"
          :class="{ 'dot-kpi-skeleton-trend--mini': isMiniKpi }"
          :style="kpiTrendHeight ? { height: `${kpiTrendHeight}px` } : undefined"
        />
      </div>
      <!-- Chart: animated bars, at the height the chart will draw at -->
      <div
        v-else
        class="dot-skeleton-chart"
        :class="{ 'dot-skeleton-chart--figure': skeletonShape === 'figure' }"
        :style="skeletonShape === 'native' ? { height: `${nativeHeight}px` } : undefined"
      >
        <Skeleton class="dot-skeleton-bar" style="height: 40%" />
        <Skeleton class="dot-skeleton-bar" style="height: 65%" />
        <Skeleton class="dot-skeleton-bar" style="height: 85%" />
        <Skeleton class="dot-skeleton-bar" style="height: 55%" />
        <Skeleton class="dot-skeleton-bar" style="height: 70%" />
        <Skeleton class="dot-skeleton-bar" style="height: 45%" />
      </div>
    </template>

    <!-- Something inside the card threw and it has no saved figure to show
         instead. The code is the one its report carries. -->
    <div v-if="renderFailure && !renderFailure.figure" class="dot-card-empty" data-test="card-render-failed">
      <p>This chart couldn't be drawn. Try reloading the page.</p>
      <p class="text-[11px] opacity-75">error code: {{ renderFailure.code }}</p>
    </div>

    <KpiMetric
      v-else-if="isKpiChart"
      :reading="kpiDisplayValue"
      :delta="kpiDelta"
      :value-class="kpiValueClass"
      :target="kpiTarget"
      :share="kpiShare"
      :series="sparkSeries"
      :format-value="sparkFmtValue"
      :format-bound="sparkBoundValue"
      :compact="isMiniKpi"
      :chart-height="kpiTrendHeight"
      :trend-pending="kpiTrendPending"
      :fit="!!node.attrs?.span"
      :name="node.attrs?.title || 'KPI'"
      :label="sparkLabel"
      :compare-label="sparkCompareLabel"
      :delta-palette="deltaPalette"
      :drill="kpiDrill"
    />

    <!-- Gauge: one value against a fixed range. Native SVG rather than a
         plotly indicator so it inherits the card theme and needs no LLM. -->
    <div v-else-if="isGaugeChart" class="dot-gauge">
      <svg
        class="dot-gauge-svg"
        viewBox="0 0 100 64"
        preserveAspectRatio="xMidYMid meet"
        role="img"
        :aria-label="`${node.attrs?.title || 'Gauge'}: ${gauge.label}`"
        @mousemove="onGaugeMove"
        @mouseleave="gaugeHover = null"
      >
        <path class="dot-gauge-track" :d="gauge.trackPath" fill="none" stroke-width="13" stroke-linecap="butt" />
        <path
          v-if="gauge.fraction > 0"
          class="dot-gauge-fill"
          :d="gauge.fillPath"
          fill="none"
          stroke-width="13"
          stroke-linecap="butt"
          :stroke="gauge.color"
        />
        <line
          v-if="gauge.targetPath"
          class="dot-gauge-target"
          v-bind="gauge.targetPath"
          stroke-width="2"
          stroke-linecap="round"
        />
        <text class="dot-gauge-value" x="50" y="48" text-anchor="middle">{{ gauge.label }}</text>
        <text class="dot-gauge-bound" x="10" y="61" text-anchor="middle">{{ gauge.minLabel }}</text>
        <text class="dot-gauge-bound" x="90" y="61" text-anchor="middle">{{ gauge.maxLabel }}</text>
      </svg>
      <div v-if="gaugeHover" class="dot-gauge-arrow" :style="gaugeHover.arrowStyle"></div>
      <div v-if="gaugeHover" class="dot-gauge-tip" :style="gaugeHover.style">
        <div class="dot-gauge-tip-head">{{ node.attrs?.title || 'Value' }}</div>
        <div>Value: {{ gauge.exactLabel }}</div>
        <div v-if="gauge.targetLabel">Target: {{ gauge.targetLabel }}</div>
      </div>
    </div>

    <!-- Native: drawn here from the rows by the chart kit, no Plotly and no viz
         LLM. `NativeChart` is the async boundary the kit lives behind, so an
         app of Plotly cards never downloads it; which component and which
         props is `appChart`'s one decision, made on the far side. The height
         the chart will take is published as a custom property (custom
         properties inherit, so the skeleton reads it from a tree scoped CSS
         cannot reach) and nothing reserves it afterwards, the drawn chart is
         at least that tall, so the row never collapses and never gains dead
         space. -->
    <div v-else-if="drawsNative" class="dot-native-bleed" :style="{ '--dot-native-h': `${nativeHeight}px` }">
      <NativeChart
        v-if="drawing"
        :attrs="node.attrs || {}"
        :dataset="dataset"
        :children="node.children"
        :datasets="datasets"
        :select-handler="clickFilterSelectHandler"
        :drill-label="clickFilterSpec ? `Filter by ${clickFilterSpec.filterName}` : ''"
        card-toolbar
      />
      <NativeChartSkeleton v-else @vue:mounted="awaitTurn" @vue:before-unmount="giveUpTurn" />
    </div>

    <!-- Pill-style bar-h: native HTML so the bar is a translucent track
         with a colored fill behind the label/value row. Opt-in via
         <chart type="bar-h" variant="pills"> -->
    <div v-else-if="isPillBarH" class="dot-pill-bars">
      <div
        v-for="(p, i) in pillRows"
        :key="i"
        class="dot-pill"
        :class="[`dot-pill-${p.sign}`, { 'dot-pill--clickable': Boolean(clickFilterSpec) }]"
        @click="clickFilterSpec && handleClickFilter({ x: p.label, label: p.label, row: p.row })"
      >
        <div class="dot-pill-fill" :style="{ width: p.pct + '%' }"></div>
        <div class="dot-pill-label">{{ p.label }}</div>
        <div class="dot-pill-value">{{ p.formatted }}</div>
      </div>
    </div>

    <!-- Deterministic <chart type="plotly"> or dataset.figure: render directly
         through PlotlyChart (inherits light/dark theme cleanly, zero LLM artifact). -->
    <div v-else-if="isDeterministicPlotly" class="dot-chart-bleed">
      <PlotlyChart
        v-if="responsiveChartConfig"
        :chart-config="responsiveChartConfig"
        :show_controls="canControlFigure"
        :can-edit="false"
        :auto-height="true"
        :theme-override="{ transparent: true }"
        @point-click="handleClickFilter"
      />
      <div v-else class="dot-card-empty">No chart figure returned</div>
    </div>

    <!-- Regular chart -->
    <div
      v-else
      class="dot-chart-bleed"
      :class="{ 'dot-chart-bleed--native': savedFigureNative }"
      :style="stackedPlotHeight ? { height: `${stackedPlotHeight}px` } : undefined"
    >
      <!-- SVG preview: renders instantly without Plotly.js (server-side rendered) -->
      <div
        v-if="artifact && artifact.svg && !chartReady"
        v-dompurify-html:logoSanitizer="artifact.svg"
        class="dot-chart-svg-preview"
      />
      <!-- The saved figure selects the shared native viewer or Plotly fallback. -->
      <AnswerChart
        v-if="artifact && artifact.output && drawing"
        v-show="chartReady || !artifact.svg"
        :chart-config="responsiveChartConfig"
        :show_controls="canControlFigure"
        :can-edit="false"
        :auto-height="!savedFigureNative"
        :height="nativeHeight"
        :theme-override="{ transparent: true }"
        surface="app"
        @edit-chart="handleEditChart"
        @renderer-decision="savedFigureNative = $event.renderer === 'native'"
        @vue:mounted="chartReady = true"
        @vue:unmounted="chartReady = false"
      />
      <!-- Holds the figure's place until its turn to draw; an SVG preview,
           when the artifact has one, stands in for it instead. -->
      <ChartPlaceholder
        v-else-if="artifact && artifact.output"
        v-show="!artifact.svg"
        :chart-config="responsiveChartConfig"
        :show_controls="canControlFigure"
        :auto-height="!savedFigureNative"
        @vue:mounted="awaitTurn"
        @vue:before-unmount="giveUpTurn"
      />
      <div v-else-if="!artifact?.svg" class="dot-card-empty">No chart data</div>
    </div>
  </CardWrapper>
</template>

<script>
  import { isRef, defineAsyncComponent, h } from 'vue'
  import { Skeleton } from '@/components/ui/skeleton'
  import AnswerChart, { ChartPlaceholder } from '@/components/asyncAnswerChart'
  import { drawNearestFirst } from '@/utils/chartBudget'
  import { subplotRowCount } from '@/utils/chartCardHeight'
  import { EXPANDED_MIN_HEIGHT } from '@/components/charts/chartMetrics'

  // The lazy chart's loading component does not inherit this template's
  // scoped CSS. Inline height prevents a collapsed card while its kit loads;
  // a wash of the theme foreground remains visible on light and dark cards.
  const skeletonBars = height => {
    const wrapper = `display:flex;align-items:flex-end;gap:0.5rem;padding:1rem 0.5rem 0;height:${height};`
    const bar = pct =>
      `flex:1;height:${pct}%;border-radius:0.25rem 0.25rem 0 0;background:hsl(var(--foreground, 0 0% 10%) / 0.09);`
    return h(
      'div',
      { style: wrapper },
      [40, 65, 85, 55, 70, 45].map(pct => h(Skeleton, { style: bar(pct) }))
    )
  }

  // This card renders every chart in an app, so a static import would ship
  // the native kit to dashboards containing only Plotly cards.
  // Like the shared AnswerChart boundary, this needs a skeleton because
  // an empty card collapses to 0px while the chunk downloads. Its height is the
  // chart's own, read from the `--dot-native-h` the card's template publishes:
  // a loadingComponent is handed the chart's props, not ones of its own, and a
  // custom property is the one thing that crosses into it. Those props would
  // fall through onto the skeleton's root, where `dataset` and `children` are
  // read-only DOM properties, so the skeletons take no attributes.
  const NativeChartSkeleton = { inheritAttrs: false, render: () => skeletonBars('var(--dot-native-h, 320px)') }

  const NativeChart = defineAsyncComponent({
    loader: () => import('@/components/charts/NativeChart.vue'),
    loadingComponent: NativeChartSkeleton,
    delay: 0,
  })
  const PlotlyChart = defineAsyncComponent({
    loader: () => import('@/components/PlotlyChart.vue'),
    loadingComponent: NativeChartSkeleton,
    delay: 0,
  })
  import { useUserStore } from '@/stores/userStore'
  import { useAppStore } from '@/stores/appStore'
  import { applyViewTransforms, boundViewControls } from '@/utils/viewTransforms'
  import { axisKey, largestDrawnOn, looksCategorical } from '@/utils/chartLegibility'
  import { PALETTE_PRESETS } from '@/config/themePresets'
  import { normSeriesName, isSliceFamilyChart } from '@/utils/appSeriesColors'
  import { darkSeriesColor, seriesColorSlots } from '@/components/charts/seriesColors'
  import { cardMixin, cardHeightStyle, buildTableHtml } from './cardMixin.js'
  import {
    formatKpi,
    preciseValueLabel,
    preciseKpiFormat,
    fmtNum,
    minusSign,
    percentScale,
    isPercentFmt,
    kpiDeltaReading,
    kpiUnit,
    kpiAbbreviates,
    unitReading,
  } from '@/utils/kpiFormat'
  // The gate alone, from the module with no component imports, reading it here
  // is what keeps the kit itself behind `NativeChart`'s async boundary.
  import { nativeChartKind, falsy } from '@/components/charts/chartProps'
  import { chartTooltipExtensions } from '@/components/charts/chartTooltipRegistry'
  import CardWrapper from './CardWrapper.vue'
  import KpiMetric from '@/components/charts/KpiMetric.vue'
  import { compactValue } from '@/components/charts/format'
  import { APP_CONTEXT_KEY } from '@/composables/appContext'
  import { CARD_EDIT } from './layout/editorKey'
  import { CHART_STILL } from '@/components/charts/chartContext'
  import { newErrorCode, trackChartError } from '@/utils/errorTracking'
  import { parseClickFilter, extractChartFilterValue, toggleClickFilterValue } from '@/utils/clickFilter'

  const DOT_COLORS = PALETTE_PRESETS.Dot

  // How many of a chart's rows its Data pane lists. The pane is the reader's
  // way back to everything the chart itself summarised, so this is far past a
  // page of them; it is a bound on the HTML string this builds per render, and
  // when it bites the pane says so (`tableNote`) rather than ending silently.
  const DATA_PANE_MAX_ROWS = 5000

  // The number formatters moved to @/utils/kpiFormat so the chart kit can share
  // them; re-exported here for the specs and callers that import them from the card.
  export { formatKpi, preciseValueLabel }

  const PANE_LABELS = { chart: 'Chart', data: 'Data', code: 'Code', request: 'Request' }

  // A trace's rendered color must be exactly the slot we picked, never a
  // colorway[traceIndex] fallback — so create the color-bearing keys plotly
  // would otherwise fall back on (a bare go.Scatter has neither line nor marker).
  const COLOR_KEY_TYPES = new Set(['scatter', 'scattergl', 'bar', 'histogram'])

  function applyTraceColor(trace, color, defaults) {
    // A per-point color or shared color axis encodes data, not a series palette slot.
    const markerColor = trace.marker?.color ?? defaults?.marker?.color
    const colorAxis = trace.marker?.coloraxis ?? defaults?.marker?.coloraxis
    if (colorAxis || (markerColor != null && typeof markerColor !== 'string')) return
    const type = trace.type || 'scatter'
    const create = COLOR_KEY_TYPES.has(type)
    const scatterish = type === 'scatter' || type === 'scattergl'
    const wantsLine = scatterish && (trace.mode == null || /lines/.test(trace.mode))
    if (trace.line || (create && wantsLine)) trace.line = { ...(trace.line || {}), color }
    const wantsMarker = !scatterish || trace.mode == null || /markers/.test(trace.mode)
    if (trace.marker || (create && wantsMarker)) trace.marker = { ...(trace.marker || {}), color }
    if (trace.fillcolor) trace.fillcolor = color + '33'
  }

  // Strict lookup: `<kpi col="X">` and the compiled SELECT alias must
  // agree exactly. The old fallback chain (prose-parse → first numeric
  // → first value) quietly returned the wrong column when names drifted.
  // The only fallback we allow is the unambiguous single-column dataset
  // case, which common agent-created KPI queries produce.
  export function resolveKpiValue(row, columnAttr) {
    if (!columnAttr) {
      const keys = Object.keys(row)
      if (keys.length === 1) return row[keys[0]]
      console.error('[KPI] <kpi> is missing its required `col` attribute')
      return null
    }
    if (columnAttr in row) return row[columnAttr]
    // Snowflake and friends uppercase every identifier, so exact-match alone blanks
    // every KPI there. Only an unambiguous case-insensitive hit counts.
    const folded = Object.keys(row).filter(k => k.toLowerCase() === columnAttr.toLowerCase())
    if (folded.length === 1) return row[folded[0]]
    console.error(
      `[KPI] column "${columnAttr}" not in dataset. ` +
        `Available columns: ${Object.keys(row).join(', ') || '(empty row)'}`
    )
    return null
  }

  // Exported for test: the arc must fill to the number printed inside it,
  // whichever percent convention the column and the bounds happen to use.
  export function gaugeFraction({ value, min, max, fmt }) {
    const scale = isPercentFmt(fmt) ? percentScale(fmt) : num => num
    const lo = scale(Number(min ?? 0))
    const hi = scale(Number(max ?? 100))
    const span = hi - lo
    const v = scale(Number(value))
    if (!isFinite(v) || !isFinite(span) || span <= 0) return 0
    return Math.min(1, Math.max(0, (v - lo) / span))
  }

  // Semicircle from 180deg to 0deg, radius 40 about (50,50) in the 100x58 box.
  const GAUGE_R = 40
  function gaugePoint(fraction) {
    const angle = Math.PI * (1 - Math.min(1, Math.max(0, fraction)))
    return [50 + GAUGE_R * Math.cos(angle), 50 - GAUGE_R * Math.sin(angle)]
  }
  export function gaugeArc(fraction) {
    const [x, y] = gaugePoint(fraction)
    // large-arc stays 0: a semicircle never exceeds 180deg.
    return `M ${50 - GAUGE_R} 50 A ${GAUGE_R} ${GAUGE_R} 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)}`
  }
  export function gaugeTick(fraction) {
    const angle = Math.PI * (1 - fraction)
    const inner = GAUGE_R - 7.5
    const outer = GAUGE_R + 7.5
    return {
      x1: (50 + inner * Math.cos(angle)).toFixed(2),
      y1: (50 - inner * Math.sin(angle)).toFixed(2),
      x2: (50 + outer * Math.cos(angle)).toFixed(2),
      y2: (50 - outer * Math.sin(angle)).toFixed(2),
    }
  }

  // A count reads shorter in SI ("120,000" as "120k"), the dashboard's default for an axis. One
  // whose chart declared a unit keeps its own format: a percent, decimal or SI format, or a
  // suffix ("162K" was already divided). Under a thousand there is nothing to shorten, and
  // `~s` would print a 0.89 ratio as "890m". There a whole-number format keeps the decimals
  // instead: Plotly puts ticks between whole values, which ",.0f" labels 1.2 to 2.8 as
  // "1 | 1 | 2 | 2 | 2".
  const PLAIN_COUNT_FORMAT = /^(\$?),?(\.0f|d)?$/
  function abbreviateTicks(config, key) {
    const axis = config.layout[key]
    const plain = PLAIN_COUNT_FORMAT.exec(axis.tickformat || '')
    if (!plain) return
    const largest = largestDrawnOn(key, config.data || [], config.layout)
    if (largest != null && largest < 1000) {
      if (plain[2]) axis.tickformat = `${plain[1]},~g`
    } else if (!axis.ticksuffix) {
      axis.tickformat = `${plain[1]}~s`
    }
  }

  // What `abbreviateTicks` writes, and the formats that set no precision ('', ',', '$', ',~g').
  const ABBREVIATED_FORMAT = /^(\$?)~s$/
  const UNROUNDED_FORMAT = /^(\$?),?(~g)?$/
  /** A point label reads like its axis: "89.0%" on a percent axis, "$120k" on an abbreviated one, never "890m". */
  function pointLabelTemplate(axis) {
    const format = axis?.tickformat || ''
    const abbreviated = ABBREVIATED_FORMAT.exec(format)
    const unrounded = UNROUNDED_FORMAT.exec(format)
    // An authored precision: Plotly formats the label as it does a tick, prefix and suffix included.
    if (!abbreviated && !unrounded) return '%{y}'
    // Without one Plotly's label carries 7 significant digits ("47.83651"). An explicit format
    // skips the axis prefix and suffix, so they are written around it.
    const spec = abbreviated ? `${abbreviated[1]}.2~s` : `${unrounded[1]},.3~r`
    // A currency in both the format and the prefix is written once, as PlotlyChart does for ticks.
    const prefix = axis?.tickprefix && !format.startsWith(axis.tickprefix) ? axis.tickprefix : ''
    return `${prefix}%{y:${spec}}${axis?.ticksuffix || ''}`
  }

  /** Typed as one, ordered as one, or plotted over words rather than numbers or dates. */
  function isCategoryXAxis(config) {
    const xa = config.layout.xaxis
    if (xa.type) return xa.type === 'category'
    if (Array.isArray(xa.categoryarray)) return true
    return looksCategorical((config.data || []).find(t => Array.isArray(t.x) && t.x.length)?.x)
  }

  // A bin's bound as a number reads: an optional currency, digits with their separators
  // or decimals, then an optional magnitude (K, M, B, MM, BN) and percent sign.
  const NUMBER_BOUND = /^[$€£¥₹]?\d+(?:[.,]\d+)*(?:[kmb]|mm|bn)?%?$/i
  const isNumberBound = text => NUMBER_BOUND.test(text.trim())

  // Tighten the verbose bin labels a query writes ("less than 50K", "75K to 100K",
  // "250K plus") to `<50K`, `75K–100K`, `250K+`, and only when their bounds are numbers.
  // Any other label is a name from the data ("Enterprise Postgres Plus", "Back to School")
  // and is shown as it is: a wrong label on a chart is worse than a long one.
  function normalizeBinLabel(label) {
    if (typeof label !== 'string') return label
    let m = label.match(/^less than\s+(.+)$/i)
    if (m && isNumberBound(m[1])) return `<${m[1].trim()}`
    m = label.match(/^(.+?)\s+(?:plus|or more|and (?:up|above|over))$/i)
    if (m && isNumberBound(m[1])) return `${m[1].trim()}+`
    m = label.match(/^(.+?)\s+to\s+(.+)$/i)
    if (m && isNumberBound(m[1]) && isNumberBound(m[2])) return `${m[1].trim()}–${m[2].trim()}`
    return label
  }

  const isNumeric = v => v != null && v !== '' && Number.isFinite(Number(v))

  // A tile's value as a percent of another reading on its row (a goal, a
  // whole), as it prints: "82%", a decimal under ten ("4.2%"), a negative with
  // the value's own minus ("−0.9%"). Null without one.
  function percentOf(value, of) {
    if (!isNumeric(value) || !isNumeric(of) || Number(of) === 0) return null
    const ratio = Number(value) / Number(of)
    const pct = ratio * 100
    const digits = fmtNum(Math.abs(pct), Math.abs(pct) < 10 ? 1 : 0)
    return { ratio, pct, text: `${minusSign(pct, digits)}${digits}%` }
  }

  // Periods often arrive as numeric strings ("9", "10") — lexical order scrambles them.
  function orderCmp(a, b) {
    const na = Number(a.order)
    const nb = Number(b.order)
    if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb
    if (a.order < b.order) return -1
    return a.order > b.order ? 1 : 0
  }

  export default {
    name: 'DotChartCard',
    components: {
      KpiMetric,
      AnswerChart,
      PlotlyChart,
      NativeChart,
      NativeChartSkeleton,
      ChartPlaceholder,
      Skeleton,
      CardWrapper,
    },
    mixins: [cardMixin],
    inject: {
      chartColorPaletteRef: { from: 'chartColorPalette', default: () => DOT_COLORS },
      sharedSeriesSlotsRef: { from: 'appSharedSeriesSlots', default: null },
      isAppEditMode: { default: false },
      agentWorking: { default: false },
      canCreateAlert: { default: false },
      appContext: { from: APP_CONTEXT_KEY, default: null },
      // Where its Edit goes while the card is laid out by hand (CardLayoutHandles).
      cardEdit: { from: CARD_EDIT, default: null },
    },
    provide() {
      // A headless render (a PDF, an image, a capture) is a picture: nothing
      // on it is hovered or read from the keyboard, so a label its chart
      // leaves out would be lost there (`CHART_STILL`).
      return { [CHART_STILL]: !!this.appContext?.headlessRender }
    },
    props: {
      queryBody: { type: String, default: '' },
      queryMeta: { type: Object, default: null },
      sparkDataset: { type: Object, default: null },
      sparkQueryBody: { type: String, default: '' },
      sparkQueryMeta: { type: Object, default: null },
      /**
       * Every dataset the app ran, for an annotation child that binds a query
       * of its own (`<markers source="…">`). The card's own rows stay
       * `dataset`; this is the same map the renderer already reads a KPI's
       * `spark-source` out of.
       */
      datasets: { type: Object, default: null },
    },
    emits: ['edit-card', 'alert-card', 'update:paramValues'],
    data() {
      return {
        PANE_LABELS,
        // True once the interactive chart has mounted (replaces SVG preview).
        chartReady: false,
        savedFigureNative: false,
        gaugeHover: null,
        // Cache the computed font family from the DOM to avoid calling
        // getComputedStyle() inside a computed property (which forces a
        // synchronous style recalculation / layout thrash on every access).
        cachedFontFamily: "Inter, 'Inter Fallback', sans-serif",
        cachedRadiusPx: 4,
        isNarrow: false,
        // One soft tint on the value when it changed from the one shown while it was checked.
        kpiChanged: false,
        // `{ code, figure }` once something inside the card threw: `figure` when
        // the kit gave way to the saved figure, otherwise the card shows the code.
        renderFailure: null,
        // True once the chart's turn to draw has come (see awaitTurn); until
        // then a placeholder holds its place. A headless render (a PDF, an
        // image, a capture) takes its picture without waiting for an idle
        // moment, so there every chart draws at once.
        drawing: !!this.appContext?.headlessRender,
      }
    },
    computed: {
      /** Resolve the injected palette — may be a computed ref (from provide) or a plain array (default). */
      chartColors() {
        const val = this.chartColorPaletteRef
        return isRef(val) ? val.value : val
      },
      clickFilterSpec() {
        return parseClickFilter(this.node.attrs?.['click-filter'])
      },
      clickFilterSelectHandler() {
        return this.clickFilterSpec ? point => this.handleClickFilter(point) : null
      },
      /** App-wide slots for series that repeat across cards (null standalone). */
      sharedSeriesSlots() {
        const val = this.sharedSeriesSlotsRef
        return isRef(val) ? val.value : val
      },
      editsAppSource() {
        // Editing must also work when a filter leaves no rows to draw.
        return !!nativeChartKind(this.node.attrs || {}) || this.isKpiChart || this.isGaugeChart
      },
      isDeterministicPlotly() {
        return (
          this.node.attrs?.type === 'plotly' ||
          this.node.attrs?.['chart-type'] === 'plotly' ||
          Boolean(this.dataset?.figure)
        )
      },
      effectiveArtifact() {
        if (this.isDeterministicPlotly) {
          if (this.dataset?.figure) {
            return { status: 'compiled', kind: 'plotly', output: this.dataset.figure }
          }
          if (this.artifact?.output) return this.artifact
          if (this.dataset?.status === 'failed') {
            return { status: 'failed', error: this.dataset.error || 'Query failed' }
          }
          if (this.dataset?.status === 'completed') {
            return { status: 'compiled', kind: 'plotly', empty_reason: 'no_rows' }
          }
          return this.artifact
        }
        if (!this.artifact || this.artifact.status === 'pending') {
          if (this.dataset?.status === 'failed') {
            return { status: 'failed', error: this.dataset.error || 'Query failed' }
          }
          if (this.dataset?.status === 'completed') {
            const hasRows = Boolean(this.dataset.rows?.length)
            return {
              status: 'compiled',
              kind: this.isKpiChart ? 'kpi' : 'native',
              empty_reason: hasRows ? null : 'no_rows',
            }
          }
        }
        return this.artifact
      },
      canControlFigure() {
        if (this.isDeterministicPlotly) {
          return Boolean(this.dataset?.figure || this.artifact?.output) && !falsy(this.node.attrs?.controls)
        }
        return (
          !this.editsAppSource &&
          !this.isPillBarH &&
          this.artifact?.status === 'compiled' &&
          this.artifact?.kind === 'plotly' &&
          !!this.artifact?.output &&
          !falsy(this.node.attrs?.controls)
        )
      },
      /** Edit is offered in the card's editing pill rather than its title row. */
      editInPill() {
        return !!this.cardEdit?.inPill.value
      },
      canEditChart() {
        // Native edits change the selected card's source. Generated
        // figures retain their existing Plotly editor.
        return (
          this.isAppEditMode &&
          !this.agentWorking &&
          this.artifact?.status === 'compiled' &&
          (this.editsAppSource || this.artifact?.kind === 'plotly')
        )
      },
      canAlertChart() {
        // A trigger is a check over the card's own rows, never its figure, so
        // every card with rows can carry one, the kit's native charts included.
        if (!this.canCreateAlert || this.artifact?.status !== 'compiled') return false
        return ['plotly', 'kpi'].includes(this.artifact?.kind) || !!this.nativeKind
      },
      /** The card's own actions, among its title row's tools: shown on hover and keyboard focus, always without hover. */
      cardActions() {
        const actions = []
        if (this.canEditChart && !this.editInPill)
          actions.push({
            key: 'edit',
            label: 'Edit',
            tooltip: 'Edit chart in natural language',
            test: 'app-chart-edit-btn',
            run: this.handleEditChart,
          })
        if (this.canAlertChart)
          actions.push({
            key: 'alert',
            label: 'Alert me',
            tooltip: 'Get a message when this chart crosses a threshold',
            test: 'app-chart-alert-btn',
            run: this.handleAlertChart,
          })
        return actions
      },
      chartRootClasses() {
        // `dot-card-kpi-trend` lives on the card root, not the sparkline node, so a
        // strip's alignment holds while one tile shows its Data view.
        return [
          'relative',
          { 'dot-card-kpi': this.isKpiChart, 'dot-card-kpi-trend': this.isKpiChart && !!this.sparkSeries },
        ]
      },
      availablePanes() {
        // Always expose Query when there's SQL behind the card, regardless of the author's panes= attr.
        const panes = this.parseCommaSeparated(this.node.attrs?.panes, ['chart', 'data', 'query'])
        if (this.queryBody && !panes.includes('query')) panes.push('query')
        return panes
      },
      showTabs() {
        const showTabsAttr = this.node.attrs?.['show-tabs']
        if (showTabsAttr === 'false') return false
        // A KPI is one number — nothing to switch to — unless it carries a
        // trend, whose series is worth reading as rows.
        if (showTabsAttr === undefined && this.isKpiChart && !this.sparkSeries) return false
        return this.availablePanes.length > 1
      },
      // The gauge draws its own hover, so both read one definition — two copies
      // of these hexes drift the moment either side is themed.
      hoverPalette() {
        const isDark = useUserStore().isDarkMode
        return {
          bgcolor: isDark ? '#1f1f1f' : '#ffffff',
          bordercolor: isDark ? '#3a3a3a' : '#e5e7eb',
          font: { color: isDark ? '#f5f5f5' : '#111827' },
        }
      },
      isGaugeChart() {
        return this.node.attrs?.type === 'gauge' || this.node.attrs?.['chart-type'] === 'gauge'
      },
      gauge() {
        const attrs = this.node.attrs || {}
        const row = this.dataset?.rows?.[0]
        const raw = row ? resolveKpiValue(row, attrs.col) : null
        const value = Number(raw)
        const hasValue = row != null && raw != null && isFinite(value)
        const fraction = gaugeFraction({ value, min: attrs.min, max: attrs.max, fmt: attrs.fmt })
        const fmt = n =>
          formatKpi(n, {
            fmt: attrs.fmt,
            currency: attrs.currency,
            request: attrs.request || '',
            prefix: attrs.prefix,
            suffix: attrs.suffix,
          })
        const target = attrs.target == null ? null : Number(attrs.target)
        // The tick shares the value's scale, so a target written in either
        // percent convention lands where the arc says it does.
        const targetFraction =
          target == null || !isFinite(target)
            ? null
            : gaugeFraction({ value: target, min: attrs.min, max: attrs.max, fmt: attrs.fmt })
        return {
          fraction,
          label: hasValue ? fmt(value) : '—',
          // Formatted from the authored bound, not a pre-scaled copy of it:
          // `fmt` applies the ratio-vs-percent rule itself, so scaling first
          // labelled a max="0.01" ceiling "100%" instead of "1%".
          minLabel: fmt(Number(attrs.min ?? 0)),
          maxLabel: fmt(Number(attrs.max ?? 100)),
          color: attrs.color || 'var(--dot-gauge-fill, hsl(var(--primary)))',
          trackPath: gaugeArc(1),
          fillPath: gaugeArc(fraction),
          targetPath: targetFraction == null ? null : gaugeTick(targetFraction),
          targetLabel: target != null && isFinite(target) ? fmt(target) : null,
          // The face rounds; the tooltip is where the real number lives. A NULL
          // column reads as 0 through Number(), so it follows the face's `—`
          // rather than reporting a value the query never returned.
          exactLabel: hasValue
            ? preciseValueLabel(value, {
                fmt: attrs.fmt,
                currency: attrs.currency,
                prefix: attrs.prefix,
                suffix: attrs.suffix,
              })
            : '—',
        }
      },
      isKpiChart() {
        // v2: <kpi> child of <kpis>, or <chart type="kpi"> legacy.
        // v1: <dot-chart-card chart-type="kpi">.
        return this.node.tag === 'kpi' || this.node.attrs?.type === 'kpi' || this.node.attrs?.['chart-type'] === 'kpi'
      },
      // A `<chart>` the chart kit draws, by `nativeChartKind`, the backend's
      // `native_chart_kind` in markup terms (KPI tiles and gauges this card
      // draws itself: `isKpiChart`, `isGaugeChart`). Read from the node, not
      // the artifact, so a card compiled before the gate existed, its artifact
      // still holding a Plotly figure, draws natively too, and when the rows
      // cannot be drawn the chart says which columns it saw instead of blanking.
      nativeKind() {
        // `variant="pills"` keeps its own pill rendering, `nativeChartKind`
        // holds that exception, so this reads one gate rather than two.
        if (this.dataset?.figure || this.node.attrs?.type === 'plotly') return null
        if (!this.dataset?.rows?.length) return null
        return nativeChartKind(this.node.attrs || {})
      },
      // The kit is drawing these rows: not after it threw on them.
      drawsNative() {
        return !!this.nativeKind && !this.renderFailure
      },
      // What the chart will stand at, so the skeleton reserves it: the SVG
      // height bar, line, combo and pie all default to. A heatmap sizes itself
      // from its rows, and this is the floor it starts from.
      nativeHeight() {
        const value = cardHeightStyle(this.node).height || ''
        const h = /^\d+(?:\.\d+)?px$/.test(value) ? Number(value.slice(0, -2)) : 0
        return Number.isFinite(h) && h > 0 ? h : 320
      },
      /**
       * What the card will draw, read from its markup before its rows arrive, so its skeleton
       * stands at the drawn chart's height: the kit's chart at `nativeHeight`, a figure at the
       * card's floor (the unscoped rule below). A gauge and pill bars size from their rows.
       */
      skeletonShape() {
        const attrs = this.node.attrs || {}
        if (this.isGaugeChart || (attrs.type === 'bar-h' && attrs.variant === 'pills')) return 'rows'
        return nativeChartKind(attrs) ? 'native' : 'figure'
      },
      stackedPlotHeight() {
        if (this.drawsNative || this.savedFigureNative || !this.artifact?.output) return 0
        const rows = subplotRowCount(this.artifact.output)
        return rows > 1 ? Math.max(this.nativeHeight, rows * EXPANDED_MIN_HEIGHT) : 0
      },
      isPillBarH() {
        const t = this.node.attrs?.type
        const v = this.node.attrs?.variant
        if (t !== 'bar-h' || v !== 'pills') return false
        return this.pillRows.length > 0
      },
      pillRows() {
        const rows = this.dataset?.rows
        if (!rows?.length) return []
        const cols = this.dataset.columns?.map(c => c.name) || Object.keys(rows[0])
        // Postgres NUMERIC arrives as string — coerce; scan all rows since row 0 may be null.
        const isNumericVal = v => v != null && v !== '' && !isNaN(Number(v))
        // Bar-h convention: (label, value) with value last. When both cols are
        // numeric (e.g. year + revenue), first-match would pick the year.
        const numericCols = cols.filter(c => rows.some(r => isNumericVal(r[c])))
        const numericCol = numericCols[numericCols.length - 1]
        const labelCol = cols.find(c => c !== numericCol)
        if (!numericCol || !labelCol) return []
        const attrs = this.node.attrs || {}
        const fmt = attrs.fmt
        const currency = attrs.currency
        const colorBy = attrs['color-by']
        const max = Math.max(...rows.map(r => Math.abs(Number(r[numericCol]) || 0))) || 1
        return rows.map(r => {
          const num = Number(r[numericCol]) || 0
          const pct = (Math.abs(num) / max) * 100
          let sign = 'pos'
          if (colorBy === 'sign' && num < 0) sign = 'neg'
          return {
            label: String(r[labelCol] ?? ''),
            num,
            pct,
            sign,
            row: r,
            formatted: (colorBy === 'sign' && num > 0 ? '+' : '') + formatKpi(num, { fmt, currency }),
          }
        })
      },
      // The tile's value as its first row holds it, resolved once: a missing
      // `col` logs. Only a KPI resolves one, since the watcher below reads the
      // reading on every card, and a chart whose rows have more than one
      // column would log a missing-`col` error each time.
      kpiValue() {
        if (!this.isKpiChart || !this.dataset?.rows?.length) return null
        return resolveKpiValue(this.dataset.rows[0], this.node.attrs?.col)
      },
      kpiDisplayValue() {
        if (!this.isKpiChart) return null
        const val = this.kpiValue
        if (val == null) return '—'
        const attrs = this.node.attrs || {}
        const num = Number(val)
        if (isNaN(num)) {
          return `${attrs.prefix || ''}${String(val)}${attrs.suffix || ''}`
        }
        return formatKpi(num, {
          fmt: attrs.fmt,
          currency: attrs.currency,
          request: attrs.request || '',
          prefix: attrs.prefix,
          suffix: attrs.suffix,
        })
      },
      // The records behind the tile's number, where the app's script registered
      // them (`dot.tooltip` on the tile's own id, which the parser keeps as
      // `tile-id`). The detail shows the exact value beside the records, so the
      // reader can reconcile the two; the tile itself is the whole selection.
      kpiDrill() {
        const id = this.isKpiChart && this.node.attrs?.['tile-id']
        const extension = id ? chartTooltipExtensions.get(id) : null
        if (!extension) return null
        const attrs = this.node.attrs || {}
        const value = this.kpiValue
        const number = value == null || value === '' ? NaN : Number(value)
        // In the unit the face reads in, `request` prose included.
        const precise = preciseKpiFormat(attrs)
        const selected = {
          key: attrs.col,
          name: attrs.title || 'KPI',
          value,
          // A value with no exact number, or in percentage points, reads as the tile does.
          formatted: Number.isFinite(number) && precise ? preciseValueLabel(number, precise) : this.kpiDisplayValue,
        }
        return {
          extension,
          label: extension.drillLabel || 'View records',
          point: {
            x: attrs.col,
            title: attrs.subtitle || attrs.description || '',
            index: 0,
            selected,
            values: [selected],
            selection: {
              chartId: id,
              source: attrs.source,
              measure: { column: attrs.col, value },
              filters: [],
              rows: this.dataset?.rows || [],
            },
          },
        }
      },
      // `delta-color`: absent → minimal monochrome (direction is the arrow, not
      // a color; the change sits at reduced opacity of the foreground).
      // "semantic" → green up / red down; "inverse" → the reverse, for
      // down-is-good metrics like churn; one CSS color → both directions;
      // "up,down" pair → explicit colors per direction.
      deltaPalette() {
        const raw = (this.node.attrs?.['delta-color'] || '').trim()
        if (!raw) return null
        if (raw === 'semantic') return { up: '#16a34a', down: '#dc2626' }
        if (raw === 'inverse') return { up: '#dc2626', down: '#16a34a' }
        const [up, down] = raw.split(',').map(s => s.trim())
        return { up: up || null, down: (down ?? up) || null }
      },
      kpiDelta() {
        const attrs = this.node.attrs || {}
        const deltaCol = attrs['delta-col']
        if (!deltaCol || !this.dataset?.rows?.length) return null
        const raw = resolveKpiValue(this.dataset.rows[0], deltaCol)
        if (raw == null) return null
        const num = Number(raw)
        if (isNaN(num)) return null
        const fmt = attrs['delta-fmt'] || attrs.fmt
        const formatted = formatKpi(Math.abs(num), { fmt, currency: attrs.currency })
        const pal = this.deltaPalette
        const color = pal ? (num > 0 ? pal.up : num < 0 ? pal.down : null) : null
        const label = attrs['delta-label'] || ''
        return kpiDeltaReading(num, formatted, { label, color })
      },
      // `target` is the goal itself ("1500000") or a column carrying it; the parser
      // registers the column as a required alias, so a missing one is an authoring error.
      kpiTarget() {
        const attrs = this.node.attrs || {}
        const raw = (attrs.target || '').trim()
        if (!raw || !this.dataset?.rows?.length) return null
        const row = this.dataset.rows[0]
        const goalValue = isNumeric(raw) ? raw : resolveKpiValue(row, raw)
        const attained = percentOf(resolveKpiValue(row, attrs.col), goalValue)
        if (!attained) return null
        const goal = Number(goalValue)
        const { ratio, pct } = attained
        const formattedGoal = formatKpi(goal, {
          fmt: attrs.fmt,
          currency: attrs.currency,
          request: attrs.request,
          prefix: attrs.prefix,
          suffix: attrs.suffix,
        })
        return {
          goal,
          formattedGoal,
          fillPct: Math.max(0, Math.min(100, pct)),
          ariaNow: Math.round(Math.max(0, Math.min(100, pct))),
          over: ratio > 1,
          pctText: attained.text,
          labelText: attrs['target-label'] || `of ${formattedGoal}`,
          aria: `${fmtNum(pct, 0)} percent of ${formattedGoal} target`,
        }
      },
      // `share-of` names the column on the same row holding the whole the value
      // is part of: "34% of total". Never a goal, so no track and no line on the trend.
      kpiShare() {
        const attrs = this.node.attrs || {}
        const whole = (attrs['share-of'] || '').trim()
        const row = this.dataset?.rows?.[0]
        const share = whole && row ? percentOf(this.kpiValue, resolveKpiValue(row, whole)) : null
        return share && { pctText: share.text, labelText: attrs['share-label'] || 'of total' }
      },
      hasSpark() {
        return Boolean(this.node.attrs?.['spark-source'])
      },
      /** The trend's height where the author set one (KpiMetric otherwise sizes it by width). */
      kpiTrendHeight() {
        return Number(this.node.attrs?.height) || null
      },
      /** The trend's rows are still on their way in this run, so the tile keeps their place. */
      kpiTrendPending() {
        return this.hasSpark && !this.sparkDataset && !!this.appContext?.dataPending
      },
      sparkSeries() {
        if (!this.hasSpark) return null
        const attrs = this.node.attrs || {}
        const rows = this.sparkDataset?.rows
        const xCol = attrs['spark-x']
        const yCol = attrs['spark-y']
        const compareCol = attrs['spark-compare']
        if (!xCol || !yCol || !rows?.length) return null
        const points = rows
          .filter(r => isNumeric(r[yCol]))
          .map(r => ({
            order: r[xCol],
            y: Number(r[yCol]),
            prev: compareCol && isNumeric(r[compareCol]) ? Number(r[compareCol]) : null,
          }))
        if (points.length < 2) return null
        points.sort(orderCmp)
        return { points, n: points.length, hasCompare: points.some(p => p.prev != null) }
      },
      isMiniKpi() {
        return this.node.attrs?.size === 'mini'
      },
      sparkFmtValue() {
        const attrs = this.node.attrs || {}
        return v =>
          formatKpi(v, {
            fmt: attrs.fmt,
            currency: attrs.currency,
            request: attrs.request,
            prefix: attrs.prefix,
            suffix: attrs.suffix,
          })
      },
      // The trend's high and low read at the headline's precision: compact
      // under a compact headline (`$180K` under `$1.8M`, not `$180,018`), in
      // full under one written in full. The hover keeps the full reading.
      sparkBoundValue() {
        const unit = kpiUnit(this.node.attrs || {})
        if (!kpiAbbreviates(Number(this.kpiValue), unit)) return this.sparkFmtValue
        return v => unitReading(v, compactValue(Math.abs(v)), unit)
      },
      sparkLabel() {
        return this.node.attrs?.['spark-label'] || 'Current'
      },
      sparkCompareLabel() {
        return this.node.attrs?.['spark-compare-label'] || 'Previous'
      },
      kpiValueClass() {
        const v = this.node.attrs?.['value-color']
        const changed = this.kpiChanged ? ' dot-kpi-value--changed' : ''
        if (v === 'primary') return 'dot-kpi-value-primary' + changed
        if (v === 'muted') return 'dot-kpi-value-muted' + changed
        return 'dot-kpi-value-default' + changed
      },
      tableHtml() {
        return this.sparkTableHtml || this.buildTableHtml(true, DATA_PANE_MAX_ROWS)
      },
      /**
       * A chart draws a reading of its rows, the native kit ranks a hundred
       * series into ten bands, so the Data pane is where the rest of them
       * are, and a pane cut at its cap in silence cannot answer "where did the
       * other 91 go". It says what it is showing.
       */
      tableNote() {
        if (this.sparkTableHtml) return ''
        const rows = this.tableRowCount()
        if (rows <= DATA_PANE_MAX_ROWS) return ''
        const n = v => v.toLocaleString('en-US')
        return `Showing the first ${n(DATA_PANE_MAX_ROWS)} of ${n(rows)} rows.`
      },
      // A trend tile's rows are its series — the single-row KPI query behind it
      // only repeats the number already on the face of the tile. '' for any card
      // without a trend, which is what sends tableHtml to the query's own rows.
      sparkTableHtml() {
        if (!this.isKpiChart || !this.sparkSeries) return ''
        const attrs = this.node.attrs || {}
        const xCol = attrs['spark-x']
        const columns = [xCol, attrs['spark-y'], attrs['spark-compare']].filter(Boolean).map(name => ({ name }))
        // Every row the trend query returned, raw and uncapped, in the order the
        // line reads: a NUMERIC string keeps its digits, a NULL period stays a row.
        const rows = [...this.sparkDataset.rows].sort((a, b) => orderCmp({ order: a[xCol] }, { order: b[xCol] }))
        return buildTableHtml({ columns, rows }, true, Infinity)
      },
      /** The trend query is the provenance of those rows, not the KPI's own query. */
      sparkPaneSource() {
        if (!this.isKpiChart || !this.sparkSeries) return null
        return {
          body: this.sparkQueryBody,
          meta: this.sparkQueryMeta,
          rowCount: this.sparkDataset?.rows?.length ?? null,
          name: this.node.attrs?.['spark-source'],
        }
      },
      responsiveChartConfig() {
        const rawFigure = this.dataset?.figure || this.artifact?.output
        if (!rawFigure) return null
        const config = JSON.parse(JSON.stringify(rawFigure))
        if (!config.layout) config.layout = {}

        delete config.layout.height
        delete config.layout.width
        config.layout.autosize = true
        config.layout.title = { text: '' }

        // Tight margins — the card title row already provides top spacing,
        // so `t: 0` removes a redundant 8px gap between title and chart.
        // `b: 24` trims the over-allocated bottom margin (was 32) without
        // crowding x-axis tick labels — automargin extends if labels need it.
        config.layout.margin = {
          l: 40,
          r: 16,
          t: 0,
          b: 24,
          autoexpand: true,
        }
        const headingOverPlot = (config.layout.annotations || []).some(
          note => note?.yref === 'paper' && note.y >= 1 && note.yanchor === 'bottom'
        )
        if (headingOverPlot) config.layout.margin.t = 28

        // Axis titles carry measures and units that the card heading cannot replace.
        // Limit tick density and abbreviate large numbers without losing that meaning.
        if (config.layout.xaxis) {
          config.layout.xaxis.automargin = true
          // `ticktext` means the labels say something the positions don't — a diverging
          // axis printing magnitudes over negative tickvals. Dropping that prints the
          // negation; bare `tickvals` is only density, so it still yields to nticks.
          if (config.layout.xaxis.ticktext && config.layout.xaxis.tickvals) {
            config.layout.xaxis.tickmode = 'array'
          } else if (!isCategoryXAxis(config)) {
            // A category axis keeps every category: thinning it drops buckets.
            config.layout.xaxis.nticks = 5
            delete config.layout.xaxis.tickvals
            delete config.layout.xaxis.tickmode
          }
        }
        if (config.layout.yaxis) {
          abbreviateTicks(config, 'yaxis')
          config.layout.yaxis.automargin = true
        }
        // Subplots and dual axes keep their own measure labels as well.
        for (const key of Object.keys(config.layout)) {
          if (/^[xy]axis\d+$/.test(key) && config.layout[key]) {
            const axis = config.layout[key]
            axis.automargin = true
            if (axis.overlaying) continue
            // A subplot's value ticks sit in the gap beside its neighbour.
            if (key[0] === 'y') abbreviateTicks(config, key)
          }
        }

        // For horizontal bar charts, abbreviate x-axis values and keep labels horizontal
        const isHBar = config.data?.some(t => t.type === 'bar' && t.orientation === 'h')
        if (isHBar) {
          if (config.layout.xaxis) {
            const xa = config.layout.xaxis
            xa.tickangle = 0
            if (!xa.tickformat) abbreviateTicks(config, 'xaxis')
            // Bars must measure from zero. An LLM-set range like [213, 219]
            // renders every bar as a sliver against a huge empty gutter;
            // drop it so the axis auto-ranges from zero. A range
            // that already starts at 0 (e.g. [0, 100]) is intentional — keep it.
            if (Array.isArray(xa.range) && Number(xa.range[0]) > 0) {
              delete xa.range
              xa.autorange = true
            }
            xa.rangemode = 'tozero'
          }
          if (config.layout.yaxis) config.layout.yaxis.automargin = true
          const padAttr = this.node.attrs?.['label-padding']
          const labelPad = padAttr != null ? Number(padAttr) : 12
          if (Number.isFinite(labelPad) && labelPad > 0) {
            config.layout.margin = {
              ...(config.layout.margin || {}),
              l: Math.max(config.layout.margin?.l ?? 0, labelPad),
            }
          }
          if (config.data) {
            for (const trace of config.data) {
              if (trace.type === 'bar' && trace.orientation === 'h') trace.cliponaxis = false
            }
          }
        }

        // Compact numeric bin labels on categorical axes. `normalizeBinLabel` leaves
        // numbers and names alone, so one map serves every trace. Mutating the trace is
        // fine: the artifact was deep-cloned at the top of this getter.
        if (config.data) {
          for (const trace of config.data) {
            if (Array.isArray(trace.x)) trace.x = trace.x.map(normalizeBinLabel)
            if (Array.isArray(trace.y)) trace.y = trace.y.map(normalizeBinLabel)
          }
        }
        // The axis order and its ticks name the same labels, or they no longer match the data.
        for (const [key, axis] of Object.entries(config.layout)) {
          if (!/^[xy]axis\d*$/.test(key) || !axis) continue
          if (Array.isArray(axis.categoryarray)) axis.categoryarray = axis.categoryarray.map(normalizeBinLabel)
          if (Array.isArray(axis.tickvals)) axis.tickvals = axis.tickvals.map(normalizeBinLabel)
        }

        // Transparent backgrounds — card provides the bg
        config.layout.plot_bgcolor = 'rgba(0,0,0,0)'
        config.layout.paper_bgcolor = 'rgba(0,0,0,0)'

        const traceCount = (config.data || []).length
        if (traceCount > 1 && this.isNarrow) {
          config.layout.legend = {
            ...(config.layout.legend || {}),
            orientation: 'h',
            yanchor: 'bottom',
            y: 1.02,
            xanchor: 'left',
            x: 0,
            font: { size: 11 },
          }
          if (config.layout.showlegend === false) config.layout.showlegend = true
          config.layout.margin = {
            ...(config.layout.margin || {}),
            t: Math.max(config.layout.margin?.t ?? 0, 28),
          }
        }

        // Theme-aware font and grid colors (reactive via Pinia store, not DOM sniffing)
        const isDark = useUserStore().isDarkMode
        const fontColor = isDark ? '#e5e5e5' : '#374151'
        const gridColor = isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.07)'

        // Scrub Plotly Python's default white template so it never blasts white
        // backgrounds or gridlines through dark mode.
        if (config.layout.template?.layout) {
          const tl = config.layout.template.layout
          tl.plot_bgcolor = 'rgba(0,0,0,0)'
          tl.paper_bgcolor = 'rgba(0,0,0,0)'
          tl.font = { ...(tl.font || {}), color: fontColor }
          for (const key of Object.keys(tl)) {
            if (/^[xy]axis\d*$/.test(key) && tl[key] && typeof tl[key] === 'object') {
              tl[key] = {
                ...tl[key],
                gridcolor: gridColor,
                linecolor: gridColor,
                zerolinecolor: gridColor,
              }
            }
          }
        }

        // Plotly picks hoverlabel bgcolor from trace contrast if only
        // layout-level is set — force per-trace too to keep dark-mode dark.
        const hoverlabel = { ...this.hoverPalette, font: { ...this.hoverPalette.font, family: this.cachedFontFamily } }
        config.layout.hoverlabel = { ...(config.layout.hoverlabel || {}), ...hoverlabel }
        for (const trace of config.data || []) {
          trace.hoverlabel = { ...(trace.hoverlabel || {}), ...hoverlabel }
        }

        const radiusPx = this.cachedRadiusPx || 4
        for (const trace of config.data || []) {
          if (trace.type !== 'bar') continue
          trace.marker = {
            ...(trace.marker || {}),
            line: { width: 0, color: 'rgba(0,0,0,0)' },
          }
          if (radiusPx > 0) {
            trace.marker.cornerradius = Math.min(radiusPx, 8)
          }
        }
        // Use cached font family instead of getComputedStyle() which forces
        // a synchronous layout recalculation every time this computed runs
        config.layout.font = { ...config.layout.font, family: this.cachedFontFamily, color: fontColor }
        config.layout.xaxis = config.layout.xaxis || {}
        config.layout.yaxis = config.layout.yaxis || {}
        for (const key of Object.keys(config.layout)) {
          if (/^[xy]axis\d*$/.test(key) && config.layout[key] && typeof config.layout[key] === 'object') {
            config.layout[key].color = fontColor
            config.layout[key].gridcolor = gridColor
            config.layout[key].zerolinecolor = gridColor
            config.layout[key].linecolor = gridColor
          }
        }

        // Force theme colorway — unless the request specifies custom colors
        const request = this.node.attrs?.request || ''
        const hasCustomColors = /#[0-9A-Fa-f]{6}/.test(request)
        const HEX = /^#[0-9A-Fa-f]{3,8}$/
        const overridePalette = this.node.attrs?.colors
          ?.split(',')
          .map(s => s.trim())
          .filter(c => HEX.test(c))
        const palette = overridePalette?.length ? overridePalette : this.chartColors
        if (!hasCustomColors) {
          // A dark card lifts every series colour as the native kit's does
          // (`darkSeriesColor`), so a metric is one colour on every card.
          const paint = isDark ? darkSeriesColor : null
          config.layout.colorway = paint ? palette.map(paint) : palette
          // For deterministic Plotly figures (Python save_figure), preserve
          // author-specified trace colors/fills and only use colorway as fallback.
          // Override trace-level colors the LLM may have set: by series identity,
          // not trace index, so a metric repeating across cards can't change color
          // just because a query returned its rows in a different order.
          if (!this.isDeterministicPlotly && config.data) {
            // Trace colors and donut slice colors use the same name registry.
            // Explicit colors= stays positional, as in the native chart kit.
            const shared = isSliceFamilyChart(config.data) ? null : this.sharedSeriesSlots
            const colors = seriesColorSlots(
              config.data.map(t => t?.name),
              { palette: this.chartColors, shared, override: overridePalette, paint }
            )
            const slots = {}
            config.data.forEach((trace, i) => {
              const type = trace.type || 'scatter'
              const defaults = config.layout.template?.data?.[type] || []
              const slot = slots[type] || 0
              slots[type] = slot + 1
              if (type === 'pie' && Array.isArray(trace.labels)) {
                if (!trace.marker?.colors?.length && !defaults[slot % defaults.length]?.marker?.colors?.length)
                  trace.marker = {
                    ...trace.marker,
                    colors: seriesColorSlots(trace.labels, {
                      palette: this.chartColors,
                      shared: this.sharedSeriesSlots,
                      override: overridePalette,
                      paint,
                    }),
                  }
                return
              }
              applyTraceColor(trace, colors[i], defaults[slot % defaults.length])
            })
          }
        }

        const colorBy = this.node.attrs?.['color-by']
        if (colorBy === 'sign' && config.data) {
          const primary = palette[0] || '#1F77B4'
          const NEG_SHADES = {
            churn: '#991b1b',
            cancel: '#991b1b',
            loss: '#b91c1c',
            decrease: '#b91c1c',
            contraction: '#f97316',
            outflow: '#f97316',
            negative: '#ef4444',
            down: '#ef4444',
          }
          for (const trace of config.data) {
            if (trace.type !== 'bar') continue
            const values = trace.orientation === 'h' ? trace.x : trace.y
            if (Array.isArray(values)) {
              const colors = values.map(v => (Number(v) < 0 ? '#ef4444' : primary))
              trace.marker = { ...(trace.marker || {}), color: colors }
              continue
            }
            // Stacked bars: Plotly's binary-encoded values hide from JS scan,
            // so we fall back to a series-name keyword match.
            const name = (trace.name || '').toLowerCase()
            for (const [kw, color] of Object.entries(NEG_SHADES)) {
              if (name.includes(kw)) {
                trace.marker = { ...(trace.marker || {}), color }
                break
              }
            }
          }
        }

        const isLineLike = config.data?.some(t => t.type === 'scatter' && (t.mode == null || /lines/.test(t.mode)))

        const dashSeries = this.node.attrs?.['dash-series']
        if (dashSeries && config.data) {
          const dashed = new Set(dashSeries.split(',').map(normSeriesName).filter(Boolean))
          for (const trace of config.data) {
            if (dashed.has(normSeriesName(trace.name))) {
              trace.line = { ...(trace.line || {}), dash: 'dash' }
            }
          }
        }

        const spv = this.node.attrs?.['show-point-values']
        if ((spv === true || spv === 'true' || spv === '') && config.data) {
          const requested = this.node.attrs['point-values-on']
          const allowedNames = requested ? new Set(requested.split(',').map(normSeriesName).filter(Boolean)) : null
          let firstLineSeen = false
          for (const trace of config.data) {
            if (trace.type && trace.type !== 'scatter') continue
            const matches = allowedNames ? allowedNames.has(normSeriesName(trace.name)) : !firstLineSeen
            if (!matches) continue
            firstLineSeen = true
            const baseMode = trace.mode || 'lines'
            const parts = new Set(baseMode.split('+'))
            parts.add('markers')
            parts.add('text')
            trace.mode = Array.from(parts).join('+')
            trace.texttemplate = pointLabelTemplate(config.layout[axisKey(trace.yaxis || 'y')])
            trace.textposition = 'top center'
            trace.textfont = {
              ...(trace.textfont || {}),
              size: 16,
              color: fontColor,
              weight: 700,
            }
            trace.cliponaxis = false
          }
        }

        // Line charts: drop LLM-emitted `tozero` so high-baseline series ($30M+) aren't squashed.
        if (isLineLike && config.layout.yaxis && !config.layout.yaxis2) {
          if (config.layout.yaxis.rangemode === 'tozero') {
            delete config.layout.yaxis.rangemode
          }
          if (config.layout.yaxis.range == null) {
            config.layout.yaxis.autorange = true
          }
        }

        // Shared view-controls (scope="view"): bind this chart to client-side
        // controls in useAppStore().viewValues so one control restyles every
        // chart that binds it — instantly, no re-query. Only read the store when
        // this chart actually binds a view control, so a control change doesn't
        // recompute charts that bind nothing. Logic in @/utils/viewTransforms.
        const viewAttrs = this.node?.attrs || {}
        if (boundViewControls(viewAttrs).size) {
          applyViewTransforms(config, viewAttrs, useAppStore().viewValues)
        }

        return config
      },
    },
    watch: {
      canEditChart: {
        immediate: true,
        handler(can) {
          if (this.cardEdit) this.cardEdit.action.value = can ? () => this.handleEditChart() : null
        },
      },
      // New rows are a new attempt: what threw on the last ones may draw these.
      dataset() {
        this.renderFailure = null
      },
      // A tile that was expected to read the same (shown while it was checked) and then did
      // not draws the eye once. Not when everything was expected to change, nor on a chart.
      kpiDisplayValue(value, previous) {
        if (!this.isKpiChart || value === previous || previous === undefined) return
        const stateOf = this.appContext?.freshnessOf
        const entry = typeof stateOf === 'function' ? stateOf(this.node.attrs?.source) : null
        if (entry?.state !== 'current' || entry.settledFrom !== 'confirming') return
        clearTimeout(this._kpiChangedTimer)
        this.kpiChanged = false
        this.$nextTick(() => {
          this.kpiChanged = true
          this._kpiChangedTimer = setTimeout(() => {
            this.kpiChanged = false
          }, 1200)
        })
      },
    },
    // The boundary an app chart crashes into. Past it, only the root handler
    // sees the error, and it keeps one only when a tracked component name is in
    // the stack, which a production stack of hashed chunks never has: the card
    // went blank and nothing was reported. A native chart gives way to its saved
    // figure when it has one; anything else that throws shows a code instead.
    errorCaptured(error) {
      if (!this.renderFailure || this.renderFailure.figure) {
        const code = newErrorCode()
        this.renderFailure = { code, figure: this.drawsNative && !!this.artifact?.output }
        // A chart drawn from rows has no trace to read its type off.
        const extra = this.nativeKind ? { chart_type: this.nativeKind, error_code: code } : { error_code: code }
        trackChartError(error, this.artifact?.output, 'DotChartCard', 'render_chart', extra)
      }
      // Recovered and reported, so production stops here. A dev build lets the
      // error travel on to Vue's own handler, loud where it can be fixed.
      return import.meta.env.DEV ? undefined : false
    },
    mounted() {
      this._updateFont = () => {
        if (!(this.$el instanceof Element)) return
        // The card's own inherited font follows authored CSS (a report's
        // --body) as well as theme-wrapper inline styles — ancestor hunting
        // missed class-based fonts and left charts on the Plotly default.
        const cs = getComputedStyle(this.$el)
        this.cachedFontFamily = cs.fontFamily
        // --radius is in rem (inherited custom property); convert to px.
        const rawRadius = cs.getPropertyValue('--radius').trim()
        if (rawRadius) {
          const rem = parseFloat(rawRadius) || 0
          const rootSize = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
          this.cachedRadiusPx = Math.round(rem * rootSize)
        }
      }
      this.$nextTick(this._updateFont)
      const observed = this.$el?.closest('.dot-dashboard-canvas, .min-h-screen')
      if (observed) {
        this._fontObserver = new MutationObserver(this._updateFont)
        this._fontObserver.observe(observed, { attributes: true, attributeFilter: ['style'] })
      }
      this._mql = window.matchMedia('(max-width: 768px)')
      this.isNarrow = this._mql.matches
      this._onMqlChange = e => {
        this.isNarrow = e.matches
      }
      this._mql.addEventListener('change', this._onMqlChange)
    },
    beforeUnmount() {
      clearTimeout(this._kpiChangedTimer)
      if (this._fontObserver) this._fontObserver.disconnect()
      if (this._mql) this._mql.removeEventListener('change', this._onMqlChange)
    },
    methods: {
      // A chart waits for its turn from when its placeholder shows, that is
      // once its rows are in and the card draws a chart (a KPI tile, a gauge
      // and pill bars draw themselves). On the first screen the turn comes at
      // once, below it in an idle moment, nearest the reader first.
      awaitTurn() {
        this._giveUpTurn = drawNearestFirst(this.$el, () => (this.drawing = true))
      },
      giveUpTurn() {
        this._giveUpTurn?.()
      },
      onGaugeMove(e) {
        const svg = e.currentTarget
        const ctm = svg.getScreenCTM()
        if (!ctm) return
        // getScreenCTM maps user units to screen px exactly, letterboxing and
        // all — hand-rolling that arithmetic got the anchor wrong twice.
        const toScreen = (ux, uy) => {
          const pt = svg.createSVGPoint()
          pt.x = ux
          pt.y = uy
          return pt.matrixTransform(ctm)
        }
        const inv = ctm.inverse()
        const cursor = svg.createSVGPoint()
        cursor.x = e.clientX
        cursor.y = e.clientY
        const u = cursor.matrixTransform(inv)
        const dist = Math.hypot(u.x - 50, 50 - u.y)
        if (!(50 - u.y >= 0 && dist >= GAUGE_R - 6.5 && dist <= GAUGE_R + 6.5)) {
          this.gaugeHover = null
          return
        }

        // Plotly pins beside the data point rather than under the cursor.
        const [ax, ay] = gaugePoint(this.gauge.fraction)
        const anchor = toScreen(ax, ay)
        const host = svg.offsetParent || svg.parentElement
        const hostRect = host.getBoundingClientRect()
        const left = anchor.x - hostRect.left
        const top = anchor.y - hostRect.top
        const flip = left > hostRect.width / 2
        const gap = 10
        this.gaugeHover = {
          style: {
            left: `${left + (flip ? -gap : gap)}px`,
            top: `${top}px`,
            transform: `translate(${flip ? '-100%' : '0'}, -50%)`,
            background: this.hoverPalette.bgcolor,
            borderColor: this.hoverPalette.bordercolor,
            color: this.hoverPalette.font.color,
            borderRadius: '2px',
          },
          arrowStyle: {
            left: `${left + (flip ? -gap : gap)}px`,
            top: `${top}px`,
            borderRightColor: flip ? 'transparent' : this.hoverPalette.bgcolor,
            borderLeftColor: flip ? this.hoverPalette.bgcolor : 'transparent',
            transform: `translate(${flip ? '0' : '-100%'}, -50%)`,
          },
        }
      },
      handleEditChart() {
        if (!this.canEditChart) return
        const cardId = this.node.attrs?.id || this.node.attrs?.source
        // Where the card sits, so the editor opens beside it (the whole card while its layout
        // is edited by hand, its own box otherwise).
        const card = this.$el?.closest?.('[data-layout-id]') || this.$el
        const box = card?.getBoundingClientRect?.()
        this.$emit('edit-card', {
          cardId,
          artifact: this.artifact,
          mode: this.editsAppSource ? 'native' : 'figure',
          tileColumn: this.node.tag === 'kpi' ? this.node.attrs?.col : null,
          rect: box ? { x: box.left, y: box.top, width: box.width, height: box.height } : null,
        })
      },
      handleAlertChart() {
        this.$emit('alert-card', { cardId: this.node.attrs?.id || this.node.attrs?.source })
      },
      handleClickFilter(point) {
        const spec = this.clickFilterSpec
        if (!spec) return
        const val = extractChartFilterValue(point, {
          filterName: spec.filterName,
          sourceField: spec.sourceField,
          dataset: this.dataset,
        })
        const next = toggleClickFilterValue(this.paramValues, this.appParams, spec.filterName, val)
        if (next) this.$emit('update:paramValues', next)
      },
    },
  }
</script>

<style scoped>
  /* Pull in .dot-card-empty for the "No chart data" state: its rule lives in
     card-shared.css, and that div renders under this component's scope hash, so
     CardWrapper's own scoped import never matches it. The local .dot-chart-bleed
     below re-asserts no bleed margins (this card fills its padding, unlike the
     shared rule's edge-bleed). */
  @import './card-shared.css';

  /* ── Chart bleed container — constrain Plotly to card bounds ── */
  .dot-chart-bleed {
    flex: 1 1 auto;
    overflow: hidden;
    width: 100%;
    min-width: 0; /* flex child shrink fix */
    min-height: 0;
    margin: 0;
  }

  /* Native panels reflow into rows on narrow cards. Let the shared card
     measure their content instead of introducing a second scroll region. */
  .dot-chart-bleed--native {
    flex: 0 0 auto;
    overflow: visible;
  }

  .dot-chart-bleed :deep(.js-plotly-plot),
  .dot-chart-bleed :deep(.plot-container) {
    width: 100% !important;
    max-width: 100% !important;
  }

  /* ── SVG preview — instant chart display before Plotly.js loads ── */
  .dot-chart-svg-preview {
    width: 100%;
    overflow: hidden;
  }
  .dot-chart-svg-preview :deep(svg) {
    width: 100%;
    height: auto;
    display: block;
  }

  /* ── KPI native rendering — large gold numbers without Plotly overhead ── */
  .dot-gauge {
    position: relative;
    display: flex;
    flex: 1 1 auto;
    flex-direction: column;
    justify-content: center;
    gap: 0.25rem;
    min-height: 5.5rem;
  }
  .dot-gauge-svg {
    width: 100%;
    max-height: 12rem;
  }
  .dot-gauge-track {
    stroke: hsl(var(--muted-foreground, 0 0% 45%) / 0.18);
  }
  /* Plotly puts a crosshair over its drag layer; stroked paths only take the
     cursor where they are actually painted, so the band matches the hit test. */
  .dot-gauge-track,
  .dot-gauge-fill {
    cursor: crosshair;
  }
  .dot-gauge-target {
    stroke: hsl(var(--foreground, 0 0% 10%) / 0.55);
  }
  .dot-gauge-value {
    fill: hsl(var(--foreground, 0 0% 10%));
    font-size: 15px;
    font-weight: 600;
    letter-spacing: -0.01em;
  }
  .dot-gauge-bound {
    fill: hsl(var(--foreground, 0 0% 10%));
    font-size: 6px;
    opacity: 0.55;
  }
  /* Matches the plotly hoverlabel this card sits beside (see the hoverlabel
     block above) — same background, border and 13px, not the sparkline tip. */
  /* Plotly's hoverlabel is a flat path — no shadow — and its colours come from
     hoverPalette so the gauge and the charts can never drift apart. */
  .dot-gauge-tip {
    position: absolute;
    z-index: 5;
    padding: 3px 6px;
    /* Plotly strokes its path, which antialiases to about half a pixel; a crisp
       1px CSS border on the same colour reads as a much heavier outline. */
    border: 0.5px solid;
    font-size: 13px;
    line-height: 1.25;
    white-space: nowrap;
    pointer-events: none;
  }
  .dot-gauge-tip-head {
    font-weight: 700;
  }
  /* The pointer plotly draws toward the data point. */
  .dot-gauge-arrow {
    position: absolute;
    z-index: 6;
    width: 0;
    height: 0;
    border-top: 6px solid transparent;
    border-bottom: 6px solid transparent;
    border-left: 6px solid transparent;
    border-right: 6px solid transparent;
    pointer-events: none;
  }

  .dot-pill-bars {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding-top: 4px;
  }
  .dot-pill {
    position: relative;
    display: grid;
    grid-template-columns: 1fr auto;
    align-items: center;
    padding: 8px 12px;
    border-radius: 6px;
    background: hsl(var(--muted, 20 6% 90%) / 0.4);
    overflow: hidden;
    font-size: 12px;
    min-height: 30px;
  }
  .dot-pill--clickable {
    cursor: pointer;
    transition: filter 120ms ease;
  }
  .dot-pill--clickable:hover {
    filter: brightness(0.96);
  }
  .dot-pill-fill {
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    border-radius: 6px;
    pointer-events: none;
  }
  .dot-pill-pos .dot-pill-fill {
    background: hsl(var(--primary, 208 79% 41%) / 0.2);
  }
  .dot-pill-neg .dot-pill-fill {
    background: hsl(0 72% 51% / 0.2);
  }
  .dot-pill-label {
    position: relative;
    font-weight: 500;
    color: hsl(var(--foreground, 20 14% 18%));
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    padding-right: 8px;
  }
  .dot-pill-value {
    position: relative;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  .dot-pill-pos .dot-pill-value {
    color: hsl(var(--primary, 208 79% 41%));
  }
  .dot-pill-neg .dot-pill-value {
    color: hsl(0 72% 51%);
  }

  /* ── Chart skeleton loading state ── */

  .dot-skeleton-chart {
    display: flex;
    align-items: flex-end;
    gap: 0.5rem;
    padding: 1rem 0.5rem 0;
    height: 120px;
  }
  /* A figure fills the card's floor once drawn; its skeleton fills it already. */
  .dot-skeleton-chart--figure {
    flex: 1 1 auto;
    height: auto;
    min-height: 120px;
  }

  /* A trend tile's skeleton keeps the trend's place under the number: KpiMetric's gap above
     the trend, its height (120px, 172px from 560px wide, 48px for a mini tile) and the tick row
     under it. A height the author set comes inline. */
  .dot-kpi-skeleton {
    container-type: inline-size;
  }
  .dot-kpi-skeleton-trend {
    height: 120px;
    margin-top: 0.875rem;
    margin-bottom: calc(var(--dot-chart-tick-size, 11px) + 7px);
  }
  @container (min-width: 560px) {
    .dot-kpi-skeleton-trend {
      height: 172px;
    }
  }
  .dot-kpi-skeleton-trend.dot-kpi-skeleton-trend--mini {
    height: 48px;
    margin-top: 0.625rem;
    margin-bottom: 0.125rem;
  }

  /* Shape only: colour and pulse come from <Skeleton>. */
  .dot-skeleton-bar {
    flex: 1;
    border-radius: 0.25rem 0.25rem 0 0;
  }

  :deep([data-test='chart-container']) {
    background: inherit !important;
  }
</style>

<!-- Unscoped: targets the grid-item card (.dot-default-card, rendered by
     DashboardRenderer) and Plotly's runtime .js-plotly-plot — neither carries
     this component's scope id. -->
<style>
  /* A chart auto-sizes to its container, but the card chain is flex/min-height:0
     with no floor, so chart and card depend on each other and both collapse to 0
     on cold or theme-toggle re-renders. Floor the grid item to break the cycle,
     then let the chart fill it. Cards with an explicit height opt out (they
     already have a definite height, so they never collapse — see cardClasses).
     A figure's skeleton takes the same floor, so the card does not grow when it draws. */
  .dot-default-card:has(:is(.dot-chart-bleed, .dot-skeleton-chart--figure)):not(.dot-card-explicit-height) {
    min-height: 32rem;
  }
  .dot-chart-bleed > [data-test='chart-container'],
  .dot-chart-bleed > [data-test='chart-container'] > .m-auto,
  .dot-chart-bleed .js-plotly-plot {
    height: 100%;
  }

  /* A mixed KPI strip (one tile carrying a trend chart, siblings plain) reads
     raggedly when the plain numbers stay vertically centered — top-align every
     tile in the strip the moment any sibling has a trend. */
  .dot-kpis-strip:has(.dot-card-kpi-trend) :deep(.dot-kpi-native) {
    justify-content: flex-start;
  }
</style>
