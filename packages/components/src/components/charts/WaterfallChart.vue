<template>
  <div ref="root" class="dot-waterfall">
    <NumericChart
      ref="chart"
      :x-domain="xDomain"
      :y-domain="yDomain"
      :x-label="saved?.axes?.category?.title || ''"
      :y-label="saved?.axes?.left?.title || ''"
      :x-categories="categories"
      :fmt="resolvedFmt"
      :currency="currency"
      :name="name"
      role-description="waterfall chart"
      :height="height"
      :controls="controls"
      :exporter="exportChart"
      :empty-message="emptyMessage"
      :announcement="announcement"
      key-hint="Arrow keys explore steps"
      :active-category="active"
      @leave="active = null"
      @read="active = stepAt($event)"
      @key="onKey"
    >
      <template #marks="{ xScale, yScale, plot }">
        <!-- A finger fires pointerenter on its press: it reads through `read`. -->
        <g
          v-for="step in sample.steps"
          :key="step.index"
          class="dot-waterfall-step"
          @pointerenter="isTouch($event) || (active = step.index)"
        >
          <rect :x="xScale(step.index - 0.5)" :y="plot.y" :width="band(plot)" :height="plot.h" fill="transparent" />
          <line
            v-if="
              step.end != null &&
              step.index < sample.steps.length - 1 &&
              sample.steps[step.index + 1].kind !== 'total' &&
              sample.steps[step.index + 1].end != null
            "
            :x1="xScale(step.index) + barWidth(plot) / 2"
            :x2="xScale(step.index + 1) - barWidth(plot) / 2"
            :y1="yScale(step.end)"
            :y2="yScale(step.end)"
            class="dot-waterfall-connector"
          />
          <path
            v-if="step.end != null"
            :d="stepPath(step, xScale, yScale, plot)"
            class="dot-waterfall-bar"
            :style="{ fill: color(step) }"
            :opacity="active == null || active === step.index ? 0.9 : 0.4"
          />
          <text
            v-else
            :x="xScale(step.index)"
            :y="plot.y + plot.h - 8"
            text-anchor="middle"
            class="dot-waterfall-missing"
          >
            ?
          </text>
          <text
            v-if="
              !savedLabels &&
              step.end != null &&
              labelled(step, plot) &&
              Math.min(yScale(step.start), yScale(step.end)) - 18 >= plot.y
            "
            :x="xScale(step.index)"
            :y="Math.min(yScale(step.start), yScale(step.end)) - 8"
            text-anchor="middle"
            class="dot-waterfall-value"
          >
            {{ valueText(step) }}
          </text>
        </g>
        <text
          v-for="label in authoredLabels.visible"
          :key="label.index"
          :x="label.x"
          :y="label.y"
          text-anchor="middle"
          dominant-baseline="central"
          class="dot-waterfall-value dot-waterfall-saved-label"
        >
          {{ label.text }}
        </text>
      </template>
      <template #tooltip="{ width, height: frameHeight }">
        <Transition name="dot-tip" type="transition">
          <ChartTooltip
            v-if="activeStep && activeReadings !== false && chart?.layout"
            :x="chart.layout.xScale(activeStep.index)"
            :y="activeBox ? activeBox.y : chart.layout.plot.y + chart.layout.plot.h"
            :avoid="activeBox"
            :strict-bounds="!!activeReadings"
            :frame-width="width"
            :frame-height="frameHeight"
          >
            <template v-if="activeReadings">
              <div v-for="(line, index) in activeReadings" :key="index" class="dot-tip-authored">{{ line }}</div>
            </template>
            <template v-else>
              <div class="dot-tip-title">{{ activeStep.name }}</div>
              <div v-for="[label, value] in stepRows" :key="label" class="dot-tip-row">
                <span>{{ label }}</span>
                <span class="dot-tip-value">{{ value }}</span>
              </div>
              <div v-if="activeStep.end == null" class="dot-tip-hint">{{ UNKNOWN_BALANCE }}</div>
            </template>
          </ChartTooltip>
        </Transition>
      </template>
      <template #footer>
        <div v-if="keyed || sample.invalidRoles || sample.missing" class="dot-waterfall-caption">
          <template v-if="keyed">
            <span v-for="(entry, i) in KEY" :key="entry">
              <i :style="{ background: palette[i] }" />
              {{ entry }}
            </span>
          </template>
          <span v-if="sample.invalidRoles">
            {{ sample.invalidRoles }} invalid roles; expected delta, total or subtotal
          </span>
          <span v-if="sample.missing">{{ sample.missing }} unknown balances</span>
        </div>
      </template>
      <slot />
    </NumericChart>
  </div>
