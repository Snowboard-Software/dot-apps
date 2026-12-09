<template>
  <div
    ref="root"
    class="dot-chart-frame group/frame"
    :class="{ 'dot-chart-frame--overlay': overlay }"
    :style="overlay ? { backgroundColor: overlayBackground } : undefined"
    :role="fullscreen ? 'dialog' : undefined"
    :aria-modal="fullscreen ? 'true' : undefined"
    :aria-label="fullscreen ? name : undefined"
    :tabindex="fullscreen ? -1 : undefined"
    @keydown.tab="trapFocus"
    @pointerenter="warmFonts"
  >
    <h2 v-if="fullscreen" class="dot-chart-expanded-title">{{ name }}</h2>
    <p v-if="fullscreen && toolbar?.subtitle?.value" class="dot-chart-expanded-subtitle">
      {{ toolbar.subtitle.value }}
    </p>
    <div class="dot-chart-frame-body">
      <slot :width="width" :fullscreen="fullscreen" />
    </div>
    <ChartScope v-if="fullscreen" :context="toolbar?.context?.value" :historical="toolbar?.historical?.value" />
    <span v-if="showTools" class="sr-only" aria-live="polite">{{ downloadFailed ? downloadLabel : '' }}</span>
    <Teleport :to="toolbar?.target.value || 'body'" :disabled="!hosted">
      <div
        v-if="showTools || pinTools"
        class="dot-chart-frame-tools"
        :class="{ 'dot-chart-frame-tools--pinned': pinTools, 'dot-chart-frame-tools--hosted': hosted }"
        @pointerenter="warmFonts"
        @focusin="warmFonts"
      >
        <slot name="tools" />
        <template v-if="showTools">
          <button
            v-if="canSave"
            v-tooltip="downloadLabel"
            class="dt-icon-btn dot-chart-focus"
            :class="{ 'dot-chart-frame-tool--failed': downloadFailed }"
            type="button"
            :aria-label="downloadLabel"
            :aria-busy="downloading || undefined"
            data-test="chart-download-btn"
            @click="download"
          >
            <Icon v-if="downloading" icon="lucide:loader-circle" class="size-4 animate-spin" />
            <Icon v-else :icon="downloadFailed ? 'lucide:x' : 'lucide:download'" class="size-4" />
          </button>
          <button
            ref="fullscreenButton"
            v-tooltip="fullscreen ? 'Exit full screen' : 'Full screen'"
            class="dt-icon-btn dot-chart-focus"
            type="button"
            :aria-label="fullscreen ? 'Exit full screen' : 'Full screen'"
            data-test="chart-fullscreen-btn"
            @click="toggleFullscreen"
          >
            <Icon :icon="fullscreen ? 'lucide:minimize' : 'lucide:maximize'" class="size-4" />
          </button>
        </template>
      </div>
    </Teleport>
  </div>
</template>

