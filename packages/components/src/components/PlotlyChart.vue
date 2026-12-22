<template>
  <div
    ref="outerDiv"
    data-test="chart-container"
    :class="outerDivClass"
    :role="fullscreen ? 'dialog' : undefined"
    :aria-modal="fullscreen ? 'true' : undefined"
    :aria-label="fullscreen ? 'Expanded chart' : undefined"
    :tabindex="fullscreen ? -1 : undefined"
    @keydown.tab="fullscreen && trapFullscreenFocus($event, $refs.outerDiv)"
  >
    <!--full screen button-->
    <div class="m-auto" :style="fullscreen ? 'padding: 40px; padding-top: 10px' : ''">
      <div
        v-if="renderError"
        class="dot-plotly-render-error rounded-md border border-red-500/30 bg-red-500/5 px-3 py-2 text-xs text-red-600 dark:text-red-400"
        role="alert"
        data-test="plotly-render-error"
      >
        {{ renderError }}
      </div>
      <div v-show="!renderError" ref="plotlyDiv" />
      <ChartScope
        v-if="fullscreen"
        :context="cardToolbar?.context?.value"
        :historical="cardToolbar?.historical?.value"
      />
    </div>
    <span v-if="show_controls" class="sr-only" aria-live="polite">{{ downloadFailed ? downloadLabel : '' }}</span>
    <Teleport :to="cardToolbarTarget || 'body'" :disabled="!hosted">
      <div
        v-if="show_controls"
        :class="
          hosted
            ? 'flex items-center gap-0.5'
            : [
                'absolute right-2 top-2 flex flex-col transition-opacity',
                !isZoomed &&
                  'md:pointer-events-none md:opacity-0 md:focus-within:pointer-events-auto md:focus-within:opacity-100 md:group-hover:pointer-events-auto md:group-hover:opacity-100',
              ]
        "
      >
        <button
          v-if="isZoomed"
          v-tooltip="'Reset zoom'"
          data-test="chart-reset-zoom-btn"
          type="button"
          aria-label="Reset zoom"
          class="dt-icon-btn"
          @click="resetZoom"
        >
          <Icon icon="lucide:rotate-ccw" class="size-4" />
        </button>
        <button
          v-if="canSave"
          v-tooltip="downloadLabel"
          data-test="download-chart-btn"
          type="button"
          :aria-label="downloadLabel"
          class="dt-icon-btn"
          :class="{ 'plotly-chart-tool--failed': downloadFailed }"
          @click="downloadPng"
        >
          <Icon :icon="downloadFailed ? 'lucide:x' : 'lucide:download'" class="size-4" />
        </button>
        <button
          ref="fullscreenButton"
          v-tooltip="!fullscreen ? 'Full screen' : 'Exit full screen'"
          data-test="chart-fullscreen-btn"
          type="button"
          :aria-label="fullscreen ? 'Exit full screen' : 'Full screen'"
          class="dt-icon-btn"
          @click="toggleFullScreen"
        >
          <Icon :icon="fullscreen ? 'lucide:minimize' : 'lucide:maximize'" class="size-4" />
        </button>
        <button
          v-if="canEdit"
          v-tooltip="'Edit chart'"
          data-test="edit-chart-btn"
          type="button"
          aria-label="Edit chart"
          class="dt-icon-btn"
          @click="openEditModal"
        >
          <Icon icon="lucide:pencil" class="size-4" />
        </button>
      </div>
    </Teleport>
  </div>
</template>