</template>
<script setup>
  import { computed, inject, ref, unref, watch } from 'vue'
  import { SAVED_FIGURE, fitSavedLabels } from './savedFigureContext'
  import { CHART_QUALITY } from './chartQuality'
  import { useChartTypography } from './chartTypography'
  import { measureText } from './textMeasure'
  import { useFigureExport } from './chartExport'
  import NumericChart from './NumericChart.vue'
  import ChartTooltip from './ChartTooltip.vue'
  import { waterfallSteps } from './waterfallLayout'
  import { numericExtent } from './scatterLayout'
  import { CHART_NAME, colorListOf, falsy, truthy } from './chartProps'
  import { useCardPaint } from './seriesColors'
  import { chartRadius, DEFAULT_CHART_RADIUS, roundedRect } from './chartShape'
  import { compactValue, resolvePercentFmt } from './format'
  import { preciseValueLabel } from '@/utils/kpiFormat'
  import { isTouch } from './chartPointer'
  import { stepKey, dismissKey } from './chartKeys'
  const props = defineProps({
    radius: { type: Number, default: DEFAULT_CHART_RADIUS },
    rows: { type: Array, required: true },
    x: { type: String, required: true },
    y: { type: String, required: true },
    role: { type: String, default: '' },
    fmt: { type: String, default: '' },
    currency: { type: String, default: '' },
    name: { type: String, default: CHART_NAME },
    height: { type: Number, default: 340 },
    controls: { type: [Boolean, String], default: true },
    colors: { type: [Array, String], default: null },
    /** The Increase/Decrease/Total key; `false` hides it, when the title already says what the colours mean. */
    legend: { type: [Boolean, String], default: 'auto' },
    /** 'auto' names each step whose value fits its band; true names every step, false none. */
    showValues: { type: [Boolean, String], default: 'auto' },
  })
  const savedFigure = inject(SAVED_FIGURE, null)
  const saved = computed(() => unref(savedFigure))
  const savedLabels = computed(() => saved.value?.labels?.Value)
  const quality = inject(CHART_QUALITY, null)
  const typography = useChartTypography()
  const activeReadings = computed(() => saved.value?.pointReadings?.[active.value])
  const root = ref(null)
  // The key's names, in palette order. A key the author turned off stays off
  // the exported image too.
  const KEY = ['Increase', 'Decrease', 'Total']
  const keyed = computed(() => !falsy(props.legend))
  const { download: exportChart } = useFigureExport(root, () => ({
    name: props.name,
    legend: keyed.value ? KEY.map((name, i) => ({ name, color: palette.value[i] })) : [],
    captions: sample.value.missing
      ? [`${sample.value.missing} unknown balances; missing movements propagate until a reported total.`]
      : [],
  }))
  const chart = ref(null),
    active = ref(null)
  const sample = computed(() => waterfallSteps(props.rows, props))
  watch(sample, () => {
    active.value = null
  })
  const tooDense = computed(() => sample.value.steps.length > 60)
  const emptyMessage = computed(() =>
    tooDense.value
      ? 'This waterfall has more than 60 steps. Filter the data to make the sequence readable.'
      : 'No numeric movements or totals to display.'
  )
  const xDomain = computed(() =>
    !tooDense.value && sample.value.steps.length ? [-0.5, sample.value.steps.length - 0.5] : null
  )
  const yDomain = computed(() => {
    const values = sample.value.steps.flatMap(s => [s.start, s.end]).filter(v => v != null)
    return values.length && !tooDense.value ? numericExtent(values, true, 0.08) : null
  })
  const categories = computed(() => sample.value.steps.map(s => ({ value: s.index, label: s.name })))
  const resolvedFmt = computed(() =>
    resolvePercentFmt(
      props.fmt,
      sample.value.steps.flatMap(s => [s.value, s.end])
    )
  )
  const paint = useCardPaint()
  const palette = computed(() => {
    // Categorical palette order carries no direction. Explicit overrides retain
    // the semantic order: increase, decrease, total, each lifted for a dark
    // card as a series colour is. The defaults are theme tokens (the
    // stylesheet below), so a dark card draws its own variants.
    const colors = (colorListOf(props.colors) || []).map(color => (paint.value ? paint.value(color) : color))
    return [
      colors[0] || 'var(--dot-waterfall-increase)',
      colors[1] || 'var(--dot-waterfall-decrease)',
      colors[2] || 'var(--dot-waterfall-total)',
    ]
  })
  const color = s => palette.value[s.kind !== 'delta' ? 2 : s.value < 0 ? 1 : 0]
  const band = plot => plot.w / sample.value.steps.length
  const barWidth = plot => Math.max(2, Math.min(64, band(plot) * 0.64))
  function stepBox(step, xScale, yScale, plot) {
    const width = barWidth(plot)
    const height = Math.max(1.5, Math.abs(yScale(step.start) - yScale(step.end)))
    return {
      x: xScale(step.index) - width / 2,
      y: Math.min(yScale(step.start), yScale(step.end)) - (step.start === step.end ? 0.75 : 0),
      width,
      height,
    }
  }
  // A step standing on zero (a total, a first movement) is square at its
  // foot, as a bar is (`BarMarks`): a rounded foot lifts it off the line it
  // is read from. A movement between two balances rounds every corner.
  function stepPath(step, xScale, yScale, plot) {
    const { x, y, width, height } = stepBox(step, xScale, yScale, plot)
    let corners = ['tl', 'tr', 'br', 'bl']
    if (step.start === 0 || step.end === 0) {
      const zero = yScale(0)
      corners = Math.abs(zero - y) < Math.abs(zero - y - height) ? ['br', 'bl'] : ['tl', 'tr']
    }
    return roundedRect(x, y, width, height, chartRadius(props.radius), corners)
  }
  // A step's reading, the short one a bar prints on its face, signed when it
  // is a movement up.
  function valueText(step) {
    const text = compactValue(step.value, { fmt: resolvedFmt.value, currency: props.currency })
    return step.kind === 'delta' && step.value > 0 ? `+${text}` : text
  }
  // A step names its value when the measured reading fits its band, the room
  // a bar's label gets across its slot, so neighbouring values never touch.
  const VALUE_PAD = 4
  const valueFits = (step, plot) => measureText(valueText(step), typography.value.font.value) + VALUE_PAD <= band(plot)
  const labelled = (step, plot) => !falsy(props.showValues) && (truthy(props.showValues) || valueFits(step, plot))
  const authoredLabels = computed(() => {
    const layout = chart.value?.layout
    if (!layout || !savedLabels.value) return { visible: [], complete: true }
    const required = saved.value?.labelPolicy?.Value !== 'adaptive'
    const labels = savedLabels.value.flatMap(([index, text]) => {
      const step = sample.value.steps[index]
      if (!text || !step || step.end == null) return []
      const w = measureText(text, typography.value.font.value),
        h = typography.value.size.value + 4
      // A first or last step's label slides in from the plot's edge rather
      // than overhang it: on a phone the opening and closing totals are
      // wider than their bands.
      const { plot } = layout
      const x = Math.max(plot.x + w / 2, Math.min(plot.x + plot.w - w / 2, layout.xScale(step.index))),
        y = Math.min(layout.yScale(step.start), layout.yScale(step.end)) - 10
      return [{ index, text, x, y, required, box: { x: x - w / 2, y: y - h / 2, w, h } }]
    })
    // Labels that only copy their step's value may thin, and do from the
    // smallest movement up: a total and the steps that move the balance most
    // keep theirs. Every step keeps its exact label in its hover card.
    const offered = required
      ? labels
      : [...labels].sort((a, b) => {
          const [stepA, stepB] = [a, b].map(label => sample.value.steps[label.index])
          return (
            Number(stepB.kind !== 'delta') - Number(stepA.kind !== 'delta') ||
            Math.abs(stepB.value) - Math.abs(stepA.value)
          )
        })
    const fitted = fitSavedLabels(offered, layout.plot)
    return { visible: labels.filter(label => fitted.placed.has(label)), complete: !fitted.leftOut.size }
  })
  watch(
    authoredLabels,
    labels => {
      if (!labels.complete)
        quality?.unsupported({
          code: 'text.labels_overflow',
          path: 'data[0].text',
          message: 'These waterfall labels do not fit without overlap or clipping.',
        })
    },
    { flush: 'post' }
  )
  const activeStep = computed(() => sample.value.steps[active.value])
  // The bar the card reads, which it stands beside rather than on: a falling
  // step ends at its bottom, and a card above its end covered it.
  const activeBox = computed(() => {
    const g = chart.value?.layout
    const step = activeStep.value
    if (!g || step?.end == null) return null
    const box = stepBox(step, g.xScale, g.yScale, g.plot)
    return { x: box.x, y: box.y, w: box.width, h: box.height }
  })
  // The step whose band, the plot's full height, holds a finger's point.
  function stepAt({ x, y }) {
    const g = chart.value?.layout
    if (!g || x < g.plot.x || x > g.plot.x + g.plot.w || y < g.plot.y || y > g.plot.y + g.plot.h) return null
    const index = Math.round(g.xScale.invert(x))
    return index >= 0 && index < sample.value.steps.length ? index : null
  }
  const reading = value =>
    value == null ? 'Unknown' : preciseValueLabel(value, { fmt: resolvedFmt.value, currency: props.currency })
  // The step's card, row by row; the live region says the same words.
  const ROLE_NAMES = { delta: 'Change', subtotal: 'Subtotal', total: 'Reported total' }
  const UNKNOWN_BALANCE = 'Balance is unknown until the next reported total.'
  const stepRows = computed(() => {
    const step = activeStep.value
    if (!step) return []
    const rows = [[ROLE_NAMES[step.kind] || 'Invalid role', reading(step.value)]]
    if (step.kind === 'delta') rows.push(['Balance after change', reading(step.end)])
    return rows
  })
  const announcement = computed(() => {
    const step = activeStep.value
    if (!step || activeReadings.value === false) return ''
    if (activeReadings.value) return activeReadings.value.join(', ')
    const said = stepRows.value.map(row => row.join(' ')).join(', ')
    return `${step.name}: ${said}${step.end == null ? `. ${UNKNOWN_BALANCE}` : ''}`
  })
  function onKey(event) {
    if (dismissKey(event, active.value != null)) {
      active.value = null
      return
    }
    const next = stepKey(event, active.value, sample.value.steps.length)
    if (next === undefined) return
    event.preventDefault()
    active.value = next
  }
  defineExpose({ sample })
