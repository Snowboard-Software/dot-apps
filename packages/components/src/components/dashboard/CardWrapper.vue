<template>
  <div
    class="dot-card"
    :class="[rootClasses, { 'dot-card--outdated': freshnessDims }]"
    :data-card-id="node.attrs?.id || node.attrs?.source"
    :data-table-border="node.attrs?.['table-border']"
    :data-table-striped="node.attrs?.['table-striped']"
    :data-freshness="freshness?.state || null"
    :aria-busy="freshnessBusy ? 'true' : null"
  >
    <!-- A thin line while this card's numbers are being checked or replaced: full opacity
         when the same numbers are expected, the content dimmed when they are likely to change. -->
    <div v-if="freshnessLine" class="dot-card-progress" aria-hidden="true" />

    <!-- Title row with hover-reveal pane tabs.
         `dot-card-header` pins the gap to title→content (=card-stack-gap, 8px)
         so it stays in lockstep with the rest of the dashboard's spacing scale
         instead of being its own arbitrary mb-2. -->
    <div
      v-if="showTitle || cardSubtitle || clickFilterSpec || tools.length || chartToolbar || $slots['header-actions']"
      class="dot-card-header flex justify-between"
      :class="{
        'dot-card-header--chart': chartToolbar,
        'dot-card-header--renaming': renaming,
        'dot-card-header--defined': showTitle && definition,
      }"
    >
      <div class="dot-card-heading">
        <!-- In the app editor the words are retyped where they stand: a click opens them. -->
        <h3
          v-if="showTitle"
          class="dot-card-title"
          :class="[
            titleClasses,
            { 'dot-card-text--editable': canEditLayout, 'dot-card-title--defined': definition && renaming !== 'title' },
          ]"
          :data-dot-id="node.id ? node.id + ':title' : undefined"
          data-dot-tag="title"
          :data-dot-label="`Title: ${node.attrs.title}`"
          data-test="card-title"
          @click="beginRename('title', $event)"
        >
          <EditableText
            v-if="renaming === 'title'"
            :value="node.attrs.title"
            label="Title"
            @commit="rename('title', $event)"
            @cancel="cancelRename"
          />
          <!-- A defined metric is underlined as a defined table header is, and its sentence
               shows on hover, on keyboard focus and on a tap. -->
          <span v-else-if="definition" v-tooltip="definition" class="dot-defined" tabindex="0" data-test="card-defined">
            {{ node.attrs.title }}
          </span>
          <template v-else>{{ node.attrs.title }}</template>
        </h3>
        <p
          v-if="cardSubtitle"
          class="dot-card-subtitle"
          :class="{ 'dot-card-text--editable': canEditLayout }"
          :data-dot-id="node.id ? node.id + ':subtitle' : undefined"
          data-dot-tag="subtitle"
          :data-dot-label="`Subtitle: ${cardSubtitle}`"
          data-test="card-subtitle"
          @click="beginRename('subtitle', $event)"
        >
          <EditableText
            v-if="renaming === 'subtitle'"
            :value="cardSubtitle"
            label="Subtitle"
            @commit="rename('subtitle', $event)"
            @cancel="cancelRename"
          />
          <template v-else>{{ cardSubtitle }}</template>
        </p>
        <div v-if="clickFilterSpec" class="dot-click-filter-row">
          <button
            v-if="clickFilterActiveLabel"
            type="button"
            class="dot-click-filter-pill"
            data-test="click-filter-active"
            :title="`Clear ${clickFilterSpec.filterName} filter`"
            @click.stop="clearClickFilter"
          >
            <Icon icon="lucide:filter" class="h-3 w-3 shrink-0" />
            <span>Filtered: {{ clickFilterActiveLabel }}</span>
            <span class="dot-click-filter-x" aria-hidden="true">×</span>
          </button>
          <span v-else class="dot-click-filter-hint" data-test="click-filter-hint">
            <Icon icon="lucide:filter" class="h-2.5 w-2.5 shrink-0 opacity-65" />
            <span>Click to filter</span>
          </span>
        </div>
      </div>
      <!-- Card tools that act on the content (a table's drill controls) sit
           on the title row, left of the pane pills. `shown` says whether that
           content is on screen, so the tools can hide with it. -->
      <slot name="header-actions" :shown="onDefaultPane" />
      <div
        v-if="tools.length || chartToolbar"
        class="dot-card-pane-tabs flex shrink-0 items-center gap-1 transition-opacity"
        :class="{ 'dot-card-pane-tabs--open': toolsOpen }"
        :style="chartToolbarPinned && onDefaultPane ? { opacity: 1 } : undefined"
      >
        <!-- A KPI tile has no room for its tools beside its title, and over the title they
             hid its words, which may carry a definition: they wait behind one button. -->
        <Popover v-if="foldTools && tools.length" v-model:open="toolsOpen">
          <PopoverTrigger as-child>
            <button type="button" class="dot-pane-pill dot-card-more" aria-label="More" data-test="card-more">
              <Icon icon="lucide:ellipsis" class="size-4" />
            </button>
          </PopoverTrigger>
          <PopoverContent align="end" class="w-36 p-1" :disable-portal="true" @close-auto-focus="runPickedTool">
            <PopoverMenuItem v-for="tool in tools" :key="tool.key" :data-test="tool.test" @click="useTool(tool)">
              {{ tool.label }}
            </PopoverMenuItem>
          </PopoverContent>
        </Popover>
        <!-- Keyed by place: the one pane pill flips from "Data" to "Chart" where it stands,
             so keyboard focus (and the hover-revealed group) survives. -->
        <template v-else>
          <button
            v-for="tool in tools"
            :key="tool.key"
            v-tooltip="tool.tooltip"
            type="button"
            class="dot-pane-pill"
            :data-test="tool.test"
            @click="tool.run()"
          >
            {{ tool.label }}
          </button>
        </template>
        <!-- The chart stays mounted behind the other panes, so its actions
             (download, fullscreen, reset zoom) are hidden with it. -->
        <span v-if="chartToolbar" v-show="onDefaultPane" ref="chartToolbarTarget" class="dot-card-chart-actions" />
      </div>
    </div>

    <!-- Per-card filters, with the same stack-gap as the title row -->
    <div v-if="cardFilters.length" class="dot-card-header flex flex-wrap items-center gap-2">
      <template v-for="name in cardFilters" :key="name">
        <div v-if="paramDef(name)?.type === 'select'" class="flex items-center gap-1 text-xs text-gray-500">
          <span>{{ formatParamName(name) }}</span>
          <UiSelect
            :model-value="String(currentParamValue(name) || '__all__')"
            @update:model-value="updateParam(name, $event === '__all__' ? '' : $event)"
          >
            <SelectTrigger class="h-6 border-gray-200 bg-transparent px-2 py-0.5 text-xs dark:border-gray-700">
              <!-- Unset reads as the filter's placeholder, as on the filter bar. -->
              <SelectValue>{{ currentParamValue(name) || paramDef(name)?.placeholder || 'All' }}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">All</SelectItem>
              <SelectItem v-for="opt in paramDef(name)?.options || []" :key="opt" :value="opt">{{ opt }}</SelectItem>
            </SelectContent>
          </UiSelect>
        </div>
      </template>
    </div>

    <!-- Card content area -->
    <div class="dot-card-content" :class="[contentTransitionClass, contentClasses]" :style="contentStyle">
      <!-- Loading skeleton (each card provides its own shape) -->
      <template v-if="!artifact || artifact.status === 'pending'">
        <!-- The run ended and this card's data never arrived. -->
        <div v-if="freshness?.state === 'missing'" class="dot-card-empty" data-test="card-didnt-load">
          <p>Didn't load</p>
        </div>
        <slot v-else name="skeleton" />
      </template>

      <!-- Skeleton while the agent is actively rebuilding. -->
      <template v-else-if="showBuildingState">
        <slot name="skeleton" />
      </template>

      <!-- Build incomplete: muted empty state, no red. -->
      <div v-else-if="artifact && artifact.status === 'failed' && isBuildingError" class="dot-card-empty">
        <p>This chart hasn't been built yet.</p>
        <p class="text-[11px] opacity-75">Save the dashboard again to build it.</p>
      </div>

      <!-- Refused for the viewer's access: an answer, not a broken card, so
           muted. The error already names the table and who to ask (ENG-920).
           e2e error guards look for the data-test, since this is no alert. -->
      <div
        v-else-if="artifact && artifact.status === 'failed' && artifact.error_kind === 'access_denied'"
        class="dot-card-empty"
        data-test="card-access-denied"
      >
        <p class="max-w-sm leading-relaxed">{{ artifact.error || errorFallback }}</p>
      </div>

      <!-- A failed card. Readers of the page (the email capture, view_app, the load probe,
           e2e guards) find it by this data-test, never by role="alert": an app's own <alert> has that role. -->
      <Alert
        v-else-if="artifact && artifact.status === 'failed'"
        variant="destructive"
        class="py-2 text-xs"
        data-test="card-failed"
      >
        <AlertDescription>{{ artifact.error || errorFallback }}</AlertDescription>
      </Alert>

      <!-- Unsupported view: shape drift in cached chart code. Friendly
           empty state, not destructive: the user's filters are valid,
           the dashboard just needs a rebuild to regenerate code for the
           current schema. -->
      <div v-else-if="artifact && artifact.status === 'unsupported_view'" class="dot-card-empty">
        <Icon icon="lucide:circle-alert" class="h-5 w-5 shrink-0" />
        <p class="max-w-sm leading-relaxed">
          {{ artifact.error || "This view isn't supported for the current filters." }}
        </p>
      </div>

      <!-- Compiled but empty: the query ran and returned no rows (or no source
           is bound). Distinct from a failure: a data/filter issue, not a broken
           dashboard. Without this, a transient-empty or wrong-source dashboard
           reads as a cache/build bug (the ENG-917/934 misdiagnosis). -->
      <div v-else-if="isEmptyResult && onDefaultPane" class="dot-card-empty">
        <p>{{ emptyReasonMessage }}</p>
      </div>

      <!-- The other panes open beside the card's own content, which is only
           hidden meanwhile: unmounted, a chart lost what the viewer had done to
           it (a zoom, a hidden series, a sort) and a KPI came back with its
           trend at 0px (ENG-1945). It first mounts when its pane first shows:
           a chart drawn at no size (a card opening on Data) can come up blank. -->
      <template v-else>
        <div v-if="!isEmptyResult && contentOpened" v-show="onDefaultPane" class="dot-card-pane">
          <slot />
        </div>

        <!-- Data pane -->
        <div v-if="altPane === 'data'" class="dot-table-bleed">
          <div :class="tableWrapperClasses" :style="tableWrapperStyle">
            <!-- An app writes every figure in en-US (fmtNum), so the pane does too, for a reader who
                 reads that notation; DataTable shows anyone else the figures as written. -->
            <DataTable
              v-if="tableHtml"
              :table-data-string="tableHtml"
              :default_rows_per_page="dataRowsPerPage"
              :separators="EN_US_SEPARATORS"
            />
            <div v-else class="dot-card-empty">No data</div>
            <!-- A pane holding fewer rows than the query returned says so, so it
                 is never read as the whole answer. -->
            <p v-if="tableHtml && tableNote" class="dot-card-table-note">{{ tableNote }}</p>
          </div>
        </div>

        <!-- Code pane -->
        <div v-else-if="altPane === 'code'" class="dot-card-code-wrap">
          <CopyButton
            v-if="artifact?.code"
            v-tooltip="'Copy code'"
            :text="artifact.code"
            label="Copy code"
            icon-class="size-3.5"
            class="dot-card-code-copy"
          />
          <pre class="dot-card-code"><code v-dompurify-html="highlightedCode" class="hljs language-python" /></pre>
        </div>

        <!-- Request pane -->
        <div v-else-if="altPane === 'request'">
          <p class="text-xs text-gray-500">{{ node.attrs?.request || 'No request' }}</p>
        </div>
      </template>
    </div>

    <!-- How old the numbers are when they are not this run's. On screen only once the run
         gave up on them, or when a card waits unusually long; in print always, so a page
         saved mid-update carries its age. -->
    <p v-if="freshnessNote" class="dot-card-table-note" :class="freshnessNote.printOnly ? 'hidden print:block' : null">
      {{ freshnessNote.text }}
    </p>

    <SourceModal
      v-if="sourceOpen"
      :title="node.attrs?.title"
      :definition="definition"
      :body="sourceQuery.body"
      :meta="sourceQuery.meta"
      :row-count="sourceQuery.rowCount"
      :can-view-lineage="lineage.enabled"
      @close="sourceOpen = false"
      @view-lineage="viewLineage"
    />
  </div>
</template>

<script>
  import { computed, defineAsyncComponent, provide, ref } from 'vue'
  import DataTable from '@/components/DataTable.vue'
  import SourceModal from '@/components/dashboard/SourceModal.vue'
  import { Alert, AlertDescription } from '@/components/ui/alert'
  import { Popover, PopoverContent, PopoverMenuItem, PopoverTrigger } from '@/components/ui/popover'
  import { Select as UiSelect, SelectTrigger, SelectContent, SelectItem, SelectValue } from '@/components/ui/select'
  import { Icon } from '@iconify/vue'
  import { CopyButton } from '@/components/ui/copy-button'
  import { highlightCodeInner } from '@/utils/codeHighlight'
  import { cardMixin, cardHeightStyle } from './cardMixin.js'
  import { useLineage } from '@/components/lineage/useLineage'
  import { CARD_CHART_TOOLBAR } from '@/components/charts/chartToolbar'
  import { APP_CONTEXT_KEY } from '@/composables/appContext'
  import { worstState } from '@/stores/appFreshness/datasetFreshness'
  import { formatDataTime } from '@/utils/formatters'
  import { EN_US_SEPARATORS } from '@/utils/displayFormat'
  import { parseClickFilter, activeClickFilterLabel, clearClickFilterValue } from '@/utils/clickFilter'
  import { APP_LAYOUT_EDITOR } from './layout/editorKey'

  // Loads only when an author edits (MemberAppFrame preloads it).
  const EditableText = defineAsyncComponent(() => import('./layout/EditableText.vue'))

  export default {
    name: 'CardWrapper',
    components: {
      EditableText,
      CopyButton,
      DataTable,
      SourceModal,
      Alert,
      AlertDescription,
      Popover,
      PopoverContent,
      PopoverMenuItem,
      PopoverTrigger,
      UiSelect,
      SelectTrigger,
      SelectContent,
      SelectItem,
      SelectValue,
      Icon,
    },
    mixins: [cardMixin],
    inject: {
      agentWorkingRef: { from: 'agentWorking', default: false },
      isAppEditMode: { default: false },
      appContext: { from: APP_CONTEXT_KEY, default: null },
      // The app editor's hands-on card edits (MemberAppFrame); null everywhere else.
      layoutEditor: { from: APP_LAYOUT_EDITOR, default: null },
    },
    props: {
      /** The default/primary pane name for this card type (e.g. 'chart', 'data', 'view'). */
      defaultPane: { type: String, required: true },
      /** Map of pane key -> display label (e.g. { chart: 'Chart', data: 'Data' }). */
      paneLabels: { type: Object, required: true },
      /** Default list of panes when node.attrs.panes is not set. */
      defaultPanes: { type: Array, required: true },
      /** Fallback error message when artifact.error is empty. */
      errorFallback: { type: String, default: 'Failed to render' },
      /** Pre-built HTML table string for the data pane. */
      tableHtml: { type: String, default: '' },
      /** One line under that table where it holds fewer rows than the query returned. */
      tableNote: { type: String, default: '' },
      /** SQL query body for the Source modal. */
      queryBody: { type: String, default: '' },
      /** Query metadata (name, kind, connection, leadTable) for the Source modal. */
      queryMeta: { type: Object, default: null },
      /** Additional CSS classes on the root .dot-card element. */
      rootClasses: { type: [String, Array, Object], default: '' },
      /** Whether to apply the content transition class. */
      contentTransition: { type: Boolean, default: false },
      /** Native plot height excludes its legend and captions; let those extend the card. */
      intrinsicContentHeight: { type: Boolean, default: false },
      /** `false` hides the pane pills; `null`/`true` defer to the wrapper's own logic. */
      showTabsOverride: { type: Boolean, default: null },
      /**
       * Provenance of the Data pane when it lists rows from a query other than
       * `source` (a trend tile's spark series): { body, meta, rowCount, name }.
       * The Source modal shows it while that pane is open, so the SQL on offer
       * is always the SQL behind the rows on screen.
       */
      dataPaneSource: { type: Object, default: null },
      /** Rows per page of the Data pane's table. */
      dataRowsPerPage: { type: Number, default: 10 },
      /** Place the primary native chart's actions beside Data and Source. */
      chartToolbar: { type: Boolean, default: false },
      /** The card's own tools, before its panes and Source: `{ key, label, tooltip, test, run }`. */
      actions: { type: Array, default: () => [] },
      /** A KPI tile: its tools wait behind one button at the end of its title row. */
      foldTools: { type: Boolean, default: false },
    },
    setup(props) {
      const chartToolbarTarget = ref(null)
      const chartToolbarPinned = ref(false)
      // The qualifier a number needs to be read correctly ("vs plan", "latest
      // complete month"). `description` is the older spelling, kept working.
      const cardSubtitle = computed(() => props.node.attrs?.subtitle || props.node.attrs?.description || '')
      // The chart's full screen and its image stand without this header, so
      // they take its words from here, as a chat chart's take its own.
      provide(CARD_CHART_TOOLBAR, {
        target: chartToolbarTarget,
        pinned: chartToolbarPinned,
        title: computed(() => props.node.attrs?.title || ''),
        subtitle: cardSubtitle,
      })
      return { lineage: useLineage(), chartToolbarTarget, chartToolbarPinned, cardSubtitle, EN_US_SEPARATORS }
    },
    data() {
      return {
        // Captured height of the default pane (chart/data) so alt panes
        // (code/request) don't make the card shrink when switched to.
        lockedContentHeight: 0,
        sourceOpen: false,
        // The default pane has been on screen, so its content is mounted.
        contentOpened: false,
        // 'title' or 'subtitle' while the author retypes it in place, and whether from the keyboard.
        renaming: null,
        renamingByKeyboard: false,
        // A KPI tile's button has its tools open.
        toolsOpen: false,
      }
    },
    computed: {
      /** One sentence saying what the card's metric is: its title's tooltip, and the first words of Source. */
      definition() {
        return (this.node.attrs?.definition || '').trim()
      },
      clickFilterSpec() {
        return parseClickFilter(this.node.attrs?.['click-filter'])
      },
      clickFilterActiveLabel() {
        if (!this.clickFilterSpec) return null
        return activeClickFilterLabel(this.paramValues, this.clickFilterSpec.filterName)
      },
      /** The app editor lets the author retitle and remove this card. */
      canEditLayout() {
        return !!this.layoutEditor?.active.value && !!this.node.id
      },
      /** Whether this card's numbers are this run's own, or null where the surface does not track it. */
      freshness() {
        const stateOf = this.appContext?.freshnessOf
        if (typeof stateOf !== 'function') return null
        return worstState([stateOf(this.node.attrs?.source), stateOf(this.node.attrs?.['spark-source'])])
      },
      freshnessDims() {
        return ['outdated', 'mismatched'].includes(this.freshness?.state)
      },
      freshnessLine() {
        return ['confirming', 'outdated'].includes(this.freshness?.state)
      },
      freshnessBusy() {
        return ['pending', 'confirming', 'outdated'].includes(this.freshness?.state)
      },
      freshnessNote() {
        const fresh = this.freshness
        if (!fresh) return null
        if (this.freshnessBusy && this.appContext?.freshnessSlow) return { text: 'Still loading' }
        const at = formatDataTime(fresh.computedAt)
        if (!at) return null
        if (fresh.state === 'kept') return { text: `Data from ${at}` }
        if (this.freshnessLine) return { text: `Data from ${at}`, printOnly: true }
        return null
      },
      agentIsWorking() {
        const val = this.agentWorkingRef
        return val && typeof val === 'object' && 'value' in val ? val.value : !!val
      },
      onDefaultPane() {
        return this.activePane === this.defaultPane
      },
      /** The pane open instead of the card's own content, if any. */
      altPane() {
        return this.onDefaultPane ? null : this.activePane
      },
      isEmptyResult() {
        return this.artifact?.status === 'compiled' && !!this.artifact.empty_reason
      },
      // "Ran successfully but nothing to show": distinguishes an empty result
      // (no rows for the filters / no source bound) from a real failure, so it
      // doesn't read as a broken dashboard needing a rebuild (ENG-917/934).
      emptyReasonMessage() {
        if (this.artifact?.empty_reason === 'no_dataset') {
          return 'No data source connected for this card.'
        }
        return 'No data for the current filters. Try a wider date range or clear them.'
      },
      // Transient backend handshake while the agent is still compiling: render as a skeleton, not an error.
      isBuildingError() {
        const err = this.artifact?.error
        if (!err) return false
        return /not compiled yet|rebuild the dashboard/i.test(err)
      },
      // Skeleton only while the agent is actively rebuilding; otherwise the not-built empty state takes over.
      showBuildingState() {
        if (this.artifact?.status !== 'failed') return false
        return this.isAppEditMode && this.agentIsWorking
      },
      availablePanes() {
        // Always expose Query when there's SQL behind the card, regardless of the author's panes= attr.
        const panes = this.parseCommaSeparated(this.node.attrs?.panes, this.defaultPanes)
        if (this.queryBody && !panes.includes('query')) panes.push('query')
        return panes
      },
      /** Inline-switchable panes: 'query' opens the Source modal instead. */
      inlinePanes() {
        return this.availablePanes.filter(pane => pane !== 'query')
      },
      /**
       * One pill per pane the viewer can switch TO, never the one they are on:
       * a chart shows a single "Data" pill, which reads "Chart" once clicked.
       * The pill names the destination, like the Source button next to it.
       */
      panePills() {
        return this.inlinePanes.filter(pane => pane !== this.activePane)
      },
      showPanePills() {
        // The attr and the card's own override can only hide; what's left is
        // whether there is a second pane to go to at all.
        if (this.node.attrs?.['show-tabs'] === 'false' || this.showTabsOverride === false) return false
        return this.inlinePanes.length > 1
      },
      /** What the Source modal describes: the rows on screen, not always `source`. */
      sourceQuery() {
        if (this.activePane === 'data' && this.dataPaneSource) return this.dataPaneSource
        return {
          body: this.queryBody,
          meta: this.queryMeta,
          rowCount: this.dataset?.rows?.length ?? null,
          name: this.node.attrs?.source,
        }
      },
      /** Independent of the pane pills so compact cards (KPIs) still expose provenance. */
      showSourcePill() {
        if (this.node.attrs?.['show-tabs'] === 'false') return false
        return !!this.sourceQuery.body?.trim()
      },
      /** The title row's tools in order: the card's own, the panes to switch to, then Source. */
      tools() {
        const panes = this.showPanePills ? this.panePills : []
        return [
          ...this.actions,
          ...panes.map((pane, i) => ({
            key: `pane-${i}`,
            label: this.paneLabel(pane),
            test: `card-pane-pill-${pane}`,
            run: () => (this.activePane = pane),
          })),
          ...(this.showSourcePill
            ? [{ key: 'source', label: 'Source', test: 'card-source-pill', run: () => (this.sourceOpen = true) }]
            : []),
        ]
      },
      // Rendered as markup rather than highlighted in place: hljs rewriting
      // the element Vue patches left the pane on the first code it showed.
      highlightedCode() {
        const code = this.artifact?.code
        if (!code) return 'No code'
        return highlightCodeInner(code, 'python')
      },
      contentTransitionClass() {
        return this.contentTransition ? 'dot-content-transition' : ''
      },
      /**
       * Override the mixin's `contentStyle`. An explicit height sizes the card's own content
       * (a chart), so only the default pane is held to it. Another pane (a table, code)
       * starts at the default pane's rendered height, so switching does not make the card
       * jump, and grows from there: held to the chart's height it scrolled inside the card
       * and clipped the table's bleed to the card edges.
       */
      contentStyle() {
        const base = cardHeightStyle(this.node)
        if (this.onDefaultPane) {
          return this.intrinsicContentHeight && base.height ? { minHeight: base.height } : base
        }
        const minHeight = this.lockedContentHeight > 0 ? `${this.lockedContentHeight}px` : base.height
        return minHeight ? { minHeight } : {}
      },
    },
    watch: {
      // The pills can vanish while the viewer is off the default pane (a trend
      // tile whose series stops resolving after a filter change), and a pane
      // with no way back is a dead end. Snap back to the default pane.
      showPanePills(visible) {
        if (!visible && this.activePane !== this.defaultPane) this.activePane = this.defaultPane
      },
      onDefaultPane(shown) {
        if (shown) this.contentOpened = true
      },
      renaming(field) {
        if (field) this.toolsOpen = false
      },
    },
    created() {
      // Runs after the mixin's created(): 'query' no longer has an inline
      // pane (the Source modal replaced it), so legacy default-pane="query"
      // or panes="query,…" initials must land on the real default pane.
      if (this.activePane === 'query') this.activePane = this.defaultPane
      this.contentOpened = this.onDefaultPane
    },
    mounted() {
      this.$nextTick(() => this.observeContentHeight())
    },
    beforeUnmount() {
      this._contentObserver?.disconnect()
      this._contentObserver = null
    },
    methods: {
      /** A tool picked from a KPI tile's button acts once the menu has gone: while the menu fades
          out it still takes Escape, which then never reached the dialog the tool opened. */
      useTool(tool) {
        this._pickedTool = tool
        this.toolsOpen = false
      },
      runPickedTool() {
        const tool = this._pickedTool
        this._pickedTool = null
        tool?.run()
      },
      beginRename(field, event) {
        if (!this.canEditLayout || this.renaming) return
        this.renaming = field
        // Opened from the handle's Enter (a click with no pointer): the focus goes back there after.
        this.renamingByKeyboard = event?.detail === 0
      },
      rename(field, text) {
        this.renaming = null
        this.layoutEditor?.rename(this.node.id, { [field]: text }, { keyboard: this.renamingByKeyboard })
      },
      cancelRename() {
        this.renaming = null
        if (this.renamingByKeyboard)
          this.$nextTick(() => this.$el.closest?.('[data-layout-id]')?.querySelector('.dot-layout-grip')?.focus())
      },
      paneLabel(pane) {
        return this.paneLabels[pane] || pane
      },
      clearClickFilter() {
        if (!this.clickFilterSpec) return
        this.$emit('update:paramValues', clearClickFilterValue(this.paramValues, this.clickFilterSpec.filterName))
      },
      viewLineage() {
        this.sourceOpen = false
        this.lineage.open({ q: this.sourceQuery.meta?.name || this.sourceQuery.name })
      },
      observeContentHeight() {
        if (typeof ResizeObserver === 'undefined') return
        const el = this.$el?.querySelector?.('.dot-card-content')
        if (!el) return
        this._contentObserver?.disconnect()
        this._contentObserver = new ResizeObserver(entries => {
          if (!this.onDefaultPane) return
          if (this.artifact?.status !== 'compiled') return
          const h = entries[0]?.contentRect?.height ?? 0
          // Skip skeleton/transition snapshots that briefly measure tiny.
          if (h > 24) this.lockedContentHeight = h
        })
        this._contentObserver.observe(el)
      },
    },
  }
</script>

<style scoped>
  @import './card-shared.css';

  .dot-content-transition {
    transition: opacity 0.2s ease;
  }

  /* Numbers likely to change (other filters, another version, an older result): the content
     dims as a filter change always has; the title stays, so the viewer finds their card. */
  .dot-card--outdated .dot-card-content {
    opacity: 0.6;
    transition: opacity 0.3s ease;
  }

  /* The card's own progress line, in its top padding: takes no layout space. */
  .dot-card-progress {
    position: relative;
    height: 0;
  }
  .dot-card-progress::before {
    content: '';
    position: absolute;
    top: calc(var(--dot-card-padding, 0.75rem) * -0.5 - 1px);
    left: 0;
    right: 0;
    height: 2px;
    border-radius: 9999px;
    background: linear-gradient(90deg, transparent, hsl(var(--primary, 40 96% 47%)), transparent);
    background-size: 200% 100%;
    animation: dot-card-progress-slide 1.8s ease-in-out infinite;
  }
  @keyframes dot-card-progress-slide {
    0% {
      background-position: -200% 0;
    }
    100% {
      background-position: 200% 0;
    }
  }
  /* Still there without motion: a static tint says the same. */
  @media (prefers-reduced-motion: reduce) {
    .dot-card-progress::before {
      animation: none;
      background: hsl(var(--primary, 40 96% 47%) / 0.35);
    }
  }
  @media print {
    .dot-card-progress {
      display: none;
    }
  }

  /* Holds the card's own content without a box of its own, so the content
     lays out in .dot-card-content exactly as it did before the panes moved
     beside it. */
  .dot-card-pane {
    display: contents;
  }

  /* Words the author can retype: they answer the pointer as text does. */
  .dot-card-text--editable {
    width: fit-content;
    max-width: 100%;
    cursor: text;
    border-radius: 0.375rem;
    transition: background-color var(--duration-fast) var(--ease-out);
  }
  .dot-card-text--editable:hover {
    background: hsl(var(--foreground, 0 0% 10%) / 0.05);
    box-shadow: 0 0 0 0.25rem hsl(var(--foreground, 0 0% 10%) / 0.05);
  }

  /* A defined title's words stay inline, so a title cut over several lines (`line-clamp-2`) is
     cut as it is without a definition. A click does nothing here, so no pointing hand. */
  .dot-card-title .dot-defined {
    cursor: help;
  }
  /* Cut to one line (`title-class="truncate"`), the words clip themselves: they end in their
     ellipsis, and the tooltip points at the words on screen rather than past the cut. The
     dotted line below the last baseline stays inside their clip and the title's, as on a table
     header, and the focus ring is drawn inside the words, where the cut does not clip it. */
  .dot-card-title.truncate .dot-defined {
    display: inline-block;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    vertical-align: top;
    padding-bottom: 4px;
    margin-bottom: -4px;
  }
  /* More than one class: card-shared.css's `h3.dot-card-title { margin: 0 }` outweighs one. */
  .dot-card-title.truncate.dot-card-title--defined {
    padding-bottom: 4px;
    margin-bottom: -4px;
  }
  .dot-card-title.truncate .dot-defined:focus-visible {
    outline-offset: -2px;
  }
  /* A defined title is still words to retype, not the pointer its tooltip would give it. */
  .dot-card-text--editable .dot-defined {
    cursor: inherit;
  }
  /* While retyped, the words stay where they were, on one line as a field's would be, and
     the card's tools keep their place unseen: on a narrow tile they cover the label typed. */
  .dot-card-text--editable:has(.dot-editable-text) {
    width: auto;
    background: none;
    box-shadow: none;
  }
  .dot-card-text--editable :deep(.dot-editable-text) {
    white-space: nowrap;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .dot-card-header--renaming .dot-card-pane-tabs {
    visibility: hidden;
  }

  /* The tools wait for the pointer or keyboard focus only where there is
     hover; without it they are always on screen. Hidden here, never by an
     `opacity-0` utility: an app's `.dot-app-scope .opacity-0` loads after these
     rules at the same weight, so it kept the row hidden on touch screens,
     where nothing can reveal it, and under keyboard focus. */
  @media (hover: hover) and (pointer: fine) {
    .dot-card-pane-tabs {
      opacity: 0;
    }
    .group\/card:hover .dot-card-pane-tabs,
    .dot-card-pane-tabs:focus-within,
    .dot-card-pane-tabs--open {
      opacity: 1;
    }
  }

  /* A KPI tile's tools wait behind one button (`foldTools`) at the end of its
     title row, level with the title's first line, so the buttons of a strip
     stand in one line. Beside the title it keeps a place of its own, and the
     heading takes the rest of the row: a centred title is centred in it, and a
     title being retyped has all of it. */
  .dot-card-kpi .dot-card-header {
    column-gap: 0.25rem;
  }
  .dot-card-kpi .dot-card-heading {
    flex: 1 1 auto;
  }
  .dot-card-kpi .dot-card-pane-tabs {
    align-self: flex-start;
    gap: 0;
  }
  .dot-card-more {
    display: inline-flex;
    padding: 0.25rem;
  }
  /* Where there is hover the button shows only while the pointer or the
     keyboard is on the tile, so a title without a definition keeps the whole
     row at rest, as it always has: the button lies over the row's end, on a
     solid colour. A defined title keeps the button beside it, since over the
     title it would hide the words that carry the definition. */
  @media (hover: hover) and (pointer: fine) {
    .dot-card-kpi .dot-card-header:not(.dot-card-header--defined) {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
    }
    .dot-card-kpi .dot-card-header:not(.dot-card-header--defined) > * {
      grid-area: 1 / 1;
    }
    /* Positioned: the title's own opacity paints it above anything that is not.
       A transparent card has no colour of its own to cover the title with, so
       the button takes the one a table's frozen header paints. */
    .dot-card-kpi .dot-card-header:not(.dot-card-header--defined) > .dot-card-pane-tabs {
      position: relative;
      justify-self: end;
      background: var(--dot-card-solid-bg, var(--dot-card-bg, hsl(var(--card, 0 0% 100%))));
    }
  }

  .dot-click-filter-row {
    display: flex;
    align-items: center;
    margin-top: 0.2rem;
  }

  .dot-click-filter-hint {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    font-size: 0.6875rem;
    line-height: 1.1;
    color: hsl(var(--muted-foreground));
    opacity: 0.72;
    user-select: none;
  }

  .dot-click-filter-pill {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    padding: 0.125rem 0.5rem;
    border-radius: 9999px;
    border: 1px solid hsl(var(--primary) / 0.35);
    background: hsl(var(--primary) / 0.12);
    color: hsl(var(--foreground));
    font-size: 0.6875rem;
    font-weight: 500;
    line-height: 1.3;
    cursor: pointer;
    transition: background-color 120ms ease, border-color 120ms ease;
  }

  .dot-click-filter-pill:hover {
    background: hsl(var(--primary) / 0.2);
    border-color: hsl(var(--primary) / 0.55);
  }

  .dot-click-filter-x {
    font-size: 0.8125rem;
    line-height: 1;
    opacity: 0.7;
    margin-left: 0.05rem;
  }
</style>

<!-- Unscoped: the Code pane's <span class="hljs-keyword"> arrive as markup
     from hljs, so those spans never receive Vue's scoped data-v attribute. The
     theme rules must be global to match. Previously code.css was reaching
     dashboards only because ChatComponent's non-scoped style import had been
     loaded first; navigating to an app directly left the Query pane unstyled. -->
<style>
  @import '@/styles/code.css';
</style>
