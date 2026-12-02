<template>
  <p v-if="historical" class="chart-scope">Showing the version shared in Slack.</p>
  <dl v-if="entries.length" class="chart-scope">
    <div v-for="[label, text] in entries" :key="label">
      <dt>{{ label }}</dt>
      <dd>{{ text }}</dd>
    </div>
  </dl>
</template>

<script setup>
  import { computed } from 'vue'
  const props = defineProps({ context: { type: Object, default: null }, historical: Boolean })
  const entries = computed(() =>
    [
      ['Filters', props.context?.filters],
      ['Assumptions', props.context?.assumptions],
    ].filter(([, text]) => typeof text === 'string' && text.trim())
  )
</script>

<style scoped>
  .chart-scope {
    margin-top: 1rem;
    display: grid;
    gap: 0.5rem;
    font-size: 0.75rem;
    line-height: 1.5;
    overflow-wrap: anywhere;
  }
  dt {
    font-weight: 600;
  }
  dd {
    margin: 0;
    opacity: 0.75;
  }
</style>
