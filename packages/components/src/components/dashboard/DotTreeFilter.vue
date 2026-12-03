<template>
  <Popover :open="disabled ? false : open" @update:open="disabled ? undefined : setOpen($event)">
    <PopoverTrigger as-child>
      <button
        class="dot-filter-pill"
        :class="{ 'dot-filter-active': !!selection, 'dot-control-disabled': disabled }"
        v-bind="pillAttrs"
        :disabled="disabled"
        :aria-disabled="disabled"
        :title="disabled ? disabledTitle || 'Frozen in static snapshot' : null"
        :data-test="`filter-${name}`"
        role="combobox"
        aria-haspopup="tree"
        :aria-expanded="disabled ? false : open"
        :aria-label="`${label} filter`"
      >
        <span v-if="label" class="dot-filter-label">{{ label }}</span>
        <span class="dot-filter-value dot-tree-pill-value">{{ summary || placeholder || 'All' }}</span>
        <Icon icon="lucide:chevron-down" class="size-3 shrink-0 opacity-50" />
      </button>
    </PopoverTrigger>
    <PopoverContent class="dot-tree-panel p-0" align="start" disable-portal @open-auto-focus.prevent="focusSearch">
      <div class="dot-tree-search">
        <Icon icon="lucide:search" class="size-3.5 shrink-0 opacity-50" />
        <input
          ref="searchEl"
          v-model="query"
          type="text"
          class="dot-tree-search-input"
          :placeholder="`Search ${label ? label.toLowerCase() : 'items'}`"
          :aria-label="`Search ${label || 'items'}`"
          data-test="tree-filter-search"
          @keydown.down.prevent="focusRow(0)"
          @keydown.enter.prevent="focusRow(0)"
        />
      </div>
      <div
        ref="listEl"
        class="dot-tree-list"
        role="tree"
        aria-multiselectable="true"
        :aria-label="`${label || 'Filter'} options`"
        data-test="tree-filter-list"
      >
        <button
          type="button"
          class="dot-tree-row dot-tree-all"
          role="treeitem"
          :aria-selected="!selection"
          data-test="tree-filter-all"
          @click="commit(null)"
        >
          <span class="dot-tree-toggle-space" />
          <span class="dot-tree-check" :class="{ 'dot-tree-check--on': !selection }" aria-hidden="true">
            <Icon v-if="!selection" icon="lucide:check" class="size-2.5" />
          </span>
          <span class="dot-tree-label">All</span>
        </button>
        <div
          v-for="(item, index) in shownRows"
          :key="item.node.key"
          role="treeitem"
          class="dot-tree-row"
          :class="{ 'dot-tree-row--match': item.match }"
          :style="{ '--dot-tree-depth': item.depth }"
          :aria-level="item.depth + 1"
          :aria-expanded="item.hasChildren ? (item.open ? 'true' : 'false') : null"
          :aria-checked="ariaChecked(item.node)"
          :tabindex="index === focusIndex ? 0 : -1"
          :data-row="index"
          data-test="tree-filter-row"
          @click="toggle(item.node)"
          @keydown="onRowKey($event, item, index)"
          @focus="focusIndex = index"
        >
          <button
            v-if="item.hasChildren"
            type="button"
            class="dot-tree-toggle"
            tabindex="-1"
            :aria-label="`${item.open ? 'Collapse' : 'Expand'} ${item.node.label}`"
            data-test="tree-filter-expand"
            @click.stop="toggleOpen(item.node, item.open)"
          >
            <DisclosureChevron :open="item.open" class="size-3.5" />
          </button>
          <span v-else class="dot-tree-toggle-space" />
          <span class="dot-tree-check" :class="checkClass(item.node)" aria-hidden="true">
            <Icon v-if="stateOf(item.node) === 'all'" icon="lucide:check" class="size-2.5" />
            <Icon v-else-if="stateOf(item.node) === 'some'" icon="lucide:minus" class="size-2.5" />
          </span>
          <span class="dot-tree-label" :title="item.node.label">{{ item.node.label }}</span>
        </div>
        <p v-if="!visible.length" class="dot-tree-empty">{{ tree.nodes.size ? 'No matches' : 'No options' }}</p>
        <p v-if="visible.length > shownRows.length" class="dot-tree-empty">
          {{ shownRows.length.toLocaleString() }} of {{ visible.length.toLocaleString() }} shown. Search to narrow.
        </p>
        <p v-if="tree.complete === false" class="dot-tree-empty" data-test="tree-filter-cut">
          The list stops at {{ OPTIONS_LIMIT.toLocaleString() }} items.
        </p>
      </div>
      <div v-if="selection" class="dot-tree-footer">
        <span>{{ selectedText }}</span>
        <button type="button" class="dot-tree-clear" data-test="tree-filter-clear" @click="commit(null)">Clear</button>
      </div>
    </PopoverContent>
  </Popover>