<script setup>
  import { ref, computed, inject, provide, unref, watch, watchEffect, nextTick, onMounted, onBeforeUnmount } from 'vue'
  import { Icon } from '@iconify/vue'
  import { useElementSize } from './useElementSize'
  import { resolveBackground } from './svgToPng'
  import { warmExportFonts } from './exportComposition'
  import { CHART_NAME, falsy } from './chartProps'
  import { CHART_READINGS, CHART_TOOLBAR, CHART_TOOLS_ROW } from './chartToolbar'
  import ChartScope from './ChartScope.vue'
  import { trapFullscreenFocus } from '@/utils/fullscreen'
  import { getActiveBroker } from '@/composables/useSandboxBroker'
  import { canSaveFiles } from '@/utils/download'

  /**
   * What every native chart shares: a measured width to draw into, full screen,
   * and the PNG its `exporter` saves. The chart itself is the default slot; a
   * chart with a tool of its own (a zoom to reset) puts it in the `tools`
   * slot, ahead of these. In app cards the same tools live beside Data and
   * Source; standalone and expanded charts keep them in the frame.
   */
  const props = defineProps({
    /** The chart's name: the full-screen heading and the dialog's label. */
    name: { type: String, default: CHART_NAME },
    /** Saves the chart's PNG and resolves whether it was saved (downloadComposition). */
    exporter: { type: Function, required: true },
    /** Drops the chart's reading, the mark the pointer or the keys are on, before a download. */
    clearReading: { type: Function, default: null },
    /**
     * Chart actions, on by default. A `[Boolean, String]` prop like
     * `legend` and `show-values`: markup carries strings, so `controls="false"`
     * is false rather than a truthy string, and a bare attribute is true.
     */
    controls: { type: [Boolean, String], default: true },
    /**
     * Keep the tools visible without hover, while a chart is in a state the
     * reader must be able to leave. The chart's own tools (a zoom's reset)
     * show then even with `controls` off: they are the only way back.
     */
    pinTools: { type: Boolean, default: false },
  })

  const showTools = computed(() => !falsy(props.controls))
  const root = ref(null)
  const fullscreenButton = ref(null)
  const { width } = useElementSize(root)
  const fullscreen = ref(false)
  const inheritedToolbar = inject(CHART_TOOLBAR, null)
  const toolbar = computed(() => unref(inheritedToolbar))
  const hosted = computed(() => !fullscreen.value && !!toolbar.value?.target.value)
  const inlineTools = computed(() => (showTools.value || props.pinTools) && !hosted.value)
  watchEffect(onCleanup => {
    const host = toolbar.value
    if (!host) return
    host.pinned.value = hosted.value && props.pinTools
    onCleanup(() => {
      host.pinned.value = false
    })
  })
  // A card with no heading has nothing to set its tools beside, so it floats
  // them over the chart's top right (`inset`, their box) and asks the chart
  // to hold them in its first row. A legend that leads the chart says it
  // does (`holds-tools`) and keeps their room at its end; the card keeps its
  // own row for a chart without one.
  const toolsInset = computed(() => (hosted.value ? (unref(toolbar.value?.inset) ?? null) : null))
  const toolsHolders = ref(0)
  provide(CHART_TOOLS_ROW, {
    inset: toolsInset,
    hold() {
      toolsHolders.value += 1
      return () => (toolsHolders.value -= 1)
    },
  })
  watchEffect(onCleanup => {
    const held = toolbar.value?.held
    if (!held) return
    held.value = !!toolsInset.value && toolsHolders.value > 0
    onCleanup(() => {
      held.value = false
    })
  })
  const overlayBackground = ref(null)
  // Expand in the page, retaining the app's theme and reliable Escape handling
  // in embedded browsers as well as on devices without the Fullscreen API.
  const overlay = computed(() => fullscreen.value)
  function onEscape(event) {
    if (
      event.key === 'Escape' &&
      !event.defaultPrevented &&
      fullscreen.value &&
      !document.querySelector('[data-dismissable-layer]:not([data-state="closed"])')
    ) {
      closeFullscreen()
    }
  }
  // Shared popovers/dialogs own Escape while their dismissable layer is open,
  // regardless of the order in which global keyboard handlers were mounted.
  onMounted(() => document.addEventListener('keydown', onEscape))
  onMounted(() => {
    if (toolbar.value?.openExpanded?.value && !fullscreen.value) toggleFullscreen()
  })
  watch(
    () => toolbar.value?.openExpanded?.value,
    (open, previous) => {
      if (open && root.value && !fullscreen.value) toggleFullscreen()
      else if (!open && previous && fullscreen.value) closeFullscreen()
    }
  )
  onBeforeUnmount(() => {
    document.removeEventListener('keydown', onEscape)
    clearTimeout(downloadTimer)
  })
  function trapFocus(event) {
    if (!fullscreen.value) return
    trapFullscreenFocus(event, root.value)
  }
  function toggleFullscreen() {
    // Authored apps can use --card as a full color instead of HSL channels.
    // Capture the actual card/page paint before the overlay changes layout.
    if (fullscreen.value) return closeFullscreen()
    overlayBackground.value = resolveBackground(root.value)
    fullscreen.value = true
    nextTick(() => root.value?.focus({ preventScroll: true }))
  }
  function closeFullscreen() {
    fullscreen.value = false
    nextTick(() => fullscreenButton.value?.focus())
  }

  // A refused or failed download says so on its button for a moment, as a
  // table's CSV does: a framed app (share link, embed, MCP view) shows no toasts.
  // While one is being made the button spins, and a click starts no other.
  const downloading = ref(false)
  const downloadFailed = ref(false)
  const downloadLabel = computed(() => (downloadFailed.value ? 'Download failed' : 'Download PNG'))
  // Where files cannot be saved (some MCP hosts), there is no button.
  const canSave = canSaveFiles()
  let downloadTimer = null
  // An image is the chart at rest. The reading a pointer or the keys left on
  // it is the reader's, and its emphasis (a bold category, a hover band, a
  // dimmed ring) is drawn into the same SVG, so a download drops it and
  // waits for the redraw, and with it the readings of every chart framed
  // inside this one (a facet grid's panels).
  const innerReadings = new Set()
  const outerReadings = inject(CHART_READINGS, null)
  provide(CHART_READINGS, innerReadings)
  function clearReadings() {
    props.clearReading?.()
    for (const clear of innerReadings) clear()
  }
  if (outerReadings) {
    outerReadings.add(clearReadings)
    onBeforeUnmount(() => outerReadings.delete(clearReadings))
  }
  // A failure that broke something is tracked, as a Plotly chart's is; a host
  // that refuses the file is not a fault. The tracker is loaded when needed:
  // it reads the app's stores, which the chart kit and the packaged image
  // export (chart-export.js) do without.
  const trackFailure = error =>
    import('@/utils/errorTracking')
      .then(({ trackChartError }) => trackChartError(error, null, 'ChartFrame', 'download_png'))
      .catch(() => {})
  async function download() {
    if (downloading.value) return
    downloading.value = true
    downloadFailed.value = false
    clearTimeout(downloadTimer)
    let saved = false
    try {
      clearReadings()
      await nextTick()
      saved = (await props.exporter()) === true
    } catch (error) {
      trackFailure(error)
    } finally {
      downloading.value = false
    }
    downloadFailed.value = !saved
    if (!saved) downloadTimer = setTimeout(() => (downloadFailed.value = false), 2500)
  }

  // Only a framed app's host needs the faces loaded ahead of the click (see
  // warmExportFonts). Anywhere else an export fetches the faces it draws when
  // clicked, rather than every face of the family on a passing pointer.
  const warmFonts = () => getActiveBroker() && warmExportFonts(root.value)

  defineExpose({ toggleFullscreen, download, fullscreen, inlineTools })
