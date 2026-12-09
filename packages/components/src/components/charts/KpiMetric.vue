<template>
  <div
    ref="kpiBox"
    class="dot-kpi-native"
    :style="series?.color ? { '--spark-color': series.color } : null"
    :class="{ 'dot-kpi-mini': compact }"
    @vue:mounted="observeKpiWidth"
  >
    <!-- A tile whose trend is still on its way stands at the trend's height already, so the
         row does not grow when the trend's rows land after the number's. -->
    <div v-if="series || trendPending" class="dot-kpi-sparklayout">
      <div class="dot-kpi-sparktext">
        <KpiReading
          ref="readingRef"
          :value="reading"
          :delta="delta"
          :share="share"
          :value-class="valueClass"
          :value-style="valueStyle"
          :fit="fit"
          :compact="compact"
          v-bind="drillAttrs"
          @overflow="$emit('overflow')"
        />
        <div v-if="target" class="dot-kpi-target" :aria-label="target.aria">
          <span class="dot-kpi-target-text">
            <span class="dot-kpi-target-pct">{{ target.pctText }}</span>
            <span class="dot-kpi-target-label">{{ target.labelText }}</span>
          </span>
        </div>
      </div>
      <div
        v-if="series"
        ref="sparkWrap"
        class="dot-kpi-chartwrap"
        :class="{ 'dot-spark-hover-right': sparkHover && kpiSpark && sparkHover.x > kpiSpark.w * 0.82 }"
        :style="{ height: `${sparkHeight}px` }"
        role="group"
        aria-roledescription="trend chart"
        :aria-label="`${name} trend. Arrow keys explore periods`"
        tabindex="0"
        @pointermove="onSparkMove"
        @pointerdown="onSparkDown"
        @pointerup="onSparkUp"
        @pointerleave="onSparkLeave"
        @pointercancel="onSparkCancel"
        @focus="onSparkFocus"
        @blur="onSparkBlur"
        @keydown="onSparkKey"
        @vue:mounted="observeKpiWidth"
      >
        <span class="sr-only" aria-live="polite">{{ sparkAnnouncement }}</span>
        <svg
          v-if="kpiSpark"
          class="dot-kpi-sparksvg"
          :viewBox="`0 0 ${kpiSpark.w} ${kpiSpark.height}`"
          aria-hidden="true"
        >
          <line
            v-for="(b, i) in kpiSpark.bounds"
            :key="`b${i}`"
            class="dot-spark-grid"
            x1="0"
            :y1="b.y"
            :x2="kpiSpark.w"
            :y2="b.y"
          />
          <line
            v-if="kpiSpark.zeroY != null"
            class="dot-spark-zero"
            x1="0"
            :y1="kpiSpark.zeroY"
            :x2="kpiSpark.w"
            :y2="kpiSpark.zeroY"
          />
          <line
            v-if="kpiSpark.targetY != null"
            class="dot-spark-target"
            x1="0"
            :y1="kpiSpark.targetY"
            :x2="kpiSpark.w"
            :y2="kpiSpark.targetY"
          />
          <defs v-if="sparkNegStops">
            <linearGradient :id="sparkGradId" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" :y2="kpiSpark.height">
              <stop offset="0" stop-color="hsl(var(--primary, 36 92% 47%))" />
              <stop :offset="sparkNegStops.zTop" stop-color="hsl(var(--primary, 36 92% 47%))" />
              <stop :offset="sparkNegStops.zBottom" stop-color="hsl(var(--destructive, 0 84% 60%))" />
              <stop offset="1" stop-color="hsl(var(--destructive, 0 84% 60%))" />
            </linearGradient>
          </defs>
          <path v-if="kpiSpark.comparePath" class="dot-spark-compare" :d="kpiSpark.comparePath" />
          <path class="dot-spark-line" :d="kpiSpark.path" :style="sparkLineStyle" />
          <template v-if="sparkCursor">
            <g class="dot-spark-cursor-g" :style="{ transform: `translateX(${sparkCursor.x}px)` }">
              <line class="dot-spark-cursor" x1="0" y1="0" x2="0" :y2="kpiSpark.height" />
            </g>
            <circle
              v-if="sparkCursor.prevY != null"
              class="dot-spark-dot-compare"
              :cx="sparkCursor.x"
              :cy="sparkCursor.prevY"
              r="3"
            />
            <circle
              class="dot-spark-dot-main"
              :cx="sparkCursor.x"
              :cy="sparkCursor.y"
              r="3.5"
              :style="sparkCursor.neg && !series?.color ? sparkNegFill : null"
            />
          </template>
          <circle
            v-else
            class="dot-spark-latest-dot"
            :cx="kpiSpark.latest.x"
            :cy="kpiSpark.latest.y"
            :r="compact ? 2.5 : 3"
            :style="sparkLatestNeg ? sparkNegFill : null"
          />
        </svg>
        <template v-if="kpiSpark">
          <span v-if="target && !compact" class="dot-spark-target-label" :style="{ top: `${kpiSpark.targetY}px` }">
            Target {{ target.formattedGoal }}
          </span>
          <span
            v-for="(b, i) in kpiSpark.bounds"
            :key="`bl${i}`"
            class="dot-spark-bound"
            :class="[`dot-spark-bound-${b.kind}`, { 'dot-spark-bound-below': b.labelBelow }]"
            :style="{ top: `${b.y}px` }"
          >
            {{ b.text }}
          </span>
          <span
            v-for="(t, i) in kpiSpark.ticks"
            :key="`t${i}`"
            class="dot-spark-tick"
            :style="{
              left: `${t.x}px`,
              transform: t.align === 'start' ? 'none' : t.align === 'end' ? 'translateX(-100%)' : 'translateX(-50%)',
            }"
          >
            {{ t.text }}
          </span>
        </template>
        <div v-if="sparkHover" class="dot-spark-tip" :style="sparkTipStyle">
          <div class="dot-spark-tip-period">{{ sparkHover.period }}</div>
          <div class="dot-spark-tip-row">
            <svg class="dot-spark-tip-swatch" width="14" height="4" viewBox="0 0 14 4" aria-hidden="true">
              <line class="dot-spark-tip-stroke-main" x1="1" y1="2" x2="13" y2="2" />
            </svg>
            <span class="dot-spark-tip-name">{{ label }}</span>
            <span class="dot-spark-tip-val">{{ sparkHover.cur }}</span>
          </div>
          <div v-if="sparkHover.prev != null" class="dot-spark-tip-row">
            <svg class="dot-spark-tip-swatch" width="14" height="4" viewBox="0 0 14 4" aria-hidden="true">
              <line class="dot-spark-tip-stroke-compare" x1="1" y1="2" x2="13" y2="2" />
            </svg>
            <span class="dot-spark-tip-name">{{ compareLabel }}</span>
            <span class="dot-spark-tip-val">{{ sparkHover.prev }}</span>
          </div>
          <div v-if="sparkHover.pct" class="dot-spark-tip-row dot-spark-tip-change">
            <span class="dot-spark-tip-name">vs {{ compareLabel }}</span>
            <span class="dot-spark-tip-val" :style="sparkHover.pctStyle">{{ sparkHover.pct }}</span>
          </div>
          <div v-if="target" class="dot-spark-tip-row dot-spark-tip-change">
            <span class="dot-spark-tip-name">Target {{ target.formattedGoal }}</span>
            <span class="dot-spark-tip-val">{{ sparkHover.targetPct }}</span>
          </div>
        </div>
        <div v-if="sparkSyncPoint" class="dot-spark-sync-val" :style="sparkSyncValStyle">
          {{ sparkSyncPoint.val }}
        </div>
      </div>
      <div v-else class="dot-kpi-chartwrap" :style="{ height: `${sparkHeight}px` }" aria-hidden="true" />
    </div>
    <template v-else>
      <KpiReading
        ref="readingRef"
        :value="reading"
        :delta="delta"
        :share="share"
        :value-class="valueClass"
        :value-style="valueStyle"
        :fit="fit"
        :compact="compact"
        v-bind="drillAttrs"
        @overflow="$emit('overflow')"
      />
      <div v-if="target" class="dot-kpi-target">
        <div
          class="dot-kpi-target-track"
          role="progressbar"
          aria-valuemin="0"
          aria-valuemax="100"
          :aria-valuenow="target.ariaNow"
          :aria-label="target.aria"
        >
          <div
            class="dot-kpi-target-fill"
            :class="{ 'dot-kpi-target-fill-over': target.over }"
            :style="{ width: target.fillPct + '%' }"
          ></div>
        </div>
        <span class="dot-kpi-target-text">
          <span class="dot-kpi-target-pct">{{ target.pctText }}</span>
          <span class="dot-kpi-target-label">{{ target.labelText }}</span>
        </span>
      </div>
    </template>
    <component
      :is="detailComponent"
      v-if="drill && detail && detailComponent"
      :extension="drill.extension"
      :point="drill.point"
      :name="name"
      :theme-style="detail.themeStyle"
      :dark="detail.dark"
      @close="closeDrill"
    />
    <!-- What the reading opens, on hover and on keyboard focus: the card a bar's drill shows.
         It is part of the button it names: the pointer may cross to it, and a click on it opens. -->
    <Transition name="dot-tip" type="transition">
      <component
        :is="hintComponent"
        v-if="drill && drillHint && !detail && hintComponent"
        v-bind="drillHint"
        :sides="DRILL_HINT_SIDES"
        clickable
        @click="openDrillFromHint"
        @pointerenter="onHintEnter"
        @pointerleave="onHintLeave"
      >
        <div class="dot-tip-hint">
          <span>{{ drill.label }}</span>
          <span aria-hidden="true">→</span>
        </div>
      </component>
    </Transition>
  </div>
