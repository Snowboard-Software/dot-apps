<template>
  <button
    v-if="isActionButton"
    v-bind="actionButtonAttrs"
    :class="['dot-action-btn', layoutClasses, { 'dot-action-btn--running': actionRunning }]"
    :disabled="isActionDisabled"
    :aria-busy="actionRunning"
    @click="handleActionClick"
  >
    <span v-if="actionRunning" class="dot-action-spinner" aria-hidden="true" />
    <DashboardRenderer
      v-for="(child, index) in children"
      :key="child.id || index"
      :node="child"
      :datasets="datasets"
      :artifacts="artifacts"
      :queries="queries"
      :app-params="scopedAppParams"
      :param-values="scopedParamValues"
      :theme="theme"
      :parent-grid-cols="childGridCols"
      @update:param-values="emitParamValues"
      @edit-card="$emit('edit-card', $event)"
      @alert-card="$emit('alert-card', $event)"
      @action-completed="$emit('action-completed', $event)"
    />
    <CitedText v-if="node.text" :text="node.text" :datasets="datasets" :queries="queries" />
  </button>

  <component
    :is="resolvedTag"
    v-else-if="!isCustomComponent"
    v-bind="passthroughAttrs"
    :class="[layoutClasses, { 'dot-text--editable': textEditable }]"
    v-on="textEditable && !editingText ? { click: beginTextEdit } : {}"
  >
    <DashboardRenderer
      v-for="(child, index) in children"
      :key="child.id || index"
      :node="child"
      :datasets="datasets"
      :artifacts="artifacts"
      :queries="queries"
      :app-params="scopedAppParams"
      :param-values="scopedParamValues"
      :theme="theme"
      :parent-grid-cols="childGridCols"
      @update:param-values="emitParamValues"
      @edit-card="$emit('edit-card', $event)"
      @alert-card="$emit('alert-card', $event)"
      @action-completed="$emit('action-completed', $event)"
    />
    <!-- A heading or paragraph of plain text is retyped where it stands in the app editor. -->
    <EditableText
      v-if="editingText"
      :value="node.text"
      label="Text"
      @commit="commitText"
      @cancel="editingText = false"
    />
    <CitedText v-else-if="node.text" :text="node.text" :datasets="datasets" :queries="queries" />
  </component>

  <div
    v-else-if="tagName === 'chart' || tagName === 'kpi'"
    v-bind="{ ...selectionAttrs, ...layoutAttrs }"
    :class="[cardClasses(node), cardLayoutClasses]"
    :style="cardStyle"
  >
    <CardLayoutHandles v-if="layoutEditing" :node-id="node.id" />
    <DotChartCard
      :node="node"
      :dataset="datasetForNode"
      :spark-dataset="sparkDatasetForNode"
      :spark-query-body="sparkQueryBodyForNode"
      :spark-query-meta="sparkQueryMetaForNode"
      :artifact="artifactForNode"
      :query-body="queryBodyForNode"
      :query-meta="queryMetaForNode"
      :datasets="markerDatasets"
      :app-params="appParams"
      :param-values="paramValues"
      @update:param-values="$emit('update:paramValues', $event)"
      @edit-card="$emit('edit-card', $event)"
      @alert-card="$emit('alert-card', $event)"
    />
  </div>

  <div
    v-else-if="tagName === 'data-table'"
    v-bind="{ ...selectionAttrs, ...layoutAttrs }"
    :class="[cardClasses(node), cardLayoutClasses]"
    :style="cardStyle"
  >
    <CardLayoutHandles v-if="layoutEditing" :node-id="node.id" />
    <DotTableCard
      :node="node"
      :dataset="datasetForNode"
      :artifact="artifactForNode"
      :query-body="queryBodyForNode"
      :query-meta="queryMetaForNode"
      :app-params="appParams"
      :param-values="paramValues"
      @update:param-values="$emit('update:paramValues', $event)"
    />
  </div>

  <DotFilterBar
    v-else-if="tagName === 'filter-bar'"
    v-bind="{ ...selectionAttrs, ...layoutAttrs }"
    :class="[node.attrs?.class, barLayoutClasses]"
    :params="barParams"
    :param-values="paramValues"
    :datasets="datasets"
    :filters="node.attrs?.filters"
    :orientation="node.attrs?.orientation || 'horizontal'"
    :sticky="node.attrs?.sticky != null && node.attrs.sticky !== 'false'"
    @update:param-values="$emit('update:paramValues', $event)"
  >
    <CardLayoutHandles v-if="layoutEditing" :node-id="node.id" />
  </DotFilterBar>

  <!-- A single control placed inline anywhere in the body. `for` (or `name`)
       names a declared <filter>; renders just that one widget, inline. -->
  <DotFilterBar
    v-else-if="tagName === 'control'"
    v-bind="selectionAttrs"
    :class="node.attrs?.class"
    :params="barParams"
    :param-values="paramValues"
    :datasets="datasets"
    :filters="node.attrs?.for || node.attrs?.name"
    :orientation="node.attrs?.orientation || 'horizontal'"
    inline
    @update:param-values="$emit('update:paramValues', $event)"
  />

  <div v-else-if="tagName === 'tabs'" v-bind="selectionAttrs" :class="node.attrs?.class">
    <DotTabs
      :node="node"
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
  </div>

  <DotTab v-else-if="tagName === 'tab'" :node="node" :active="active" data-dot-tag="tab">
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
  </DotTab>

  <DotAlert
    v-else-if="tagName === 'alert'"
    v-bind="selectionAttrs"
    :node="node"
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

  <DotIf
    v-else-if="tagName === 'if'"
    :node="node"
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

  <DotMarkdown
    v-else-if="tagName === 'md' || tagName === 'markdown'"
    v-bind="selectionAttrs"
    :class="spanClass"
    :node="node"
    :datasets="datasets"
    :queries="queries"
  />

  <DotHtmlAsset v-else-if="isHtmlAsset" :node="node" />

  <CitedText v-else-if="tagName === '__text__'" :text="node.text" :datasets="datasets" :queries="queries" />