</template>

<script setup>
  import { computed, nextTick, ref } from 'vue'
  import { Icon } from '@iconify/vue'
  import { DisclosureChevron } from '@/components/ui/collapse'
  import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
  import {
    buildTree,
    nodeState,
    normalizeTreeValue,
    OPTIONS_LIMIT,
    pathKey,
    SHOWN_OPTIONS,
    summarizeSelection,
    toggleNode,
    visibleNodes,
  } from '@/utils/treeSelection'

  const props = defineProps({
    name: { type: String, required: true },
    param: { type: Object, required: true },
    value: { type: [Array, String], default: null },
    rows: { type: Array, default: () => [] },
    label: { type: String, default: '' },
    pillAttrs: { type: Object, default: () => ({}) },
    disabled: { type: Boolean, default: false },
    disabledTitle: { type: String, default: null },
  })
  const emit = defineEmits(['commit'])

  const open = ref(false)
  const query = ref('')
  const expanded = ref(new Set())
  const focusIndex = ref(0)
  const searchEl = ref(null)
  const listEl = ref(null)

  const placeholder = computed(() => props.param?.placeholder || '')
  const tree = computed(() => buildTree(props.rows, props.param?.levels || []))
  const selection = computed(() => normalizeTreeValue(props.value))
  const summary = computed(() => summarizeSelection(selection.value, tree.value))
  const visible = computed(() => visibleNodes(tree.value, { expanded: expanded.value, query: query.value }))
  const shownRows = computed(() => visible.value.slice(0, SHOWN_OPTIONS))
  const selectedText = computed(() => {
    const leaves = (selection.value || []).reduce(
      (n, path) => n + (tree.value.nodes.get(pathKey(path))?.leaves || 1),
      0
    )
    return tree.value.levels > 1 ? `${leaves.toLocaleString()} selected` : `${selection.value.length} selected`
  })

  function stateOf(node) {
    return nodeState(node, selection.value)
  }
  function ariaChecked(node) {
    const state = stateOf(node)
    return state === 'all' ? 'true' : state === 'some' ? 'mixed' : 'false'
  }
  function checkClass(node) {
    const state = stateOf(node)
    return { 'dot-tree-check--on': state === 'all', 'dot-tree-check--some': state === 'some' }
  }

  function commit(next) {
    if (props.disabled) return
    emit('commit', next)
  }
  function toggle(node) {
    commit(toggleNode(selection.value, node, tree.value))
  }
  function toggleOpen(node, isOpen) {
    const next = new Set(expanded.value)
    if (isOpen) next.delete(node.key)
    else next.add(node.key)
    expanded.value = next
  }

  function setOpen(value) {
    open.value = value
    if (!value) query.value = ''
  }
  function focusSearch() {
    nextTick(() => searchEl.value?.focus({ preventScroll: true }))
  }
  function focusRow(index) {
    if (!shownRows.value.length) return
    const bounded = Math.max(0, Math.min(index, shownRows.value.length - 1))
    focusIndex.value = bounded
    nextTick(() => {
      const row = listEl.value?.querySelector(`[data-row="${bounded}"]`)
      row?.focus({ preventScroll: true })
      row?.scrollIntoView?.({ block: 'nearest' })
    })
  }
  function onRowKey(event, item, index) {
    if (event.key === 'ArrowDown') focusRow(index + 1)
    else if (event.key === 'ArrowUp') {
      if (index === 0) searchEl.value?.focus({ preventScroll: true })
      else focusRow(index - 1)
    } else if (event.key === 'ArrowRight' && item.hasChildren && !item.open) toggleOpen(item.node, false)
    else if (event.key === 'ArrowLeft' && item.hasChildren && item.open) toggleOpen(item.node, true)
    else if (event.key === 'ArrowLeft' && item.node.depth > 1) {
      const parent = shownRows.value.findIndex(r => r.node === item.node.parent)
      if (parent >= 0) focusRow(parent)
    } else if (event.key === ' ' || event.key === 'Enter') toggle(item.node)
    else return
    event.preventDefault()
  }