</script>

<style scoped>
  .dot-chart-frame {
    position: relative;
    width: 100%;
    min-width: 0;
  }
  .dot-chart-expanded-title {
    margin: 0 0 1rem;
    font-size: 1rem;
    font-weight: 600;
  }
  .dot-chart-expanded-subtitle {
    margin: -0.5rem 0 1rem;
    font-size: 0.75rem;
    opacity: 0.7;
  }
  .dot-chart-frame-body {
    width: 100%;
  }
  /* Full screen is a column: the title, the body, the scope. The body takes
     what the screen leaves and is itself a column, so a chart that fills it
     grows a plot host of its own, measured, below its legend. A chart drawn
     taller than the screen keeps its height and the overlay scrolls. */
  .dot-chart-frame--overlay {
    position: fixed;
    inset: 0;
    /* Above the app's environment switcher (65), including embedded browsers. */
    z-index: 70;
    display: flex;
    flex-direction: column;
    background: hsl(var(--card, 0 0% 100%));
    padding: 2.5rem clamp(1rem, 4vw, 3rem) 2rem;
    overflow: auto;
    overscroll-behavior: contain;
  }
  /* The dialog takes focus to hold it, as a target rather than a control. */
  .dot-chart-frame--overlay:focus {
    outline: none;
  }
  .dot-chart-frame--overlay > .dot-chart-frame-body {
    flex: 1 0 auto;
    display: flex;
    flex-direction: column;
  }
  .dot-chart-frame-tools {
    position: absolute;
    top: 0;
    right: 0;
    display: flex;
    flex-direction: column;
    gap: 0.125rem;
    opacity: 0;
    transition: opacity 0.15s;
  }
  .dot-chart-frame:hover .dot-chart-frame-tools,
  .dot-chart-frame:focus-within .dot-chart-frame-tools,
  .dot-chart-frame--overlay .dot-chart-frame-tools,
  .dot-chart-frame-tools--pinned {
    opacity: 1;
  }
  .dot-chart-frame-tools--hosted {
    position: static;
    flex-direction: row;
    align-items: center;
    opacity: 1;
  }
  .dot-chart-frame--overlay .dot-chart-frame-tools {
    top: 0.75rem;
    right: 0.75rem;
  }
  /* The tone a table's failed download takes (NativeTable), legible on light and
     dark cards, and above the icon button's own colours, dark and hover included. */
  .dt-icon-btn.dot-chart-frame-tool--failed,
  .dt-icon-btn.dot-chart-frame-tool--failed:hover {
    color: color-mix(in srgb, hsl(0 70% 50%) 72%, hsl(var(--foreground, 24 10% 10%)) 28%);
  }
  @media (hover: none), (pointer: coarse) {
    .dot-chart-frame-tools {
      opacity: 1;
    }
  }
  @media print {
    .dot-chart-frame-tools {
      display: none;
    }
    .dot-chart-frame--overlay {
      position: relative;
      inset: auto;
      z-index: auto;
      padding: 0;
      overflow: visible;
    }
    .dot-chart-expanded-title {
      display: none;
    }
  }
</style>
