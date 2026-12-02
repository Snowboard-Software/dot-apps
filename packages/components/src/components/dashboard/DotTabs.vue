<template>
  <div data-test="dashboard-tabs">
    <!-- Tab headers — shadcn Tabs with pill-style TabsList; scroll horizontally when triggers overflow the pane. -->
    <Tabs :model-value="activeTabId" @update:model-value="activeTabId = $event">
      <div class="no-scrollbar overflow-x-auto">
        <TabsList class="!w-max !max-w-none">
          <TabsTrigger v-for="tab in tabs" :key="tab.id" :value="tab.id" class="shrink-0">
            {{ tab.label }}
          </TabsTrigger>
        </TabsList>
      </div>
    </Tabs>

    <!-- Tab content: a lazy tab renders on first visit and stays mounted; switching is instant. -->
    <div class="mt-4">
      <template v-for="tab in tabs" :key="tab.id">
        <div
          v-if="shouldRenderTab(tab.id)"
          v-show="activeTabId === tab.id"
          class="dot-tab-panel"
          data-dot-tag="tab"
          :data-tab-label="tab.label"
        >
          <DashboardRenderer
            v-for="(child, index) in tab.children"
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
            @vue:mounted="childMounted"
          />
        </div>
      </template>
    </div>
  </div>
</template>

<script>
  import { defineAsyncComponent } from 'vue'
  import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
  import { replayListenersSoon } from '@/utils/appDataSdk'
  import { tabEntryId } from '@/utils/dotTabs'

  export default {
    name: 'DotTabs',
    components: {
      DashboardRenderer: defineAsyncComponent(() => import('./DashboardRenderer.vue')),
      Tabs,
      TabsList,
      TabsTrigger,
    },
    // The tab label a surface opens the app on (the MCP widget's frame); null elsewhere.
    // `chooseAppTab(group, tab)`: the member page and the editor preview hear which tab
    // shows, so their next stream runs what is on screen first; absent elsewhere.
    inject: { appInitialTab: { default: null }, chooseAppTab: { default: null } },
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
    },
    emits: ['update:paramValues', 'edit-card', 'alert-card'],
    data() {
      return {
        activeTabId: null,
        renderedTabs: new Set(),
        printAll: false,
      }
    },
    computed: {
      isLazy() {
        // `lazy` is an HTML boolean attribute, and both places that teach it
        // write it valueless — `app/skills/app/skill.md` and
        // `docs/dot-app-builder-architecture-v2.md` ("lazy prevents all hidden
        // tabs from executing eagerly"). The parser turns `<tabs lazy>` into
        // `lazy=""`, which this used to compare against the literal 'true' and
        // find wanting, so every app that followed its own documentation
        // mounted every tab at once. A customer dashboard with 22 tabs and 34
        // charts froze the whole page that way, and kept freezing it after the
        // render check had paused its scripts — because it was never the app's
        // script doing it.
        //
        // So: present means lazy, absent means eager, and only an explicit
        // false turns it off.
        const raw = this.node.attrs?.lazy
        if (raw === true) return true
        if (raw === undefined || raw === null || raw === false) return false
        const value = String(raw).trim().toLowerCase()
        return value !== 'false' && value !== '0'
      },
      tabs() {
        const children = Array.isArray(this.node.children) ? this.node.children.filter(Boolean) : []
        return (
          children
            .filter(child => child.tag === 'tab' || child.tag === 'dot-tab')
            // `title` is the display attr on every other tag, so authors reach for it
            // here too. Distinct ids matter: shared ones make every panel active.
            .map((child, index) => ({
              id: tabEntryId(child, index),
              label: child.attrs?.label || child.attrs?.title || child.attrs?.id || `Tab ${index + 1}`,
              children: Array.isArray(child.children) ? child.children.filter(Boolean) : [],
            }))
        )
      },
    },
    watch: {
      tabs(newTabs) {
        // When preview updates add new tabs, ensure activeTabId is still valid
        if (this.activeTabId && !newTabs.some(t => t.id === this.activeTabId)) {
          this.activeTabId = newTabs[0]?.id || null
        }
      },
      activeTabId(tabId) {
        // Also the choice made in created(): the watcher sees it as a change from null.
        this.reportTab(tabId)
        if (!tabId || this.renderedTabs.has(tabId)) return
        this.renderedTabs.add(tabId)
      },
    },
    created() {
      const defaultTab = this.node.attrs?.['default-tab']
      // A tab the surface was opened on (show_app's `tab`): the one with that
      // label, else the one holding a nested tab with it.
      const opened = this.openedTab()
      if (opened) {
        this.activeTabId = opened
      } else if (defaultTab && this.tabs.some(t => t.id === defaultTab)) {
        this.activeTabId = defaultTab
      } else if (this.tabs.length > 0) {
        this.activeTabId = this.tabs[0].id
      }
      if (this.activeTabId) {
        this.renderedTabs.add(this.activeTabId)
      }
    },
    mounted() {
      this.panelsMounted = true
      // Exports may mount nested lazy tabs after the redraw event. They must
      // inherit print mode immediately, so their hidden children also render.
      this.printAll = window.matchMedia('print').matches
      // The server PDF reveals every panel and fires dot:print-redraw; render
      // all tabs so a lazy tab's panel (otherwise v-if'd out of the DOM) is in
      // the export instead of being silently dropped. The print CSS shows them
      // stacked; the panels' charts mount visible and draw at the on-paper size.
      this._onPrintRedraw = () => {
        this.printAll = true
      }
      window.addEventListener('dot:print-redraw', this._onPrintRedraw)
    },
    beforeUnmount() {
      this.reportTab(null)
      if (this._onPrintRedraw) {
        window.removeEventListener('dot:print-redraw', this._onPrintRedraw)
      }
    },
    methods: {
      reportTab(tabId) {
        if (this.chooseAppTab && this.node?.id) this.chooseAppTab(this.node.id, tabId || null)
      },
      // A child mounting after the tabs did belongs to a lazy tab just opened,
      // a panel an export revealed, or a renderer chunk that loaded late. Its
      // DOM did not exist when its data arrived, so an app script that paints
      // into it rendered into nothing and would not be asked again (an export
      // would capture its placeholder): hand the scripts their rows now.
      childMounted() {
        if (this.panelsMounted) replayListenersSoon()
      },
      openedTab() {
        const wanted = String(this.appInitialTab || '')
          .trim()
          .toLowerCase()
        if (!wanted) return null
        const named = node => String(node?.attrs?.label || node?.attrs?.title || node?.attrs?.id || '').toLowerCase()
        const holds = node =>
          (node?.children || []).some(
            child =>
              child && (((child.tag === 'tab' || child.tag === 'dot-tab') && named(child) === wanted) || holds(child))
          )
        const tab =
          this.tabs.find(t => t.label.toLowerCase() === wanted) || this.tabs.find(t => holds({ children: t.children }))
        return tab?.id || null
      },
      shouldRenderTab(tabId) {
        if (this.printAll || !this.isLazy) return true
        return this.renderedTabs.has(tabId)
      },
    },
  }
</script>

<style scoped>
  .dot-tab-panel {
    display: flex;
    flex-direction: column;
    row-gap: var(--dot-card-row-gap, 1.5rem);
  }
</style>