</script>
<style scoped>
  /* Direction reads as it does across the kit: a decrease takes the
     destructive red of negative bars and KPI deltas, a total the theme's
     muted ink. Increase and decrease take a fifth of the theme's text colour,
     darker on a light card and lighter on a dark one. A fifth is not enough
     for Dot's dark destructive, a button fill (0 63% 31%) that leaves the
     decrease at 2.5:1 as drawn on the chat card, so a dark theme mixes in
     35%: at least 3.5:1 on every dark card at the bars' 0.9 opacity.
     WaterfallChart.spec.js measures every direction on every card. */
  .dot-waterfall {
    --dot-waterfall-increase: color-mix(in srgb, #249c8b 80%, hsl(var(--foreground, 24 10% 10%)) 20%);
    --dot-waterfall-decrease: color-mix(
      in srgb,
      hsl(var(--destructive, 0 84% 60%)) 80%,
      hsl(var(--foreground, 24 10% 10%)) 20%
    );
    --dot-waterfall-total: hsl(var(--muted-foreground, 24 5% 45%));
  }
  .dark .dot-waterfall {
    --dot-waterfall-decrease: color-mix(in srgb, hsl(var(--destructive)) 65%, hsl(var(--foreground)) 35%);
  }
  .dot-waterfall-connector {
    stroke: hsl(var(--muted-foreground));
    stroke-opacity: 0.4;
    stroke-dasharray: 3 3;
  }
  .dot-waterfall-value {
    fill: hsl(var(--foreground));
    font-size: var(--dot-chart-value-size, 11px);
  }
  .dot-waterfall-missing {
    fill: hsl(var(--muted-foreground));
  }
  .dot-waterfall-caption {
    display: flex;
    flex-wrap: wrap;
    gap: 1rem;
    margin-top: 0.5rem;
    color: hsl(var(--muted-foreground));
    font-size: var(--dot-chart-legend-size, 12px);
  }
  .dot-waterfall-caption span {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
  }
  .dot-waterfall-caption i {
    width: 8px;
    height: 8px;
    border-radius: 2px;
  }
</style>
