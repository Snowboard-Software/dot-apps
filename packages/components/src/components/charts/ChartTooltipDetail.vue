<template>
  <DialogShell
    :title="name"
    max-width="max-w-5xl"
    z="z-[11000]"
    manage-focus
    :theme-class="{ dark }"
    data-test="chart-details-dialog"
    body-class="flex min-h-0 flex-col overflow-hidden"
    @close="emit('close')"
  >
    <template #subtitle>{{ point.title }}</template>
    <section
      ref="detailHost"
      class="dot-tip-detail"
      :style="themeStyle"
      tabindex="-1"
      :aria-busy="result.status === 'loading'"
      :data-dot-selection="verifyInteractions ? JSON.stringify(probeSelection(point.selection)) : null"
      :data-dot-current-selection="verifyInteractions ? JSON.stringify(probeSelection(currentPoint?.selection)) : null"
    >
      <div class="dot-detail-context">
        <Button v-if="history.length" variant="ghost" size="sm" class="dot-tip-back" @click="back">
          ← Back to {{ history.at(-1).content.title || 'breakdown' }}
        </Button>
        <label v-else-if="point.values.length > 1" class="dot-detail-series">
          Series
          <select :value="seriesValue" aria-label="Series" @change="chooseSeries">
            <option :value="-1">All series</option>
            <option v-for="(value, index) in point.values" :key="value.key" :value="index">{{ value.name }}</option>
          </select>
        </label>
      </div>
      <p v-if="result.status !== 'ready'" class="dot-tip-detail-note dot-detail-status" role="status">
        {{ result.status === 'loading' ? 'Loading details…' : 'Details unavailable.' }}
        <Button v-if="result.status === 'error'" variant="outline" size="sm" @click="retry">Retry</Button>
      </p>
      <template v-else>
        <div class="dot-detail-heading">
          <div>
            <h4 v-if="content.title" class="dot-tip-detail-title" tabindex="-1">{{ content.title }}</h4>
            <p v-if="content.description" class="dot-tip-detail-note">{{ content.description }}</p>
          </div>
          <span v-if="!history.length && point.selected" class="dot-detail-value">{{ point.selected.formatted }}</span>
        </div>
        <component
          :is="hasBothViews ? Tabs : 'div'"
          :model-value="hasBothViews ? pane : undefined"
          class="dot-detail-views"
          @update:model-value="pane = $event"
        >
          <TabsList v-if="hasBothViews" class="max-w-full self-start" aria-label="Detail view">
            <TabsTrigger value="chart">Breakdown</TabsTrigger>
            <TabsTrigger value="records">Records</TabsTrigger>
          </TabsList>
          <component
            :is="hasBothViews ? TabsContent : 'div'"
            v-if="content.chart"
            v-bind="hasBothViews ? { value: 'chart' } : {}"
            class="dot-detail-chart"
          >
            <NativeChart
              :attrs="chartAttrs"
              :dataset="{ rows: content.chart.rows || [] }"
              :select-handler="content.chart.onSelect ? select : null"
              :drill-label="content.chart.drillLabel || ''"
            />
          </component>
          <component
            :is="hasBothViews ? TabsContent : 'div'"
            v-if="content.records"
            v-bind="hasBothViews ? { value: 'records' } : {}"
            class="dot-detail-records"
            :class="{ 'is-empty': !content.records.rows.length }"
          >
            <!-- No rows is an answer, said in words: there is nothing to sort, search or copy. -->
            <p v-if="!content.records.rows.length" class="dot-detail-empty">No records for the current filters.</p>
            <template v-else>
              <div class="dot-detail-record-toolbar">
                <span>{{ recordCount }}</span>
                <div :id="tableActionsId" />
              </div>
              <NativeTable
                :key="`${point.index}-${point.selected?.key ?? 'all'}-${history.length}-${content.title}`"
                :node="recordsNode"
                :dataset="recordsDataset"
                :name="content.title || 'Detail records'"
                :actions-target="`#${tableActionsId}`"
              />
            </template>
            <p v-if="content.records.truncated" class="dot-tip-detail-note">
              Result capped. Narrow the selection to see all matching records.
            </p>
            <p v-else-if="content.records.truncated !== false" class="dot-tip-detail-note">
              Completeness has not been confirmed.
            </p>
          </component>
        </component>
        <div v-if="content.actions?.length" class="dot-tip-actions">
          <Button
            v-for="(action, i) in content.actions"
            :key="i"
            variant="outline"
            size="sm"
            :disabled="busyAction !== null"
            @click="run(action, i)"
          >
            {{ busyAction === i ? 'Opening…' : action.label }}
          </Button>
        </div>
        <p v-if="actionError" class="dot-tip-detail-note" role="alert">Unable to open details. Please try again.</p>
      </template>
    </section>
  </DialogShell>