</script>

<style scoped>
  .dot-tree-panel {
    width: 20rem;
  }
  .dot-tree-pill-value {
    max-width: 14rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dot-tree-search {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 8px 10px;
    border-bottom: 1px solid hsl(var(--border));
  }
  .dot-tree-search-input {
    flex: 1;
    min-width: 0;
    padding: 2px 0;
    border: 0;
    background: transparent;
    box-shadow: none;
    font-size: 12px;
    outline: none;
    color: hsl(var(--foreground));
  }
  .dot-tree-search-input:focus {
    border: 0;
    box-shadow: none;
    outline: none;
  }
  .dot-tree-search-input::placeholder {
    color: hsl(var(--muted-foreground));
  }
  /* A fixed height: picking never shrinks the panel or moves the page. */
  .dot-tree-list {
    height: min(18rem, var(--reka-popper-available-height, 18rem));
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 4px;
  }
  .dot-tree-row {
    display: flex;
    width: 100%;
    align-items: center;
    gap: 4px;
    min-height: 28px;
    padding: 0 6px 0 calc(4px + var(--dot-tree-depth, 0) * 16px);
    border-radius: calc(var(--radius, 0.5rem) - 4px);
    font-size: 12px;
    text-align: left;
    color: hsl(var(--foreground));
    cursor: pointer;
    outline: none;
  }
  .dot-tree-row:hover {
    background: hsl(var(--accent, var(--muted)));
  }
  .dot-tree-row:focus-visible {
    box-shadow: inset 0 0 0 2px hsl(var(--primary));
  }
  .dot-tree-row--match .dot-tree-label {
    font-weight: 600;
  }
  .dot-tree-toggle,
  .dot-tree-toggle-space {
    display: inline-flex;
    flex: none;
    width: 18px;
    height: 18px;
    align-items: center;
    justify-content: center;
    border-radius: 4px;
    color: hsl(var(--muted-foreground));
  }
  .dot-tree-toggle:hover {
    background: hsl(var(--foreground) / 0.08);
    color: hsl(var(--foreground));
  }
  .dot-tree-check {
    display: inline-flex;
    flex: none;
    width: 14px;
    height: 14px;
    align-items: center;
    justify-content: center;
    border: 1px solid hsl(var(--border));
    border-radius: calc(var(--radius, 0.5rem) - 6px);
    background: hsl(var(--background, 0 0% 100%));
    color: hsl(var(--primary-foreground, 0 0% 100%));
  }
  .dot-tree-check--on,
  .dot-tree-check--some {
    border-color: hsl(var(--primary));
    background: hsl(var(--primary));
  }
  .dot-tree-label {
    min-width: 0;
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    margin-left: 4px;
  }
  .dot-tree-all {
    font-weight: 500;
  }
  .dot-tree-empty {
    padding: 10px 8px;
    font-size: 12px;
    text-align: center;
    color: hsl(var(--muted-foreground));
  }
  .dot-tree-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 10px;
    border-top: 1px solid hsl(var(--border));
    font-size: 12px;
    color: hsl(var(--muted-foreground));
  }
  .dot-tree-clear {
    border-radius: 6px;
    padding: 2px 6px;
    color: hsl(var(--muted-foreground));
  }
  .dot-tree-clear:hover {
    background: hsl(var(--accent, var(--muted)));
    color: hsl(var(--foreground));
  }
</style>
