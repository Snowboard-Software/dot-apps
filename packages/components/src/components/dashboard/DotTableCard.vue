<template>
  <CardWrapper
    :node="node"
    :dataset="dataset"
    :artifact="effectiveArtifact"
    :app-params="appParams"
    :param-values="paramValues"
    default-pane="data"
    :pane-labels="PANE_LABELS"
    :default-panes="['data', 'query']"
    root-classes="dot-card--table"
    error-fallback="Failed to load data"
    :query-body="queryBody"
    :query-meta="queryMeta"
    @update:param-values="$emit('update:paramValues', $event)"
  >
    <!-- The table's own tools teleport here; they hide with the table. -->
    <template #header-actions="{ shown }">
      <div v-show="shown" :id="actionsId" class="dot-table-actions" />
    </template>

    <template #skeleton>
      <TableCardSkeleton />
    </template>

    <!-- Primary content: the native table (shown on 'data' pane = defaultPane) -->
    <div class="dot-table-bleed dot-native-table-bleed" :class="{ 'dot-native-table-fill': fillsCard }">
      <div :class="tableWrapperClasses" :style="tableWrapperStyle">
        <NativeTable
          v-if="tableDataset.rows.length"
          :node="node"
          :dataset="tableDataset"
          :view-values="viewValues"
          :name="node.attrs?.title || ''"
          :actions-target="`#${actionsId}`"
          :clickable-rows="Boolean(clickFilterSpec)"
          @row-click="handleRowClick"
        />
        <div v-else class="dot-card-empty">No data</div>
      </div>
    </div>
  </CardWrapper>
</template>

<script>
  import { defineAsyncComponent } from 'vue'
  import { useAppStore } from '@/stores/appStore'
  import TableCardSkeleton from './TableCardSkeleton.vue'
  import { cardMixin } from './cardMixin.js'
  import CardWrapper from './CardWrapper.vue'
  import { parseClickFilter, extractTableFilterValue, toggleClickFilterValue } from '@/utils/clickFilter'

  const PANE_LABELS = { data: 'Data' }

  // The table engine is its own chunk: an app without tables never loads it,
  // and the skeleton holds the card's shape while it arrives.
  const NativeTable = defineAsyncComponent({
    loader: () => import('@/components/table/NativeTable.vue'),
    loadingComponent: TableCardSkeleton,
    delay: 0,
  })

  let nextId = 0

  export default {
    name: 'DotTableCard',
    components: {
      NativeTable,
      TableCardSkeleton,
      CardWrapper,
    },
    mixins: [cardMixin],
    props: {
      queryBody: { type: String, default: '' },
      queryMeta: { type: Object, default: null },
    },
    emits: ['update:paramValues'],
    data() {
      return { PANE_LABELS, actionsId: `dot-table-actions-${++nextId}` }
    },
    computed: {
      effectiveArtifact() {
        if (this.artifact && this.artifact.status !== 'pending') return this.artifact
        if (this.dataset?.status === 'failed') {
          return { status: 'failed', error: this.dataset.error || 'Query failed' }
        }
        if (this.dataset?.status === 'completed') {
          return {
            status: 'compiled',
            kind: 'table',
            empty_reason: this.dataset.rows?.length ? null : 'no_rows',
          }
        }
        return this.artifact
      },
      // The query's own rows; a cached artifact stands in until they arrive.
      tableDataset() {
        if (this.dataset?.rows?.length) return this.dataset
        const output = Array.isArray(this.artifact?.output) ? this.artifact.output : []
        return { columns: this.dataset?.columns || [], rows: output, row_count: output.length }
      },
      viewValues() {
        return useAppStore().viewValues
      },
      fillsCard() {
        return Boolean(this.node.attrs?.height || this.node.attrs?.['chart-height'])
      },
      clickFilterSpec() {
        return parseClickFilter(this.node.attrs?.['click-filter'])
      },
    },
    methods: {
      handleRowClick(row) {
        const spec = this.clickFilterSpec
        if (!spec) return
        const val = extractTableFilterValue(row, {
          filterName: spec.filterName,
          sourceField: spec.sourceField,
          columns: this.tableDataset?.columns || [],
        })
        const next = toggleClickFilterValue(this.paramValues, this.appParams, spec.filterName, val)
        if (next) this.$emit('update:paramValues', next)
      },
    },
  }
</script>