</template>

<script setup>
  import { h, computed, defineAsyncComponent, shallowRef, ref, watch, onBeforeUnmount, nextTick } from 'vue'
  import DialogShell from '@/components/ui/dialog/DialogShell.vue'
  import Button from '@/components/ui/button/Button.vue'
  import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
  import { nextChartId } from './chartContext'
  import { useChartProbe, probeSelection } from './chartProbe'
  import TableCardSkeleton from '@/components/dashboard/TableCardSkeleton.vue'
  // Keep the standard chart surface behind its existing async boundary.
  const NativeChart = defineAsyncComponent(() => import('./NativeChart.vue'))
  const NativeTable = defineAsyncComponent({
    loader: () => import('@/components/table/NativeTable.vue'),
    loadingComponent: { inheritAttrs: false, render: () => h(TableCardSkeleton) },
    delay: 0,
  })
  const props = defineProps({
    extension: { type: Object, required: true },
    point: { type: Object, required: true },
    name: { type: String, default: 'Chart details' },
    themeStyle: { type: Object, default: () => ({}) },
    dark: { type: Boolean, default: false },
  })
  const emit = defineEmits(['close', 'series'])
  const pane = ref('chart')
  const tableActionsId = nextChartId('detail-table-actions')
  const verifyInteractions = useChartProbe()
  const result = shallowRef({ status: 'loading' })
  const detailHost = ref(null)
  const history = shallowRef([])
  const currentPoint = shallowRef(null)
  const busyAction = ref(null)
  const actionError = ref(false)
  let request = null
  let lastRead = null
  const cancel = () => request?.abort()
  async function resolve(read) {
    lastRead = read
    busyAction.value = null
    actionError.value = false
    cancel()
    const controller = new AbortController()
    request = controller
    const value = read(controller.signal)
    if (!value?.then) {
      result.value = value
      pane.value = value.content?.chart ? 'chart' : 'records'
      return true
    }
    result.value = { status: 'loading' }
    const next = await value
    if (controller.signal.aborted) return false
    result.value = next
    pane.value = next.content?.chart ? 'chart' : 'records'
    return true
  }
  function reload() {
    history.value = []
    currentPoint.value = props.point
    busyAction.value = null
    actionError.value = false
    return resolve(signal => props.extension.read(props.point, { signal }))
  }
  function retry() {
    return resolve(lastRead)
  }
  // Layout measurements can change without changing the selected data.
  watch(
    [
      () => props.extension,
      () => props.extension.revision,
      () => props.point.x,
      () => props.point.selected?.key,
      () => props.point.selection?.facet?.value,
    ],
    reload,
    { immediate: true }
  )
  onBeforeUnmount(cancel)
  const content = computed(() => result.value.content || {})
  const chartAttrs = computed(() => {
    const attrs = { ...content.value.chart }
    delete attrs.rows
    delete attrs.onSelect
    delete attrs.drillLabel
    return {
      ...attrs,
      // Use the same chart at normal reading size, without recursive hooks.
      id: undefined,
      facet: undefined,
      controls: 'false',
      height: Math.max(240, Math.min(480, Number(attrs.height) || 300)),
    }
  })
  const hasBothViews = computed(() => !!(content.value.chart && content.value.records))
  const recordCount = computed(() => {
    const count = content.value.records.rows.length
    return count === 1 ? '1 record' : `${count.toLocaleString()} records`
  })
  const recordsDataset = computed(() => {
    const records = content.value.records
    const names = new Set(records.columns.map(column => (typeof column === 'string' ? column : column.key)))
    for (const row of records.rows) for (const key of Object.keys(row)) names.add(key)
    return { rows: records.rows, columns: [...names].map(name => ({ name })) }
  })
  const recordsNode = computed(() => ({
    tag: 'data-table',
    attrs: { density: 'normal', totals: 'false', height: 'fill' },
    children: (content.value.records?.columns || []).map(column => {
      if (typeof column === 'string') return { tag: 'column', attrs: { col: column } }
      const { key, ...attrs } = column
      return { tag: 'column', attrs: { ...attrs, col: key } }
    }),
  }))
  const seriesValue = computed(() => props.point.values.findIndex(value => value.key === props.point.selected?.key))
  function chooseSeries(event) {
    const index = Number(event.target.value)
    emit('series', index < 0 ? null : props.point.values[index].key)
  }
  async function run(action, index) {
    if (busyAction.value !== null) return
    busyAction.value = index
    actionError.value = false
    const current = request
    const success = await props.extension.run(action, { signal: current?.signal })
    if (request !== current || current?.signal.aborted) return
    actionError.value = !success
    busyAction.value = null
  }
  async function select(point) {
    const previous = content.value
    history.value = [...history.value, { content: previous, read: lastRead, point: currentPoint.value }]
    currentPoint.value = point
    const pending = resolve(signal => props.extension.select(previous.chart.onSelect, point, { signal }))
    // The selected chart can disappear while its query runs. Keep keyboard
    // focus inside the reading immediately, including during slow requests.
    await nextTick()
    detailHost.value?.querySelector('.dot-tip-back')?.focus({ preventScroll: true })
    await pending
  }
  async function back() {
    cancel()
    const parent = history.value.at(-1)
    request = new AbortController()
    lastRead = parent.read
    busyAction.value = null
    actionError.value = false
    result.value = { status: 'ready', content: parent.content }
    currentPoint.value = parent.point
    pane.value = parent.content.chart ? 'chart' : 'records'
    history.value = history.value.slice(0, -1)
    await nextTick()
    const host = detailHost.value
    const target = host?.querySelector('.dot-tip-detail-title, [role="img"][tabindex], button') || host
    target?.focus({ preventScroll: true })
  }
