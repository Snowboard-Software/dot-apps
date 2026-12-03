<template>
  <span>
    <template v-for="(seg, i) in segments" :key="i">
      <button
        v-if="seg.cite"
        type="button"
        class="dot-cite"
        :class="{ 'dot-cite--outdated': outdated(seg.cite.q) }"
        @click.stop="citeTarget = seg.cite"
      >
        {{ seg.text }}
      </button>
      <template v-else>{{ seg.text }}</template>
    </template>
  </span>

  <SourceModal
    v-if="citeTarget"
    :title="citeTarget.q + '.' + citeTarget.col"
    :body="queryBodyByName(datasets, queries, citeTarget.q)"
    :meta="queryMetaByName(queries, citeTarget.q, datasets)"
    :row-count="datasets?.[citeTarget.q]?.rows?.length ?? null"
    :can-view-lineage="lineage.enabled"
    @close="citeTarget = null"
    @view-lineage="viewLineage"
  />
</template>

<script>
  import SourceModal from './SourceModal.vue'
  import { segmentText, queryBodyByName, queryMetaByName } from '@/utils/appLineage'
  import { useLineage } from '@/components/lineage/useLineage'
  import { APP_CONTEXT_KEY } from '@/composables/appContext'

  /**
   * Interpolated app text where every resolved `{{query.column}}` value is a
   * clickable citation opening the query that produced it. One component =
   * one lineage behavior for renderer text nodes and alert bodies alike.
   */
  export default {
    name: 'CitedText',
    components: { SourceModal },
    inject: { appContext: { from: APP_CONTEXT_KEY, default: null } },
    props: {
      text: { type: String, default: '' },
      datasets: { type: Object, default: () => ({}) },
      queries: { type: Array, default: () => [] },
    },
    setup() {
      return { lineage: useLineage() }
    },
    data() {
      return { citeTarget: null }
    },
    computed: {
      declaredNames() {
        const names = new Set()
        for (const q of this.queries || []) {
          if (q?.name) names.add(q.name)
        }
        return names
      },
      segments() {
        return this.text ? segmentText(this.text, this.datasets, this.declaredNames) : []
      },
    },
    methods: {
      // A number cited from a result that is likely to change dims like its card does.
      outdated(name) {
        const state = this.appContext?.freshnessOf?.(name)?.state
        return state === 'outdated' || state === 'mismatched'
      },
      queryBodyByName,
      queryMetaByName,
      // The citation carries the query AND the column, so lineage opens with that number's
      // source column already traced — the whole gesture in one click from the number.
      viewLineage() {
        const cite = this.citeTarget
        this.citeTarget = null
        this.lineage.open(cite)
      },
    },
  }
</script>

<style scoped>
  button.dot-cite {
    display: inline;
    padding: 0;
    margin: 0;
    border: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    line-height: inherit;
    letter-spacing: inherit;
    text-align: inherit;
    cursor: pointer;
    appearance: none;
    -webkit-appearance: none;
  }

  .dot-cite--outdated {
    opacity: 0.6;
    transition: opacity 0.3s ease;
  }
</style>
