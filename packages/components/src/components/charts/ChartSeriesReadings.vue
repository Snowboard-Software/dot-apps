<template>
  <Input
    v-if="series.length > 20"
    v-model="search"
    type="search"
    aria-label="Search series"
    placeholder="Find a series…"
    class="dot-other-search"
  />
  <div class="dot-other-readings">
    <div v-for="group in groups" :key="group.axis">
      <p v-if="groups.length > 1" class="dot-other-axis">
        {{ group.axis === 'right' ? 'Right axis' : 'Left axis' }}
      </p>
      <ChartLegend :items="group.items" column :name-max="Infinity" :max-rows="Infinity" :chart-name="title" />
    </div>
    <p v-if="!readings.length" role="status" class="dot-other-caption">No matching series.</p>
  </div>
  <p v-if="percent && hasPoint" class="dot-other-caption">Original amounts before normalization.</p>
</template>
<script setup>
  import { computed, ref } from 'vue'
  import Input from '@/components/ui/input/Input.vue'
  import ChartLegend from './ChartLegend.vue'
  import { preciseValueLabel } from '@/utils/kpiFormat'
  const props = defineProps({
    series: { type: Array, required: true },
    xs: { type: Array, default: () => [] },
    index: { type: Number, default: null },
    /**
     * The formats the chart settled for its axes. A tail's members are a
     * slice of the chart, so they read in its convention rather than settling
     * `percent` again over their own, smaller values.
     */
    fmt: { type: String, default: '' },
    currency: { type: String, default: '' },
    rightFmt: { type: String, default: '' },
    rightCurrency: { type: String, default: '' },
    title: { type: String, default: 'Other' },
    percent: { type: Boolean, default: false },
  })
  const search = ref('')
  // A legend identifies members. Only an explicit point selection supplies
  // a numeric reading; an absent or invalid index never chooses a category.
  const hasPoint = computed(() => Number.isInteger(props.index) && props.index >= 0 && props.index < props.xs.length)
  const readings = computed(() => {
    const members = props.series
      .filter(series => String(series.name).toLocaleLowerCase().includes(search.value.trim().toLocaleLowerCase()))
      .map(series => ({
        name: series.name,
        key: series.key,
        axis: series.axis === 'right' ? 'right' : 'left',
        ...(hasPoint.value ? { value: series.points?.[props.index]?.y ?? null } : {}),
      }))
    return hasPoint.value
      ? members.sort((a, b) => (a.value == null) - (b.value == null) || (b.value ?? 0) - (a.value ?? 0))
      : members
  })
  const memberNames = computed(() => {
    const counts = new Map()
    for (const series of props.series) counts.set(series.name, (counts.get(series.name) || 0) + 1)
    return new Map(
      props.series.map((series, index) => [
        series.key,
        counts.get(series.name) > 1
          ? `${series.name} (${typeof series.key}: ${String(series.key)}; ${index + 1})`
          : series.name,
      ])
    )
  })
  const groups = computed(() => {
    const item = row => ({
      key: row.key,
      name: memberNames.value.get(row.key),
      title: memberNames.value.get(row.key),
      static: true,
    })
    if (!hasPoint.value) return [{ axis: 'members', items: readings.value.map(item) }]
    return ['left', 'right']
      .map(axis => {
        const right = axis === 'right'
        const fmt = right ? props.rightFmt : props.fmt
        const currency = right ? props.rightCurrency || props.currency : props.currency
        return {
          axis,
          items: readings.value
            .filter(row => row.axis === axis)
            .map(row => ({
              ...item(row),
              value: row.value == null ? 'No observation' : preciseValueLabel(row.value, { fmt, currency }),
            })),
        }
      })
      .filter(group => group.items.length)
  })
</script>