</template>

<script>
  import { computed, defineAsyncComponent, shallowRef } from 'vue'
  import { storeToRefs } from 'pinia'
  import { useUserStore } from '@/stores/userStore'
  import { useGlobalStore } from '@/stores/globalStore'
  import { APP_CONTEXT_KEY } from '@/composables/appContext'
  import { getApiBaseUrl } from '@/axiosInstance'
  import {
    encodeAppPath,
    resolveAssetUrlContext,
    rewriteCssAssetUrls,
    rewriteElementAssetAttrs,
  } from '@/utils/appAssetUrl'
  import { buildCardTintStyle, mergeCardStyle } from '@/utils/cardTint'
  import { nodeSelectionAttrs } from '@/utils/dashboardSelection'
  import { queryBodyByName, queryMetaByName } from '@/utils/appLineage'
  import { sectionScope, scopeParamValues, unscopeParamValues } from '@/utils/appSections'
  import CitedText from './CitedText.vue'
  import DotTableCard from './DotTableCard.vue'
  import DotFilterBar from './DotFilterBar.vue'
  import DotTabs from './DotTabs.vue'
  import DotTab from './DotTab.vue'
  import DotAlert from './DotAlert.vue'
  import DotIf from './DotIf.vue'
  import DotMarkdown from './DotMarkdown.vue'
  import DotHtmlAsset from './DotHtmlAsset.vue'
  import { APP_LAYOUT_EDITOR, CARD_EDIT } from './layout/editorKey'
  import { gridColumns, isEditableText } from '@/utils/appLayout'
  import { ensureAppUtilitiesLoaded } from '@/composables/useAppUtilities'
  import { isStaticBundleMode } from '@/utils/staticBundle'
  import './presentation.css'

  // Lazy-load DotChartCard to keep Plotly.js (4.5MB) out of the critical path.
  // Tables, KPIs, and filters render immediately; charts load asynchronously.
  const DotChartCard = defineAsyncComponent(() => import('./DotChartCard.vue'))
  // The editor's hand-edit controls load only when an author edits (MemberAppFrame preloads them).
  const CardLayoutHandles = defineAsyncComponent(() => import('./layout/CardLayoutHandles.vue'))
  const EditableText = defineAsyncComponent(() => import('./layout/EditableText.vue'))

  const LEGACY_TAG_ALIASES = {
    'dot-chart-card': 'chart',
    'dot-table-card': 'data-table',
    'dot-filter-bar': 'filter-bar',
    'dot-tabs': 'tabs',
    'dot-tab': 'tab',
    'dot-alert': 'alert',
  }
  // `__text__` is synthesized by the parser to inline text fragments next to
  // element siblings in mixed-content parents (alerts, text blocks). Treat
  // it as a custom tag so the v-else-if branch renders it as a <span>
  // instead of falling through to the generic `<component :is>` path —
  // which would emit a literal `<__text__>` element AND attach select-mode
  // data-dot-* attrs to each synthetic fragment.
  const CUSTOM_TAGS = new Set([
    'chart',
    'kpi',
    'data-table',
    'filter-bar',
    'control',
    'tabs',
    'tab',
    'alert',
    'if',
    'md',
    'markdown',
    '__text__',
  ])
  // <script>, <style>, <link> need imperative DOM mounting because Vue's
  // template renderer never executes injected <script>s. DotHtmlAsset
  // handles them via document.createElement + insertBefore.
  const HTML_ASSET_TAGS = new Set(['script', 'style', 'link'])

  function canonicalTag(node) {
    const tag = node?.tag || 'div'
    return LEGACY_TAG_ALIASES[tag] || tag
  }

  // HTML boolean `disabled` parses to `""` (empty string) in the AST; test key
  // presence and only treat explicit `false` / `"false"` as enabled.
  function isDisabledAttr(attrs) {
    return (
      Object.prototype.hasOwnProperty.call(attrs || {}, 'disabled') &&
      attrs.disabled !== false &&
      attrs.disabled !== 'false'
    )
  }

  // Tailwind JIT needs literal class names. Chart cards need full width to
  // stay legible. (KPI strips size intrinsically instead — see the
  // .dot-kpis-strip rules — because viewport breakpoints lie inside narrow
  // containers like the builder's split view.)
  const GRID_COLS_CLASS = {
    1: 'grid-cols-1',
    2: 'grid-cols-1 sm:grid-cols-2',
    3: 'grid-cols-1 sm:grid-cols-2 xl:grid-cols-3',
    4: 'grid-cols-1 sm:grid-cols-2 xl:grid-cols-4',
    5: 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5',
    6: 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6',
    // Sized by hand in twelfths (app_layout_edit): the widths hold from a tablet up, two
    // cards a row below that, and print lays them two-up as every multi-column grid.
    12: 'grid-cols-1 sm:grid-cols-2 md:grid-cols-12',
  }
  // A card's `span` in a `<grid cols>`: at each breakpoint above, as many of the columns
  // the grid lays out there as the span asks for, never more (the app sheet ships
  // every responsive col-span).
  const GRID_COL_STEPS = {
    2: [['sm:', 2]],
    3: [
      ['sm:', 2],
      ['xl:', 3],
    ],
    4: [
      ['sm:', 2],
      ['xl:', 4],
    ],
    5: [
      ['sm:', 2],
      ['lg:', 3],
      ['xl:', 5],
    ],
    6: [
      ['sm:', 2],
      ['lg:', 3],
      ['2xl:', 6],
    ],
  }
  function spanClasses(cols, span) {
    if (cols === 12) return `md:col-span-${Math.min(Math.max(span || 12, 1), 12)}`
    if (!(span > 1)) return ''
    return (GRID_COL_STEPS[cols] || [])
      .map(([prefix, available]) => `${prefix}col-span-${Math.min(span, available)}`)
      .join(' ')
  }

  export default {
    name: 'DashboardRenderer',
    components: {
      DotChartCard,
      DotTableCard,
      DotFilterBar,
      DotTabs,
      DotTab,
      DotAlert,
      DotIf,
      DotMarkdown,
      DotHtmlAsset,
      CitedText,
      CardLayoutHandles,
      EditableText,
    },
    inject: {
      // The app editor's hands-on card edits (MemberAppFrame); null everywhere else.
      layoutEditor: { from: APP_LAYOUT_EDITOR, default: null },
      appContext: { from: APP_CONTEXT_KEY, default: null },
    },
    provide() {
      // While this card is laid out by hand, its Edit sits in the pill with its other tools.
      return { [CARD_EDIT]: { action: shallowRef(null), inPill: computed(() => this.layoutEditing) } }
    },
    props: {
      node: {
        type: Object,
        required: true,
      },
      datasets: {
        type: Object,
        default: () => ({}),
      },
      artifacts: {
        type: Object,
        default: () => ({}),
      },
      queries: {
        type: Array,
        default: () => [],
      },
      active: {
        type: Boolean,
        default: true,
      },
      appParams: {
        type: Object,
        default: () => ({}),
      },
      paramValues: {
        type: Object,
        default: () => ({}),
      },
      theme: {
        type: Object,
        default: () => ({}),
      },
      // The columns of the `<grid>` this node sits in, or 0 outside one.
      parentGridCols: {
        type: Number,
        default: 0,
      },
    },
    emits: ['update:paramValues', 'edit-card', 'alert-card', 'action-completed'],
    setup() {
      // Apps render inline in the host SPA, which ships a purged Tailwind
      // bundle. Load the scoped full-utility sheet on demand, only when app
      // content actually renders (this component is the universal app surface).
      ensureAppUtilitiesLoaded()
      const userStore = useUserStore()
      const globalStore = useGlobalStore()
      const { isDarkMode } = storeToRefs(userStore)
      return { isDarkMode, globalStore }
    },
    data() {
      return {
        // The author is retyping this heading or paragraph.
        editingText: false,
        actionRunning: false,
      }
    },
    computed: {
      tagName() {
        return canonicalTag(this.node)
      },
      // A `<section scope="filters" id="…">` is a filter scope: its subtree sees
      // its own filters under bare names, holding values independently per
      // section. The explicit marker is required — a layout <section> whose id
      // happens to match a scope section must never rebind values (codex).
      filterScope() {
        if (this.tagName !== 'section') return null
        if ((this.node.attrs?.scope || '').trim().toLowerCase() !== 'filters') return null
        return sectionScope(this.appParams, this.node.attrs?.id)
      },
      scopedAppParams() {
        return this.filterScope ? this.filterScope.params : this.appParams
      },
      scopedParamValues() {
        return this.filterScope ? scopeParamValues(this.paramValues, this.filterScope) : this.paramValues
      },
      // Filter bars render only the params visible here: a section filter's qualified
      // key (key ≠ bare name) stays hidden until its section's scope rebinds it.
      barParams() {
        const entries = Object.entries(this.appParams || {})
        return Object.fromEntries(entries.filter(([key, p]) => (p?.name || key) === key))
      },
      isActionButton() {
        return this.tagName === 'button' && Boolean(this.node.attrs?.action)
      },
      isStaticMode() {
        return Boolean(this.appContext?.staticMode || isStaticBundleMode())
      },
      isActionDisabled() {
        return this.actionRunning || this.isStaticMode || isDisabledAttr(this.node.attrs)
      },
      actionButtonAttrs() {
        const attrs = { ...this.passthroughAttrs }
        delete attrs.action
        delete attrs.disabled
        if (!attrs.type) attrs.type = 'button'
        if (this.isStaticMode && !attrs.title) {
          attrs.title = 'Unavailable in static snapshot'
        }
        return attrs
      },
      isCustomComponent() {
        return CUSTOM_TAGS.has(this.tagName) || HTML_ASSET_TAGS.has(this.tagName)
      },
      isHtmlAsset() {
        return HTML_ASSET_TAGS.has(this.tagName)
      },
      resolvedTag() {
        if (this.isCustomComponent) return 'div'
        // <grid>, <row>, <kpis> are layout sugar — render as div with Tailwind.
        if (this.tagName === 'grid' || this.tagName === 'row' || this.tagName === 'kpis') {
          return 'div'
        }
        return this.tagName || 'div'
      },
      layoutClasses() {
        const tag = this.tagName
        const custom = this.node.attrs?.class || ''
        if (tag === 'kpis') {
          const mini = this.node.attrs?.size === 'mini' ? ' dot-kpis-strip--mini' : ''
          // Sized by hand (or being sized), its tiles cover twelfths of it, as a grid's cards do.
          const sized = this.childGridCols ? ' dot-kpis-strip--sized' : ''
          return `grid dot-kpis-strip${mini}${sized} dot-layout-gap items-stretch ${this.spanClass} ${custom}`
            .replace(/\s+/g, ' ')
            .trim()
        }
        if (tag === 'grid') {
          // While its cards are pulled wider or narrower, the grid shows them in twelfths.
          const cols = this.pulled?.gridId === this.node.id ? 'grid-cols-12' : GRID_COLS_CLASS[this.ownGridCols]
          return `grid ${cols} dot-layout-gap items-stretch ${this.spanClass} ${custom}`.replace(/\s+/g, ' ').trim()
        }
        if (tag === 'row') {
          return `flex flex-wrap dot-layout-gap ${this.spanClass} ${custom}`.replace(/\s+/g, ' ').trim()
        }
        return [this.spanClass, custom].filter(Boolean).join(' ') || undefined
      },
      /** The columns of its `<grid>` this node covers; while a resize pulls it, the width it
       *  would take, so the row reflows as the pointer moves. */
      spanClass() {
        if (!this.parentGridCols) return ''
        const live = this.pulled?.widths?.[this.node.id]
        if (live) return `col-span-${live}`
        return spanClasses(this.parentGridCols, Number(this.node.attrs?.span))
      },
      /** A grid's widths being pulled (twelfths by node id, DashboardRenderer draws its
       *  children by them), or just pulled, until the saved document draws them. */
      pulled() {
        const { resize, held } = this.layoutEditor?.state || {}
        return [resize, held].find(at => at?.widths) || null
      },
      /** The columns this node lays its children in, for their widths: a grid's own, or
       *  twelve for a strip of metrics sized by hand (or while its tiles are pulled). */
      childGridCols() {
        if (this.tagName === 'grid') return this.ownGridCols
        if (this.tagName !== 'kpis') return 0
        return this.ownGridCols === 12 || this.pulled?.gridId === this.node.id ? 12 : 0
      },
      /** A `<grid>`'s own column count (2 when it names none, or one it does not lay out). */
      ownGridCols() {
        return gridColumns(this.node)
      },
      /** The app editor lets the viewer move, size, retitle and remove this card. */
      layoutEditing() {
        return !!this.layoutEditor?.active.value && !!this.node.id
      },
      textEditable() {
        return this.layoutEditing && isEditableText(this.node)
      },
      layoutAttrs() {
        return this.layoutEditing ? { 'data-layout-id': this.node.id } : {}
      },
      /** A filter bar while the page is laid out by hand: its handle shows on hover, and it
       *  fades while carried, as a card does (without a card's positioning: a bar may stick). */
      barLayoutClasses() {
        if (!this.layoutEditing) return ''
        const lifted = this.layoutEditor.state.drag?.id === this.node.id ? ' dot-layout-lifted' : ''
        return `dot-layout-bar${lifted}`
      },
      cardLayoutClasses() {
        if (!this.layoutEditing) return this.spanClass
        const { drag, held } = this.layoutEditor.state
        const lifted = drag?.id === this.node.id || held?.lifted === this.node.id ? 'dot-layout-lifted' : ''
        return `${this.spanClass} dot-layout-card ${lifted}`.replace(/\s+/g, ' ').trim()
      },
      assetUrlContext() {
        return resolveAssetUrlContext(this.appContext, getApiBaseUrl() ?? '')
      },
      passthroughAttrs() {
        const attrs = { ...(this.node.attrs || {}) }
        // The server-side parser lowercases attribute names, but SVG attrs
        // are case-sensitive — restore the common camelCase ones so author
        // SVGs keep their coordinate system.
        for (const [lower, camel] of Object.entries({
          viewbox: 'viewBox',
          preserveaspectratio: 'preserveAspectRatio',
        })) {
          if (lower in attrs) {
            attrs[camel] = attrs[lower]
            delete attrs[lower]
          }
        }
        // `class` is composed via layoutClasses; strip to avoid duplication.
        delete attrs.class
        // Layout/source attrs aren't valid HTML attrs — drop to silence warnings.
        delete attrs.cols
        delete attrs.source
        // Rewrite relative `assets/...` / `./assets/...` references on live apps
        // (img/source/video/audio `src`, `a`/`image` `href`, `poster`, `srcset`,
        // and inline `style` `url(...)`). Skipped in static bundle mode.
        rewriteElementAssetAttrs(attrs, this.assetUrlContext)
        // Selection metadata — only on text-bearing leaves (headings, paragraphs),
        // not layout scaffolding (grid/row/kpis), so selection stays meaningful.
        if (this.node.text) Object.assign(attrs, nodeSelectionAttrs(this.node))
        // Layout sugar renders as a div, so its name survives only here — the
        // hook that author CSS reaches it by (`kpis kpi { … }`, see scopeAppCss).
        else if (this.resolvedTag !== this.tagName) attrs['data-dot-tag'] = this.tagName
        // A strip of metrics is a place to drop a card beside, though it has no handle.
        if (this.tagName === 'kpis') Object.assign(attrs, this.layoutAttrs)
        // A grid or row is one of the page's blocks, which a filter bar is dropped between.
        if (this.layoutEditing && (this.tagName === 'grid' || this.tagName === 'row'))
          attrs['data-layout-block'] = this.node.id
        return attrs
      },
      // Metadata for DashboardSelectionOverlay, keyed by the node's unique
      // structural-path id so sibling cards (and KPIs sharing a source) select
      // independently.
      selectionAttrs() {
        return nodeSelectionAttrs(this.node)
      },
      children() {
        return Array.isArray(this.node.children) ? this.node.children.filter(Boolean) : []
      },
      datasetForNode() {
        const source = this.node.attrs?.source
        return source && this.datasets ? this.datasets[source] : null
      },
      // A `<markers>` child draws from a query of its own, so its card takes the
      // whole map. No other card does: the store replaces the map on every
      // refresh, and a card that reads none of it would redo its annotations.
      markerDatasets() {
        return this.children.some(child => child.tag === 'markers') ? this.datasets : null
      },
      sparkDatasetForNode() {
        const source = this.node.attrs?.['spark-source']
        return source && this.datasets ? this.datasets[source] : null
      },
      artifactForNode() {
        const cardId = this.node.attrs?.id || this.node.attrs?.source
        return cardId && this.artifacts ? this.artifacts[cardId] : null
      },
      queryBodyForNode() {
        return queryBodyByName(this.datasets, this.queries, this.node.attrs?.source)
      },
      queryMetaForNode() {
        return queryMetaByName(this.queries, this.node.attrs?.source, this.datasets)
      },
      sparkQueryBodyForNode() {
        return queryBodyByName(this.datasets, this.queries, this.node.attrs?.['spark-source'])
      },
      sparkQueryMetaForNode() {
        return queryMetaByName(this.queries, this.node.attrs?.['spark-source'], this.datasets)
      },
      cardStyle() {
        const tint = buildCardTintStyle(this.node.attrs?.color, this.isDarkMode)
        const rawStyle = rewriteCssAssetUrls(this.node.attrs?.style, this.assetUrlContext)
        const style = mergeCardStyle(rawStyle, tint)
        return this.aloneWidth ? { ...style, width: this.aloneWidth } : style
      },
      /** A card on the page itself being pulled narrower (or just pulled, until the saved
       *  document wraps it in a grid of its own): the width its span of twelve will take. */
      aloneWidth() {
        const span = !this.parentGridCols && this.pulled?.widths?.[this.node.id]
        if (!span || span >= 12) return null
        const gap = '(1rem * var(--dot-spacing, 1))'
        return `calc((100% - 11 * ${gap}) * ${span} / 12 + ${span - 1} * ${gap})`
      },
    },
    methods: {
      async handleActionClick() {
        const actionName = this.node.attrs?.action
        if (!actionName || this.actionRunning || this.isStaticMode || isDisabledAttr(this.node.attrs)) return
        const appId = this.appContext?.appId || this.appContext?.activeAppId
        const rawBase = this.appContext?.apiBase ?? this.appContext?.baseUrl ?? getApiBaseUrl() ?? ''
        const baseUrl = String(rawBase).replace(/\/+$/, '')
        if (!appId) {
          this.globalStore?.notify?.error('Action button requires an active app context.')
          return
        }
        this.actionRunning = true
        try {
          const encodedAppId = encodeAppPath(appId)
          const res = await fetch(
            `${baseUrl}/api/apps/${encodedAppId}/actions/${encodeURIComponent(actionName)}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ params: this.paramValues || {} }),
              credentials: 'same-origin',
            }
          )
          const payload = await res.json().catch(() => null)
          if (!res.ok || payload?.status === 'failed' || payload?.error) {
            const msg = payload?.detail || payload?.error || payload?.message || `Action failed (HTTP ${res.status})`
            throw new Error(msg)
          }
          const msg = payload?.message || `Action "${actionName}" completed`
          this.globalStore?.notify?.success(msg)
          const shouldRefresh = this.node.attrs?.refresh === 'true' || this.node.attrs?.refresh === ''
          const eventPayload = { action: actionName, result: payload, refresh: shouldRefresh }
          if (typeof this.appContext?.onActionCompleted === 'function') {
            this.appContext.onActionCompleted(eventPayload)
          } else {
            this.$emit('action-completed', eventPayload)
          }
        } catch (err) {
          this.globalStore?.notify?.error(err?.message || `Action "${actionName}" failed`)
        } finally {
          this.actionRunning = false
        }
      },
      beginTextEdit(event) {
        // The words open for typing, not the empty width of the line beside them; a link or
        // a cited number in them keeps its own click.
        if (event.target === event.currentTarget || event.target.closest?.('a, .dot-cite')) return
        this.editingText = true
      },
      commitText(text) {
        this.editingText = false
        this.layoutEditor?.retext(this.node.id, text)
      },
      emitParamValues(next) {
        const scope = this.filterScope
        this.$emit('update:paramValues', scope ? unscopeParamValues(this.paramValues, scope, next) : next)
      },
      cardClasses(node) {
        const tag = canonicalTag(node)
        const isKpi = tag === 'kpi' || node.attrs?.type === 'kpi' || node.attrs?.['chart-type'] === 'kpi'
        const kpiClass = isKpi ? 'dot-kpi-card' : ''
        // Any author-set height (height/chart-height attr, inline style height,
        // or an h-* utility class) opts the card out of the floor (see DotChartCard).
        const style = node.attrs?.style || ''
        const cls = node.attrs?.class || ''
        const authoredHeight =
          node.attrs?.height ||
          node.attrs?.['chart-height'] ||
          /(?:^|[;\s])(?:min-|max-)?height\s*:/.test(style) ||
          /(?:^|\s)(?:[\w-]+:)*(?:min-|max-)?h-\S/.test(cls)
        const fixedHeight = authoredHeight ? 'dot-card-explicit-height' : ''
        // Always apply the themed default chrome. It carries no !important, so
        // author utility classes (scoped under .dot-app-scope, +1 specificity)
        // and inline styles override it — any card can be fully restyled.
        return `group/card dot-default-card ${kpiClass} ${fixedHeight} ${cls}`.trim()
      },
    },
  }
</script>

<style scoped>
  @import './card-shared.css';
  /* Themed default card chrome — CSS variables set by the theme preset.
     Deliberately NO !important: author utility classes (emitted scoped under
     `.dot-app-scope`, which outranks this single class) and inline styles
     override any of these, so a card can be fully restyled. With nothing
     specified, the themed default shows through.

     `border-color` is pinned to `--border` (the base-palette neutral) so the
     primary color never bleeds into the card outline. */
  /* Layout gap scales with the theme's space level. */
  .dot-layout-gap {
    gap: calc(1rem * var(--dot-spacing, 1));
  }
  /* A card given a height keeps it, and a metric outside a strip keeps its own: a taller card
     beside it does not stretch its background. Tiles of one strip still match each other. */
  .dot-card-explicit-height,
  :not(.dot-kpis-strip) > .dot-kpi-card {
    align-self: start;
  }
  /* KPI strips size intrinsically: as many columns as the CONTAINER fits above
     a readable tile floor (viewport breakpoints lie inside narrow panes like
     the builder split view — "$3,587" was wrapping mid-digit there). The item
     count naturally caps the column count. */
  .dot-kpis-strip {
    grid-template-columns: repeat(auto-fit, minmax(min(11.25rem, 100%), 1fr));
  }
  .dot-kpis-strip--mini {
    grid-template-columns: repeat(auto-fit, minmax(min(8.5rem, 100%), 1fr));
  }
  /* A strip whose tiles were sized by hand lays them in twelfths from a tablet up, as a
     grid sized by hand does, two to a row below. */
  .dot-kpis-strip.dot-kpis-strip--sized {
    grid-template-columns: minmax(0, 1fr);
  }
  @media (min-width: 640px) {
    .dot-kpis-strip.dot-kpis-strip--sized {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
  @media (min-width: 768px) {
    .dot-kpis-strip.dot-kpis-strip--sized {
      grid-template-columns: repeat(12, minmax(0, 1fr));
    }
  }
  .dot-action-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.4rem;
    padding: 0.45rem 0.9rem;
    border-radius: var(--radius, 0.5rem);
    border: 1px solid hsl(var(--border));
    background: hsl(var(--primary));
    color: hsl(var(--primary-foreground));
    font-size: 0.8125rem;
    font-weight: 500;
    cursor: pointer;
    transition: opacity 0.15s ease, transform 0.1s ease;
  }
  .dot-action-btn:hover:not(:disabled) {
    opacity: 0.92;
  }
  .dot-action-btn:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }
  .dot-action-spinner {
    display: inline-block;
    width: 0.8rem;
    height: 0.8rem;
    border-radius: 9999px;
    border: 2px solid currentColor;
    border-right-color: transparent;
    animation: dot-action-spin 0.65s linear infinite;
  }
  @keyframes dot-action-spin {
    to {
      transform: rotate(360deg);
    }
  }
</style>
