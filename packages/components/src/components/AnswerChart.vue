<template>
  <section
    v-if="native && !nativeFailed"
    ref="container"
    data-test="chart-container"
    data-chart-renderer="native"
    :data-chart-contract="decision?.contractVersion"
    class="group relative rounded-xl text-gray-900 dark:text-gray-100"
    :class="{ 'bg-white dark:bg-gray-900': !themeOverride, 'flex h-full min-h-0 flex-col': autoHeight }"
    :style="autoHeight || native.attrs.type === 'metric' ? undefined : { minHeight: `${inlineHeight}px` }"
  >
    <header
      v-if="!inheritedToolbar"
      ref="header"
      class="flex items-start justify-between gap-3"
      :class="toolsHeld ? 'absolute right-4 top-4 z-10' : 'px-4 pt-4'"
    >
      <div v-if="!toolsHeld" class="min-w-0">
        <h3 v-if="native.title" class="text-sm font-medium leading-5">{{ native.title }}</h3>
        <p v-if="native.subtitle" class="mt-1 text-xs leading-5 text-gray-500 dark:text-gray-400">
          {{ native.subtitle }}
        </p>
      </div>
      <div
        v-if="show_controls"
        ref="toolGroup"
        role="group"
        aria-label="Chart actions"
        class="answer-chart-tools flex shrink-0 items-center gap-0.5 transition-opacity md:focus-within:opacity-100 md:group-hover:opacity-100"
        :class="pinned ? 'opacity-100' : 'md:opacity-0'"
      >
        <button
          v-if="canEdit"
          v-tooltip="'Edit chart'"
          type="button"
          class="dt-icon-btn"
          data-test="edit-chart-btn"
          aria-label="Edit chart"
          @click="$emit('edit-chart')"
        >
          <Icon icon="lucide:pencil" class="size-4" />
        </button>
        <span ref="tools" class="flex items-center gap-0.5" />
      </div>
    </header>
    <div
      ref="body"
      :class="[
        inheritedToolbar ? '' : toolsHeld ? 'px-4 pb-4 pt-4' : 'px-4 pb-4 pt-1',
        { 'min-h-0 flex-1 overflow-auto': autoHeight },
      ]"
    >
      <div ref="content">
        <p v-if="inheritedToolbar && native.subtitle" class="mb-3 text-xs leading-5 text-gray-500 dark:text-gray-400">
          {{ native.subtitle }}
        </p>
        <NativeChart
          ref="nativeView"
          :attrs="nativeAttrs"
          :dataset="native.dataset"
          :children="native.children"
          card-toolbar
          @unsupported="onNativeUnsupported"
          @vue:mounted="measureChromeBeforeLayout"
        />
      </div>
    </div>
  </section>
  <section v-else ref="container" class="group relative" :class="{ 'flex h-full min-h-0 flex-col': autoHeight }">
    <div
      v-if="!inheritedToolbar && show_controls"
      role="group"
      aria-label="Chart actions"
      class="answer-chart-tools absolute right-4 top-3 z-10 flex items-center justify-end gap-0.5 transition-opacity md:focus-within:opacity-100 md:group-hover:opacity-100"
      :class="pinned ? 'opacity-100' : 'md:opacity-0'"
    >
      <span ref="tools" class="flex items-center gap-0.5" />
    </div>
    <div class="answer-chart-plotly-body" :class="{ 'answer-chart-plotly-body--fill min-h-0 flex-1': autoHeight }">
      <PlotlyChart
        :chart-config="figure"
        :can-edit="canEdit"
        :show_controls="show_controls"
        :auto-height="autoHeight"
        :theme-override="themeOverride"
        data-chart-renderer="plotly"
        :data-chart-contract="decision?.contractVersion"
        :data-chart-fallback="decision?.diagnostics[0]?.code"
        @edit-chart="$emit('edit-chart')"
        @legend-change="$emit('legend-change', $event)"
      />
    </div>
  </section>
</template>