</template>
<script setup>
  import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
  import KpiReading from './KpiReading.vue'
  import { fmtNum } from '@/utils/kpiFormat'
  import { formatPeriod } from './format'
  import { useChartTypography } from './chartTypography'
  import { nextChartId } from './chartContext'
  import { buildSpark, periodText } from './kpiSparkLayout'
  import { sparkHoverSync, publishSparkHover, clearSparkHover } from '@/composables/sparkHoverSync'
  import { isTouch, useTouchReading } from './chartPointer'
  import { stepKey, dismissKey, actionKey } from './chartKeys'
  import { chartDetailTheme } from './chartDetailTheme'
  import { useChartProbe, probeSelection, probeData } from './chartProbe'
  import { useElementSize } from './useElementSize'
  // The svg viewBox is the chart area's real pixel size (via ResizeObserver), so
  // geometry is drawn 1:1: round dots, undistorted curves, trivial hover math.
  const SPARK_HEIGHT_WIDE = 172
  const SPARK_HEIGHT_NARROW = 120
  const SPARK_HEIGHT_MINI = 48
  // The layout is the same at every size (number above chart); width only
  // decides chart height and tick density.
  const SPARK_WIDE_MIN_PX = 560

  const props = defineProps({
    reading: { type: String, required: true },
    delta: { type: Object, default: null },
    valueClass: { type: String, default: 'dot-kpi-value-default' },
    valueStyle: { type: Object, default: null },
    fit: { type: Boolean, default: false },
    target: { type: Object, default: null },
    /** The value as a share of a whole (`share-of`), a line under the change. */
    share: { type: Object, default: null },
    series: { type: Object, default: null },
    formatValue: { type: Function, default: value => String(value) },
    /** The trend's high and low; they read like its axis. Defaults to `formatValue`. */
    formatBound: { type: Function, default: null },
    compact: { type: Boolean, default: false },
    /** The trend's height, where the author set one; otherwise it follows the tile's width. */
    chartHeight: { type: Number, default: null },
    /** The tile has a trend whose rows have not arrived yet: its place is kept meanwhile. */
    trendPending: { type: Boolean, default: false },
    name: { type: String, default: 'KPI' },
    label: { type: String, default: 'Current' },
    compareLabel: { type: String, default: 'Previous' },
    deltaPalette: { type: Object, default: null },
    /** The records behind the number, `{ extension, label, point }` (DotChartCard's
     *  `kpiDrill`): the reading (number, change, share) becomes a button that opens
     *  them. A target and the trend keep their own reading. */
    drill: { type: Object, default: null },
  })
  defineEmits(['overflow'])

  const chartText = useChartTypography()
  const kpiBox = ref(null)
  const sparkWrap = ref(null)
  const kpiWidth = ref(0)
  const sparkChartW = ref(0)
  const sparkHoverIdx = ref(null)
  const sparkGradId = nextChartId('dot-spark-neg')
  // This tile, as the cross-tile hover sync tells its own hover from another's.
  const syncOrigin = Symbol('kpi trend')

  // The reading is the tile's one action when records stand behind it, as a
  // chart's mark is: the same detail dialog, the records in its table.
  const readingRef = ref(null)
  const detail = shallowRef(null)
  // The pointer rests on the reading's hover card (`drillHint`).
  const hintHovered = ref(false)
  // Every app card imports this tile, so the dialog and the hover card are
  // fetched only once the tile has records behind it, and before its click:
  // the click then opens the dialog in the same task, as a chart's mark does
  // (view_app reads the next frame).
  const detailComponent = shallowRef(null)
  const hintComponent = shallowRef(null)
  let detailLoad = null
  function loadDetail() {
    if (!detailLoad)
      detailLoad = Promise.all([import('./ChartTooltipDetail.vue'), import('./ChartTooltip.vue')]).then(
        ([detailModule, hintModule]) => {
          detailComponent.value = detailModule.default
          hintComponent.value = hintModule.default
        },
        error => {
          detailLoad = null // the next click asks again
          throw error
        }
      )
    return detailLoad
  }
  watch(
    () => !!props.drill,
    drillable => drillable && loadDetail(),
    { immediate: true }
  )
  const drillEl = computed(() => (props.drill && readingRef.value?.$el) || null)
  // The button's name replaces the reading's own words, so it says all of them,
  // each once: a change's spoken words already name what it is measured against.
  // What it opens is its description, which its hover card shows the eye.
  const drillName = computed(() =>
    [
      `${props.name}: ${props.reading}`,
      props.delta && (props.delta.aria || [props.delta.changeText, props.delta.labelText].filter(Boolean).join(' ')),
      props.share && `${props.share.pctText} ${props.share.labelText}`,
    ]
      .filter(Boolean)
      .join(', ')
  )
  const verifyInteractions = useChartProbe()
  const drillSize = useElementSize(computed(() => (verifyInteractions.value ? drillEl.value : null)))
  const drillProbe = computed(() =>
    props.drill && verifyInteractions.value
      ? probeData(
          [
            {
              key: String(props.drill.point.selected.key),
              label: `${drillName.value}. ${props.drill.label}`,
              x: drillSize.width.value / 2,
              y: drillSize.height.value / 2,
              context: probeSelection(props.drill.point.selection),
            },
          ],
          true,
          1,
          { kind: 'kpi', hoverable: false }
        )
      : null
  )
  const drillAttrs = computed(() =>
    props.drill
      ? {
          // The number stays washed while the pointer rests on its card.
          class: hintHovered.value ? 'dot-kpi-drill is-hinted' : 'dot-kpi-drill',
          role: 'button',
          tabindex: 0,
          'aria-label': drillName.value,
          'aria-description': props.drill.label,
          'data-dot-probe-points': drillProbe.value,
          onClick: openDrillOnClick,
          onKeydown: onDrillKey,
          onPointerenter: onDrillEnter,
          onPointerleave: onDrillLeave,
          onFocus: onDrillFocus,
          onBlur: onDrillBlur,
        }
      : {}
  )

  // The drill's label, on hover and on keyboard focus, in the card a bar's
  // drill shows it in. The card stands beside the reading where the tile has
  // room, else under it, left-aligned, never over the tile's title and tools:
  // the tile is its frame, reaching down to the bottom of the visible area. A
  // tile too narrow for it lets it stand past its edge (`loose`), under the
  // number rather than on it, but not past the page's: the last tile of a row
  // shifts it back.
  const DRILL_HINT_SIDES = ['right', 'below', 'above', 'left']
  // How long the card waits for a pointer that left the number to reach it:
  // as long as a chart's preview waits for one (ChartInlinePreview).
  const HINT_LEAVE_MS = 220
  const drillHint = shallowRef(null)
  let drillHovered = false
  let drillFocused = false
  let hintLeave = null
  function showDrillHint() {
    // The reading's lines and a target under them, which the card leaves readable.
    const target = kpiBox.value?.querySelector('.dot-kpi-target')
    const lines = [...(drillEl.value?.children || []), ...(target ? [target] : [])].map(line =>
      line.getBoundingClientRect()
    )
    const box = kpiBox.value?.getBoundingClientRect()
    if (!lines.length || !box) return
    const left = Math.min(...lines.map(line => line.left)) - box.left
    const top = Math.min(...lines.map(line => line.top)) - box.top
    const right = Math.max(...lines.map(line => line.right)) - box.left
    const bottom = Math.max(...lines.map(line => line.bottom)) - box.top
    drillHint.value = {
      x: left,
      y: top,
      avoid: { x: left, y: top, w: right - left, h: bottom - top },
      frameWidth: box.width,
      frameHeight: Math.max(box.height, window.innerHeight - box.top),
      loose: { left: 4 - box.left, right: document.documentElement.clientWidth - 4 - box.left },
    }
  }
  function endDrillHint() {
    clearTimeout(hintLeave)
    drillHovered = drillFocused = hintHovered.value = false
    drillHint.value = null
  }
  // The card goes once neither the number nor the card holds the pointer and
  // the number has no keyboard focus: a pointer on its way to a card under the
  // number leaves the number first.
  function leaveDrillHint() {
    clearTimeout(hintLeave)
    hintLeave = setTimeout(() => {
      if (!drillHovered && !hintHovered.value && !drillFocused) drillHint.value = null
    }, HINT_LEAVE_MS)
  }
  function onDrillEnter(event) {
    // A finger has no hover: its tap opens the records.
    if (isTouch(event)) return
    drillHovered = true
    clearTimeout(hintLeave)
    showDrillHint()
  }
  function onDrillLeave() {
    drillHovered = false
    leaveDrillHint()
  }
  function onHintEnter() {
    hintHovered.value = true
    clearTimeout(hintLeave)
  }
  function onHintLeave() {
    hintHovered.value = false
    leaveDrillHint()
  }
  // The dialog gives the focus back to the number as it closes: the ring says
  // where the focus is, and the card that named what the number opens has been read.
  let returning = false
  function onDrillFocus(event) {
    // Keyboard focus, as the ring shows it: the focus a click gives is the click's.
    if (returning || !event.currentTarget.matches(':focus-visible')) return
    drillFocused = true
    showDrillHint()
  }
  function onDrillBlur() {
    drillFocused = false
    if (!drillHovered && !hintHovered.value) drillHint.value = null
  }
  // Escape dismisses the card wherever the focus is (a card shown on hover has
  // none), and takes the key, as a chart's reading does.
  function onHintKey(event) {
    if (dismissKey(event, true)) endDrillHint()
  }
  watch(
    () => !!drillHint.value,
    shown => {
      if (shown) document.addEventListener('keydown', onHintKey, true)
      else document.removeEventListener('keydown', onHintKey, true)
    }
  )
  // A reading that changed width (a filter, a refresh) moves the card with it;
  // a tile whose registration went has nothing left to name.
  watch(
    () => props.reading,
    () => drillHint.value && showDrillHint(),
    { flush: 'post' }
  )
  watch(
    () => !props.drill,
    gone => gone && endDrillHint()
  )

  function openDrill() {
    endDrillHint()
    // The dialog teleports out of the app, so it carries the app's tokens.
    detail.value = chartDetailTheme(drillEl.value)
    if (!detailComponent.value) loadDetail()
  }
  function openDrillOnClick() {
    // A drag that selected the number, to copy it, is no click on the tile.
    if (window.getSelection?.()?.isCollapsed === false) return
    openDrill()
  }
  // A click on the card is a click on the number, which then holds the focus
  // the dialog gives back.
  function openDrillFromHint() {
    drillEl.value?.focus({ preventScroll: true })
    openDrillOnClick()
  }
  function closeDrill() {
    returning = true
    detail.value = null
    nextTick(() => (returning = false))
  }
  function onDrillKey(event) {
    if (event.target !== event.currentTarget || !actionKey(event)) return
    event.preventDefault()
    openDrill()
  }
  // A registration that changed, or a filter that changed what the tile counts,
  // ends the reading as a chart's does (`selectionRevision`).
  watch(
    [() => props.drill?.extension, () => props.drill?.extension?.selectionRevision],
    () => detail.value && closeDrill()
  )

  const sparkHeight = computed(() => {
    if (props.chartHeight > 0) return props.chartHeight
    if (props.compact) return SPARK_HEIGHT_MINI
    return kpiWidth.value >= SPARK_WIDE_MIN_PX ? SPARK_HEIGHT_WIDE : SPARK_HEIGHT_NARROW
  })
  const kpiSpark = computed(() => {
    if (!props.series || sparkChartW.value <= 0) return null
    return buildSpark(props.series, {
      width: sparkChartW.value,
      height: sparkHeight.value,
      wide: kpiWidth.value >= SPARK_WIDE_MIN_PX,
      formatBound: props.formatBound || props.formatValue,
      tick: { font: chartText.value.font.tick, gap: chartText.value.size.tick },
      mini: props.compact,
      target: props.target?.goal ?? null,
    })
  })
  // Sign is meaning: the stretch of the line below zero paints in the
  // destructive red. A crossing series gets a vertical gradient with a
  // small blend band at the baseline; an all-negative series is solid red.
  const sparkNegStops = computed(() => {
    const s = kpiSpark.value
    if (props.series?.color || !s || s.zeroY == null) return null
    const z = s.zeroY / s.height
    const band = Math.min(6 / s.height, Math.min(z, 1 - z))
    return { zTop: Math.max(z - band, 0), zBottom: Math.min(z + band, 1) }
  })
  const sparkNegFill = { fill: 'hsl(var(--destructive, 0 84% 60%))' }
  const sparkLatestNeg = computed(() => {
    const series = props.series
    return Boolean(!series?.color && series && series.points[series.n - 1].y < 0)
  })
  const sparkLineStyle = computed(() => {
    const s = kpiSpark.value
    if (props.series?.color || !s) return null
    if (s.zeroY != null) return { stroke: `url(#${sparkGradId})` }
    if (s.max <= 0 && s.min < 0) return { stroke: sparkNegFill.fill }
    return null
  })
  const sparkHover = computed(() => {
    const s = kpiSpark.value
    const series = props.series
    if (!s || !series || sparkHoverIdx.value == null) return null
    const i = Math.min(Math.max(sparkHoverIdx.value, 0), series.n - 1)
    const pt = s.pts[i]
    const raw = series.points[i]
    let pct = ''
    let pctStyle = null
    if (raw.prev != null && raw.prev !== 0) {
      const d = ((raw.y - raw.prev) / Math.abs(raw.prev)) * 100
      const rounded = Math.abs(d) >= 100 ? Math.round(d) : Math.round(d * 10) / 10
      const dirArrow = d > 0 ? '↑\u2009' : d < 0 ? '↓\u2009' : ''
      pct = `${dirArrow}${Math.abs(rounded)}%`
      const pal = props.deltaPalette
      const color = pal ? (d > 0 ? pal.up : d < 0 ? pal.down : null) : null
      if (color) pctStyle = { color }
    }
    return {
      x: pt.x,
      y: pt.y,
      prevY: pt.prevY,
      neg: raw.y < 0,
      period: raw.period || formatPeriod(periodText(raw.order), s.gran, { full: true }),
      cur: raw.formatted ?? props.formatValue(raw.y),
      prev: raw.prev == null ? null : props.formatValue(raw.prev),
      pct,
      pctStyle,
      targetPct: props.target ? `${fmtNum((raw.y / props.target.goal) * 100, 1)}%` : null,
    }
  })
  // Another tile's hover, mirrored here when the granularity matches and this
  // series contains the same period: cursor + dots only, no tooltip.
  const sparkSyncPoint = computed(() => {
    if (sparkHoverIdx.value != null) return null
    const sync = sparkHoverSync.value
    const s = kpiSpark.value
    const series = props.series
    if (!sync || !s || !series || sync.origin === syncOrigin || sync.gran !== s.gran) return null
    const i = series.points.findIndex(p => String(p.order) === sync.key)
    if (i < 0) return null
    const pt = s.pts[i]
    return {
      x: pt.x,
      y: pt.y,
      prevY: pt.prevY,
      neg: series.points[i].y < 0,
      val: props.formatValue(series.points[i].y),
    }
  })
  const sparkSyncValStyle = computed(() => {
    const p = sparkSyncPoint.value
    const s = kpiSpark.value
    if (!p || !s) return {}
    const left = Math.min(Math.max(p.x, 30), s.w - 30)
    const top = Math.min(p.y, p.prevY ?? p.y) - 8
    return { left: `${left}px`, top: `${top}px` }
  })
  const sparkCursor = computed(() => sparkHover.value || sparkSyncPoint.value)
  const sparkAnnouncement = computed(() => {
    const h = sparkHover.value
    if (!h) return ''
    const parts = [`${h.period}: ${props.label} ${h.cur}`]
    if (h.prev != null) parts.push(`${props.compareLabel} ${h.prev}`)
    if (h.pct) parts.push(`${h.pct.replace('↑', 'up ').replace('↓', 'down ')} vs ${props.compareLabel}`)
    if (h.targetPct) parts.push(`${h.targetPct} of ${props.target.formattedGoal} target`)
    return parts.join(', ')
  })
  const sparkTipStyle = computed(() => {
    const h = sparkHover.value
    const s = kpiSpark.value
    if (!h || !s) return {}
    const hasPrev = h.prev != null
    const estW = props.target ? 200 : hasPrev ? 168 : 132
    const estH = (hasPrev ? (h.pct ? 92 : 66) : 46) + (props.target ? 22 : 0)
    let left = h.x + 14
    if (left + estW > s.w - 2) left = h.x - 14 - estW
    if (left < 2) left = 2
    // Above the higher dot, clamped to the top; never flipped below onto the
    // data, so vertical motion stays a calm glide instead of side-jumps. Mini
    // charts are shorter than the tooltip, so it floats in a fixed lane above.
    const top = props.compact ? -(estH + 8) : Math.max(2, Math.min(h.y, h.prevY ?? h.y) - estH - 14)
    return { left: `${left}px`, top: `${top}px` }
  })
  watch(sparkHover, h => {
    const s = kpiSpark.value
    const series = props.series
    if (h && s && series && sparkHoverIdx.value != null) {
      const i = Math.min(Math.max(sparkHoverIdx.value, 0), series.n - 1)
      publishSparkHover(syncOrigin, s.gran, String(series.points[i].order))
    } else {
      clearSparkHover(syncOrigin)
    }
  })

  // These elements come and go on their own: the card shows a skeleton until its
  // artifact compiles, an empty or failed result replaces the tile, and the trend
  // leaves while its series does not resolve. (The Data pane only hides the tile;
  // Source is a modal.) Each new element is observed as it mounts
  // (@vue:mounted), or the trend stays at 0px.
  let kpiObserver = null
  let kpiObserved = null
  let kpiWidthFrame = 0
  let sparkObserver = null
  let sparkObserved = null
  function observeKpiWidth() {
    if (!props.series && !props.trendPending) return
    const box = kpiBox.value
    if (box && kpiObserved !== box) {
      kpiObserver?.disconnect()
      // The width sets the trend's height (SPARK_WIDE_MIN_PX), so it is taken in the next
      // frame: a height changed inside this callback resizes the boxes the browser has just
      // measured, which it reports as a ResizeObserver loop.
      kpiObserver = new ResizeObserver(entries => {
        const width = entries[0].contentRect.width
        cancelAnimationFrame(kpiWidthFrame)
        kpiWidthFrame = requestAnimationFrame(() => (kpiWidth.value = width))
      })
      kpiObserver.observe(box)
      kpiObserved = box
      cancelAnimationFrame(kpiWidthFrame)
      kpiWidth.value = box.clientWidth
    }
    const wrap = sparkWrap.value
    if (wrap && sparkObserved !== wrap) {
      sparkObserver?.disconnect()
      sparkObserver = new ResizeObserver(entries => {
        sparkChartW.value = entries[0].contentRect.width
      })
      sparkObserver.observe(wrap)
      sparkObserved = wrap
      sparkChartW.value = wrap.clientWidth
    }
  }

  let viaPointer = false
  let focused = false
  const holdSparkReading = useTouchReading(sparkWrap, () => (sparkHoverIdx.value = null))
  function onSparkMove(e) {
    const s = kpiSpark.value
    const wrap = sparkWrap.value
    if (!s || !wrap) return
    const rect = wrap.getBoundingClientRect()
    if (!rect.width) return
    // Time-true x means points aren't uniform: snap to the nearest one.
    const px = ((e.clientX - rect.left) / rect.width) * s.w
    let best = 0
    for (let i = 1; i < s.pts.length; i++) {
      if (Math.abs(s.pts[i].x - px) < Math.abs(s.pts[best].x - px)) best = i
    }
    sparkHoverIdx.value = best
    if (isTouch(e)) holdSparkReading()
  }
  function onSparkDown(e) {
    viaPointer = true
    // A finger reads on its tap, never on the press: the page keeps
    // vertical slides, and a scroll that starts here would flash one.
    if (!isTouch(e)) onSparkMove(e)
  }
  function onSparkUp(e) {
    if (isTouch(e)) onSparkMove(e)
  }
  function onSparkLeave(e) {
    // A finger "leaves" as it lifts, which would wipe the tapped point; its
    // reading holds until a press elsewhere (holdSparkReading).
    if (isTouch(e)) return
    if (!focused) sparkHoverIdx.value = null
  }
  function onSparkCancel() {
    sparkHoverIdx.value = null
  }
  function onSparkFocus() {
    // Focus arriving from a click/tap must not pin the tooltip the way
    // keyboard focus does: a mouse user expects hover-out to dismiss.
    if (viaPointer) {
      viaPointer = false
      return
    }
    focused = true
    if (sparkHoverIdx.value == null && props.series) sparkHoverIdx.value = props.series.n - 1
  }
  function onSparkBlur() {
    focused = false
    sparkHoverIdx.value = null
  }
  function onSparkKey(e) {
    if (dismissKey(e, sparkHoverIdx.value != null)) {
      sparkHoverIdx.value = null
      return
    }
    const next = stepKey(e, sparkHoverIdx.value, props.series?.n)
    if (next === undefined) return
    e.preventDefault()
    sparkHoverIdx.value = next
  }
  onBeforeUnmount(() => {
    kpiObserver?.disconnect()
    cancelAnimationFrame(kpiWidthFrame)
    sparkObserver?.disconnect()
    clearSparkHover(syncOrigin)
    clearTimeout(hintLeave)
    document.removeEventListener('keydown', onHintKey, true)
  })
