<template>
  <Alert :variant="alertVariant" :class="alertClasses">
    <AlertTitle v-if="title">{{ title }}</AlertTitle>
    <AlertDescription>
      <CitedText v-if="node.text" :text="node.text" :datasets="datasets" :queries="queries" />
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
      />
    </AlertDescription>
  </Alert>
</template>

<script>
  import { defineAsyncComponent } from 'vue'
  import { Alert, AlertTitle, AlertDescription } from '@/components/ui/alert'
  import CitedText from './CitedText.vue'

  const DashboardRenderer = defineAsyncComponent(() => import('./DashboardRenderer.vue'))

  export default {
    name: 'DotAlert',
    components: { Alert, AlertTitle, AlertDescription, CitedText, DashboardRenderer },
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
    computed: {
      type() {
        return this.node.attrs?.type || 'info'
      },
      title() {
        return this.node.attrs?.title || ''
      },
      alertVariant() {
        if (this.type === 'error') return 'destructive'
        if (this.type === 'warning') return 'warning'
        return 'default'
      },
      alertClasses() {
        const custom = this.node.attrs?.class || ''
        if (this.type === 'success') return `dot-alert-success ${custom}`.trim()
        if (this.type === 'warning') return `dot-alert-warning ${custom}`.trim()
        return custom
      },
      children() {
        return Array.isArray(this.node.children) ? this.node.children : []
      },
    },
  }
</script>

<style scoped>
  .dot-alert-success {
    border-color: rgb(34 197 94 / 0.5);
    color: rgb(22 163 74);
  }

  :root.dark .dot-alert-success {
    border-color: rgb(34 197 94);
    color: rgb(74 222 128);
  }

  .dot-alert-warning {
    border-color: rgb(234 179 8 / 0.5);
    color: rgb(161 98 7);
  }

  :root.dark .dot-alert-warning {
    border-color: rgb(234 179 8);
    color: rgb(250 204 21);
  }
</style>