<style scoped>
  /* Pull in .dot-table-bleed / .dot-card :deep() rules.
     Without this, the bleed wrapper lives under DotTableCard's scope hash and
     CardWrapper's imported card-shared.css never matches it, leaving the
     standalone data-table card padded while the chart card's Data pane bleeds. */
  @import './card-shared.css';

  /* At rest a table card is its title and its table. The title row holds the title alone, across
     its whole width; the table's tools and the card's Source pill take no room in it. They float
     at its right end, over the title where it runs that far, and show when a viewer reaches for
     them (the rules below this style block). */
  .dot-card :deep(.dot-card-header:first-child) {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto auto;
    align-items: start;
    column-gap: 0;
  }
  .dot-card :deep(.dot-card-header > .dot-card-heading) {
    grid-area: 1 / 1 / 2 / -1;
  }
  /* A title that wraps does so in balanced lines, never leaving one word alone on the last. */
  .dot-card :deep(.dot-card-header > .dot-card-heading > .dot-card-title) {
    text-wrap: balance;
  }
  /* An untitled card keeps one line for its tools. */
  .dot-card :deep(.dot-card-header > .dot-card-heading:empty) {
    min-height: 28px;
  }
  .dot-table-actions,
  .dot-card :deep(.dot-card-header > .dot-card-pane-tabs) {
    /* Above the title, which its own opacity paints in a later layer. */
    position: relative;
    z-index: 1;
    grid-row: 1;
    display: flex;
    align-items: center;
    height: 28px;
    /* Centred on the title's line and adding nothing to the row: the margin box is one line tall. */
    margin-block: calc(var(--dot-card-title-size, 0.8125rem) * 0.6 - 14px);
    background: var(--dot-table-tools-bg);
  }
  .dot-card :deep(.dot-card-heading:empty ~ *) {
    margin-block: 0;
  }
  .dot-card {
    --dot-table-tools-bg: var(--dot-card-solid-bg, var(--dot-card-bg, hsl(var(--card))));
  }
  /* A soft edge where the tools cover the end of a long title. */
  .dot-table-actions {
    /* Menus must sit above the table's sticky headings and total row. */
    z-index: 10;
    grid-column: 2;
    justify-content: flex-end;
    min-width: 0;
    padding-left: 20px;
    background: linear-gradient(to right, transparent, var(--dot-table-tools-bg) 16px);
  }
  .dot-card :deep(.dot-card-header > .dot-card-pane-tabs) {
    grid-column: 3;
    padding-left: 4px;
  }

  /* On a phone the title and controls get their own rows instead of covering each other. */
  @media (hover: none), (max-width: 600px) {
    .dot-card :deep(.dot-card-header:first-child) {
      row-gap: 8px;
    }
    .dot-table-actions,
    .dot-card :deep(.dot-card-header > .dot-card-pane-tabs) {
      grid-row: 2;
      margin-block: 0;
    }
    .dot-table-actions {
      padding-left: 0;
    }
  }

  /* The native table draws its own edges: it keeps the card's padding. */
  .dot-native-table-bleed {
    margin-left: 0;
    margin-right: 0;
    margin-bottom: 0;
  }

  /* However the card gets its height (its markup, app CSS, a stretched grid row), the table fits
     inside it and scrolls; a card whose markup names a height hands it down to fill. */
  .dot-native-table-bleed,
  .dot-native-table-bleed > div {
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  .dot-native-table-fill,
  .dot-native-table-fill > div {
    height: 100%;
  }
</style>

<!-- Unscoped: the tools are the table's (teleported here) and the pill is CardWrapper's, so the
     rules that show them name both by class. Hidden, they still take keyboard focus, and focusing
     one shows them all. -->
<style>
  .dot-card.dot-card--table > .dot-card-header > :is(.dot-table-actions, .dot-card-pane-tabs) {
    opacity: 0;
    pointer-events: none;
    transition: opacity 120ms ease;
  }
  /* One rule per way in: a browser that cannot read one of them drops that rule alone. */
  .group\/card:hover > .dot-card.dot-card--table > .dot-card-header > :is(.dot-table-actions, .dot-card-pane-tabs),
  .dot-card.dot-card--table:hover > .dot-card-header > :is(.dot-table-actions, .dot-card-pane-tabs) {
    opacity: 1;
    pointer-events: auto;
  }
  .dot-card.dot-card--table:has(:focus-visible) > .dot-card-header > :is(.dot-table-actions, .dot-card-pane-tabs) {
    opacity: 1;
    pointer-events: auto;
  }
  .dot-card.dot-card--table:has(.dot-ntable-tools--pinned)
    > .dot-card-header
    > :is(.dot-table-actions, .dot-card-pane-tabs) {
    opacity: 1;
    pointer-events: auto;
  }
  /* A touch screen has no hover: keep the controls reachable on the first tap. */
  @media (hover: none) {
    .dot-card.dot-card--table > .dot-card-header > :is(.dot-table-actions, .dot-card-pane-tabs) {
      opacity: 1;
      pointer-events: auto;
    }
  }

  /* On paper a table that needs the page's width takes it and may break across pages
     (presentation.css). One shorter than a page moves whole to the next page instead, and a title
     never stays behind at the foot of a page without its table. */
  @media print {
    .dot-app-scope
      :is(.dot-default-card, .dot-card, .dot-card-content, .dot-table-bleed):has(.dot-ntable--paged.dot-ntable--whole) {
      break-inside: avoid !important;
    }
    .dot-card.dot-card--table > .dot-card-header {
      break-after: avoid;
    }
  }
</style>