</script>
<style scoped>
  .dot-kpi-native {
    /* What the drill's hover card is placed from. */
    position: relative;
    display: flex;
    flex: 1 1 auto;
    flex-direction: column;
    align-items: flex-start;
    justify-content: center;
    min-height: 2.75rem;
    padding: 0;
    gap: 0.15rem;
  }

  /* Mini variant: 5-8 tiles per row. The number compresses, the chart becomes a
     pure sparkline, and every label the default tile prints moves into hover. */
  .dot-kpi-mini .dot-kpi-sparktext {
    gap: 0.1rem;
    margin-bottom: 0.625rem;
  }
  .dot-kpi-mini .dot-kpi-chartwrap {
    margin-bottom: 0.125rem;
  }
  .dot-kpi-mini .dot-spark-line {
    stroke-width: 1.75;
  }

  /* One layout at every size: number above, chart below. The column never
     grows past the tile to fit a long reading; the reading fits the column. */
  .dot-kpi-sparklayout {
    display: grid;
    width: 100%;
    grid-template-columns: minmax(0, 1fr);
    grid-template-areas: 'text' 'chart';
  }
  .dot-kpi-sparktext {
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
    grid-area: text;
    margin-bottom: 0.875rem;
  }
  /* Height is the SVG's exactly, so hover/bound pixel coords resolve against the
     plot area. The tick row is margin, not height: padding would land inside the
     containing block and skew those coords. */
  .dot-kpi-chartwrap {
    position: relative;
    width: 100%;
    grid-area: chart;
    margin-bottom: calc(var(--dot-chart-tick-size, 11px) + 7px);
    /* Horizontal drags scrub the chart on touch; the page keeps vertical scroll and pinch-zoom. */
    touch-action: pan-y pinch-zoom;
    outline: none;
  }
  /* The kit's ring, held clear of the latest point, which sits on the
     plot's edge. The transparent outline is what forced colours draw. */
  .dot-kpi-chartwrap:focus-visible {
    outline: 2px solid transparent;
    outline-offset: 4px;
  }
  .dot-kpi-chartwrap:focus-visible::after {
    content: '';
    position: absolute;
    inset: -4px;
    border: 1px solid hsl(var(--foreground, 24 10% 10%));
    border-radius: 8px;
    box-shadow: 0 0 0 2px hsl(var(--ring, 36 92% 47%));
    pointer-events: none;
  }

  /* A reading with records behind it (`drill`) is a button across the tile:
     the figure's whole band opens (its number, change and share), not only
     its digits; the trend below and the tile's tools above keep their own.
     Its wash and ring stand around it, out of flow, so the tile's layout never
     moves; the wash also takes the clicks on its margin. */
  .dot-kpi-drill {
    position: relative;
    isolation: isolate;
    align-self: stretch;
    cursor: pointer;
    outline: none;
  }
  .dot-kpi-drill::before,
  .dot-kpi-drill:focus-visible::after {
    content: '';
    position: absolute;
    inset: -6px -8px;
    border-radius: 10px;
  }
  .dot-kpi-drill::before {
    z-index: -1;
  }
  @media (hover: hover) {
    .dot-kpi-drill:hover::before,
    .dot-kpi-drill.is-hinted::before {
      background: hsl(var(--foreground, 24 10% 10%) / 0.045);
    }
  }
  .dot-kpi-drill:focus-visible {
    outline: 2px solid transparent;
  }
  .dot-kpi-drill:focus-visible::after {
    border: 1px solid hsl(var(--foreground, 24 10% 10%));
    box-shadow: 0 0 0 2px hsl(var(--ring, 36 92% 47%));
    pointer-events: none;
  }

  .dot-kpi-sparksvg {
    display: block;
    width: 100%;
    /* The smoothed curve overshoots its control points slightly; clipping it
       flattens peaks, so let the few px of overshoot draw. */
    overflow: visible;
  }
  .dot-spark-line {
    fill: none;
    stroke: var(--spark-color, hsl(var(--primary, 36 92% 47%)));
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .dot-spark-compare {
    fill: none;
    stroke: hsl(var(--muted-foreground, 24 5% 45%));
    stroke-width: 1.5;
    stroke-linecap: round;
    stroke-dasharray: 3 3;
    opacity: 0.85;
  }
  .dot-spark-grid {
    stroke: hsl(var(--border, 24 6% 90%));
    stroke-width: 1;
    opacity: 0.65;
  }
  .dot-spark-target {
    stroke: hsl(var(--muted-foreground, 24 5% 45%));
    stroke-width: 1;
    stroke-dasharray: 6 4;
    opacity: 0.6;
  }
  .dot-spark-target-label {
    position: absolute;
    left: 0;
    padding-right: 4px;
    background: hsl(var(--card, 0 0% 100%));
    color: hsl(var(--muted-foreground, 24 5% 45%));
    font-size: var(--dot-chart-annotation-size, 11px);
    line-height: 1.2;
    transform: translateY(calc(-100% - 4px));
    pointer-events: none;
  }
  .dot-spark-latest-dot {
    fill: var(--spark-color, hsl(var(--primary, 36 92% 47%)));
    stroke: hsl(var(--card, 0 0% 100%));
    stroke-width: 1.5;
  }
  /* Hover affordances. The 80ms position transitions make the cursor glide
     between points instead of teleporting: the whole "nice hover" feel. */
  .dot-spark-cursor-g {
    transition: transform 80ms ease-out;
  }
  .dot-spark-cursor {
    stroke: hsl(var(--muted-foreground, 24 5% 45%));
    stroke-width: 1;
    opacity: 0.3;
  }
  .dot-spark-dot-main {
    fill: var(--spark-color, hsl(var(--primary, 36 92% 47%)));
    stroke: hsl(var(--card, 0 0% 100%));
    stroke-width: 1.5;
    transition:
      cx 80ms ease-out,
      cy 80ms ease-out;
  }
  .dot-spark-dot-compare {
    fill: hsl(var(--muted-foreground, 24 5% 45%));
    stroke: hsl(var(--card, 0 0% 100%));
    stroke-width: 1.5;
    transition:
      cx 80ms ease-out,
      cy 80ms ease-out;
  }
  /* Axis-bound labels: the series high and low, pinned to their gridlines.
     One step lighter than the tick labels so the two axes read differently;
     they yield when the tooltip flips into their corner. */
  .dot-spark-bound {
    position: absolute;
    right: 4px;
    font-size: var(--dot-chart-tick-size, 11px);
    color: hsl(var(--muted-foreground, 24 5% 45%));
    opacity: 0.75;
    white-space: nowrap;
    pointer-events: none;
    transition: opacity 100ms ease-out;
  }
  .dot-spark-hover-right .dot-spark-bound {
    opacity: 0;
  }
  .dot-spark-zero {
    stroke: hsl(var(--muted-foreground, 24 5% 45%));
    stroke-width: 1;
    opacity: 0.45;
  }
  .dot-spark-bound-max {
    transform: translateY(calc(-100% - 3px));
  }
  .dot-spark-bound-min {
    transform: translateY(3px);
  }
  .dot-spark-bound-below {
    transform: translateY(3px);
  }
  .dot-spark-tick {
    position: absolute;
    top: calc(100% + 4px);
    font-size: var(--dot-chart-tick-size, 11px);
    color: hsl(var(--muted-foreground, 24 5% 45%));
    white-space: nowrap;
  }
  .dot-spark-tip {
    position: absolute;
    z-index: 5;
    min-width: 7rem;
    padding: 7px 9px;
    border: 1px solid hsl(var(--border, 24 6% 90%));
    border-radius: 8px;
    background: hsl(var(--card, 0 0% 100%));
    box-shadow: 0 4px 14px rgb(0 0 0 / 0.09);
    font-size: 11px;
    line-height: 1.35;
    pointer-events: none;
    transition:
      left 80ms ease-out,
      top 80ms ease-out;
  }
  .dot-spark-tip-period {
    margin-bottom: 3px;
    font-weight: 600;
    color: hsl(var(--foreground, 24 10% 10%));
  }
  .dot-spark-tip-row {
    display: flex;
    gap: 6px;
    align-items: center;
  }
  .dot-spark-tip-name {
    flex: 1 1 auto;
    margin-right: 0.75rem;
    color: hsl(var(--muted-foreground, 24 5% 45%));
  }
  .dot-spark-tip-val {
    font-variant-numeric: tabular-nums;
    font-weight: 600;
    color: hsl(var(--foreground, 24 10% 10%));
  }
  /* The synced sibling's answer to "and what were YOU at that period?": just
     the value, riding above its dot; the full tooltip stays on the hovered tile. */
  .dot-spark-sync-val {
    position: absolute;
    z-index: 4;
    padding: 2px 6px;
    border: 1px solid hsl(var(--border, 24 6% 90%));
    border-radius: 6px;
    background: hsl(var(--card, 0 0% 100%));
    box-shadow: 0 2px 8px rgb(0 0 0 / 0.06);
    font-size: var(--dot-chart-value-size, 11px);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    color: hsl(var(--foreground, 24 10% 10%));
    white-space: nowrap;
    pointer-events: none;
    transform: translate(-50%, -100%);
    transition:
      left 80ms ease-out,
      top 80ms ease-out;
  }

  .dot-spark-tip-change {
    margin-top: 4px;
    padding-top: 4px;
    border-top: 1px solid hsl(var(--border, 24 6% 90%));
  }
  /* The tooltip IS the legend, so its keys are literal miniatures of the series
     strokes: same color, same weight, same dash pattern. */
  .dot-spark-tip-swatch {
    flex: 0 0 auto;
  }
  .dot-spark-tip-stroke-main {
    stroke: var(--spark-color, hsl(var(--primary, 36 92% 47%)));
    stroke-width: 2;
    stroke-linecap: round;
  }
  .dot-spark-tip-stroke-compare {
    stroke: hsl(var(--muted-foreground, 24 5% 45%));
    stroke-width: 1.5;
    stroke-dasharray: 3 3;
  }

  /* Attainment against `target`: the track is the goal, the fill is progress, and the
     percentage/label pair keeps the delta line's two-strength hierarchy. */
  .dot-kpi-target {
    display: flex;
    width: 100%;
    flex-direction: column;
    gap: 0.25rem;
    margin-top: 0.25rem;
  }
  .dot-kpi-target-track {
    width: 100%;
    height: 4px;
    overflow: hidden;
    border-radius: 999px;
    background: hsl(var(--foreground, 24 10% 10%) / 0.1);
  }
  .dot-kpi-target-fill {
    height: 100%;
    border-radius: 999px;
    background: hsl(var(--primary, 36 92% 47%));
    transition: width 240ms ease-out;
  }
  /* Past the goal the bar is pinned at full width, so overshoot has no length
     left to show; a deeper fill is the only channel still free. */
  .dot-kpi-target-fill-over {
    background: hsl(var(--primary, 36 92% 47%) / 0.85);
    box-shadow: inset 0 0 0 1px hsl(var(--primary, 36 92% 47%));
  }
  .dot-kpi-target-text {
    display: inline-flex;
    align-items: baseline;
    gap: 0.35em;
    font-size: 0.75rem;
    line-height: 1.2;
    font-variant-numeric: tabular-nums;
  }
  .dot-kpi-target-pct {
    font-weight: 600;
    color: hsl(var(--foreground, 24 10% 10%) / 0.64);
  }
  .dot-kpi-target-label {
    font-weight: 450;
    color: hsl(var(--foreground, 24 10% 10%) / 0.42);
  }
  .dot-kpi-mini .dot-kpi-target-text {
    font-size: 0.6875rem;
  }
  @media (prefers-reduced-motion: reduce) {
    .dot-spark-cursor-g,
    .dot-spark-dot-main,
    .dot-spark-dot-compare,
    .dot-spark-bound,
    .dot-spark-tip,
    .dot-spark-sync-val,
    .dot-kpi-target-fill {
      transition: none;
    }
  }
</style>