</script>

<style scoped>
  .dot-tip-detail {
    display: flex;
    flex-direction: column;
    min-height: 0;
    padding: 20px;
    gap: 16px;
    color: hsl(var(--foreground));
    background: hsl(var(--background));
  }
  .dot-detail-context:empty {
    display: none;
  }
  .dot-detail-context,
  .dot-detail-heading,
  .dot-detail-record-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    flex-shrink: 0;
  }
  .dot-detail-heading {
    align-items: flex-start;
  }
  .dot-detail-series {
    display: flex;
    align-items: center;
    gap: 12px;
    color: hsl(var(--muted-foreground));
    font-size: 12px;
  }
  .dot-detail-series select {
    max-width: 100%;
    padding: 6px 28px 6px 10px;
    border: 1px solid hsl(var(--border));
    border-radius: var(--radius, 0.5rem);
    color: hsl(var(--foreground));
    background: hsl(var(--background));
  }
  .dot-tip-detail-title {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
  }
  .dot-tip-detail-note {
    color: hsl(var(--muted-foreground));
    font-size: 12px;
    margin: 4px 0 0;
    overflow-wrap: anywhere;
  }
  .dot-detail-value {
    font-size: 22px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  .dot-detail-views {
    display: flex;
    flex-direction: column;
    min-height: 0;
    gap: 16px;
  }
  .dot-detail-chart {
    overflow-y: auto;
    min-height: 0;
  }
  .dot-detail-records {
    display: flex;
    flex-direction: column;
    min-height: 0;
    height: min(600px, calc(90dvh - 245px));
    gap: 12px;
  }
  .dot-detail-records[hidden] {
    display: none;
  }
  /* No rows to scroll through: the sheet keeps to its sentence, not a blank page of table. */
  .dot-detail-records.is-empty {
    height: auto;
  }
  .dot-detail-empty {
    margin: 0;
    padding: 24px 0;
    color: hsl(var(--muted-foreground));
    font-size: 14px;
  }
  .dot-detail-record-toolbar {
    font-size: 12px;
    color: hsl(var(--muted-foreground));
  }
  .dot-detail-records :deep(.dot-ntable),
  .dot-detail-records :deep(.dot-ntable-frame) {
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }
  .dot-detail-records :deep(.dot-ntable-scroll) {
    overflow: auto;
    overscroll-behavior: contain;
    flex: 1;
  }
  .dot-tip-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    flex-shrink: 0;
  }
  .dot-detail-status {
    padding: 24px 0;
    display: flex;
    align-items: center;
    gap: 12px;
  }
  @media (max-width: 600px) {
    .dot-tip-detail {
      padding: 16px;
      gap: 12px;
    }
    .dot-detail-heading {
      flex-wrap: wrap;
      gap: 8px;
    }
    .dot-detail-record-toolbar {
      flex-wrap: wrap;
      gap: 4px;
    }
  }
  @media print {
    .dot-tip-detail {
      display: none;
    }
  }
</style>
