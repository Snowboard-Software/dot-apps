<template>
  <!-- z-[200]: this can be opened from INSIDE the lineage overlay (z-[150]), so it must sit above it. -->
  <DialogShell
    :title="title || 'Source'"
    max-width="max-w-2xl"
    z="z-[200]"
    data-test="source-modal"
    @close="$emit('close')"
  >
    <template #subtitle>
      <span class="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <span v-if="meta?.name" class="font-mono">{{ meta.name }}</span>
        <span
          v-if="kindLabel"
          class="rounded bg-gray-100 px-1.5 py-px font-medium text-gray-600 dark:bg-gray-800 dark:text-gray-300"
        >
          {{ kindLabel }}
        </span>
        <span v-if="meta?.leadTable">{{ meta.leadTable }}</span>
        <span v-if="meta?.connection">{{ meta.connection }}</span>
        <span v-if="rowCount != null">{{ rowCount }} {{ rowCount === 1 ? 'row' : 'rows' }}</span>
      </span>
    </template>
    <template #actions>
      <!-- Escalation from "here is the SQL" to "where the SQL's data comes from". Hidden on the
           public embed, which has no lineage endpoint to call. -->
      <button
        v-if="canViewLineage"
        data-test="source-modal-lineage"
        class="flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-700 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-gray-200"
        @click="$emit('view-lineage')"
      >
        <Icon icon="lucide:git-fork" class="size-3.5" />
        View lineage
      </button>
      <CopyButton
        v-if="body"
        v-tooltip="'Copy'"
        :text="text"
        data-test="source-modal-copy"
        class="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700 dark:hover:bg-gray-800 dark:hover:text-gray-200"
      />
    </template>
    <!-- What the metric is, in words, before the query that computes it. -->
    <p
      v-if="definition"
      class="text-13 m-0 border-b border-line px-5 py-3 leading-relaxed text-ink"
      data-test="source-modal-definition"
    >
      {{ definition }}
    </p>
    <pre
      v-if="body"
      class="m-0 max-h-[60vh] overflow-auto whitespace-pre px-5 py-4 font-mono text-xs leading-relaxed text-gray-800 dark:text-gray-200"
    ><code v-dompurify-html="highlighted" class="hljs" :class="`language-${language}`" /></pre>
    <p v-else class="m-0 px-5 py-4 text-xs leading-relaxed text-gray-500 dark:text-gray-400">
      {{
        meta?.kind === 'data'
          ? 'Values are built into the app. No query runs for this card.'
          : 'No query available for this card.'
      }}
    </p>
  </DialogShell>
</template>

<script>
  import { Icon } from '@iconify/vue'
  import DialogShell from '@/components/ui/dialog/DialogShell.vue'
  import { highlightCodeInner } from '@/utils/codeHighlight'
  import { CopyButton } from '@/components/ui/copy-button'
  import { queryWithCompiledSql } from '@/utils/queryText'

  const KIND_LABELS = {
    sql: 'SQL',
    'raw-sql': 'SQL',
    sql_request: 'SQL',
    dbt_sl_request: 'dbt',
    python: 'Python',
    api: 'API',
    api_request: 'API',
    data: 'Inline data',
  }

  export default {
    name: 'SourceModal',
    components: { Icon, DialogShell, CopyButton },
    props: {
      title: { type: String, default: '' },
      /** The card's definition of its metric, shown above the query. */
      definition: { type: String, default: '' },
      body: { type: String, default: '' },
      meta: { type: Object, default: null },
      rowCount: { type: Number, default: null },
      canViewLineage: { type: Boolean, default: false },
    },
    emits: ['close', 'view-lineage'],
    computed: {
      kindLabel() {
        if (this.meta?.language === 'malloy') return 'Malloy'
        if (this.meta?.language === 'cubejs') return 'Cube'
        const kind = this.meta?.kind
        return kind ? KIND_LABELS[kind] || kind : null
      },
      text() {
        return queryWithCompiledSql(this.body, this.meta?.warehouseSql)
      },
      language() {
        return this.meta?.kind === 'python' ? 'python' : 'sql'
      },
      // Rendered as markup, as CardWrapper's Code pane does: highlighting the
      // element in place made hljs warn about the <code> inside it on every
      // open, and replaced the nodes Vue patches, so new text never showed.
      highlighted() {
        return highlightCodeInner(this.text, this.language)
      },
    },
  }
</script>