<script setup>
  import {
    computed,
    defineAsyncComponent,
    inject,
    nextTick,
    onErrorCaptured,
    provide,
    ref,
    shallowRef,
    unref,
    watch,
  } from 'vue'
  import { useEventListener } from '@vueuse/core'
  import { Icon } from '@iconify/vue'
  import PlotlyChart from './PlotlyChart.vue'
  import { CARD_CHART_TOOLBAR } from './charts/chartToolbar'
  import { nativeAnswerDecision } from '@/utils/nativeAnswerDecisions'
  import { workspaceNumberStyle } from '@/stores/orgStore'
  import { chartCardHeight } from '@/utils/chartCardHeight'
  import { trackChartError } from '@/utils/errorTracking'
  import { reportChartRenderer } from '@/utils/chartRendererTelemetry'
  import { useElementSize } from './charts/useElementSize'

  const NativeChart = defineAsyncComponent(() => import('./charts/NativeChart.vue'))
  const props = defineProps({
    chartConfig: { type: Object, default: null },
    canEdit: { type: Boolean, default: false },
    show_controls: { type: Boolean, default: true },
    autoHeight: { type: Boolean, default: false },
    // Natural-flow app cards supply their requested chart height; embeds still fill their frame.
    height: { type: Number, default: 0 },
    themeOverride: { type: Object, default: null },
    openExpanded: { type: Boolean, default: false },
    chartContext: { type: Object, default: null },
    historical: Boolean,
    /** Where the chart is shown, for the renderer census: chat, app, edit, embed or mcp. */
    surface: { type: String, default: 'chat' },
  })
  const emit = defineEmits(['edit-chart', 'legend-change', 'renderer-decision'])

  const figure = shallowRef(null)
  const decision = shallowRef(null)
  const native = computed(() => decision.value?.chart ?? null)
  const nativeFailed = ref(false)
  const nativeView = shallowRef(null)
  const tools = ref(null)
  const toolGroup = ref(null)
  const pinned = ref(false)
  const container = ref(null)
  const header = ref(null)
  const body = ref(null)
  const content = ref(null)
  const containerBox = useElementSize(container)
  const headerBox = useElementSize(header)
  const contentBox = useElementSize(content)
  const toolsBox = useElementSize(toolGroup)
  const inlineHeight = ref(0)
  const inheritedToolbar = inject(CARD_CHART_TOOLBAR, null)
  const nativeChrome = ref(inheritedToolbar ? 0 : 64)
  // A chart with neither title nor subtitle would open on a header row
  // holding nothing but the tools, hidden until hover on a desktop. Its tools
  // float at the card's top right instead, and the chart's legend, when that
  // is its first row, keeps their room at its end (`CHART_TOOLS_ROW`). A
  // chart that starts with its plot keeps the row, since the tools would
  // otherwise stand on the marks.
  const headingless = computed(() => !native.value?.title && !native.value?.subtitle)
  const toolsHeld = ref(false)
  provide(
    CARD_CHART_TOOLBAR,
    inheritedToolbar || {
      target: tools,
      pinned,
      inset: computed(() =>
        headingless.value && toolsBox.width.value
          ? { width: toolsBox.width.value, height: toolsBox.height.value }
          : null
      ),
      held: toolsHeld,
      openExpanded: computed(() => props.openExpanded),
      context: computed(() => props.chartContext),
      subtitle: computed(() => native.value?.subtitle || ''),
      historical: computed(() => props.historical),
    }
  )

  // Final SSE reconciliation can supply a fresh object holding the same figure.
  // Keep the native rows and the Plotly copy stable so hover/zoom/legend state
  // survives unrelated answer text updates. Plotly may mutate only its copy.
  let figureKey = ''
  // How the workspace writes numbers (`orgStore.numberStyle`): the same in
  // the app as on a share link, unless the figure chose its own separators.
  const readingStyle = computed(() => workspaceNumberStyle())
  watch(
    [() => JSON.stringify(props.chartConfig), () => readingStyle.value.locale, () => readingStyle.value.separators],
    ([serialized]) => {
      figureKey = serialized
      figure.value = serialized ? JSON.parse(serialized) : null
      try {
        decision.value = nativeAnswerDecision(serialized, figure.value, readingStyle.value)
        // Diagnostics carry feature names and paths, never chart readings.
        emit('renderer-decision', {
          contractVersion: decision.value.contractVersion,
          renderer: decision.value.renderer,
          diagnostics: decision.value.diagnostics,
        })
        if (decision.value.diagnostics.some(problem => problem.code === 'compiler.failure'))
          trackChartError(new Error('Native chart compiler failed'), figure.value, 'AnswerChart')
      } catch (error) {
        // A malformed native description still has its saved Plotly figure.
        decision.value = null
        trackChartError(error, figure.value, 'AnswerChart')
      }
      nativeFailed.value = false
      reportDecision('compile')
    },
    { immediate: true }
  )
  // Sent once the chart is on the page, so the event can say how wide it is.
  function reportDecision(stage) {
    const event = {
      figureKey,
      figure: figure.value,
      decision: decision.value,
      stage,
      surface: props.surface,
      historical: props.historical,
      width: () => container.value?.clientWidth,
    }
    nextTick(() => reportChartRenderer(event))
  }
  const updateHeight = () => {
    inlineHeight.value =
      props.height > 0 ? props.height : chartCardHeight(figure.value, { showControls: props.show_controls })
  }
  watch([figure, () => props.show_controls, () => props.height], updateHeight, { immediate: true })
  useEventListener(window, 'resize', updateHeight)
  // The answer's offscreen placeholder uses the same card height. Measure the
  // title and legend around what `height` sizes so drawing or releasing a
  // chart keeps the chat still, including wrapped headings and legends on a
  // narrow screen. That is the chart's SVG, or a whole facet grid, which marks
  // itself `data-chart-body` and divides the height among its panels; it
  // encloses their SVGs, so it is the first match in document order.
  const drawnChart = () => content.value?.querySelector('[data-chart-body], svg[data-chart-svg]')
  function measureChrome(drawnHeight) {
    const contentHeight = content.value.getBoundingClientRect().height
    // Fullscreen takes the frame out of flow; its viewport-sized SVG is not
    // part of the inline card's chrome.
    if (contentHeight < drawnHeight) return
    const bodyStyle = getComputedStyle(body.value)
    const padding = (parseFloat(bodyStyle.paddingTop) || 0) + (parseFloat(bodyStyle.paddingBottom) || 0)
    // Floating tools take no row of their own.
    const headerHeight = toolsHeld.value ? 0 : header.value?.getBoundingClientRect().height || 0
    nativeChrome.value = Math.ceil(headerHeight + contentHeight - drawnHeight + padding)
  }
  watch(
    [headerBox.height, contentBox.height, toolsHeld],
    () => {
      const drawnHeight = drawnChart()?.getBoundingClientRect().height
      if (drawnHeight) measureChrome(drawnHeight)
    },
    { flush: 'post' }
  )
  // Measured only once drawn, every chart would lay out twice as it opens.
  // When the kit's chart mounts (after the kit loads, for a session's first)
  // it has not laid out at its width yet, while the heading and legend
  // already stand where they will, so its first layout gets the height they
  // leave. A pie stands its legend beside or below the ring by the height it
  // is given, so its chrome is known only once drawn: it keeps the first
  // guess, `nativeChrome`'s 64. A chart that fails in the render that mounts
  // it has given way to Plotly by the time this runs: the card it would
  // measure is gone.
  function measureChromeBeforeLayout() {
    if (nativeFailed.value || native.value?.attrs.type === 'pie') return
    measureChrome(drawnChart()?.getBoundingClientRect().height || 0)
  }
  const nativeAttrs = computed(() => {
    // Embeds supply a definite 100% frame height; observe that box rather than
    // the SVG's own height so resizing it cannot feed back into its budget.
    const height = props.autoHeight ? containerBox.height.value : inlineHeight.value
    return {
      ...native.value?.attrs,
      // On an app card the figure gave its heading to the card (DotChartCard
      // blanks `layout.title`), so an image left without a subtitle of its
      // own takes the card's back.
      ...(inheritedToolbar && !native.value?.attrs['export-subtitle']
        ? { 'export-subtitle': unref(inheritedToolbar.subtitle) || '' }
        : {}),
      'saved-min-height': props.autoHeight || props.height > 0 ? 0 : 320,
      ...(height > 0 ? { height: Math.max(120, height - nativeChrome.value) } : {}),
      controls: props.show_controls,
    }
  })
  onErrorCaptured(error => {
    if (!native.value || nativeFailed.value) return
    onNativeUnsupported({
      code: 'runtime.failure',
      path: 'figure',
      message: 'Native rendering failed. Plotly retained.',
    })
    trackChartError(error, figure.value, 'AnswerChart')
    return false
  })
  function onNativeUnsupported(diagnostic) {
    if (nativeFailed.value) return
    let hidden
    try {
      hidden = new Set(nativeView.value?.hiddenTraceIndices?.() || [])
    } catch {
      // A renderer may fail before its legend state has initialized.
      hidden = new Set()
    }
    if (hidden.size && figure.value?.data) {
      const fallback = JSON.parse(JSON.stringify(figure.value))
      const groups = new Set(
        fallback.layout?.legend?.groupclick === 'toggleitem'
          ? []
          : [...hidden]
              .map(index => fallback.data[index]?.legendgroup)
              .filter(group => typeof group === 'string' && group)
      )
      fallback.data.forEach((trace, index) => {
        if (trace.visible !== false && (hidden.has(index) || groups.has(trace.legendgroup)))
          trace.visible = 'legendonly'
      })
      figure.value = fallback
    }
    nativeFailed.value = true
    decision.value = { ...decision.value, renderer: 'plotly', diagnostics: [diagnostic] }
    emit('renderer-decision', {
      contractVersion: decision.value.contractVersion,
      renderer: 'plotly',
      diagnostics: [diagnostic],
    })
    reportDecision('runtime')
  }
</script>

<style scoped>
  .answer-chart-plotly-body--fill :deep([data-test='chart-container']),
  .answer-chart-plotly-body--fill :deep([data-test='chart-container'] > .m-auto),
  .answer-chart-plotly-body--fill :deep(.js-plotly-plot) {
    height: 100%;
  }

  @media (hover: none), (pointer: coarse) {
    .answer-chart-tools {
      opacity: 1;
    }
  }
</style>
