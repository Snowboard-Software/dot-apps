<template>
  <template v-if="conditionMet">
    <DashboardRenderer
      v-for="(child, index) in children"
      :key="child.id || index"
      :node="child"
      :datasets="datasets"
      :artifacts="artifacts"
      :queries="queries"
      :app-params="appParams"
      :param-values="paramValues"
      :theme="theme"
      @update:param-values="$emit('update:paramValues', $event)"
      @edit-card="$emit('edit-card', $event)"
      @alert-card="$emit('alert-card', $event)"
      @vue:mounted="replayListenersSoon"
    />
  </template>
</template>

<script>
  import { defineAsyncComponent } from 'vue'
  import { replayListenersSoon } from '@/utils/appDataSdk'

  const DashboardRenderer = defineAsyncComponent(() => import('./DashboardRenderer.vue'))

  // These children mount when the condition comes true, which is when the
  // data that decided it has already been delivered: an app script painting
  // into a node in here looked for it before it existed and will not be asked
  // again. So each mount hands the scripts their rows and state once more.

  export default {
    name: 'DotIf',
    components: { DashboardRenderer },
    props: {
      node: { type: Object, required: true },
      datasets: { type: Object, default: () => ({}) },
      artifacts: { type: Object, default: () => ({}) },
      queries: { type: Array, default: () => [] },
      appParams: { type: Object, default: () => ({}) },
      paramValues: { type: Object, default: () => ({}) },
      theme: { type: Object, default: () => ({}) },
    },
    emits: ['update:paramValues', 'edit-card', 'alert-card'],
    setup() {
      return { replayListenersSoon }
    },
    computed: {
      source() {
        return this.node.attrs?.source || ''
      },
      when() {
        return this.node.attrs?.when || ''
      },
      children() {
        return Array.isArray(this.node.children) ? this.node.children : []
      },
      conditionMet() {
        if (!this.source || !this.when) return false
        const dataset = this.datasets?.[this.source]
        if (!dataset?.rows?.length) return false
        const row = dataset.rows[0]
        return evaluateCondition(this.when, row)
      },
    },
  }

  const OPERATORS = ['>=', '<=', '!=', '==', '>', '<']

  function evaluateCondition(expr, row) {
    // Find which operator is used
    let op = null
    let opIndex = -1
    for (const candidate of OPERATORS) {
      const idx = expr.indexOf(candidate)
      if (idx !== -1) {
        op = candidate
        opIndex = idx
        break
      }
    }
    if (!op) return false

    const columnName = expr.slice(0, opIndex).trim()
    let rawValue = expr.slice(opIndex + op.length).trim()

    // Get the actual column value from the row
    const actual = row[columnName]
    if (actual === undefined) return false

    // Parse the literal value on the right side
    const expected = parseLiteral(rawValue)

    switch (op) {
      case '>':
        return Number(actual) > Number(expected)
      case '<':
        return Number(actual) < Number(expected)
      case '>=':
        return Number(actual) >= Number(expected)
      case '<=':
        return Number(actual) <= Number(expected)
      case '==':
        return String(actual) === String(expected)
      case '!=':
        return String(actual) !== String(expected)
      default:
        return false
    }
  }

  function parseLiteral(raw) {
    // Strip surrounding quotes: 'value' or "value"
    if ((raw.startsWith("'") && raw.endsWith("'")) || (raw.startsWith('"') && raw.endsWith('"'))) {
      return raw.slice(1, -1)
    }
    // Try number
    const num = Number(raw)
    if (!isNaN(num) && raw !== '') return num
    // Boolean
    if (raw === 'true') return true
    if (raw === 'false') return false
    if (raw === 'null' || raw === 'none') return null
    // Return as string
    return raw
  }
</script>