<script>
  import { color as parseColor, hsl } from 'd3-color'
  import { useUserStore } from '@/stores/userStore'
  import { workspaceNumberStyle } from '@/stores/orgStore'
  import { localeSeparators } from '@/utils/localeNumber'
  import { tintNeutral } from '@/composables/useTheme'
  import { CARD_CHART_TOOLBAR } from '@/components/charts/chartToolbar'
  import { trackChartError } from '@/utils/errorTracking'
  import { canSaveFiles, chartFileStem, saveFile } from '@/utils/download'
  import { chartCardHeight } from '@/utils/chartCardHeight'
  import {
    supportsNativeFullscreen,
    enterNativeFullscreen,
    exitNativeFullscreen,
    trapFullscreenFocus,
  } from '@/utils/fullscreen'
  import ChartScope from './charts/ChartScope.vue'
  import { contrastRatio } from './charts/seriesColors'
  import {
    applyLayoutPatch,
    categoryLabelPatch,
    hasSubplotTitles,
    hidePartialBarLabels,
    hideRepeatedBarLabels,
    hideUnreadableHeatmapText,
    measureText,
    matchedAxisAutorangePatch,
    prepareFigure,
    tickDensityPatch,
    tickListPatch,
    topLegendPatch,
  } from '@/utils/chartLegibility'

  // The width fit settles in one or two passes; this caps a chart whose steps
  // keep undoing each other.
  const FIT_PASSES = 3

  // A figure may pin its own colours, written for a white card: on Dot's dark
  // card a near-black title or value label disappears, and a pale band behind
  // the data outshines it. In dark mode that pinned text takes the dark theme's
  // text colour and the band the dark counterpart of its hue; each change is
  // recorded so light mode can put the figure's own colour back.
  // The paper is the chat answer's dark card (gray-900). These and the chart chrome below go
  // through tintNeutral, so they follow a white-label color as the app's CSS neutrals do.
  const darkThemeText = () => tintNeutral('#E7E5E4')
  const darkPaper = () => tintNeutral('#1C1915')
  // An HSL lightness this high is a tint (#F8D7DA, a flagged period's band),
  // too pale to hold much hue.
  const PALE_FILL_LIGHTNESS = 0.85
  // Text drawn beside a point sits on the plot area, which dark mode paints
  // dark. A polar or ternary plot keeps Plotly's white disc, a map its tiles.
  const TEXT_BESIDE_POINTS = new Set(['scatter', 'scattergl'])
  // These cover the plot area with cells that keep their colours in dark mode,
  // so a label written over them (a heatmap's values) was picked for its cell.
  const CELL_TRACES = new Set(['heatmap', 'histogram2d', 'contour', 'histogram2dcontour', 'image'])
  function isDarkColor(color) {
    const rgb = parseColor(color)?.rgb()
    return !!rgb && (0.2126 * rgb.r + 0.7152 * rgb.g + 0.0722 * rgb.b) / 255 < 0.35
  }
  /** A point's label is drawn beside it, on the plot area. Centred on its own
   *  marker it sits on the marker's fill instead, as a label inside a bar does. */
  function labelBesidePoint(trace) {
    const mode = String(trace.mode ?? '')
    const centred = [trace.textposition].flat().every(position => (position ?? 'middle center') === 'middle center')
    return mode.includes('text') && !(mode.includes('markers') && centred)
  }
  /** The pinned dark text and pale fills of a figure: [object, key, replacement]
   *  entries to lift. Labels drawn past the bars follow textfont unless
   *  outsidetextfont says otherwise; those inside stay dark on the bar's own colour. */
  function darkTextToLift(figure) {
    const layout = figure.layout || {}
    const fonts = [layout.font, layout.title?.font, layout.legend?.font]
    const pairs = []
    for (const note of layout.annotations || []) {
      const backing = parseColor(note.bgcolor)?.rgb()
      const channels = backing && [backing.r, backing.g, backing.b]
      const pale =
        backing?.opacity > 0 && Math.min(...channels) >= 220 && Math.max(...channels) - Math.min(...channels) <= 20
      if (pale) pairs.push([note, 'bgcolor', parseColor(darkPaper()).copy({ opacity: backing.opacity }).formatRgb()])
      // Neutral paper follows the theme with its text. A colored callout keeps
      // the authored foreground/background pair, rather than whitening only
      // its lettering and destroying contrast on a pale semantic fill.
      const ink = note.font?.color ?? layout.font?.color ?? layout.template?.layout?.font?.color
      // The ink is read as opaque: a translucent grey on paper is still dark text.
      if (pale && (contrastRatio(parseColor(ink)?.copy({ opacity: 1 }).formatHex(), darkPaper()) ?? Infinity) < 4.5) {
        if (note.font?.color) pairs.push([note.font, 'color', darkThemeText()])
        else pairs.push([note, 'font', { ...note.font, color: darkThemeText() }])
      } else if (pale || !backing || backing.opacity < 0.5) fonts.push(note.font)
    }
    pairs.push(...fonts.filter(font => font && isDarkColor(font.color)).map(font => [font, 'color', darkThemeText()]))
    const overCells = (figure.data || []).some(trace => CELL_TRACES.has(trace.type))
    for (const trace of figure.data || []) {
      if (TEXT_BESIDE_POINTS.has(trace.type ?? 'scatter')) {
        // Plotly has no outsidetextfont for these: the label's own font is the one drawn.
        if (!overCells && labelBesidePoint(trace) && isDarkColor(trace.textfont?.color))
          pairs.push([trace, 'textfont', { ...trace.textfont, color: darkThemeText() }])
        continue
      }
      const outside = trace.outsidetextfont?.color ?? trace.textfont?.color
      if (isDarkColor(outside))
        pairs.push([trace, 'outsidetextfont', { ...(trace.outsidetextfont || {}), color: darkThemeText() }])
    }
    for (const shape of layout.shapes || []) {
      const fill = hsl(shape.fillcolor)
      if (shape.type !== 'line' && fill.opacity > 0 && fill.l >= PALE_FILL_LIGHTNESS)
        pairs.push([shape, 'fillcolor', hsl(fill.h, fill.s, 1 - fill.l, fill.opacity).formatRgb()])
    }
    return pairs
  }
  function liftDarkText(figure) {
    return darkTextToLift(figure).map(([target, key, replacement]) => {
      const original = target[key]
      target[key] = replacement
      return [target, key, original]
    })
  }
  function restoreText(lifted) {
    for (const [target, key, original] of lifted || []) {
      if (original === undefined) delete target[key]
      else target[key] = original
    }
  }

  /** Each cartesian axis as the figure was drawn: its scale, how it autoranges, its range. */
  function drawnAxes(fullLayout) {
    return Object.fromEntries(
      Object.entries(fullLayout || {})
        .filter(([key, axis]) => /^[xy]axis\d*$/.test(key) && Array.isArray(axis?.range))
        .map(([key, axis]) => [key, { type: axis.type, autorange: axis.autorange, range: [...axis.range] }])
    )
  }
  /** An axis that autoranges as drawn is unzoomed at any size (its range follows
   *  the chart's); one the reader or a double-click fixed must show the drawn range,
   *  which on another scale (linear or log) only autoranging can give back. */
  function atDrawnRange(axis, drawn) {
    if (!axis) return true
    if (axis.type !== drawn.type) return !!axis.autorange
    if (axis.autorange && axis.autorange === drawn.autorange) return true
    return axis.range?.[0] === drawn.range[0] && axis.range?.[1] === drawn.range[1]
  }
  function sameView(a, b) {
    if (Object.is(a, b)) return true
    if (typeof a === 'number' && typeof b === 'number')
      return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b))
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
    const keys = Object.keys(a)
    return keys.length === Object.keys(b).length && keys.every(key => sameView(a[key], b[key]))
  }
  // Non-Cartesian views have no x/y range. Keep their authored camera or map
  // position in the same reset action used by the ordinary chart axes.
  function drawnViews(fullLayout) {
    const views = {}
    for (const [key, view] of Object.entries(fullLayout || {})) {
      const paths = /^scene\d*$/.test(key)
        ? ['camera']
        : /^geo\d*$/.test(key)
          ? ['center', 'projection.scale', 'projection.rotation']
          : /^map(?:box)?\d*$/.test(key)
            ? ['center', 'zoom', 'bearing', 'pitch']
            : []
      for (const path of paths) {
        const value = path.split('.').reduce((current, part) => current?.[part], view)
        if (value !== undefined) views[`${key}.${path}`] = JSON.parse(JSON.stringify(value))
      }
    }
    return views
  }

  // The plotly bundle is heavy (~420 KB gzip); a static import would chain it
  // into the chat-critical chunk graph (every consumer statically imports this
  // .vue). Loaded on first render instead; every other call site only runs
  // after a chart exists (guarded by div.data), so the vars are set by then.
  let Plotly = null
  let ensureTraces = null
  let normalizeTraceTypes = null
  let plotlyPromise = null
  function loadPlotly() {
    if (!plotlyPromise) {
      plotlyPromise = import('@/utils/plotlyBundle').then(m => {
        Plotly = m.default
        ensureTraces = m.ensureTraces
        normalizeTraceTypes = m.normalizeTraceTypes
        return Plotly
      })
      // Don't memoize a rejection (stale deploy chunk, flaky network): let the
      // next render retry the import instead of failing forever.
      plotlyPromise.catch(() => {
        plotlyPromise = null
      })
    }
    return plotlyPromise
  }

  let drawTurns = Promise.resolve()
  const nextTask = () =>
    globalThis.scheduler?.yield ? globalThis.scheduler.yield() : new Promise(resolve => setTimeout(resolve, 0))
  const waitForDrawTurn = () => (drawTurns = drawTurns.then(nextTask))

  const renderChart = async function () {
    // Guard against recursive renders
    if (this.isRendering) return
    this.isRendering = true
    this.renderError = null

    try {
      await loadPlotly()
    } catch (error) {
      this.isRendering = false
      this.renderError = error?.message || 'Unable to load chart renderer'
      trackChartError(error, this.chartConfig)
      return
    }

    const userStore = useUserStore()
    if (this.chartConfig) {
      // Validate that chartConfig has something to render (data traces or annotations for KPIs)
      const hasData = this.chartConfig.data && Array.isArray(this.chartConfig.data) && this.chartConfig.data.length > 0
      const hasAnnotations = this.chartConfig.layout?.annotations?.length > 0
      if (!hasData && !hasAnnotations) {
        console.warn('PlotlyChart: chartConfig has no data or annotations, skipping render')
        this.isRendering = false
        return
      }
      // Ensure data array exists (Plotly requires it even if empty)
      if (!this.chartConfig.data) this.chartConfig.data = []

      // The div is always rendered, so it is missing only when this chart
      // unmounted while Plotly loaded: nothing is left to draw.
      if (!this.$refs.plotlyDiv) {
        this.isRendering = false
        return
      }

      try {
        // An unregistered trace type silently renders as scatter instead of
        // erroring, so lazy-chunk registration must finish before newPlot/react.
        normalizeTraceTypes(this.chartConfig.data)
        await ensureTraces(this.chartConfig.data, this.chartConfig.layout)
        await waitForDrawTurn()
        // A long chat releases far-away charts, so this one may have unmounted meanwhile.
        if (!this.$refs.plotlyDiv) return

        this.chartConfig.layout = this.chartConfig.layout || {}
        this.chartConfig.layout.yaxis = this.chartConfig.layout.yaxis || {}
        this.chartConfig.layout.xaxis = this.chartConfig.layout.xaxis || {}
        // Older saved figures use string axis titles. Normalize before the
        // theme writes font properties, including numbered subplot axes.
        for (const [key, axis] of Object.entries(this.chartConfig.layout)) {
          if (/^[xy]axis\d*$/.test(key) && typeof axis?.title === 'string') axis.title = { text: axis.title }
        }

        const isMobile = window.innerWidth < 768

        this.chartConfig.layout.yaxis.automargin = true
        this.chartConfig.layout.xaxis.automargin = true
        this.chartConfig.layout.autosize = true
        // A chart renders numbers the way its workspace writes them ("1.234,5"), in the app as
        // on a share link (`orgStore.numberStyle`), unless the figure chose separators itself.
        const { locale, separators } = workspaceNumberStyle()
        const workspaceSeparators = (locale && localeSeparators(locale)) || separators
        if (workspaceSeparators && !this.chartConfig.layout.separators) {
          this.chartConfig.layout.separators = workspaceSeparators
        }

        if (this.themeOverride) {
          // Parent controls margins: only set if not already provided
          if (!this.chartConfig.layout.margin) {
            this.chartConfig.layout.margin = isMobile ? { l: 10, r: 10, t: 10, b: 30 } : { l: 50, r: 16, t: 8, b: 40 }
          }
        } else if (isMobile) {
          this.chartConfig.layout.margin = { l: 10, r: 10, t: 40, b: 40 }
        } else {
          this.chartConfig.layout.margin = { l: 50, r: 50, t: 80, b: 60 }
        }
        // Value labels kept whole and upright, heatmap text that contrasts with
        // its cell, no subplot axis title over its neighbour. App cards too.
        prepareFigure(this.chartConfig)

        // Reserve headroom for chart view-controls (log/linear toggle,
        // time-range buttons) which sit just above the plot at y≈1.12.
        const hasTopControls =
          this.chartConfig.layout.updatemenus?.length > 0 || !!this.chartConfig.layout.xaxis?.rangeselector
        if (hasTopControls) {
          this.chartConfig.layout.margin = this.chartConfig.layout.margin || {}
          if (!(this.chartConfig.layout.margin.t >= 56)) this.chartConfig.layout.margin.t = 56
        }

        // The title sits in the top margin. A subtitle, or subplot titles (paper
        // annotations along the top of the plots), need that band to be taller
        // or the lines are drawn over each other.
        const title = this.chartConfig.layout.title
        const titleText = typeof title === 'string' ? title : title?.text
        if (titleText && !this.themeOverride) {
          const hasSubtitle = /<br/i.test(titleText) || !!title?.subtitle?.text
          const band = (hasSubtitle ? 64 : 40) + (hasSubplotTitles(this.chartConfig.layout) ? 28 : 0)
          this.chartConfig.layout.margin.t = Math.max(this.chartConfig.layout.margin.t ?? 0, band)
        }

        // A currency format and a currency prefix print "$$0": keep the format's.
        for (const axis of ['xaxis', 'yaxis', 'yaxis2']) {
          const a = this.chartConfig.layout[axis]
          if (a?.tickprefix && typeof a.tickformat === 'string' && a.tickformat.startsWith(a.tickprefix)) {
            delete a.tickprefix
          }
        }

        this.chartConfig.layout.title = typeof title === 'string' ? { text: title } : title || {}
        this.chartConfig.layout.title.y = 0.95
        this.chartConfig.layout.title.x = 0.01
        this.chartConfig.layout.title.xanchor = 'left'
        if (isMobile && this.chartConfig.layout.title.text) {
          this.chartConfig.layout.title.font = { ...(this.chartConfig.layout.title.font || {}), size: 12 }
        }

        const tickFontSize = isMobile ? 9 : undefined
        const axisTitleFontSize = isMobile ? 10 : undefined

        // Ensure layout.template.layout.font exists before accessing it
        if (!this.chartConfig.layout.template) this.chartConfig.layout.template = {}
        if (!this.chartConfig.layout.template.layout) this.chartConfig.layout.template.layout = {}
        if (!this.chartConfig.layout.template.layout.font) this.chartConfig.layout.template.layout.font = {}

        if (this.themeOverride) {
          // Parent controls all colors: skip hardcoded overrides.
          // Margins still apply; colors come from chartConfig as-is.
        } else if (userStore.isDarkMode && this.chartConfig.layout) {
          this.chartConfig.layout.plot_bgcolor = darkPaper()
          this.chartConfig.layout.paper_bgcolor = darkPaper()
          this.chartConfig.layout.template.layout.font.color = '#fff'
          restoreText(this._liftedText)
          this._liftedText = liftDarkText(this.chartConfig)
          this.chartConfig.layout.xaxis.tickcolor = darkPaper()
          this.chartConfig.layout.yaxis.tickcolor = darkPaper()
          this.chartConfig.layout.xaxis.gridcolor = tintNeutral('#292524')
          this.chartConfig.layout.yaxis.gridcolor = tintNeutral('#292524')
          this.chartConfig.layout.xaxis.zerolinecolor = tintNeutral('#44403C')
          this.chartConfig.layout.yaxis.zerolinecolor = tintNeutral('#44403C')
          this.chartConfig.layout.yaxis.tickfont = {
            color: tintNeutral('#A8A29E'),
            ...(tickFontSize && { size: tickFontSize }),
          }
          if (this.chartConfig.layout.yaxis.title) {
            this.chartConfig.layout.yaxis.title.font = {
              color: tintNeutral('#78716C'),
              ...(axisTitleFontSize && { size: axisTitleFontSize }),
            }
          }
          this.chartConfig.layout.xaxis.tickfont = {
            color: tintNeutral('#A8A29E'),
            ...(tickFontSize && { size: tickFontSize }),
          }
          if (this.chartConfig.layout.xaxis.title) {
            this.chartConfig.layout.xaxis.title.font = {
              color: tintNeutral('#78716C'),
              ...(axisTitleFontSize && { size: axisTitleFontSize }),
            }
          }

          // if there is yaxis2, hide the grid lines
          if (this.chartConfig.layout.yaxis2) {
            this.chartConfig.layout.yaxis2.gridcolor = 'rgba(0,0,0,0)'
            this.chartConfig.layout.yaxis2.zerolinecolor = tintNeutral('#44403C')
            this.chartConfig.layout.yaxis2.tickfont = {
              color: tintNeutral('#A8A29E'),
              ...(tickFontSize && { size: tickFontSize }),
            }
            if (this.chartConfig.layout.yaxis2.title) {
              this.chartConfig.layout.yaxis2.title.font = {
                color: tintNeutral('#78716C'),
                ...(axisTitleFontSize && { size: axisTitleFontSize }),
              }
            }
          }
        } else {
          restoreText(this._liftedText)
          this._liftedText = null
          this.chartConfig.layout.plot_bgcolor = '#fff'
          this.chartConfig.layout.paper_bgcolor = '#fff'
          // Den text on the warm grid the native chart kit draws (--border).
          this.chartConfig.layout.template.layout.font.color = tintNeutral('#2D2319')
          this.chartConfig.layout.xaxis.tickcolor = tintNeutral('#E9E5E1')
          this.chartConfig.layout.yaxis.tickcolor = tintNeutral('#E9E5E1')
          this.chartConfig.layout.xaxis.gridcolor = tintNeutral('#E9E5E1')
          this.chartConfig.layout.yaxis.gridcolor = tintNeutral('#E9E5E1')
          this.chartConfig.layout.xaxis.zerolinecolor = tintNeutral('#D6D3CE')
          this.chartConfig.layout.yaxis.zerolinecolor = tintNeutral('#D6D3CE')
          this.chartConfig.layout.yaxis.tickfont = {
            color: tintNeutral('#57534E'),
            ...(tickFontSize && { size: tickFontSize }),
          }
          if (this.chartConfig.layout.yaxis.title) {
            this.chartConfig.layout.yaxis.title.font = {
              color: tintNeutral('#78716C'),
              ...(axisTitleFontSize && { size: axisTitleFontSize }),
            }
          }
          this.chartConfig.layout.xaxis.tickfont = {
            color: tintNeutral('#57534E'),
            ...(tickFontSize && { size: tickFontSize }),
          }
          if (this.chartConfig.layout.xaxis.title) {
            this.chartConfig.layout.xaxis.title.font = {
              color: tintNeutral('#78716C'),
              ...(axisTitleFontSize && { size: axisTitleFontSize }),
            }
          }
          // if there is yaxis2, hide the grid lines
          if (this.chartConfig.layout.yaxis2) {
            this.chartConfig.layout.yaxis2.gridcolor = 'rgba(0,0,0,0)'
            this.chartConfig.layout.yaxis2.zerolinecolor = tintNeutral('#D6D3CE')
            this.chartConfig.layout.yaxis2.tickfont = {
              color: tintNeutral('#57534E'),
              ...(tickFontSize && { size: tickFontSize }),
            }
            if (this.chartConfig.layout.yaxis2.title) {
              this.chartConfig.layout.yaxis2.title.font = {
                color: tintNeutral('#78716C'),
                ...(axisTitleFontSize && { size: axisTitleFontSize }),
              }
            }
          }
        }

        if (this.fullscreen) {
          // Fullscreen wins over autoHeight: fill the viewport, not the original card.
          this.chartConfig.layout.height = window.innerHeight - 100
          this.chartConfig.layout.width = window.innerWidth - 80
        } else if (this.autoHeight) {
          // Dashboard mode: let the chart auto-size to its container
          delete this.chartConfig.layout.height
          delete this.chartConfig.layout.width
        } else {
          if (!this.show_controls) {
            // Controls hidden on the history page: compact margins
            this.chartConfig.layout.margin = isMobile ? { l: 10, r: 10, t: 20, b: 30 } : { l: 40, r: 40, t: 30, b: 50 }
          }
          this.chartConfig.layout.height = this.cardHeight()
          // A card is as wide as its column. The width a figure was written
          // at (agents write 900) would hold it there and scroll a phone's
          // answer sideways.
          delete this.chartConfig.layout.width
        }
        // A chart of fixed height holds it in its own box. Plotly's resize drops
        // the layout height and, once the chart has been redrawn into a box that
        // was not empty, sizes the plot to 100% of that box: an unsized box then
        // collapses the chart to Plotly's 10 px minimum.
        const fixedHeight = this.fullscreen || !this.autoHeight
        this.$refs.plotlyDiv.style.height = fixedHeight ? `${this.chartConfig.layout.height}px` : ''

        // Mobile legend: horizontal below chart, smaller font
        if (isMobile) {
          this.chartConfig.layout.legend = {
            ...(this.chartConfig.layout.legend || {}),
            orientation: 'h',
            yanchor: 'top',
            y: -0.25,
            xanchor: 'center',
            x: 0.5,
            font: { size: 9 },
          }
        }

        // Bump tooltip font, but preserve bgcolor/bordercolor/font.color
        // the parent has set (DotChartCard applies dark-mode-aware colors).
        this.chartConfig.layout.hoverlabel = {
          ...(this.chartConfig.layout.hoverlabel || {}),
          font: {
            ...(this.chartConfig.layout.hoverlabel?.font || {}),
            size: isMobile ? 11 : 14,
          },
        }

        // ── bump every subplot-title font ──
        ;(this.chartConfig.layout.annotations || []).forEach(a => {
          // subplot titles are the only annotations with showarrow === false
          // and sitting above the plot area, so (y > 0.9) is a cheap, safe test
          if (!a.showarrow) {
            a.font = a.font || {}
            a.font.size = isMobile ? 10 : 12
          }
        })

        // Plotly.react diffs against the existing plot (cheap); Plotly.newPlot
        // tears down + remounts (expensive). On filter/theme re-renders this
        // is the difference between an instant repaint and a flash.
        const target = this.$refs.plotlyDiv
        // Long category labels capped to the width this chart has, before the
        // first draw; the ticks are thinned once the axes are drawn.
        this.prepareWidthFit()
        const box = target.getBoundingClientRect()
        if (box.width >= 50) {
          const { t = 0, b = 0 } = this.chartConfig.layout.margin || {}
          const plotHeight = (this.chartConfig.layout.height || box.height || 400) - t - b
          this.applyFitPatch(
            categoryLabelPatch(this.chartConfig, box.width, plotHeight, measureText, this.fittedAxes())
          )
        }
        const reuse = target && target.data && target.layout
        const plotlyConfig = { displayModeBar: false, responsive: true }
        const handlePlotError = error => {
          console.error('Error rendering chart:', error)
          this.renderError = error?.message || 'Unable to render chart'
          trackChartError(error, this.chartConfig)
        }
        // Either call draws the figure at its own ranges, so no zoom survives it.
        this.isZoomed = false
        if (reuse) {
          Plotly.react(target, this.chartConfig.data, this.plotLayout(), plotlyConfig)
            .then(() => this.afterDraw())
            .catch(handlePlotError)
        } else {
          // newPlot measures the container synchronously. On cold mount inside
          // a grid/flex card the container is often still collapsed, so
          // line/area trace paths get drawn against a 0-extent axis and stay
          // invisible until the user toggles tabs. Plotly.Plots.resize alone
          // doesn't always recreate those paths, so re-newPlot when collapsed.
          const cold = target.getBoundingClientRect()
          const wasCollapsed = cold.width < 50 || cold.height < 50
          // Remember a collapsed mount (e.g. an inactive dashboard tab): print
          // reveals those panels and needs a full replot, since resize alone
          // won't recreate line/area paths drawn against a 0-extent axis.
          this._mountedCollapsed = wasCollapsed
          Plotly.newPlot(target, this.chartConfig.data, this.plotLayout(), plotlyConfig)
            .then(() => this.rememberDrawnAxes())
            .catch(handlePlotError)
          // Attach listeners only when this newPlot is the FINAL one for the
          // mount. In the collapsed branch the RAF callback runs another
          // newPlot that tears the listeners back off, so we defer wiring
          // them until after that replot.
          if (!wasCollapsed) this.setupListeners()
          requestAnimationFrame(() => {
            const div = this.$refs.plotlyDiv
            if (!div?.data) return
            try {
              if (wasCollapsed) {
                Plotly.newPlot(div, this.chartConfig.data, this.plotLayout(), plotlyConfig)
                  .then(() => this.afterDraw())
                  .catch(handlePlotError)
                this.setupListeners()
              } else {
                Plotly.Plots.resize(div)
                  .then(() => this.fitToWidth())
                  .catch(e => console.warn('[PlotlyChart] post-mount resize failed:', e?.message || e))
              }
            } catch (e) {
              // Surface but don't crash: the common cause is unmount mid-RAF.
              console.warn('[PlotlyChart] post-mount resize/replot failed:', e?.message || e)
            }
          })
        }
      } catch (error) {
        console.error('Error rendering chart:', error)
        this.renderError = error?.message || 'Unable to render chart'
        trackChartError(error, this.chartConfig)
      } finally {
        // If a re-render was requested mid-flight (filter change races with the
        // current render), honor it now so the chart reflects the latest data
        // instead of staying stuck on the previous frame.
        this.$nextTick(() => {
          this.isRendering = false
          if (this.pendingRerender) {
            this.pendingRerender = false
            this.renderChart()
          }
        })
      }
    } else {
      this.isRendering = false
    }
  }

  export default {
    name: 'PlotlyChart',
    components: { ChartScope },
    inject: { cardToolbar: { from: CARD_CHART_TOOLBAR, default: null } },
    props: {
      chartConfig: {
        type: Object,
        required: true,
      },
      show_controls: {
        type: Boolean,
        default: true,
      },
      canEdit: {
        type: Boolean,
        default: false,
      },
      autoHeight: {
        type: Boolean,
        default: false,
      },
      // When set, skips hardcoded dark/light color overrides.
      // Parent controls all colors via chartConfig.layout.
      // Example: { transparent: true } skips bg + color overrides
      themeOverride: {
        type: Object,
        default: null,
      },
    },
    emits: ['edit-chart', 'legend-change', 'point-click'],
    data() {
      return {
        userStore: useUserStore(),
        fullscreen: false,
        nativeFullscreen: false,
        isZoomed: false,
        isRendering: false, // Guard to prevent recursive renders
        pendingRerender: false, // Set when data changes mid-render; consumed by renderChart's finally
        renderError: null,
        downloadFailed: false,
        // Where files cannot be saved (some MCP hosts), there is no button.
        canSave: canSaveFiles(),
      }
    },
    computed: {
      downloadLabel() {
        return this.downloadFailed ? 'Download failed' : 'Download PNG'
      },
      openExpanded() {
        return !!this.cardToolbar?.openExpanded?.value
      },
      cardToolbarTarget() {
        return this.cardToolbar?.target.value || null
      },
      // The actions sit in the card's header, beside Data and Source.
      hosted() {
        return !!this.cardToolbarTarget && !this.fullscreen
      },
      // Keep the card's toolbar on screen while the reader must be able to
      // leave a zoom, as a native chart's frame does.
      pinCardToolbar() {
        return this.hosted && this.show_controls && this.isZoomed
      },
      outerDivClass() {
        // iOS has no Fullscreen API: paint our own fixed overlay so the chart
        // can still expand. Native fullscreen is handled by the :fullscreen CSS.
        if (this.fullscreen && !this.nativeFullscreen) {
          return 'group fixed inset-0 z-[70] overflow-auto bg-white dark:bg-gray-900'
        }
        return this.themeOverride ? 'group relative' : 'group relative rounded-xl bg-white dark:bg-gray-900'
      },
    },
    watch: {
      openExpanded(open, previous) {
        if (open) this.fullscreen = true
        else if (previous && this.fullscreen) this.toggleFullScreen()
      },
      pinCardToolbar(pinned) {
        this.cardToolbar.pinned.value = pinned
      },
      // Theme toggle uses Plotly.relayout (color delta only) instead of a full
      // renderChart: on a 40+-chart dashboard this is the difference between
      // ~750ms and ~55ms. Initial colors are written by renderChart on mount;
      // the watcher only handles post-mount light↔dark flips.
      'userStore.isDarkMode': {
        handler(isDark) {
          const div = this.$refs.plotlyDiv
          if (!div || !div.data || !div.layout) return
          // Lifted text lives in the traces too, which relayout cannot reach.
          if (this._liftedText?.length || (isDark && darkTextToLift(this.chartConfig).length)) {
            this.renderChart()
            return
          }
          try {
            Plotly.relayout(div, this.themeLayoutPatch(isDark))
          } catch (e) {
            console.warn('PlotlyChart: theme relayout failed', e)
          }
        },
      },
      // when we exit document fullscreen mode, we need to update the chart
      fullscreen: function () {
        if (!document.fullscreenElement && !this.isRendering) {
          this.renderChart()
        }
        // The actions move between the card header and this chart's root.
        this.$nextTick(() => {
          if (this.fullscreen) this.$refs.outerDiv?.focus({ preventScroll: true })
          else this.$refs.fullscreenButton?.focus()
        })
      },
      'chartConfig.data': {
        handler() {
          const hasContent = this.chartConfig?.data?.length > 0 || this.chartConfig?.layout?.annotations?.length > 0
          if (!hasContent) {
            // Previous render left DOM content: clear it so the chart reflects
            // the new empty state instead of showing stale data, and with it any zoom.
            this.isZoomed = false
            this._drawnAxes = null
            if (this.$refs.plotlyDiv?.data) Plotly.purge(this.$refs.plotlyDiv)
            return
          }
          if (this.isRendering) {
            this.pendingRerender = true
          } else {
            this.renderChart()
          }
        },
      },
    },
    mounted() {
      // A link opens our in-page viewer without requiring a browser gesture.
      if (this.openExpanded) this.fullscreen = true
      // The chart's box before Plotly has loaded, so the card does not grow
      // (and a frame sized to it does not jump) when the chart draws.
      const drawable = this.chartConfig?.data?.length > 0 || this.chartConfig?.layout?.annotations?.length > 0
      if (drawable && !this.autoHeight) this.$refs.plotlyDiv.style.height = `${this.cardHeight()}px`
      this.renderChart()

      // Re-lay out the chart when its container changes size (a sidebar, a
      // window, the frame an MCP host gives it). At once, in the observer's
      // callback, so the chart is redrawn before the next paint rather than
      // shown cut off at its old width: a frame scrolled out of view is not
      // rendered and observes nothing until it scrolls back, and then must not
      // paint the old layout first. A run of changes (a window drag resizing every
      // chart on a dashboard) lays out once at its start and once when it settles.
      const SETTLE_MS = 150
      let last = 0
      this._resizeTrailing = null
      let size = ''
      this._resizeObserver = new ResizeObserver(entries => {
        const { width, height } = entries[entries.length - 1].contentRect
        // Hidden (an inactive tab) or unchanged: nothing to lay out.
        if (width < 50 || `${width}x${height}` === size) return
        size = `${width}x${height}`
        clearTimeout(this._resizeTrailing)
        const quiet = Date.now() - last > SETTLE_MS
        last = Date.now()
        if (quiet) {
          this.fitToBox()
          return
        }
        this._resizeTrailing = setTimeout(() => this.fitToBox(), SETTLE_MS)
      })
      if (this.$refs.outerDiv) {
        this._resizeObserver.observe(this.$refs.outerDiv)
      }
      document.addEventListener('fullscreenchange', this.onFullscreenChange)
      document.addEventListener('keydown', this.onViewerEscape)
      // The server-side PDF render fires dot:print-redraw after print media
      // reveals hidden tab panels, then waits for the async newPlot to settle.
      // (We don't hook native beforeprint: ⌘P wouldn't wait for newPlot and
      // could capture a half-drawn chart.)
      this._onPrintRedraw = () => this.redrawForPrint()
      window.addEventListener('dot:print-redraw', this._onPrintRedraw)
    },
    beforeUnmount() {
      // The card outlives this chart (an empty or failed result replaces it).
      if (this.pinCardToolbar) this.cardToolbar.pinned.value = false
      clearTimeout(this._downloadTimer)
      clearTimeout(this._resizeTrailing)
      if (this._resizeObserver) {
        this._resizeObserver.disconnect()
      }
      // Plotly keeps the figure on the div, and a responsive chart's window resize
      // handler holds it, until purged: without this an unmounted chart never frees.
      const div = this.$refs.plotlyDiv
      if (Plotly && div?.data) Plotly.purge(div)
      document.removeEventListener('fullscreenchange', this.onFullscreenChange)
      document.removeEventListener('keydown', this.onViewerEscape)
      if (this._onPrintRedraw) {
        window.removeEventListener('dot:print-redraw', this._onPrintRedraw)
      }
    },
    methods: {
      trapFullscreenFocus,
      onViewerEscape(event) {
        if (
          event.key === 'Escape' &&
          !event.defaultPrevented &&
          this.fullscreen &&
          !document.querySelector('[data-dismissable-layer]:not([data-state="closed"])')
        )
          this.toggleFullScreen()
      },
      /** A new figure: remember its own tick density, forget what earlier fits wrote. */
      prepareWidthFit() {
        const layout = this.chartConfig.layout
        if (this._fitLayout === layout) return
        this._fitLayout = layout
        // The fit for this width ('yaxis.ticktext': [...]). It lives here and in
        // the drawn layout, never in chartConfig: a caller that copies the figure
        // (the edit modal, a wider surface) must get the labels as written.
        this._fit = {}
        this._ownNticks = Object.fromEntries(
          Object.entries(layout)
            .filter(([key, axis]) => /^xaxis\d*$/.test(key) && axis?.nticks)
            .map(([key, axis]) => [key, axis.nticks])
        )
      },
      /** The axes whose category labels the current fit rewrote. */
      fittedAxes() {
        const paths = Object.keys(this._fit || {}).filter(path => path.endsWith('.ticktext'))
        return new Set(paths.map(path => path.split('.')[0]))
      },
      /** The layout handed to Plotly: the figure's, with this width's fit on a copy
       *  of each axis, the margin and the legend, so neither the fit nor Plotly's
       *  own relayouts reach it. */
      plotLayout() {
        const layout = { ...this.chartConfig.layout }
        for (const key of Object.keys(layout)) {
          if (/^([xy]axis\d*|margin|legend)$/.test(key) && layout[key]) layout[key] = { ...layout[key] }
        }
        return applyLayoutPatch(layout, { ...matchedAxisAutorangePatch(layout), ...(this._fit || {}) })
      },
      /** Keep the parts of `patch` that change the fit; relayout the drawn chart
       *  with them when `drawn`, else they apply at the next draw. */
      applyFitPatch(patch, drawn = false) {
        const changed = Object.fromEntries(
          Object.entries(patch).filter(([path, value]) =>
            value === null ? path in this._fit : JSON.stringify(this._fit[path]) !== JSON.stringify(value)
          )
        )
        if (!Object.keys(changed).length) return null
        for (const [path, value] of Object.entries(changed)) {
          if (value === null) delete this._fit[path]
          else this._fit[path] = value
        }
        return drawn ? Plotly.relayout(this.$refs.plotlyDiv, changed) : null
      },
      /** Plotly.Plots.resize without its 100 ms timer: the drawn chart takes its
       *  box's size now, then its labels fit the new width. */
      fitToBox() {
        const div = this.$refs.plotlyDiv
        if (!div?.data || !div.layout || (div.layout.width && div.layout.height)) return
        delete div.layout.width
        delete div.layout.height
        try {
          Plotly.relayout(div, { autosize: true })
            .then(() => this.fitToWidth())
            .catch(() => {})
        } catch (e) {
          // Unmounted mid-resize: nothing left to lay out.
          console.warn('[PlotlyChart] resize failed:', e?.message || e)
        }
      },
      /** A draw puts each axis at the figure's own range; a zoom is measured from there. */
      rememberDrawnAxes() {
        this._drawnAxes = drawnAxes(this.$refs.plotlyDiv?._fullLayout)
        this._drawnViews = drawnViews(this.$refs.plotlyDiv?._fullLayout)
        this._currentViews = JSON.parse(JSON.stringify(this._drawnViews))
        this.isZoomed = false
      },
      /** After a draw: remember its ranges, then fit the labels to the width. */
      afterDraw() {
        this.rememberDrawnAxes()
        return this.fitToWidth()
      },
      /** Fit the drawn chart to its width: category labels, tick density (the
       *  figure's own tick list on an axis it keeps straight), then a legend above
       *  the plot kept off the title. Each step changes what another measured (a
       *  moved legend shortens the axis the labels were fitted to), so the steps
       *  run again until a pass changes nothing. */
      async fitToWidth() {
        const div = this.$refs.plotlyDiv
        if (!div?._fullLayout || this._fitLayout !== this.chartConfig.layout) return
        const { width, height } = div._fullLayout
        if (!(width >= 50)) return
        try {
          for (let pass = 0; pass < FIT_PASSES; pass++) {
            const drawn = Object.fromEntries(
              Object.entries(div._fullLayout)
                .filter(([key, axis]) => /^yaxis\d*$/.test(key) && axis?.type)
                .map(([key, axis]) => [key, { type: axis.type, length: axis._length }])
            )
            const labels = categoryLabelPatch(this.chartConfig, width, height, measureText, this.fittedAxes(), drawn)
            const relaid = [
              await this.applyFitPatch(labels, true),
              await this.applyFitPatch(tickDensityPatch(div._fullLayout, measureText, this._ownNticks), true),
              await this.applyFitPatch(tickListPatch(div._fullLayout, this.chartConfig.layout, measureText), true),
              await this.applyFitPatch(this.topLegendFit(div, height), true),
            ]
            if (!relaid.some(Boolean)) break
          }
          this.hideIllegibleLabels()
        } catch (e) {
          // Unmounted mid-fit, or a relayout Plotly rejected: the chart still stands.
          console.warn('[PlotlyChart] fit to width failed:', e?.message || e)
        }
      },
      /** The patch keeping a legend drawn above the plot off the title, measured
       *  on the drawn chart. Answer cards only: an app card's page sets its margins. */
      topLegendFit(div, height) {
        if (!this.show_controls || this.themeOverride) return {}
        const full = div._fullLayout
        const title = div.querySelector('.infolayer .g-gtitle')?.getBBox?.()
        // Where Plotly put a legend the figure does not place itself (a rangeslider
        // anchors it above the plot), read while no fit has moved it.
        if (!('legend.y' in this._fit)) this._ownLegend = { anchor: full.legend?.yanchor, y: full.legend?.y }
        const sizes = {
          height,
          bottom: full._size.b,
          legendHeight: (full.showlegend && full.legend?._effHeight) || 0,
          titleBottom: title ? title.y + title.height : 0,
          legendAnchor: this._ownLegend.anchor,
          legendY: this._ownLegend.y,
        }
        return topLegendPatch(this.chartConfig, sizes, 'margin.t' in this._fit)
      },
      renderChart,
      // The server PDF reveals hidden tab panels before printing; a chart that
      // mounted collapsed there has line/area paths drawn at 0-extent that
      // resize won't reliably recreate. Re-newPlot it at its now-visible size
      // so the PDF shows the chart, not a blank card. No-op for charts that
      // mounted visible or are still collapsed.
      redrawForPrint() {
        if (!this._mountedCollapsed) return
        const div = this.$refs.plotlyDiv
        if (!div || !div.data) return
        const rect = div.getBoundingClientRect()
        if (rect.width < 50 || rect.height < 50) return
        try {
          Plotly.newPlot(div, this.chartConfig.data, this.plotLayout(), {
            displayModeBar: false,
            responsive: true,
          }).then(() => this.afterDraw())
          // newPlot drops the listeners along with the old plot.
          this.setupListeners()
          // Recovered at full size, so don't replot again on later reveals.
          this._mountedCollapsed = false
        } catch (e) {
          console.warn('[PlotlyChart] print redraw failed:', e?.message || e)
        }
      },
      // Color-only delta passed to Plotly.relayout for theme toggles.
      // Mirrors the dark/light blocks in renderChart so the toggle stays in sync.
      // yaxis2 keys are emitted conditionally: relayout-ing them on a chart
      // without a secondary axis would either be a no-op or, worse, instantiate
      // a phantom axis on the next render.
      themeLayoutPatch(isDark) {
        if (this.themeOverride) return {}
        const isMobile = window.innerWidth < 768
        const tickFontSize = isMobile ? 9 : undefined
        const axisTitleFontSize = isMobile ? 10 : undefined
        const layout = this.chartConfig?.layout
        const hasXAxisTitle = !!layout?.xaxis?.title
        const hasYAxisTitle = !!layout?.yaxis?.title
        const hasYAxis2 = !!layout?.yaxis2
        const hasYAxis2Title = !!layout?.yaxis2?.title
        if (isDark) {
          return {
            plot_bgcolor: darkPaper(),
            paper_bgcolor: darkPaper(),
            'template.layout.font.color': '#fff',
            'xaxis.tickcolor': darkPaper(),
            'yaxis.tickcolor': darkPaper(),
            'xaxis.gridcolor': tintNeutral('#292524'),
            'yaxis.gridcolor': tintNeutral('#292524'),
            'xaxis.zerolinecolor': tintNeutral('#44403C'),
            'yaxis.zerolinecolor': tintNeutral('#44403C'),
            'xaxis.tickfont': { color: tintNeutral('#A8A29E'), ...(tickFontSize && { size: tickFontSize }) },
            'yaxis.tickfont': { color: tintNeutral('#A8A29E'), ...(tickFontSize && { size: tickFontSize }) },
            ...(hasXAxisTitle && {
              'xaxis.title.font': {
                color: tintNeutral('#78716C'),
                ...(axisTitleFontSize && { size: axisTitleFontSize }),
              },
            }),
            ...(hasYAxisTitle && {
              'yaxis.title.font': {
                color: tintNeutral('#78716C'),
                ...(axisTitleFontSize && { size: axisTitleFontSize }),
              },
            }),
            ...(hasYAxis2 && {
              'yaxis2.gridcolor': 'rgba(0,0,0,0)',
              'yaxis2.zerolinecolor': tintNeutral('#44403C'),
              'yaxis2.tickfont': { color: tintNeutral('#A8A29E'), ...(tickFontSize && { size: tickFontSize }) },
            }),
            ...(hasYAxis2Title && {
              'yaxis2.title.font': {
                color: tintNeutral('#78716C'),
                ...(axisTitleFontSize && { size: axisTitleFontSize }),
              },
            }),
          }
        }
        return {
          plot_bgcolor: '#fff',
          paper_bgcolor: '#fff',
          'template.layout.font.color': tintNeutral('#2D2319'),
          'xaxis.tickcolor': tintNeutral('#E9E5E1'),
          'yaxis.tickcolor': tintNeutral('#E9E5E1'),
          'xaxis.gridcolor': tintNeutral('#E9E5E1'),
          'yaxis.gridcolor': tintNeutral('#E9E5E1'),
          'xaxis.zerolinecolor': tintNeutral('#D6D3CE'),
          'yaxis.zerolinecolor': tintNeutral('#D6D3CE'),
          'xaxis.tickfont': { color: tintNeutral('#57534E'), ...(tickFontSize && { size: tickFontSize }) },
          'yaxis.tickfont': { color: tintNeutral('#57534E'), ...(tickFontSize && { size: tickFontSize }) },
          ...(hasXAxisTitle && {
            'xaxis.title.font': {
              color: tintNeutral('#78716C'),
              ...(axisTitleFontSize && { size: axisTitleFontSize }),
            },
          }),
          ...(hasYAxisTitle && {
            'yaxis.title.font': {
              color: tintNeutral('#78716C'),
              ...(axisTitleFontSize && { size: axisTitleFontSize }),
            },
          }),
          ...(hasYAxis2 && {
            'yaxis2.gridcolor': 'rgba(0,0,0,0)',
            'yaxis2.zerolinecolor': tintNeutral('#D6D3CE'),
            'yaxis2.tickfont': { color: tintNeutral('#57534E'), ...(tickFontSize && { size: tickFontSize }) },
          }),
          ...(hasYAxis2Title && {
            'yaxis2.title.font': {
              color: tintNeutral('#78716C'),
              ...(axisTitleFontSize && { size: axisTitleFontSize }),
            },
          }),
        }
      },
      /** The height of a chart drawn in a card (not fullscreen, not sized by its
       *  container): known before Plotly loads, so the card can hold it. */
      cardHeight() {
        return chartCardHeight(this.chartConfig, { showControls: this.show_controls })
      },
      openEditModal() {
        this.$emit('edit-chart')
      },
      // Client-side PNG export matching the high-DPI scale used for the Slack render.
      // It saves as a native chart's does (saveFile): through a framed app's
      // host, under the same name. A failure that broke something is tracked:
      // a button that silently does nothing arrives as an unreproducible ticket.
      async downloadPng() {
        const plotDiv = this.$refs.plotlyDiv
        let saved = false
        try {
          // Clicked while Plotly is still loading, or on a figure with nothing to draw.
          if (!plotDiv?.data) throw new Error('Chart PNG requested before the chart was drawn')
          const png = await Plotly.toImage(plotDiv, {
            format: 'png',
            scale: 2,
            width: plotDiv.offsetWidth || 800,
            height: plotDiv.offsetHeight || 450,
            imageDataOnly: true,
          })
          const blob = new Blob([Uint8Array.from(atob(png), char => char.charCodeAt(0))], { type: 'image/png' })
          // A share link's host may refuse it: the click's activation ran out.
          saved = await saveFile(blob, `${chartFileStem(this.fileTitle())}.png`)
        } catch (error) {
          trackChartError(error, this.chartConfig, 'PlotlyChart', 'download_png')
        }
        // Said on the button for a moment, as a native chart's and a table's
        // are: a framed app (share link, embed, MCP view) shows no toasts.
        this.downloadFailed = !saved
        clearTimeout(this._downloadTimer)
        if (!saved) this._downloadTimer = setTimeout(() => (this.downloadFailed = false), 2500)
      },
      /** The words a PNG is named after, the title a native chart reads: the
       *  figure's heading without its subtitle (a <br> starts one), or, where
       *  the figure gave its heading to an app card, the card's. renderChart
       *  leaves an untitled figure a title object with no text. */
      fileTitle() {
        const title = this.chartConfig?.layout?.title
        const [heading] = String((typeof title === 'string' ? title : title?.text) ?? '').split(/<br\s*\/?\s*>/i)
        return heading.trim() ? heading : this.cardToolbar?.title?.value
      },
      toggleFullScreen() {
        if (this.fullscreen) {
          const wasNative = this.nativeFullscreen
          this.fullscreen = false
          this.nativeFullscreen = false
          // Native exit settles after the `fullscreen` watcher already ran (the
          // element is still fullscreen at flip time), so re-render here.
          exitNativeFullscreen()
            .then(() => {
              if (wasNative) this.renderChart()
              this.$nextTick(() => this.$refs.fullscreenButton?.focus())
            })
            .catch(() => {})
          return
        }
        // Flag flip triggers the `fullscreen` watcher → renderChart, which sizes
        // the chart to the viewport. That covers the iOS CSS-fallback path.
        this.fullscreen = true
        const el = this.$refs.outerDiv
        if (supportsNativeFullscreen(el)) {
          enterNativeFullscreen(el)
            .then(() => {
              this.nativeFullscreen = true
              this.renderChart()
            })
            .catch(() => {
              this.nativeFullscreen = false
            })
        }
      },
      onFullscreenChange() {
        const active = document.fullscreenElement === this.$refs.outerDiv
        // Only react when this chart is the one driving native fullscreen, so a
        // sibling's exit can't clobber our CSS fallback overlay.
        if (!this.nativeFullscreen && !active) return
        this.fullscreen = active
        this.nativeFullscreen = active
      },
      /** After any redraw (legend toggle, zoom, relayout) Plotly draws every value
       *  label again: hide again the ones too small to read, or said twice. */
      hideIllegibleLabels() {
        const div = this.$refs.plotlyDiv
        hidePartialBarLabels(div)
        hideRepeatedBarLabels(div)
        hideUnreadableHeatmapText(div)
      },
      /** newPlot purges listeners, so every newPlot wires them again. */
      setupListeners() {
        this.setupZoomListener()
        this.setupLegendListener()
        this.$refs.plotlyDiv.on('plotly_afterplot', () => this.hideIllegibleLabels())
        this.$refs.plotlyDiv.on('plotly_click', eventData => {
          const pt = eventData?.points?.[0]
          if (!pt) return
          this.$emit('point-click', {
            x: pt.x ?? pt.label ?? null,
            y: pt.y ?? pt.value ?? null,
            label: pt.label ?? pt.x ?? null,
            series: pt.data?.name ?? null,
            index: typeof pt.pointIndex === 'number' ? pt.pointIndex : null,
          })
        })
      },
      setupZoomListener() {
        // Read the zoom from the axes, not from the update's keys: a double-click
        // on one axis's labels resets that axis only, and a double-click on a
        // chart drawn at fixed ranges may autorange it away from them.
        this.$refs.plotlyDiv.on('plotly_relayout', update => this.syncZoom(update))
      },
      /** Zoomed while any axis is off the range the figure was drawn at. */
      syncZoom(update = {}) {
        const fullLayout = this.$refs.plotlyDiv?._fullLayout
        if (!fullLayout || !this._drawnAxes) return
        // A scale toggle (the app's Linear / Log buttons) redraws an unzoomed
        // axis in new units: that is the figure's own view on the new scale.
        const rescaled = Object.keys(this._drawnAxes).filter(key => `${key}.type` in update)
        if (rescaled.length && !this.isZoomed) {
          const axes = drawnAxes(fullLayout)
          for (const key of rescaled) if (axes[key]) this._drawnAxes[key] = axes[key]
        }
        // WebGL camera gestures emit their view without updating _fullLayout.
        // Read the event itself, including partial map/camera path updates.
        for (const path of Object.keys(this._drawnViews || {})) {
          for (const [key, value] of Object.entries(update)) {
            if (key === path) this._currentViews[path] = JSON.parse(JSON.stringify(value))
            else if (key.startsWith(path + '.')) {
              const parts = key.slice(path.length + 1).split('.')
              const target = parts
                .slice(0, -1)
                .reduce((node, part) => node[part] || (node[part] = {}), this._currentViews[path])
              target[parts.at(-1)] = value
            }
          }
        }
        const viewChanged = Object.entries(this._drawnViews || {}).some(
          ([key, value]) => !sameView(this._currentViews[key], value)
        )
        this.isZoomed =
          viewChanged || Object.entries(this._drawnAxes).some(([key, drawn]) => !atDrawnRange(fullLayout[key], drawn))
      },
      setupLegendListener() {
        const plotDiv = this.$refs.plotlyDiv
        // plotly_restyle fires after Plotly applies the change (incl. legend
        // toggles). plotly_legendclick fires before, and reading visibility then
        // returns the pre-toggle state, so we rely on restyle instead.
        plotDiv.on('plotly_restyle', () => {
          const visibleNames = (plotDiv.data || [])
            .filter(t => t.visible !== 'legendonly' && t.visible !== false)
            .map(t => t.name)
          this.$emit('legend-change', visibleNames)
        })
      },
      /** Back to the figure as drawn: a range it fixed (a percentage axis at 0 to
       *  100) comes back as it was, not as the data's extent. */
      resetZoom() {
        this.isZoomed = false
        const div = this.$refs.plotlyDiv
        if (!div?.data || !this._drawnAxes) return
        const update = JSON.parse(JSON.stringify(this._drawnViews || {}))
        for (const [key, drawn] of Object.entries(this._drawnAxes)) {
          // A range in another scale's units would be read in this one's.
          if (drawn.autorange || div._fullLayout?.[key]?.type !== drawn.type) {
            update[`${key}.autorange`] = drawn.autorange || true
          } else {
            // A copy: Plotly edits the range it holds in place on the next pan.
            update[`${key}.range`] = [...drawn.range]
          }
        }
        Plotly.relayout(div, update)
      },
    },
  }
</script>

<style>
  /* Browser fullscreen paints a black backdrop by default; paint the chart container's
     background through the backdrop so fullscreen matches the dashboard theme. */
  [data-test='chart-container']:fullscreen {
    background: hsl(var(--background, 0 0% 100%)) !important;
  }
  [data-test='chart-container']:fullscreen::backdrop {
    background: hsl(var(--background, 0 0% 100%));
  }
</style>

<style scoped>
  /* The tone a native chart's failed download takes (ChartFrame), above the
     icon button's own colours, dark and hover included. */
  .dt-icon-btn.plotly-chart-tool--failed,
  .dt-icon-btn.plotly-chart-tool--failed:hover {
    color: color-mix(in srgb, hsl(0 70% 50%) 72%, hsl(var(--foreground, 24 10% 10%)) 28%);
  }
</style>
