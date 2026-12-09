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

  // `column op value`, split at the first operator (`>=`, `<=`, `<>` and `==` before the
  // `>`, `<` or `=` they begin with). A single `=` is equality, as in SQL and a control's
  // `disabled-when`, and `<>` is SQL's `!=`.
  const CONDITION = /^(.+?)\s*(>=|<=|<>|!=|==|=|>|<)\s*(.*)$/s

  function evaluateCondition(expr, row) {
    const match = CONDITION.exec(expr)
    if (!match) return false
    const [, column, op, rawValue] = match

    // Get the actual column value from the row
    const actual = row[column.trim()]
    if (actual === undefined) return false

    // Parse the literal value on the right side
    const expected = parseLiteral(rawValue.trim())

    switch (op) {
      case '>':
        return Number(actual) > Number(expected)
      case '<':
        return Number(actual) < Number(expected)
      case '>=':
        return Number(actual) >= Number(expected)
      case '<=':
        return Number(actual) <= Number(expected)
      case '=':
      case '==':
        return equals(actual, expected)
      case '!=':
      case '<>':
        return !equals(actual, expected)
      default:
        return false
    }
  }

  // A number in the condition matches the same number however the row writes it: a NUMERIC
  // column arrives as text with its scale ("0.00"). Anything else compares as text, so an
  // empty or missing value never equals 0.
  function equals(actual, expected) {
    const numeric =
      typeof actual === 'number' || (typeof actual === 'string' && actual.trim() !== '' && !isNaN(Number(actual)))
    if (typeof expected === 'number' && numeric) return Number(actual) === expected
    return String(actual) === String(expected)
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
