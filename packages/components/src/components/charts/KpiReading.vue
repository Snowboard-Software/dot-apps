<template>
  <div ref="root" class="dot-kpi-reading" :class="{ 'is-compact': compact }" :aria-label="announcement">
    <!-- A reading that opens records (KpiMetric's drill) has a hover card that says so;
         the value's own title would stack a second tooltip on the number. -->
    <span
      ref="valueNode"
      class="dot-kpi-value"
      :class="valueClass"
      :style="valueStyle"
      :title="$attrs.role === 'button' ? null : value"
    >
      {{ value }}
    </span>
    <span v-if="delta" class="dot-kpi-delta" :class="{ 'is-above': delta.above }">
      <span ref="deltaNode" class="dot-kpi-delta-change" :style="delta.style" :aria-label="delta.aria">
        {{ delta.changeText }}
      </span>
      <span v-if="delta.labelText" class="dot-kpi-delta-label">{{ delta.labelText }}</span>
    </span>
    <!-- The value's share of a whole (`share-of`), read like the change above it. -->
    <span v-if="share" class="dot-kpi-delta dot-kpi-share">
      <span class="dot-kpi-delta-change">{{ share.pctText }}</span>
      <span class="dot-kpi-delta-label">{{ share.labelText }}</span>
    </span>
  </div>
</template>

<script setup>
  import { computed, ref, watch } from 'vue'
  import { useEventListener } from '@vueuse/core'
  import { useElementSize } from './useElementSize'
  import { useChartTypography } from './chartTypography'
  const emit = defineEmits(['overflow'])
  const props = defineProps({
    value: { type: String, required: true },
    delta: { type: Object, default: null },
    /** `{ pctText, labelText }`: the value as a share of a whole. */
    share: { type: Object, default: null },
    compact: { type: Boolean, default: false },
    valueClass: { type: String, default: 'dot-kpi-value-default' },
    valueStyle: { type: Object, default: null },
    /** Saved formats can be longer than a compact app reading; fit without truncating them. */
    fit: { type: Boolean, default: false },
  })
  const root = ref(null)
  const valueNode = ref(null)
  const deltaNode = ref(null)
  // The reading fits the slot it stands in. Its own box is only as wide as its
  // text, so measuring that would shrink the type, then the box, then the type
  // again, until every metric gave up as too long to read.
  const { width, height } = useElementSize(computed(() => (props.fit ? root.value?.parentElement : null)))
  const type = useChartTypography()
  // Measure the rendered tabular digits, including their actual font and spacing.
  // Reset first so resizing or a shorter reading can restore the shared CSS size.
  // The pixel of slack is not a rounding fudge: scrollWidth is whole pixels, and
  // text a fraction of a pixel wider than its box already ellipsizes. Glyph
  // advances snap to whole pixels at some sizes, so the text does not scale
  // exactly with its size and one proportional step can land a few pixels
  // over: it takes another, from what it measures then.
  function fitReading() {
    for (const [node, minimum] of [
      [valueNode.value, 12],
      [deltaNode.value, 10],
    ]) {
      if (!node) continue
      node.style.fontSize = (node === valueNode.value ? props.valueStyle?.fontSize : props.delta?.style?.fontSize) || ''
      if (!props.fit || !width.value || !node.scrollWidth) continue
      const available = Math.max(1, width.value - 1)
      let size = parseFloat(getComputedStyle(node).fontSize)
      for (let step = 0; step < 3 && size >= minimum && node.scrollWidth > available; step++) {
        size *= available / node.scrollWidth
        node.style.fontSize = `${size}px`
      }
      if (size < minimum || node.scrollWidth > width.value + 1) emit('overflow')
    }
  }
  // An inline fitted size can mask a media-query change while the card stays
  // the same width, so also restore the CSS size at viewport breakpoints.
  useEventListener(
    computed(() => (props.fit && typeof window !== 'undefined' ? window : null)),
    'resize',
    fitReading
  )
  watch(
    [
      width,
      height,
      type,
      () => props.value,
      () => props.delta,
      () => props.compact,
      () => props.fit,
      () => props.valueStyle,
    ],
    fitReading,
    { flush: 'post' }
  )
  const announcement = computed(() =>
    [
      props.value,
      props.delta?.aria || props.delta?.changeText,
      props.delta?.labelText,
      props.share && `${props.share.pctText} ${props.share.labelText}`,
    ]
      .filter(Boolean)
      .join(', ')
  )
</script>

<style scoped>
  .dot-kpi-reading {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 0.15rem;
    min-width: 0;
    max-width: 100%;
  }
  .dot-kpi-value {
    max-width: 100%;
    font-size: 2.25rem;
    font-weight: 640;
    line-height: 1.05;
    letter-spacing: -0.022em;
    text-align: left;
    font-variant-numeric: tabular-nums lining-nums;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .dot-kpi-delta {
    display: inline-flex;
    flex-wrap: wrap;
    max-width: 100%;
    align-items: baseline;
    gap: 0.4em;
    font-size: 0.8125rem;
    font-weight: 500;
    line-height: 1.2;
    font-variant-numeric: tabular-nums;
  }
  .dot-kpi-delta-change {
    display: inline-flex;
    align-items: baseline;
    font-weight: 600;
    white-space: nowrap;
    color: hsl(var(--foreground, 24 10% 10%) / 0.64);
  }
  .dot-kpi-delta.is-above {
    order: -1;
  }
  .dot-kpi-delta-label {
    overflow-wrap: anywhere;
    font-weight: 450;
    color: hsl(var(--foreground, 24 10% 10%) / 0.42);
  }
  .dot-kpi-value-default {
    color: hsl(var(--foreground, 24 10% 10%));
  }
  .dot-kpi-value--changed {
    border-radius: 6px;
    animation: dot-kpi-changed 1.2s ease-out;
  }
  @keyframes dot-kpi-changed {
    from {
      background-color: hsl(var(--primary, 36 92% 47%) / 0.15);
    }
    to {
      background-color: transparent;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .dot-kpi-value--changed {
      animation: none;
    }
  }
  .dot-kpi-value-primary {
    color: hsl(var(--primary, 36 92% 47%));
  }
  .dot-kpi-value-muted {
    color: hsl(var(--muted-foreground, 24 5% 45%));
  }
  @media (max-width: 640px) {
    .dot-kpi-value {
      font-size: 1.5rem;
    }
    .dot-kpi-delta {
      font-size: 0.75rem;
    }
  }
  .is-compact .dot-kpi-value {
    font-size: 1.375rem;
    letter-spacing: -0.015em;
  }
  .is-compact .dot-kpi-delta {
    font-size: 0.6875rem;
  }
  .is-compact {
    gap: 0.1rem;
  }
</style>
