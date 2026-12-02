<template>
  <div
    ref="rootEl"
    class="dot-ntable"
    :class="{
      'dot-ntable--fullscreen': fullscreen,
      'dot-ntable--grouped': hasRowHeader,
      'dot-ntable--no-gutter': hasRowHeader && !gutter,
      'dot-ntable--paged': printing && (printPaged || windowRows.length > 20 || tableBands.length > 1),
      'dot-ntable--whole': printing && printWhole,
      'dot-ntable--fill': fillsCard,
      [`dot-ntable--${density}`]: density,
      [`dot-ntable--border-${attrs['table-border']}`]: attrs['table-border'],
      'dot-ntable--striped': attrs['table-striped'] === 'true' || attrs['table-striped'] === '',
    }"
    :style="rootStyle"
    :role="fullscreen ? 'dialog' : null"
    :aria-modal="fullscreen ? 'true' : null"
    :aria-label="fullscreen ? name || 'Table' : null"
    data-test="native-table"
    tabindex="-1"
    :data-mode="model.mode"
    :data-columns="columnDefs.length ? 'custom' : 'auto'"
    :data-rows-total="model.rowCount"
    :data-rows-shown="model.rows.length"
    :data-search-query="searchQuery"
    @keydown="onFullscreenKey"
  >
    <!-- The title row: the card's own header holds the tools, unless the table stands alone or fills the screen. -->
    <div class="dot-ntable-titlebar" :class="{ 'dot-ntable-titlebar--shown': fullscreen || !actionsTarget }">
      <h2 v-if="fullscreen" class="dot-ntable-fullscreen-title">{{ name || 'Table' }}</h2>
      <Teleport defer :to="actionsTarget" :disabled="!actionsTarget || fullscreen">
        <!-- Hidden until a viewer reaches for them; an open search keeps them in view. -->
        <div
          class="dot-ntable-tools"
          :class="{
            'dot-ntable-tools--pinned': searchOpen || Boolean(searchQuery) || Boolean(drillMenu),
            'dot-ntable-tools--card': actionsTarget && !fullscreen,
          }"
          data-test="native-table-tools"
        >
          <Popover
            v-for="axis in drillAxes"
            :key="axis"
            :open="drillMenu === axis"
            @update:open="drillMenu = $event ? axis : null"
          >
            <PopoverTrigger as-child>
              <button
                type="button"
                class="dot-ntable-tool dot-ntable-drill-tool"
                :aria-label="`Explore ${axis === 'rows' ? 'rows' : 'columns'}`"
                :data-test="`native-table-axis-${axis}`"
              >
                {{ axis === 'rows' ? 'Rows' : 'Columns' }}
                <Icon icon="lucide:chevron-down" class="size-3" />
              </button>
            </PopoverTrigger>
            <PopoverContent align="end" class="w-64 p-1" :disable-portal="true">
              <p class="text-muted-foreground px-2.5 py-2 text-xs">{{ drillLabels(axis).path }}</p>
              <PopoverMenuItem
                icon="lucide:arrow-up"
                :disabled="!model.axes[axis].up"
                data-test="native-table-up"
                @click="act('up', axis)"
              >
                {{ drillLabels(axis).up }}
              </PopoverMenuItem>
              <PopoverMenuItem
                icon="lucide:arrow-down"
                :disabled="!model.axes[axis].next"
                data-test="native-table-next"
                @click="act('next', axis)"
              >
                {{ drillLabels(axis).next }}
              </PopoverMenuItem>
              <PopoverMenuItem
                icon="lucide:list-tree"
                :disabled="!model.axes[axis].expand"
                data-test="native-table-expand"
                @click="act('expand', axis)"
              >
                {{ drillLabels(axis).expand }}
              </PopoverMenuItem>
            </PopoverContent>
          </Popover>
          <div class="dot-ntable-more">
            <Popover v-if="offerSearch" v-model:open="searchOpen">
              <PopoverTrigger as-child>
                <button
                  ref="searchToolEl"
                  v-tooltip="searchQuery ? `Search: ${searchQuery}` : 'Search rows'"
                  type="button"
                  class="dot-ntable-tool"
                  :class="{ 'dot-ntable-tool--active': searchQuery }"
                  aria-label="Search rows"
                  data-test="native-table-search"
                >
                  <Icon icon="lucide:search" class="size-4" />
                </button>
              </PopoverTrigger>
              <PopoverContent
                align="end"
                class="w-64 p-2"
                :disable-portal="true"
                @open-auto-focus.prevent="searchInputEl?.focus()"
              >
                <div class="dot-ntable-search" role="search" data-test="native-table-search-field">
                  <Icon icon="lucide:search" class="dot-ntable-search-icon size-4" />
                  <input
                    ref="searchInputEl"
                    v-model="searchText"
                    type="text"
                    class="dot-ntable-search-input"
                    placeholder="Search rows"
                    aria-label="Search rows"
                    autocomplete="off"
                    spellcheck="false"
                    data-test="native-table-search-input"
                    @keydown.esc.stop.prevent="clearSearch"
                  />
                  <button
                    v-tooltip="'Clear search'"
                    type="button"
                    class="dot-ntable-tool dot-ntable-search-clear"
                    aria-label="Clear search"
                    data-test="native-table-search-clear"
                    @mousedown.prevent
                    @click="clearSearch"
                  >
                    <Icon icon="lucide:x" class="size-4" />
                  </button>
                </div>
              </PopoverContent>
            </Popover>
            <button
              v-tooltip="copyLabel"
              type="button"
              class="dot-ntable-tool"
              :class="{ 'dot-ntable-tool--failed': copyState === 'failed' }"
              :aria-label="copyLabel"
              data-test="native-table-copy"
              @click="copyTable"
            >
              <IconSwap
                :swapped="copyState !== null"
                icon="lucide:copy"
                :swapped-icon="copyState === 'failed' ? 'lucide:x' : 'lucide:check'"
              />
            </button>
            <button
              v-tooltip="downloadFailed ? 'Download failed' : 'Download CSV'"
              type="button"
              class="dot-ntable-tool"
              :class="{ 'dot-ntable-tool--failed': downloadFailed }"
              :aria-label="downloadFailed ? 'Download failed' : 'Download CSV'"
              data-test="native-table-csv"
              @click="downloadCsv"
            >
              <IconSwap :swapped="downloadFailed" icon="lucide:download" swapped-icon="lucide:x" />
            </button>
            <button
              v-tooltip="fullscreen ? 'Exit full screen' : 'Full screen'"
              type="button"
              class="dot-ntable-tool"
              :aria-label="fullscreen ? 'Exit full screen' : 'Full screen'"
              data-test="native-table-fullscreen"
              @click="fullscreen ? exitFullscreen() : enterFullscreen()"
            >
              <Icon :icon="fullscreen ? 'lucide:minimize-2' : 'lucide:maximize-2'" class="size-4" />
            </button>
          </div>
          <!-- What a tool just did, said to screen readers too: an icon that changes is silent. -->
          <span class="sr-only" aria-live="polite">{{ toolStatus }}</span>
        </div>
      </Teleport>
    </div>

    <AppNoticeLine v-if="notices.length" :items="notices" class="dot-ntable-notice" />

    <div class="dot-ntable-frame">
      <div
        ref="scrollEl"
        class="dot-ntable-scroll"
        :class="{ 'dot-ntable-scroll--x': scrolledX, 'dot-ntable-scroll--capped': capped }"
        :style="scrollStyle"
        tabindex="-1"
        @scroll.passive="onScroll"
        @mouseover="revealTruncated"
      >
        <!-- One table on screen. On paper a table too wide for the page prints in column bands, each complete. -->
        <table
          v-for="(band, b) in tableBands"
          :key="band.key"
          :ref="el => setTableEl(el, b)"
          data-test="data-table"
          class="dot-ntable-table"
          :class="{ 'dot-ntable-table--fixed': drawnWidths, 'dot-ntable-table--whole': printing && printShort[b] }"
          :style="[tableFrame, bandStyle(band)]"
          :role="hasRowHeader && model.mode !== 'pivot' ? 'treegrid' : null"
          :aria-label="name || null"
          :aria-rowcount="ariaRowCount"
        >
          <colgroup v-if="drawnWidths">
            <col v-if="hasRowHeader" :style="colStyle('__rowhead__')" />
            <col v-for="column in band.cols" :key="column.key" :style="colStyle(column.key)" />
          </colgroup>
          <thead data-test="data-table-header">
            <tr
              v-for="(headerRow, h) in band.header"
              :key="h"
              :aria-rowindex="h + 1"
              :style="{ '--dot-ntable-head-top': `${headTop(h)}px` }"
            >
              <th
                v-if="h === 0 && hasRowHeader"
                scope="col"
                class="dot-ntable-corner"
                :rowspan="band.header.length"
                :aria-sort="ariaSort('__label__', null)"
              >
                <!-- The label and, unseen, the room it may grow into share one cell, the label resting on the rule. -->
                <span class="dot-ntable-corner-text">
                  <!-- On paper a header is words: Chrome leaves a button's text out of the header it repeats on each page. -->
                  <component
                    :is="printing ? 'span' : 'button'"
                    v-tooltip="model.corner.definition"
                    :type="printing ? null : 'button'"
                    class="dot-ntable-sort dot-ntable-sort--start"
                    @click="sortBy('__label__', null)"
                  >
                    <!-- A pivot showing one value names it here; its definition belongs to that name alone.
                         The corner wraps before it cuts, the value's name starting a line of its own. -->
                    <span class="dot-ntable-corner-label">
                      <template v-if="cornerParts">
                        {{ cornerParts.lead }}
                        <span class="dot-defined">{{ cornerParts.value }}</span>
                      </template>
                      <template v-else>{{ cornerLabel }}</template>
                    </span>
                    <Icon
                      v-if="sortIcon('__label__', null)"
                      :icon="sortIcon('__label__', null)"
                      class="dot-ntable-sort-icon size-3 shrink-0"
                    />
                  </component>
                  <!-- The corner as it reads with every level open, set as the label is and as narrow as
                       the corner draws (its top level alone): the header is that tall whatever is open, so
                       opening a level, or a search that does, never moves the rows. -->
                  <span
                    v-if="cornerRoom"
                    class="dot-ntable-sort dot-ntable-corner-room"
                    :style="cornerRoomStyle"
                    aria-hidden="true"
                  >
                    <span class="dot-ntable-corner-label">{{ cornerRoom }}</span>
                    <Icon
                      v-if="sortIcon('__label__', null)"
                      :icon="sortIcon('__label__', null)"
                      class="dot-ntable-sort-icon size-3 shrink-0"
                    />
                  </span>
                </span>
                <span
                  class="dot-ntable-resize"
                  aria-hidden="true"
                  @mousedown.prevent="startResize($event, '__rowhead__')"
                />
              </th>
              <th
                v-for="(cell, i) in headerRow"
                :key="cell.key"
                scope="col"
                :colspan="cell.colspan"
                :rowspan="cell.rowspan || 1"
                class="dot-ntable-head"
                :class="headClasses(band, h, i)"
                :style="widthStyle(headWidth(cell, h, band))"
                :aria-sort="sortable(cell) ? ariaSort(cell.valueId, cell.colKey) : null"
              >
                <!-- A group's label never sizes the columns it spans, and stays in view while they scroll. -->
                <div v-if="spans(cell)" class="dot-ntable-group">
                  <div class="dot-ntable-group-label" :data-start="cell.start" :data-span="cell.colspan || 1">
                    <button
                      v-if="cell.expandable"
                      type="button"
                      class="dot-ntable-toggle"
                      :aria-expanded="cell.expanded ? 'true' : 'false'"
                      :aria-label="`${cell.expanded ? 'Collapse' : 'Expand'} ${cell.label}`"
                      data-test="native-table-col-toggle"
                      @click="toggleColumn(cell)"
                    >
                      <DisclosureChevron :open="cell.expanded" class="size-3.5" />
                    </button>
                    <!-- On paper a member a band takes up from the one before says so. -->
                    <span class="dot-ntable-group-text">
                      {{ cell.continued ? `${cell.label}, continued` : cell.label }}
                    </span>
                  </div>
                </div>
                <div v-else class="dot-ntable-head-inner">
                  <button
                    v-if="cell.expandable"
                    type="button"
                    class="dot-ntable-toggle"
                    :aria-expanded="cell.expanded ? 'true' : 'false'"
                    :aria-label="`${cell.expanded ? 'Collapse' : 'Expand'} ${cell.label}`"
                    data-test="native-table-col-toggle"
                    @click="toggleColumn(cell)"
                  >
                    <DisclosureChevron :open="cell.expanded" class="size-3.5" />
                  </button>
                  <component
                    :is="printing ? 'span' : 'button'"
                    v-if="sortable(cell)"
                    v-tooltip="cell.definition"
                    :type="printing ? null : 'button'"
                    class="dot-ntable-sort"
                    data-test="native-table-sort"
                    @click="sortBy(cell.valueId, cell.colKey)"
                  >
                    <span class="dot-ntable-head-label" :class="{ 'dot-defined': cell.definition }">
                      {{ headLabel(cell.label) }}
                    </span>
                    <Icon
                      v-if="sortIcon(cell.valueId, cell.colKey)"
                      :icon="sortIcon(cell.valueId, cell.colKey)"
                      class="dot-ntable-sort-icon size-3 shrink-0"
                    />
                  </component>
                  <span v-else class="dot-ntable-ellipsis">{{ cell.label }}</span>
                </div>
                <span
                  v-if="leafKeyOf(cell, h, band)"
                  class="dot-ntable-resize"
                  aria-hidden="true"
                  @mousedown.prevent="startResize($event, leafKeyOf(cell, h, band))"
                />
              </th>
            </tr>
          </thead>
          <tbody data-test="data-table-body">
            <tr v-if="padding.top" aria-hidden="true" class="dot-ntable-spacer">
              <td :colspan="columnCount(band)" :style="{ height: `${padding.top}px` }" />
            </tr>
            <tr v-if="noMatch" class="dot-ntable-nomatch" data-test="native-table-no-match">
              <td :colspan="columnCount(band)">
                <span>No rows match</span>
              </td>
            </tr>
            <tr
              v-for="item in windowRows"
              :key="item.row.key"
              data-test="data-table-row"
              class="dot-ntable-row"
              :class="{
                'dot-ntable-row--parent': item.row.expandable,
                'dot-ntable-row--even': item.index % 2 === 1,
                'dot-ntable-row--clickable': clickableRows,
              }"
              :aria-rowindex="band.header.length + item.index + 1"
              :aria-level="hasRowHeader ? item.row.depth : null"
              :aria-expanded="item.row.expandable ? (item.row.expanded ? 'true' : 'false') : null"
              @click="onRowClick($event, item)"
            >
              <th
                v-if="hasRowHeader"
                scope="row"
                class="dot-ntable-rowhead"
                :class="{ 'dot-ntable-rowhead--blank': item.row.blank }"
                :style="{ '--dot-ntable-depth': item.row.depth - 1 }"
                :tabindex="b === 0 && item.index === rovingIndex ? 0 : -1"
                :data-row-index="b === 0 ? item.index : null"
                @keydown="onRowKey($event, item)"
                @focus="focusIndex = item.index"
              >
                <div class="dot-ntable-rowhead-inner">
                  <button
                    v-if="item.row.expandable"
                    type="button"
                    class="dot-ntable-toggle"
                    tabindex="-1"
                    :aria-label="`${item.row.expanded ? 'Collapse' : 'Expand'} ${item.row.label}`"
                    data-test="native-table-row-toggle"
                    @click="toggleRow(item.row)"
                  >
                    <DisclosureChevron :open="item.row.expanded" class="size-3.5" />
                  </button>
                  <span v-else-if="gutter" class="dot-ntable-toggle-space" />
                  <!-- dir="auto": a right-to-left label keeps its first words and ends at its own end. -->
                  <span class="dot-ntable-ellipsis dot-ntable-label" dir="auto">
                    <template v-for="(part, p) in textParts(item.row.label, item.row.labelMatches)" :key="p">
                      <mark v-if="part.match" class="dot-ntable-mark">{{ part.text }}</mark>
                      <template v-else>{{ part.text }}</template>
                    </template>
                  </span>
                </div>
              </th>
              <td
                v-for="(cell, p) in bandCells(item.row.cells, band)"
                :key="p"
                class="dot-ntable-cell"
                :class="cellClasses(band.cols[p], cell, p)"
                :title="cellTitle(cell)"
                :style="cellStyle(band.cols[p], cell)"
              >
                <!-- A bar keeps its own lane beside its figure: it never runs under the number. A blank
                     cell draws no zero line, which would read as a zero, and a bar under a pixel is no bar. -->
                <div v-if="band.cols[p].bar" class="dot-ntable-barcell">
                  <span
                    class="dot-ntable-track"
                    :class="{ 'dot-ntable-track--diverging': band.cols[p].diverging && !cell.blank }"
                  >
                    <span
                      v-if="cell.bar && cell.bar.width >= 1.5"
                      class="dot-ntable-bar"
                      :class="barClass(band.cols[p], cell)"
                      :style="barStyle(cell)"
                    />
                  </span>
                  <span class="dot-ntable-value">{{ cell.text }}</span>
                </div>
                <span
                  v-else
                  class="dot-ntable-value"
                  :class="{ 'dot-ntable-ellipsis': !band.cols[p].numeric }"
                  :dir="band.cols[p].numeric ? null : 'auto'"
                >
                  <span
                    v-if="cell.mark === 'dot'"
                    class="dot-ntable-dot"
                    :class="`dot-ntable-dot--${cell.tone}`"
                    aria-hidden="true"
                    data-test="native-table-tone-dot"
                  />
                  <span v-else-if="dotted(band.cols[p]) && cell.text" class="dot-ntable-dot dot-ntable-dot--none" />
                  <component
                    :is="cell.href ? 'a' : 'span'"
                    v-if="cell.href || cell.matches"
                    v-bind="linkAttrs(cell.href)"
                  >
                    <template v-for="(part, t) in textParts(cell.text, cell.matches)" :key="t">
                      <mark v-if="part.match" class="dot-ntable-mark">{{ part.text }}</mark>
                      <template v-else>{{ part.text }}</template>
                    </template>
                  </component>
                  <template v-else>{{ cell.text }}</template>
                </span>
              </td>
            </tr>
            <tr v-if="padding.bottom" aria-hidden="true" class="dot-ntable-spacer">
              <td :colspan="columnCount(band)" :style="{ height: `${padding.bottom}px` }" />
            </tr>
            <tr v-if="printCut" class="dot-ntable-nomatch" data-test="native-table-print-cut">
              <td :colspan="columnCount(band)">
                <span>{{ printCut }}</span>
              </td>
            </tr>
          </tbody>
          <tfoot v-if="showTotal && bandTotals(band)">
            <tr class="dot-ntable-total" data-test="native-table-total" :aria-rowindex="ariaRowCount">
              <th v-if="hasRowHeader" scope="row" class="dot-ntable-rowhead">
                <div class="dot-ntable-rowhead-inner">
                  <span v-if="gutter" class="dot-ntable-toggle-space" />
                  <span class="dot-ntable-ellipsis">Total</span>
                </div>
              </th>
              <td
                v-for="(cell, p) in bandCells(model.totalRow.cells, band)"
                :key="p"
                class="dot-ntable-cell"
                :class="cellClasses(band.cols[p], cell, p, true)"
                :title="cellTitle(cell)"
                :style="cellStyle(band.cols[p], cell)"
              >
                <div v-if="band.cols[p].bar" class="dot-ntable-barcell">
                  <span class="dot-ntable-track" />
                  <span class="dot-ntable-value">{{ cell.text }}</span>
                </div>
                <span v-else class="dot-ntable-value">{{ cell.text }}</span>
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
      <!-- Columns out of sight on either side: a soft shadow at the edge, placed on every scroll
           (paintEdges) without drawing the table again; overlays, which leave the box's own
           scrollbars alone. -->
      <template v-if="!printing">
        <div ref="edgeLeftEl" class="dot-ntable-edge-cue dot-ntable-edge-cue--left" aria-hidden="true" />
        <div ref="edgeRightEl" class="dot-ntable-edge-cue dot-ntable-edge-cue--right" aria-hidden="true" />
      </template>
    </div>

    <p v-if="footText" class="dot-ntable-foot" :style="footStyle" data-test="data-table-range">{{ footText }}</p>
  </div>
</template>

<script setup>
  import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue'
  import { Icon } from '@iconify/vue'
  import { DisclosureChevron } from '@/components/ui/collapse'
  import { IconSwap } from '@/components/ui/icon-swap'
  import { COPY_RESET_MS } from '@/utils/motion'
  import { useVirtualizer } from '@tanstack/vue-virtual'
  import AppNoticeLine from '@/components/dashboard/AppNoticeLine.vue'
  import { Popover, PopoverContent, PopoverMenuItem, PopoverTrigger } from '@/components/ui/popover'
  import { downloadText } from '@/utils/download'
  import { csvText, viewClipboard, writeTableToClipboard } from '@/utils/tableClipboard'
  import {
    axisState,
    bandHeader,
    buildTableModel,
    drillUp,
    expandAllOneLevel,
    goToNextLevel,
    initialDepth,
    naturalDirection,
    resolveTableSpec,
    toggleNode,
  } from './tableModel.js'
  import { tableColumnDefs, tableVisibleValues, TABLE_MAX_QUERY_ROWS } from './tableMarkup.js'
  import { useTableSearch } from './useTableSearch.js'
  import {
    allocateWidths,
    cornerSplit,
    cornerText,
    fontOf,
    headLabel,
    measureColumns,
    measureTable,
    paddingOf,
    shareText,
  } from './tableMeasure.js'
  import { bandKeys, fitZoom, MIN_PRINT_ZOOM, planBands } from './tablePrint.js'

  const props = defineProps({
    node: { type: Object, required: true },
    dataset: { type: Object, default: null },
    viewValues: { type: Object, default: () => ({}) },
    name: { type: String, default: '' },
    actionsTarget: { type: String, default: null },
    clickableRows: { type: Boolean, default: false },
  })

  const emit = defineEmits(['row-click'])

  function onRowClick(event, item) {
    if (!props.clickableRows) return
    if (event.target?.closest?.('a, button, input, select, textarea')) return
    const node = item?.row?.node
    if (model.value.mode === 'flat') {
      const idx = node?.sortKey
      const rawRow = typeof idx === 'number' ? rows.value[idx] : null
      if (rawRow) {
        emit('row-click', rawRow)
        return
      }
    }
    const groupedRow = {}
    let cur = node
    while (cur && cur.level) {
      if (cur.level.field && cur.level.field !== '__row__' && !cur.blank) {
        groupedRow[cur.level.field] = cur.fullLabel || cur.label || cur.sortKey
      }
      cur = cur.parent
    }
    if (Object.keys(groupedRow).length) {
      emit('row-click', groupedRow)
    } else if (item?.row?.label) {
      emit('row-click', { label: item.row.label })
    }
  }

  const VIRTUAL_THRESHOLD = 200
  const PRINT_ROW_LIMIT = 200
  const ROW_HEIGHTS = { compact: 28, normal: 32, comfortable: 38 }
  const SEARCH_DELAY_MS = 120
  // Below this width (a phone, a four-up grid) cells, indents and bar gaps tighten.
  const NARROW_PX = 480

  const rootEl = ref(null)
  const scrollEl = ref(null)
  const attrs = computed(() => props.node?.attrs || {})
  const rows = computed(() => props.dataset?.rows || [])
  const density = computed(() => {
    const asked = String(attrs.value.density || '').toLowerCase()
    return ROW_HEIGHTS[asked] ? asked : 'normal'
  })
  const rowHeight = computed(() => ROW_HEIGHTS[density.value])

  const columnDefs = computed(() => tableColumnDefs(props.node))
  const spec = computed(() =>
    resolveTableSpec({
      attrs: attrs.value,
      columns: props.dataset?.columns || [],
      rows: rows.value,
      defs: columnDefs.value,
    })
  )

  // ── Viewer state: content only. Formatting stays with the author.
  const rowAxis = ref(axisState())
  const colAxis = ref(axisState())
  const sort = ref(null)
  const drillMenu = ref(null)

  function resetView() {
    rowAxis.value = axisState(initialDepth(attrs.value.expand, spec.value.rowLevels.length))
    colAxis.value = axisState(initialDepth(attrs.value['pivot-expand'], spec.value.colLevels.length))
    sort.value = null
  }
  // A new layout from the author resets the drill; new data keeps it. Each attribute is its own
  // source: a run re-sends the same markup as new objects, which must not count as a change.
  watch(
    [
      () => attrs.value['group-by'],
      () => attrs.value.pivot,
      () => attrs.value.expand,
      () => attrs.value['pivot-expand'],
    ],
    resetView,
    { immediate: true }
  )

  const visibleValues = computed(() => tableVisibleValues(attrs.value, spec.value, props.viewValues))
  // A metric switch that hides the sorted column hands the order back to the author.
  watch(visibleValues, shown => {
    if (shown && sort.value && sort.value.by !== '__label__' && !shown.includes(sort.value.by)) sort.value = null
  })

  // ── Search: find rows the virtual window or a closed level hides. It survives new data.
  const {
    open: searchOpen,
    text: searchText,
    query: searchQuery,
    inputEl: searchInputEl,
    toolEl: searchToolEl,
    clear: clearSearch,
  } = useTableSearch(SEARCH_DELAY_MS)

  const unfilteredModel = computed(() =>
    buildTableModel(spec.value, rows.value, {
      rows: rowAxis.value,
      cols: colAxis.value,
      sort: sort.value,
      visibleValues: visibleValues.value,
    })
  )
  // The table with only its top shown level, every member closed: its corner at its narrowest.
  // Built once a level opens, then again only when the view changes, never as another opens.
  const rowTop = computed(() => rowAxis.value.top)
  const topLevelModel = computed(() =>
    buildTableModel(spec.value, rows.value, {
      rows: { ...axisState(), top: rowTop.value },
      cols: colAxis.value,
      sort: sort.value,
      visibleValues: visibleValues.value,
    })
  )
  const model = computed(() =>
    searchQuery.value
      ? buildTableModel(spec.value, rows.value, {
          rows: rowAxis.value,
          cols: colAxis.value,
          sort: sort.value,
          visibleValues: visibleValues.value,
          search: searchQuery.value,
        })
      : unfilteredModel.value
  )

  const hasRowHeader = computed(() => model.value.mode !== 'flat')
  const headerRows = computed(() => model.value.header)
  // No chevron gutter where nothing on the row axis can open.
  const gutter = computed(() => model.value.expandable)
  const noMatch = computed(() => model.value.search?.matched === 0)
  // The engine leaves the total out when a search matches nothing: there is nothing to total.
  const showTotal = computed(() => Boolean(model.value.totalRow))
  const ariaRowCount = computed(() => headerRows.value.length + model.value.rows.length + (showTotal.value ? 1 : 0))

  const searchStatus = computed(() => {
    const found = model.value.search
    if (!found) return ''
    return found.matched
      ? `${found.matched.toLocaleString()} of ${found.total.toLocaleString()} rows match`
      : 'No rows match'
  })
  watch(searchQuery, () => {
    if (scrollEl.value) scrollEl.value.scrollTop = 0
  })

  const drillAxes = computed(() => {
    const axes = []
    if (spec.value.rowLevels.length > 1) axes.push('rows')
    if (spec.value.colLevels.length > 1) axes.push('cols')
    return axes
  })
  function drillLabels(axis) {
    const axisLevels = axis === 'cols' ? spec.value.colLevels : spec.value.rowLevels
    const oneDate = axisLevels.every(level => level.grain && level.field === axisLevels[0].field)
    const levels = axisLevels.map(level =>
      oneDate ? level.grain.charAt(0).toUpperCase() + level.grain.slice(1) : level.label
    )
    const state = axis === 'cols' ? colAxis.value : rowAxis.value
    const depth = Math.min(state.top + state.depth, levels.length - 1)
    return {
      path: levels.slice(state.top, depth + 1).join(' › '),
      up: `Back to ${levels[Math.max(0, depth - 1)]}`,
      next: state.top + 1 < levels.length ? `Show ${levels[state.top + 1]} only` : 'Deepest level',
      expand: depth + 1 < levels.length ? `Expand by ${levels[depth + 1]}` : 'All levels expanded',
    }
  }

  function act(action, axis) {
    const target = axis === 'cols' ? colAxis : rowAxis
    const levels = axis === 'cols' ? spec.value.colLevels.length : spec.value.rowLevels.length
    if (action === 'up') target.value = drillUp(target.value)
    if (action === 'next') target.value = goToNextLevel(target.value, levels)
    if (action === 'expand') target.value = expandAllOneLevel(target.value, levels)
    drillMenu.value = null
  }

  function toggleRow(row) {
    rowAxis.value = toggleNode(rowAxis.value, row.node)
  }

  function toggleColumn(cell) {
    colAxis.value = toggleNode(colAxis.value, cell.node)
  }

  // ── Sorting: an amount largest first and a word, date or id in order, then the other
  // way, then the author's order. The column the author sorts by just flips, since its
  // "author's order" is one of the two.
  function sortBy(valueId, colKey) {
    const col = colKey && colKey !== '[]' ? colKey : null
    const on = order => Boolean(order) && order.by === valueId && (order.col || null) === col
    const shown = effectiveSort.value
    const first = valueId === '__label__' ? 'asc' : naturalDirection(valueOf({ valueId }))
    if (!on(shown)) sort.value = { by: valueId, dir: first, col }
    else if (shown.dir === first || on(spec.value.sort || defaultSortFor()))
      sort.value = { by: valueId, dir: shown.dir === 'asc' ? 'desc' : 'asc', col }
    else sort.value = null
  }
  function defaultSortFor() {
    return model.value.defaultSortValue ? { by: model.value.defaultSortValue, dir: 'desc', col: null } : null
  }
  const effectiveSort = computed(() => sort.value || spec.value.sort || defaultSortFor())
  function sortMatches(valueId, colKey) {
    const current = effectiveSort.value
    if (!current) return null
    const col = colKey && colKey !== '[]' ? colKey : null
    return current.by === valueId && (current.col || null) === col ? current.dir : null
  }
  // The column whose header draws the sort arrow: only it needs the arrow's room.
  const sortedKey = computed(() => {
    const current = effectiveSort.value
    if (!current) return null
    if (current.by === '__label__') return '__rowhead__'
    const col = current.col || null
    const column = model.value.columns.find(
      c => c.valueId === current.by && (c.colKey && c.colKey !== '[]' ? c.colKey : null) === col
    )
    return column ? column.key : null
  })
  function sortIcon(valueId, colKey) {
    const dir = sortMatches(valueId, colKey)
    return dir ? (dir === 'desc' ? 'lucide:arrow-down' : 'lucide:arrow-up') : null
  }
  function ariaSort(valueId, colKey) {
    const dir = sortMatches(valueId, colKey)
    return dir ? (dir === 'desc' ? 'descending' : 'ascending') : 'none'
  }
  const sortable = cell => Boolean(cell.valueId) && cell.kind !== 'group'
  // A label over several columns (a column group, an opened member, a member's values) heads them from the left.
  const spans = cell => cell.kind === 'group' || ((cell.colspan || 1) > 1 && !sortable(cell))

  // ── Bands: the table's columns in one band on screen, in several on paper when it would not fit.
  const printing = ref(false)
  const printZoom = ref(1)
  const printBandSet = ref(null)
  const printWidths = ref(null)
  // On paper the table takes the page's width and runs on across pages (layoutForPrint).
  const printPaged = ref(false)
  // On paper, whether the table, and each band, is shorter than a page: it then moves whole to
  // the next page rather than break across two.
  const printWhole = ref(false)
  const printShort = ref([])
  const tableBands = computed(() => {
    const columns = model.value.columns
    const header = model.value.header
    const bands = printBandSet.value
    if (!bands || bands.some(band => band.columns.some(c => c >= columns.length))) {
      return [{ key: 'all', columns: columns.map((_, c) => c), cols: columns, header, zoom: printZoom.value }]
    }
    return bands.map((band, b) => ({
      key: `band-${b}`,
      columns: band.columns,
      cols: band.columns.map(c => columns[c]),
      header: bandHeader(model.value, band.columns),
      zoom: band.zoom,
    }))
  })
  const bandCells = (cells, band) => (band.key === 'all' ? cells : band.columns.map(c => cells[c]))
  // A band prints the total row only where it holds a total: an empty Total bar reads as a lost one.
  const bandTotals = band =>
    band.key === 'all' || bandCells(model.value.totalRow.cells, band).some(cell => cell.text && cell.text !== 'Total')
  const columnCount = band => band.columns.length + (hasRowHeader.value ? 1 : 0)

  // ── Cells
  const valueOf = column => spec.value.values.find(v => v.id === column?.valueId) || null
  // A statement's layout: every column takes only its own width, and one column takes all the room
  // the box has to spare (tableMeasure.js), so the table spans its box and its figures sit together
  // on the right: the row labels; in a flat table its identity, the first text a reader names the
  // row by (the product, not its SKU; the region, not a date), else its first column. An author's
  // width holds every other column.
  const absorbKey = computed(() => {
    if (hasRowHeader.value) return '__rowhead__'
    const columns = model.value.columns
    return (columns.find(column => column.identity) || columns[0])?.key ?? null
  })
  // A flat table's leading label or code labels its rows: capped like a row header, frozen once it scrolls.
  const identityColumn = computed(() => {
    const first = model.value.columns[0]
    if (hasRowHeader.value || !first) return false
    return !first.numeric || first.code
  })
  const freezeFirst = computed(() => identityColumn.value && box.scrollsX && !printing.value)
  // A column that takes only its own width: every one but the label column on screen, the figures
  // on paper, where text wraps and its width is the page's to share (layoutForPrint).
  const fits = (key, numeric) => key !== absorbKey.value && (numeric || !printing.value)

  function headClasses(band, h, i) {
    const cell = band.header[h][i]
    // Where the cell starts among the band's columns, and whether a rule sits on its left.
    const start = cell.start
    const own = (cell.colspan || 1) === 1
    const leafKey = leafKeyOf(cell, h, band)
    const column = leafKey ? model.value.columns.find(c => c.key === leafKey) : null
    const numeric = Boolean(column?.numeric)
    // A leaf header sits over its column the way the column aligns: words left, figures right.
    const align = column ? cell.align || column.align || (numeric ? 'right' : 'left') : null
    return {
      'dot-ntable-head--group': spans(cell),
      'dot-ntable-head--leaf': Boolean(column),
      'dot-ntable-edge': start > 0 && Boolean(cell.edge),
      'dot-ntable-edge--top': start > 0 && cell.edge === 'top',
      'dot-ntable-head--start': align === 'left',
      'dot-ntable-head--center': align === 'center',
      'dot-ntable-head--num': numeric,
      'dot-ntable-head--wrap': Boolean(leafKey) && Boolean(layout.value?.wrapped?.has(leafKey)),
      // A total column's header carries its tint, so "Q1 Q2 Q3 Q4 Total" starts its block at the label.
      'dot-ntable-head--total': column ? column.isTotal : cell.kind === 'total' || cell.kind === 'subtotal',
      'dot-ntable-fit': Boolean(leafKey) && fits(leafKey, numeric),
      'dot-ntable-identity': start === 0 && own && identityColumn.value,
      'dot-ntable-frozen': start === 0 && own && freezeFirst.value,
      'dot-ntable-sized': Boolean(headWidth(cell, h, band)),
    }
  }
  function cellClasses(column, cell, p, total = false) {
    // Text marks its tone with a dot and keeps the text colour; a figure takes the colour.
    const tone = cell.tone && cell.mark !== 'dot' ? cell.tone : null
    return {
      'dot-ntable-cell--tabular': column.tabular,
      'dot-ntable-cell--whole': column.whole,
      'dot-ntable-fit': fits(column.key, column.numeric),
      // The total row's own label starts its row, whatever the column under it holds.
      'dot-ntable-cell--start': column.align === 'left' || (total && cell.text === 'Total'),
      'dot-ntable-cell--center': column.align === 'center' && !(total && cell.text === 'Total'),
      'dot-ntable-edge': p > 0 && Boolean(column.edge),
      'dot-ntable-edge--top': p > 0 && column.edge === 'top',
      'dot-ntable-cell--total': column.isTotal,
      [`dot-ntable-cell--${tone}`]: Boolean(tone),
      'dot-ntable-sized': Boolean(authoredWidth(column)),
      'dot-ntable-identity': p === 0 && identityColumn.value,
      'dot-ntable-frozen': p === 0 && freezeFirst.value,
    }
  }
  const cellTitle = cell => (cell.title && cell.title !== cell.text ? cell.title : null)
  // A status column's words line up whether or not the author gave them a tone.
  const dotted = column => !column.numeric && Boolean(valueOf(column)?.tones?.values)
  function cellStyle(column, cell) {
    const style = {}
    if (cell.shade) style.backgroundColor = shadeColor(cell.shade)
    const width = authoredWidth(column)
    if (width) style['--dot-ntable-col-w'] = `${width}px`
    if (column.bar) {
      // Every row's number box as wide as the column's widest figure as drawn, so the bars' zero
      // lines align exactly; counted in characters only until the fonts have been measured.
      const number = numberBoxes.value[column.key]
      if (number) style['--dot-ntable-num-w'] = `${number}px`
      else if (column.numCh) style['--dot-ntable-num-w'] = `${column.numCh}ch`
      // The zero line where the column's own extents put it.
      if (column.diverging) style['--dot-ntable-zero'] = `${column.zero ?? 50}%`
    }
    return style
  }
  function barClass(column, cell) {
    const colorBy = valueOf(column)?.colorBy
    if (colorBy === 'sign' || colorBy === 'sign-inverse')
      return cell.tone === 'negative' ? 'dot-ntable-bar--negative' : 'dot-ntable-bar--positive'
    return cell.bar.negative ? 'dot-ntable-bar--negative' : null
  }
  function barStyle(cell) {
    return { left: `${cell.bar.from}%`, width: `${cell.bar.width}%` }
  }
  function shadeColor(shade) {
    const hue = shade.negative ? 'var(--dot-ntable-negative)' : 'var(--dot-ntable-heat)'
    return `color-mix(in srgb, ${hue} ${(shade.opacity * 100).toFixed(1)}%, transparent)`
  }
  // A link opens the record in a new tab; the engine only ever hands over http(s) addresses.
  const linkAttrs = href =>
    href
      ? {
          href,
          target: '_blank',
          rel: 'noopener noreferrer',
          class: 'dot-ntable-link',
          'data-test': 'native-table-link',
        }
      : {}

  /** A text cut at the search's matches: [{ text, match }]. */
  function textParts(text, ranges) {
    const value = String(text ?? '')
    if (!ranges?.length) return [{ text: value, match: false }]
    const parts = []
    let at = 0
    // The engine's ranges come sorted and merged.
    for (const [start, end] of ranges) {
      const from = Math.max(at, Math.min(start, value.length))
      const to = Math.min(end, value.length)
      if (to <= from) continue
      if (from > at) parts.push({ text: value.slice(at, from), match: false })
      parts.push({ text: value.slice(from, to), match: true })
      at = to
    }
    if (at < value.length) parts.push({ text: value.slice(at), match: false })
    return parts
  }

  // ── Headers
  const cornerLabel = computed(() => cornerText(model.value.corner.label))
  // Kept while any level is open too: the corner widens as levels open, so the label alone would
  // take fewer lines then than the room held at the top level, and the rows would rise.
  const cornerRoom = computed(() => {
    const { levels, fullLabel } = model.value.corner
    return levels.length > 1 ? cornerText(fullLabel) : ''
  })
  // The room lies as wide as the corner's top level draws it, short of the corner now by a margin.
  // A viewer's drag holds every width, the corner's with them.
  const cornerRoomStyle = computed(() => {
    const now = Object.keys(dragged.value).length ? null : layout.value?.widths.__rowhead__
    const give = now && cornerTop.value ? now - cornerTop.value : 0
    return give > 0 ? { marginInlineEnd: `${give}px` } : null
  })
  const cornerParts = computed(() => (model.value.corner.definition ? cornerSplit(model.value.corner.label) : null))
  const headTop = h => box.headTops[h] ?? h * rowHeight.value

  function leafKeyOf(cell, h, band) {
    if ((cell.rowspan || 1) + h < band.header.length) return null
    if (cell.colspan !== 1) return null
    const column = model.value.columns.find(c => c.colKey === cell.colKey && c.valueId === cell.valueId)
    return column ? column.key : null
  }

  // An author's <column width>, until the width model lays the columns out (it draws the author's
  // width there) or a viewer drags an edge: the drag owns every width from then on. A reading never
  // cut (a figure, a code, a date) keeps its own width where the author named less.
  function authoredWidth(column) {
    if (layout.value || printWidths.value || !column?.width) return null
    const own = column.whole ? sizes.value?.columns.find(c => c.key === column.key) : null
    return own ? Math.max(column.width, own.content) : column.width
  }
  function headWidth(cell, h, band) {
    const key = leafKeyOf(cell, h, band)
    return key ? authoredWidth(model.value.columns.find(c => c.key === key)) : null
  }
  function widthStyle(width) {
    return width ? { '--dot-ntable-col-w': `${width}px` } : null
  }

  // ── Notices: what the table could not do, said quietly once.
  const notices = computed(() => {
    const items = spec.value.problems.map(text => ({ text, test: 'native-table-problem' }))
    const total = props.dataset?.row_count ?? rows.value.length
    if (spec.value.mode !== 'flat' && (rows.value.length >= TABLE_MAX_QUERY_ROWS || total > rows.value.length)) {
      items.push({
        // The outcome only: how to fix it is the agent's to hear, as a build advisory.
        text: `Totals cover the first ${rows.value.length.toLocaleString()} rows the query returned.`,
        test: 'native-table-truncated',
      })
    }
    return items
  })

  // The row count only where it tells the reader something: a search, a cut, rows out of sight.
  // It counts the query's rows, the unit its search counts in ("12 of 240 rows match"): a grouped
  // table reads the 240 rows its 20 lines sum up, however many levels the reader opens.
  const footText = computed(() => {
    if (model.value.search) return model.value.search.matched ? searchStatus.value : ''
    const count = rows.value.length
    const total = props.dataset?.row_count ?? count
    if (count < total) return `${count.toLocaleString()} of ${total.toLocaleString()} rows`
    if (printing.value || !(virtualOn.value || box.scrollsY)) return ''
    return count === 1 ? '1 row' : `${count.toLocaleString()} rows`
  })
  // The lines paper leaves out that read as rows: an open level's own line is not one.
  const dataRows = list => list.reduce((count, item) => count + ((item.row || item).expanded ? 0 : 1), 0)
  // Paper stops at PRINT_ROW_LIMIT: the cut says so where it falls, before the total.
  const printCut = computed(() => {
    if (!printing.value || allRows.value.length <= PRINT_ROW_LIMIT) return ''
    const left = dataRows(allRows.value.slice(PRINT_ROW_LIMIT))
    return `${left.toLocaleString()} more ${left === 1 ? 'row' : 'rows'} in the live version`
  })

  // ── Layout, measured from the drawn table: what overflows, the header rows' heights, the frozen width.
  const box = reactive({
    width: 0,
    scrollsX: false,
    scrollsY: false,
    // The box's own scrollbars, which the edge cues and visible-rows leave clear.
    hBar: 0,
    vBar: 0,
    headTops: [],
    headHeight: 0,
    footHeight: 0,
    frozenWidth: 0,
    rowHeight: 0,
    tableWidth: 0,
  })
  // A phone, or a card in a four-up grid: cells, indents and bar gaps tighten so figures fit.
  const narrow = computed(() => box.width > 0 && box.width < NARROW_PX && !printing.value)
  // Rows as tall as they are drawn: app CSS may pad cells or add a second line to them.
  const rowPx = computed(() => box.rowHeight || rowHeight.value)
  const tableEls = []
  const firstTable = () => tableEls[0] || null
  let resizeObserver = null
  let observedTable = null
  let observedFrozen = null
  let measureFrame = 0
  function setTableEl(el, b) {
    tableEls[b] = el
    if (b !== 0 || !el || el === observedTable || !resizeObserver) return
    if (observedTable) resizeObserver.unobserve(observedTable)
    resizeObserver.observe(el)
    observedTable = el
  }
  function measureBox() {
    const el = scrollEl.value
    if (!el) return
    const assign = (key, value) => {
      if (box[key] !== value) box[key] = value
    }
    assign('width', el.clientWidth)
    assign('scrollsX', el.scrollWidth > el.clientWidth + 1)
    assign('scrollsY', el.scrollHeight > el.clientHeight + 1)
    assign('hBar', Math.max(0, el.offsetHeight - el.clientHeight))
    assign('vBar', Math.max(0, el.offsetWidth - el.clientWidth))
    const table = firstTable()
    if (table?.tHead) {
      let top = 0
      const tops = Array.from(table.tHead.children, row => {
        const at = top
        top += row.getBoundingClientRect().height
        return at
      })
      if (tops.join() !== box.headTops.join()) box.headTops = tops
      assign('headHeight', top)
    }
    // The virtual window and visible-rows count rows at this height; paper's wrapped rows do not count.
    const row = printing.value ? null : table?.querySelector('tbody > tr.dot-ntable-row')
    const drawn = row?.getBoundingClientRect().height || 0
    if (drawn) assign('rowHeight', drawn)
    assign('footHeight', table?.tFoot?.firstElementChild?.getBoundingClientRect().height || 0)
    assign('tableWidth', table?.getBoundingClientRect().width || 0)
    // The frozen labels can change width while the table keeps its size: watch them too.
    const frozen = table?.querySelector('thead .dot-ntable-corner, thead .dot-ntable-frozen') || null
    if (frozen !== observedFrozen && resizeObserver) {
      if (observedFrozen) resizeObserver.unobserve(observedFrozen)
      if (frozen) resizeObserver.observe(frozen)
      observedFrozen = frozen
    }
    assign('frozenWidth', frozen ? frozen.getBoundingClientRect().width : 0)
    readEdges(table)
    paintEdges()
  }

  // ── Edges: columns out of sight carry one soft shadow, at the box's right edge while columns lie
  // past it, and at the frozen labels' edge once the box has scrolled under them. A shadow only:
  // rules, tints and the total band run on under it. A column group's label stays beside the frozen
  // labels while its columns scroll under them, and ends in an ellipsis there rather than slide
  // under them. Spans are read from a drawn row once per layout; the cues and labels then follow
  // every scroll by style alone.
  const edgeLeftEl = ref(null)
  const edgeRightEl = ref(null)
  // Each column group's label: { el, left, right, width }, its span's edges in the table's own px
  // and the label's width at rest.
  let groupLabels = []
  let groupPad = 0
  function readEdges(table) {
    for (const group of groupLabels) clipGroup(group.el, null)
    groupLabels = []
    const row = table?.querySelector('tbody > tr.dot-ntable-row') || table?.tFoot?.rows?.[0] || null
    const cells = row ? [...row.children].filter(el => el.tagName === 'TD') : []
    if (printing.value || cells.length !== model.value.columns.length) return
    // Widths, added up from the row labels' edge: a frozen cell's own place moves as the box scrolls.
    let x = hasRowHeader.value ? row.querySelector('th')?.getBoundingClientRect().width || 0 : 0
    const edges = cells.map(td => {
      const left = x
      x += td.getBoundingClientRect().width
      return { left, right: x }
    })
    groupPad = parseFloat(getComputedStyle(rootEl.value).getPropertyValue('--dot-ntable-pad-x')) || 0
    groupLabels = [...table.querySelectorAll('thead .dot-ntable-group-label')].flatMap(el => {
      const first = edges[Number(el.dataset.start)]
      const last = edges[Number(el.dataset.start) + Number(el.dataset.span) - 1]
      return first && last ? [{ el, left: first.left, right: last.right, width: el.getBoundingClientRect().width }] : []
    })
  }
  function placeCue(el, place) {
    if (!el) return
    el.style.display = place ? 'block' : 'none'
    if (place) Object.assign(el.style, place)
  }
  function clipGroup(el, width) {
    el.classList.toggle('dot-ntable-group-label--clipped', width !== null)
    el.style.maxWidth = width === null ? '' : `${width}px`
  }
  function paintEdges() {
    const el = scrollEl.value
    if (!el) return
    const scroll = el.scrollLeft
    const bottom = `${box.hBar}px`
    placeCue(edgeRightEl.value, scroll + el.clientWidth < el.scrollWidth - 1 && { right: `${box.vBar}px`, bottom })
    // Below the column groups' labels, which stay in view over their spans.
    const frozen = hasRowHeader.value || freezeFirst.value ? box.frozenWidth : 0
    const top = `${box.headTops.length ? box.headTops[box.headTops.length - 1] : 0}px`
    placeCue(edgeLeftEl.value, frozen > 0 && scroll > 0.5 && { left: `${frozen}px`, top, bottom })
    for (const group of groupLabels) {
      // The label rests at its span's left edge, or beside the frozen labels once the span runs under them.
      const start = Math.max(group.left, scroll + frozen)
      const room = group.right - start - 2 * groupPad
      clipGroup(group.el, start > group.left + 0.5 && room < group.width - 0.5 ? Math.max(0, Math.floor(room)) : null)
    }
  }
  // Coalesced into the next frame: resizing in the observer's own callback would loop.
  function scheduleMeasure() {
    if (measureFrame) return
    measureFrame = requestAnimationFrame(() => {
      measureFrame = 0
      measureBox()
    })
  }

  const visibleRowsAttr = computed(() => {
    const n = Number(attrs.value['visible-rows'])
    return Number.isInteger(n) && n > 0 ? n : null
  })
  const fillsCard = computed(() => Boolean(attrs.value.height || attrs.value['chart-height']))
  const capped = computed(() => !fullscreen.value && !printing.value && !visibleRowsAttr.value && !fillsCard.value)
  const rootStyle = computed(() => ({
    '--dot-ntable-row-h': `${rowHeight.value}px`,
    '--dot-ntable-head-h': `${box.headHeight || headerRows.value.length * rowHeight.value}px`,
    '--dot-ntable-rowhead-w': `${box.frozenWidth}px`,
    ...(narrow.value
      ? { '--dot-ntable-pad-x': '6px', '--dot-ntable-indent': '8px', '--dot-ntable-bar-gap': '6px' }
      : {}),
    ...(attrs.value['table-font'] ? { fontFamily: attrs.value['table-font'] } : {}),
  }))
  // The capped box's height, min(640px, 70dvh), as the window has it now.
  const viewportHeight = ref(typeof window === 'undefined' ? 0 : window.innerHeight)
  const onViewport = () => (viewportHeight.value = window.innerHeight)
  const scrollStyle = computed(() => {
    const fixed = visibleRowsAttr.value
    if (fullscreen.value || printing.value || !(fixed || (capped.value && box.rowHeight))) return null
    // Whole rows only: the header, n rows, the total and the box's own scrollbar, never half a
    // row. The last row's rule tucks under the total's own, so one rule sits above the total.
    const head = box.headHeight || headerRows.value.length * rowHeight.value
    const total = showTotal.value ? box.footHeight || rowHeight.value : 0
    const frame = head + total + box.hBar - (total ? 1 : 0)
    const cap = Math.min(640, 0.7 * viewportHeight.value)
    const rows = fixed || Math.max(1, Math.floor((cap - frame) / rowPx.value))
    return { maxHeight: `${frame + rows * rowPx.value}px` }
  })

  // ── Column widths: one model for every table (tableMeasure.js). Each column is measured from
  // every row in the fonts and padding its cells are drawn with, then the box is shared out:
  // figures whole, words while there is room, the room to spare across a pivot's columns or to
  // one label column (absorbKey), so the table spans its box. A long virtual table's columns hold
  // still while it scrolls. A viewer's drag owns every width from then on.
  const dragged = ref({})
  const measured = shallowRef(null)
  const sizes = shallowRef(null)
  // The corner's width with its top level alone (topLevelModel), where its label's room is laid
  // out; null while that is all the table shows.
  const cornerTop = ref(null)
  const layout = computed(() => {
    if (printing.value) return null
    const wrapped = measured.value?.wrapped || null
    if (Object.keys(dragged.value).length) return { widths: dragged.value, wrapped }
    if (!measured.value) return null
    return { widths: measured.value.widths, wrapped }
  })
  // Each bar column's number box, as wide as its widest figure as drawn.
  const numberBoxes = computed(() =>
    Object.fromEntries((sizes.value?.columns || []).filter(column => column.bar).map(c => [c.key, c.number]))
  )
  // The widths drawn: the width model's on screen, paper's own on paper (layoutForPrint).
  const drawnWidths = computed(() => layout.value?.widths || printWidths.value)
  function colStyle(key) {
    const widths = drawnWidths.value
    return widths ? { width: `${widths[key] || 120}px` } : null
  }
  // The table's own box, inline, where app CSS written for the old static table cannot reach it:
  // `display: block; overflow-x: auto` there makes the table its own scroller and strands the
  // sticky header, and one app sets the layout from an id selector, which no class outranks.
  const tableFrame = computed(() => ({
    display: 'table',
    tableLayout: drawnWidths.value ? 'fixed' : 'auto',
    borderCollapse: 'separate',
    borderSpacing: 0,
    overflow: 'visible',
  }))
  // Each table as wide as its columns: on screen at least its box (the width model spans it, unless
  // a viewer dragged it narrower), on paper each band its own columns' width.
  const bandWidth = band => {
    const widths = drawnWidths.value
    if (!widths) return null
    const keys = [...(hasRowHeader.value ? ['__rowhead__'] : []), ...band.cols.map(column => column.key)]
    return keys.reduce((sum, key) => sum + (widths[key] || 120), 0)
  }
  const bandStyle = band => {
    const width = bandWidth(band)
    return { ...(width ? { width: `${width}px` } : {}), ...(band.zoom < 1 ? { zoom: band.zoom } : {}) }
  }
  // The row count's right edge follows the table's.
  const tableWidth = computed(() => (layout.value ? bandWidth({ cols: model.value.columns }) : null))
  const footStyle = computed(() =>
    tableWidth.value && box.width && tableWidth.value < box.width
      ? { width: `calc(${tableWidth.value}px - var(--dot-ntable-pad-x) - 2px)` }
      : null
  )

  let measuredRows = null
  function remeasure() {
    // A table in a closed tab has no width yet: it is measured when it first shows.
    if (printing.value || !box.width) return
    // Measure the current drill state against all source rows, even while search narrows it.
    // Reusing the previous measurement can leave a newly opened pivot column without a width.
    const drawn = drawnOptions()
    const fresh = measureTable(unfilteredModel.value, drawn)
    if (!fresh) return
    sizes.value = fresh
    const allot = { ...laneOf(), absorb: absorbKey.value, spread: model.value.mode === 'pivot' }
    const result = allocateWidths(fresh, box.width, allot)
    // The corner as narrow as it draws in this box, with its top level alone: a table showing only
    // that level draws it so now.
    const atTop = !rowAxis.value.depth && !rowAxis.value.open.length
    const top = cornerRoom.value && !atTop ? measureTable(topLevelModel.value, drawn) : null
    cornerTop.value = top ? allocateWidths(top, box.width, allot).widths.__rowhead__ : null
    if (!Object.keys(dragged.value).length) {
      measured.value = result
    } else {
      // A viewer's widths stay; a column new to the view starts measured, and new data never cuts a
      // reading set in figures (an amount, a code, a duration).
      const renewed = rows.value !== measuredRows
      const next = { ...dragged.value }
      for (const column of model.value.columns) {
        if (!(column.key in next)) next[column.key] = result.widths[column.key]
        else if (renewed && result.figures[column.key])
          next[column.key] = Math.max(next[column.key], result.figures[column.key])
      }
      if (Object.keys(next).some(key => next[key] !== dragged.value[key])) dragged.value = next
    }
    measuredRows = rows.value
    // Columns can trade widths while the table keeps its own: the edge cues read them again once drawn.
    nextTick(scheduleMeasure)
  }
  // The bar lane and its gap as drawn at this width (they narrow with the box, or follow the author's
  // --dot-table-bar-width), so the lane measured is the lane on screen.
  function laneOf() {
    const track = firstTable()?.querySelector('.dot-ntable-track')
    if (!track) return { lane: 0, laneGap: 0 }
    const gap = parseFloat(getComputedStyle(track.parentElement).columnGap)
    return { lane: track.getBoundingClientRect().width, laneGap: Number.isFinite(gap) ? gap : 10 }
  }
  // Every column is measured from every row (tableMeasure.js) in the fonts and padding its cells
  // are drawn with: app CSS may set its own, and a column measured narrower than what it holds cuts
  // every row's text. What remeasure reads from the drawn table, shared with paper's measure.
  function drawnOptions() {
    const table = firstTable()
    const style = rootEl.value ? getComputedStyle(rootEl.value) : null
    const px = (name, fallback) => parseFloat(style?.getPropertyValue(name)) || fallback
    const row = table?.querySelector('tbody > tr.dot-ntable-row')
    const cells = row ? [...row.children].filter(el => el.tagName === 'TD') : []
    const indent = px('--dot-ntable-indent', 16)
    const labelPad = paddingOf(row?.querySelector('th.dot-ntable-rowhead'))
    // A cell the model sets in proportional digits: app CSS may set even its digits at one width.
    const words = cells.find((_, c) => !model.value.columns[c]?.tabular)
    return {
      cellFont: fontOf(cells[0] || row || table),
      headFont: fontOf(table?.querySelector('thead th')),
      padX: px('--dot-ntable-pad-x', 10),
      cellPads: cells.length === model.value.columns.length ? cells.map(paddingOf) : [],
      headPad: paddingOf(table?.querySelector('thead th.dot-ntable-head')),
      // A row label steps in an indent per level: its padding counts as at the top level.
      rowHeadPad: labelPad === null ? null : labelPad - ((Number(row.getAttribute('aria-level')) || 1) - 1) * indent,
      tabular: Boolean(words && getComputedStyle(words).fontVariantNumeric?.includes('tabular-nums')),
      digits: digitAdvance(table),
      indent,
      gutter: gutter.value ? 22 : 0,
      dotted: new Set(spec.value.values.filter(value => value.tones?.values).map(value => value.id)),
      sorted: sortedKey.value,
    }
  }
  // One tabular digit's advance as a figure cell draws it, at its own weight and the total row's:
  // a canvas measures digits at their own widths, and tabular figures are not those.
  function digitAdvance(table) {
    const cell = table?.querySelector('tbody td.dot-ntable-cell--tabular:not(.dot-ntable-cell--total)')
    if (!cell) return null
    const probe = document.createElement('span')
    probe.style.cssText = 'position: absolute; visibility: hidden; white-space: nowrap'
    probe.textContent = '0000000000'
    cell.appendChild(probe)
    const regular = probe.getBoundingClientRect().width / 10
    probe.style.fontWeight = '600'
    const bold = probe.getBoundingClientRect().width / 10
    probe.remove()
    return regular && bold ? { regular, bold } : null
  }
  // Paper's measures, from the rows it prints, at a page `width` px wide (measureColumns).
  function printColumns(width) {
    return measureColumns(model.value, {
      ...drawnOptions(),
      rowLimit: PRINT_ROW_LIMIT,
      barWidth: laneOf().lane || 72,
      width,
      absorb: absorbKey.value,
    })
  }

  // ── Rows: every row in print, a virtual window past a few hundred on screen.
  const allRows = computed(() => model.value.rows.map((row, index) => ({ row, index })))
  const virtualOn = computed(() => !printing.value && allRows.value.length > VIRTUAL_THRESHOLD)
  const virtualizer = useVirtualizer(
    computed(() => ({
      count: virtualOn.value ? allRows.value.length : 0,
      getScrollElement: () => (virtualOn.value ? scrollEl.value : null),
      estimateSize: () => rowPx.value,
      overscan: 12,
    }))
  )
  // The window keeps the offsets it computed: rows drawn at a new height need them computed again.
  watch(rowPx, () => virtualizer.value.measure())
  const windowRows = computed(() => {
    if (printing.value) return allRows.value.slice(0, PRINT_ROW_LIMIT)
    if (!virtualOn.value) return allRows.value
    return virtualizer.value.getVirtualItems().map(item => allRows.value[item.index])
  })
  const padding = computed(() => {
    if (!virtualOn.value) return { top: 0, bottom: 0 }
    const items = virtualizer.value.getVirtualItems()
    if (!items.length) return { top: 0, bottom: 0 }
    return { top: items[0].start, bottom: virtualizer.value.getTotalSize() - items[items.length - 1].end }
  })

  // Search follows the dataset, so moving between hierarchy levels never removes its control.
  const offerSearch = computed(() => rows.value.length > 1)

  // Measured again when what the columns hold, the box's width, the fonts or the sorted column (its
  // arrow) change; never on a search, so the columns hold still. A width the drawn table has not
  // reached yet (a narrow box's tighter padding) is read once it is drawn.
  const columnKeys = computed(() => model.value.columns.map(column => column.key).join('|'))
  const fontsReady = ref(0)
  const onFontsLoaded = () => fontsReady.value++
  watch(
    [rows, spec, columnKeys, rowAxis, virtualOn, () => box.width, narrow, fontsReady, sortedKey],
    () => nextTick(remeasure),
    {
      flush: 'post',
    }
  )

  const scrolledX = ref(false)
  function onScroll(event) {
    const el = event.target
    scrolledX.value = el.scrollLeft > 0
    // In the same frame as the scroll, so the cues never trail the columns they mark.
    paintEdges()
  }
  // A cut label or text shows its whole on hover, unless its cell already carries a fuller title.
  function revealTruncated(event) {
    const el = event.target?.closest?.(
      '.dot-ntable-ellipsis, .dot-ntable-head-label, .dot-ntable-corner-label, .dot-ntable-group-text'
    )
    if (!el) return
    const cut = el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1
    if (cut && !el.parentElement?.closest('[title]')) el.setAttribute('title', el.textContent.trim())
    else el.removeAttribute('title')
  }

  // ── Keyboard: arrows walk the row headers, right opens, left closes.
  const focusIndex = ref(0)
  const rovingIndex = computed(() => Math.min(focusIndex.value, Math.max(allRows.value.length - 1, 0)))
  function focusRow(index) {
    const bounded = Math.max(0, Math.min(index, allRows.value.length - 1))
    focusIndex.value = bounded
    if (virtualOn.value) virtualizer.value.scrollToIndex(bounded, { align: 'auto' })
    // A virtual row exists only once the window has scrolled to it: look for a few frames.
    let tries = 0
    const land = () => {
      const cell = scrollEl.value?.querySelector(`[data-row-index="${bounded}"]`)
      if (cell) {
        cell.focus({ preventScroll: true })
        cell.scrollIntoView?.({ block: 'nearest' })
      } else if (tries++ < 10) requestAnimationFrame(land)
    }
    nextTick(land)
  }
  function onRowKey(event, item) {
    const { row, index } = item
    if (event.key === 'ArrowDown') focusRow(index + 1)
    else if (event.key === 'ArrowUp') focusRow(index - 1)
    else if (event.key === 'Home') focusRow(0)
    else if (event.key === 'End') focusRow(allRows.value.length - 1)
    else if (event.key === 'ArrowRight' && row.expandable && !row.expanded) toggleRow(row)
    else if (event.key === 'ArrowLeft' && row.expandable && row.expanded) toggleRow(row)
    else if (event.key === 'ArrowLeft' && row.parentKey) {
      // The parent as drawn: under a folded member, row.node.parent is a row nobody sees.
      const parent = allRows.value.findIndex(r => r.row.key === row.parentKey)
      if (parent >= 0) focusRow(parent)
    } else if ((event.key === 'Enter' || event.key === ' ') && row.expandable) toggleRow(row)
    else return
    event.preventDefault()
  }

  // ── Column widths: drag a header edge.
  let resizing = null
  function startResize(event, key) {
    const th = event.target.closest('th')
    if (!th) return
    if (!Object.keys(dragged.value).length) {
      // Freeze every column at its drawn width first, so only one moves.
      const snapshot = {}
      const firstRow =
        scrollEl.value.querySelector('tbody tr.dot-ntable-row') || scrollEl.value.querySelector('tfoot tr')
      if (firstRow) {
        const tds = firstRow.querySelectorAll('td')
        model.value.columns.forEach((column, i) => {
          if (tds[i]) snapshot[column.key] = Math.round(tds[i].getBoundingClientRect().width)
        })
        const head = firstRow.querySelector('th')
        if (head) snapshot.__rowhead__ = Math.round(head.getBoundingClientRect().width)
      }
      dragged.value = snapshot
      measuredRows = rows.value
    }
    resizing = { key, startX: event.clientX, startWidth: dragged.value[key] || th.getBoundingClientRect().width }
    window.addEventListener('mousemove', onResizeMove)
    window.addEventListener('mouseup', stopResize, { once: true })
  }
  function onResizeMove(event) {
    if (!resizing) return
    const next = Math.max(48, Math.round(resizing.startWidth + event.clientX - resizing.startX))
    dragged.value = { ...dragged.value, [resizing.key]: next }
  }
  function stopResize() {
    resizing = null
    window.removeEventListener('mousemove', onResizeMove)
  }

  // ── Copy: the table as the reader sees it. Download: the data behind it, raw numbers.
  const copyState = ref(null)
  const copyLabel = computed(() =>
    copyState.value === 'copied' ? 'Copied' : copyState.value === 'failed' ? 'Copy failed' : 'Copy table'
  )
  let copyTimer = null
  async function copyTable() {
    let copied = false
    try {
      copied = await writeTableToClipboard(viewClipboard(model.value.exportView()))
    } catch {
      copied = false
    }
    copyState.value = copied ? 'copied' : 'failed'
    clearTimeout(copyTimer)
    copyTimer = setTimeout(() => (copyState.value = null), copied ? COPY_RESET_MS : 2500)
  }
  const downloadFailed = ref(false)
  let downloadTimer = null
  const toolStatus = computed(() => {
    if (copyState.value === 'copied') return 'Copied'
    if (copyState.value === 'failed') return 'Copy failed'
    if (downloadFailed.value) return 'Download failed'
    return searchOpen.value ? searchStatus.value : ''
  })
  async function downloadCsv() {
    // Built before anything is awaited: a framed app's host saves only right after the click.
    const csv = csvText(model.value.exportGrid())
    // "Umsätze Q3" saves as Umsatze_Q3.csv on every surface, as a share link's host would name it.
    const stem =
      (props.name || 'table')
        .normalize('NFD')
        .replace(/\p{Mn}+/gu, '')
        .replace(/[^\w.-]+/g, '_')
        .replace(/^_+|_+$/g, '') || 'table'
    // Resolves false, never rejects, when the save is refused.
    const saved = await downloadText(csv, `${stem}.csv`, { type: 'text/csv;charset=utf-8' })
    downloadFailed.value = !saved
    clearTimeout(downloadTimer)
    if (downloadFailed.value) downloadTimer = setTimeout(() => (downloadFailed.value = false), 2500)
  }

  // ── Full screen: an in-page overlay on the page's own opaque background.
  const fullscreen = ref(false)
  let returnFocus = null
  function resolveBackground(el) {
    for (let node = el; node instanceof Element; node = node.parentElement) {
      const color = getComputedStyle(node).backgroundColor
      if (color && color !== 'transparent' && !/rgba\(\d+,\s*\d+,\s*\d+,\s*0\)/.test(color)) return color
    }
    return getComputedStyle(document.body).backgroundColor || '#fff'
  }
  function onOverlayKey(event) {
    if (event.defaultPrevented) return
    if (event.key === 'Escape' && (drillMenu.value || searchOpen.value)) {
      event.preventDefault()
      drillMenu.value = null
      searchOpen.value = false
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      exitFullscreen()
      return
    }
    if (event.key !== 'Tab' || !rootEl.value) return
    // A modal overlay: Tab cycles through its own controls, never the page behind it.
    const stops = [
      ...rootEl.value.querySelectorAll('button:not([disabled]):not([tabindex="-1"]), input, a[href], [tabindex="0"]'),
    ]
    if (!stops.length) return
    const inside = rootEl.value.contains(document.activeElement)
    const edge = event.shiftKey ? stops[0] : stops[stops.length - 1]
    if (!inside || document.activeElement === edge) {
      event.preventDefault()
      const wrapTo = event.shiftKey ? stops[stops.length - 1] : stops[0]
      wrapTo.focus()
    }
  }
  function onFullscreenKey(event) {
    if (!fullscreen.value || !['Escape', 'Tab'].includes(event.key)) return
    // Handle this surface before a containing dialog sees the same key.
    event.stopPropagation()
    onOverlayKey(event)
  }
  function enterFullscreen() {
    returnFocus = document.activeElement
    rootEl.value.style.setProperty('--dot-ntable-overlay-bg', resolveBackground(rootEl.value))
    fullscreen.value = true
    document.addEventListener('keydown', onOverlayKey)
    // The toolbar moves into the overlay, and a moved button loses focus: hand it back.
    nextTick(() => (rootEl.value?.querySelector('[data-test="native-table-fullscreen"]') || rootEl.value)?.focus())
  }
  function exitFullscreen() {
    fullscreen.value = false
    document.removeEventListener('keydown', onOverlayKey)
    nextTick(() => returnFocus?.focus?.())
  }

  // ── Print: every row up to a limit, no scroll box, no virtual window. Text has no hover on
  // paper, so nothing ends in an ellipsis: the row labels and text take their whole line while the
  // page has room and wrap within their column only once it is full, while figures, codes and
  // dates keep one line (paperWidths). A table still wider than the page shrinks to fit, the way a
  // spreadsheet prints "fit to page width", but never below MIN_PRINT_ZOOM: past that it prints in
  // column bands. A table that needs more than its share of a two-up grid, or more than a page,
  // takes the page's width (presentation.css) and runs on across pages only where it is taller
  // than one: a table or a band shorter than a page moves whole to the next.
  let printRun = 0
  async function layoutForPrint() {
    const run = ++printRun
    printZoom.value = 1
    printBandSet.value = null
    printWidths.value = null
    printPaged.value = false
    printWhole.value = false
    printShort.value = []
    if (!printing.value) return
    // Nothing scrolls on paper: every column group's label shows as it does at rest.
    for (const group of groupLabels) clipGroup(group.el, null)
    for (let pass = 0; pass < 2; pass++) {
      await nextTick()
      // A newer layout (the page reflowed again) supersedes this one.
      if (run !== printRun) return
      const room = scrollEl.value?.getBoundingClientRect().width || 0
      const plan = paperWidths(room)
      printWidths.value = plan?.widths || null
      await nextTick()
      if (run !== printRun) return
      const need = firstTable()?.getBoundingClientRect().width || 0
      const zoom = fitZoom(room, need)
      const bands = zoom < MIN_PRINT_ZOOM && plan ? measureBands(plan.bands, room) : null
      if (bands && bands.length > 1) {
        printBandSet.value = bands
        printWidths.value = plan.bands
      } else printZoom.value = zoom
      await nextTick()
      if (run !== printRun) return
      if (pass === 0 && (zoom < 1 || bands?.length > 1 || tallOnPaper())) {
        // Laid out once more at the page's width.
        printPaged.value = true
        printZoom.value = 1
        printBandSet.value = null
        printWidths.value = null
        continue
      }
      const page = 0.9 * pageHeight()
      printWhole.value = Boolean(page) && !tallOnPaper()
      printShort.value = tableEls
        .slice(0, tableBands.value.length)
        .map(el => Boolean(page) && (el?.getBoundingClientRect().height || 0) < page)
      return
    }
  }
  // A page's height from its width: A4 across or upright.
  function pageHeight() {
    const page = window.innerWidth || 0
    return page >= 900 ? page * 0.66 : page * 1.41
  }
  // Taller than most of a page, with its card's title: a card that cannot break would be cut
  // through a row at the page's foot.
  function tallOnPaper() {
    const height = pageHeight()
    return Boolean(height) && (scrollEl.value?.getBoundingClientRect().height || 0) + 80 > 0.9 * height
  }
  // Paper's widths at a page `width` px wide. While the page holds the table, the row labels and
  // text each take their whole line, from every row it prints (figure headers on one line where
  // that fits, else on two), and the table is only as wide as its columns. A full page wraps them,
  // all at one level, the widest first, down to the floors the screen keeps. `bands` holds each
  // column's width in the bands of a table too wide even so: every band repeats the row labels, so
  // there they keep about a quarter of the page, and text about two fifths.
  function paperWidths(width) {
    const result = width ? printColumns(width) : null
    if (!result) return null
    const keys = [...(hasRowHeader.value ? ['__rowhead__'] : []), ...model.value.columns.map(column => column.key)]
    const total = set => keys.reduce((sum, key) => sum + (set[key] || 0), 0)
    const natural = total(result.oneLine) <= width ? result.oneLine : result.widths
    const caps = {
      label: Math.max(64, Math.min(0.48 * width - 28, 260)),
      text: Math.min(Math.max(160, 0.42 * width), 600),
    }
    const bands = { ...result.widths }
    for (const { key, need, floor } of result.text) {
      bands[key] = Math.max(floor, Math.min(need, key === '__rowhead__' ? caps.label : caps.text))
    }
    if (total(natural) <= width) return { widths: natural, bands }
    const room = width - total(natural) + result.text.reduce((sum, { key }) => sum + natural[key], 0)
    const shared = shareText(result.text, room) || Object.fromEntries(result.text.map(({ key, floor }) => [key, floor]))
    return { widths: { ...natural, ...shared }, bands }
  }
  // The columns packed into bands that each fit the page at their paper widths, every band
  // repeating the row labels (or a flat table's identity column) at one width.
  function measureBands(byKey, room) {
    const widths = model.value.columns.map(column => byKey[column.key] || 0)
    const rowHead = hasRowHeader.value ? byKey.__rowhead__ || 0 : 0
    const fixed = identityColumn.value ? [0] : []
    const repeated = rowHead + fixed.reduce((sum, c) => sum + widths[c], 0)
    const capacity = room * 0.98 - repeated
    if (capacity <= 0) return null
    return planBands(widths, bandKeys(model.value.columns, model.value.mode), capacity, fixed).map(columns => ({
      columns,
      zoom: fitZoom(room, repeated + columns.filter(c => !fixed.includes(c)).reduce((sum, c) => sum + widths[c], 0)),
    }))
  }
  watch(printing, layoutForPrint)

  let printQuery = null
  const onPrintChange = event => (printing.value = event.matches)
  const onPrintStart = () => (printing.value = true)
  const onPrintEnd = () => (printing.value = Boolean(printQuery?.matches))
  // The server's PDF and email renders reflow the page after print media is on: lay out again at the new width.
  const onPrintRedraw = () => {
    const was = printing.value
    onPrintEnd()
    if (was && printing.value) layoutForPrint()
  }
  onMounted(() => {
    printQuery = window.matchMedia?.('print') || null
    printQuery?.addEventListener?.('change', onPrintChange)
    printing.value = Boolean(printQuery?.matches)
    window.addEventListener('dot:print-redraw', onPrintRedraw)
    window.addEventListener('beforeprint', onPrintStart)
    window.addEventListener('afterprint', onPrintEnd)
    window.addEventListener('resize', onViewport)
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(scheduleMeasure)
      resizeObserver.observe(scrollEl.value)
      setTableEl(firstTable(), 0)
    }
    // A web font that arrives after the first measure draws wider or narrower than it was measured.
    document.fonts?.addEventListener?.('loadingdone', onFontsLoaded)
    document.fonts?.ready?.then(onFontsLoaded)
    nextTick(measureBox)
  })
  onBeforeUnmount(() => {
    printQuery?.removeEventListener?.('change', onPrintChange)
    window.removeEventListener('dot:print-redraw', onPrintRedraw)
    window.removeEventListener('beforeprint', onPrintStart)
    window.removeEventListener('afterprint', onPrintEnd)
    window.removeEventListener('resize', onViewport)
    document.removeEventListener('keydown', onOverlayKey)
    document.fonts?.removeEventListener?.('loadingdone', onFontsLoaded)
    resizeObserver?.disconnect()
    cancelAnimationFrame(measureFrame)
    clearTimeout(copyTimer)
    clearTimeout(downloadTimer)
    stopResize()
  })

  defineExpose({ model, rowAxis, colAxis, act, toggleRow, sortBy })
</script>

<style scoped>
  .dot-ntable {
    --dot-ntable-bg: var(--dot-card-solid-bg, var(--dot-card-bg, hsl(var(--card))));
    --dot-ntable-font-size: 13px;
    --dot-ntable-head-size: 12px;
    --dot-ntable-pad-x: 10px;
    --dot-ntable-indent: 16px;
    /* The --dot-table-* names are the author's handles (tables.md); the rest is ours. */
    --dot-ntable-rule: var(--dot-table-rule, hsl(var(--border)));
    --dot-ntable-separator: var(--dot-table-separator, hsl(var(--foreground) / 0.22));
    --dot-ntable-hover: hsl(var(--foreground) / 0.045);
    --dot-ntable-stripe: hsl(var(--foreground) / 0.025);
    --dot-ntable-head-color: var(--dot-table-header-color, hsl(var(--muted-foreground)));
    --dot-ntable-total-bg: var(--dot-table-total-bg, hsl(var(--foreground) / 0.035));
    /* Tones mix with the theme's own text colour: darker on a light card,
       lighter on a dark one, legible on both without asking which. */
    --dot-ntable-positive: var(
      --dot-table-positive,
      color-mix(in srgb, hsl(130 55% 40%) 72%, hsl(var(--foreground)) 28%)
    );
    --dot-ntable-negative: var(
      --dot-table-negative,
      color-mix(in srgb, hsl(0 70% 50%) 72%, hsl(var(--foreground)) 28%)
    );
    /* Amber with more of the text colour than green and red take: text 4.5:1 on light and dark cards. */
    --dot-ntable-warning: var(--dot-table-warning, color-mix(in srgb, hsl(35 92% 46%) 66%, hsl(var(--foreground)) 34%));
    --dot-ntable-neutral: hsl(var(--muted-foreground));
    --dot-ntable-heat: var(--dot-table-heat, hsl(var(--primary)));
    --dot-ntable-bar: var(--dot-table-bar, hsl(var(--primary) / 0.55));
    /* An author's tones reach the bars too, not only the figures. */
    --dot-ntable-bar-positive: color-mix(in srgb, var(--dot-ntable-positive) var(--dot-ntable-bar-mix), transparent);
    --dot-ntable-bar-negative: color-mix(in srgb, var(--dot-ntable-negative) var(--dot-ntable-bar-mix), transparent);
    --dot-ntable-bar-mix: 55%;
    --dot-ntable-bar-gap: 10px;
    /* The shadow over columns out of sight: the text colour on a light card, black on a dark one,
       where the text colour would glow. */
    --dot-ntable-edge-shade: hsl(var(--foreground) / 0.18);
    position: relative;
    /* However its card gets a height (the height attribute, app CSS, a stretched grid row), the
       table fits inside it and scrolls: each box down to the scroll box may shrink, none grows. */
    display: flex;
    flex-direction: column;
    min-height: 0;
    font-size: var(--dot-table-font-size, var(--dot-ntable-font-size));
    color: hsl(var(--foreground));
    outline: none;
    /* Tints, bars, shading and tone dots carry meaning: paper keeps them. */
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .dot-ntable--compact {
    --dot-ntable-font-size: 12px;
    --dot-ntable-pad-x: 8px;
  }
  .dot-ntable--comfortable {
    --dot-ntable-font-size: 14px;
    --dot-ntable-pad-x: 12px;
  }
  /* The whole selector inside :global(): with only .dark global, the rule would land on the page root,
     and the table's own light values would win over what it inherits. */
  :global(.dark .dot-ntable) {
    --dot-ntable-edge-shade: rgb(0 0 0 / 0.6);
    --dot-ntable-bar-mix: 72%;
  }

  /* ── Tools (teleported into the card header) */
  .dot-ntable-titlebar {
    display: none;
  }
  .dot-ntable-titlebar--shown {
    position: relative;
    z-index: 10;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: 8px 16px;
  }
  .dot-ntable-tools {
    display: flex;
    flex-wrap: nowrap;
    align-items: center;
    justify-content: flex-end;
    gap: 2px;
  }
  .dot-ntable-more {
    display: flex;
    align-items: center;
    gap: 2px;
  }
  /* In a card the tools live in its title row, outside the table: they carry the tokens they draw
     with. The card shows them only when a viewer reaches for them (DotTableCard). */
  .dot-ntable-tools--card {
    --dot-ntable-bg: var(--dot-card-solid-bg, var(--dot-card-bg, hsl(var(--card))));
    --dot-ntable-negative: var(
      --dot-table-negative,
      color-mix(in srgb, hsl(0 70% 50%) 72%, hsl(var(--foreground)) 28%)
    );
  }
  .dot-ntable-tool {
    display: inline-flex;
    flex: none;
    height: 28px;
    width: 28px;
    align-items: center;
    justify-content: center;
    border-radius: 8px;
    color: hsl(var(--muted-foreground));
    transition:
      background-color 120ms ease,
      color 120ms ease;
  }
  .dot-ntable-tool:hover:not(:disabled) {
    background: hsl(var(--foreground) / 0.06);
    color: hsl(var(--foreground));
  }
  .dot-ntable-tool:disabled {
    opacity: 0.35;
    cursor: default;
  }
  .dot-ntable-tool--failed,
  .dot-ntable-tool--failed:hover:not(:disabled) {
    color: var(--dot-ntable-negative);
  }
  .dot-ntable-tool:focus-visible,
  .dot-ntable-sort:focus-visible,
  .dot-ntable-toggle:focus-visible,
  .dot-ntable-rowhead:focus-visible {
    outline: 2px solid hsl(var(--primary));
    outline-offset: -2px;
  }
  .dot-ntable-drill-tool {
    width: auto;
    gap: 4px;
    padding: 0 8px;
    font-size: 12px;
  }
  .dot-ntable-tool--active {
    color: hsl(var(--primary));
    background: hsl(var(--primary) / 0.08);
  }
  .dot-ntable-tools :deep(button:disabled) {
    opacity: 0.35;
    pointer-events: none;
  }
  /* Search: a field in the title row, where the tools are. */
  .dot-ntable-search {
    display: flex;
    align-items: center;
    gap: 4px;
    width: 100%;
    max-width: 100%;
    height: 28px;
    padding-left: 8px;
    border: 1px solid hsl(var(--border));
    border-radius: 8px;
    background: var(--dot-ntable-bg);
    transition: border-color 120ms ease;
  }
  .dot-ntable-search:focus-within {
    border-color: hsl(var(--primary));
  }
  .dot-ntable-search-icon {
    flex: none;
    color: hsl(var(--muted-foreground));
  }
  .dot-ntable-search-input {
    flex: 1 1 auto;
    min-width: 0;
    height: 100%;
    border: 0;
    padding: 0;
    background: transparent;
    font-size: 13px;
    color: hsl(var(--foreground));
    outline: none;
  }
  .dot-ntable-search-input::placeholder {
    color: hsl(var(--muted-foreground));
  }
  /* A phone zooms the whole page into a field set smaller than 16px. */
  @media (pointer: coarse) {
    .dot-ntable-search-input {
      font-size: 16px;
    }
  }
  .dot-ntable-search-clear {
    height: 26px;
    width: 26px;
    border-radius: 7px;
  }

  .dot-ntable-notice {
    margin-bottom: 8px;
  }

  /* ── Scroll box and table */
  .dot-ntable-frame {
    position: relative;
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
  }
  /* Square: a rounded box would clip the ends of the last row's rule. */
  .dot-ntable-scroll {
    max-width: 100%;
    /* The box is the size the frozen label cells and text caps measure against (cqw). */
    container-type: inline-size;
    outline: none;
  }
  .dot-ntable-scroll--capped {
    max-height: min(640px, 70vh);
    max-height: min(640px, 70dvh);
  }
  /* Columns out of sight (paintEdges): one soft shadow, at the box's right edge and at the frozen
     labels' edge alike. It only darkens what lies under it, so a cut figure reads as running on. */
  .dot-ntable-edge-cue {
    position: absolute;
    top: 0;
    z-index: 8;
    display: none;
    width: 20px;
    pointer-events: none;
  }
  .dot-ntable-edge-cue--right {
    background: linear-gradient(to left, var(--dot-ntable-edge-shade), transparent);
  }
  .dot-ntable-edge-cue--left {
    background: linear-gradient(to right, var(--dot-ntable-edge-shade), transparent);
  }
  .dot-ntable-table {
    min-width: 100%;
    width: max-content;
  }
  .dot-ntable-table--fixed {
    min-width: 0;
  }
  .dot-ntable-table th,
  .dot-ntable-table td {
    height: var(--dot-ntable-row-h);
    padding: 0 var(--dot-ntable-pad-x);
    white-space: nowrap;
    border-bottom: 1px solid var(--dot-ntable-rule);
    background-color: var(--dot-ntable-bg);
    text-align: right;
    font-weight: 400;
    vertical-align: middle;
  }

  /* Header: muted words, the reading belongs to the body. A column's own header rests on the rule
     above its figures, as in a printed statement, so wrapped and one-line labels share a baseline. */
  .dot-ntable-table thead th {
    padding-top: 4px;
    padding-bottom: 4px;
    font-size: var(--dot-ntable-head-size);
    font-weight: 600;
    line-height: 1.25;
    color: var(--dot-ntable-head-color);
  }
  .dot-ntable-table thead th.dot-ntable-head--leaf,
  .dot-ntable-table thead th.dot-ntable-corner {
    vertical-align: bottom;
  }

  /* ── Structure, pinned above app CSS. Apps written for the old static table style it by tag
     name, and scopeAppCss turns `data-table td` into `.dot-app-scope [data-dot-tag="data-table"] td`:
     two classes and an element, which ties a two-class rule here and wins on order (the app's style
     comes later in the page). These rules take three classes or more, so the parts stay table parts,
     the header rows and frozen labels stay where they were measured, and the virtual window's spacer
     rows keep the height it asked for. The table's own box is pinned inline (tableFrame). The look of
     real cells (colours, fonts, padding) stays the app's to set. */
  .dot-ntable .dot-ntable-scroll {
    overflow: auto;
    /* A sideways scroll settles where a column starts beside the frozen labels, so none rests
       half under them. */
    scroll-snap-type: x proximity;
    scroll-padding-left: var(--dot-ntable-rowhead-w, 0px);
  }
  .dot-ntable .dot-ntable-table thead th.dot-ntable-head--leaf:not(.dot-ntable-frozen) {
    scroll-snap-align: start;
  }
  .dot-ntable .dot-ntable-table > thead {
    display: table-header-group;
  }
  .dot-ntable .dot-ntable-table > tbody {
    display: table-row-group;
  }
  .dot-ntable .dot-ntable-table > tfoot {
    display: table-footer-group;
  }
  .dot-ntable .dot-ntable-table tr {
    display: table-row;
  }
  .dot-ntable .dot-ntable-table th,
  .dot-ntable .dot-ntable-table td {
    display: table-cell;
  }
  /* Each header row sticks below the rows above it as drawn, so a header that wraps never slides under another. */
  .dot-ntable .dot-ntable-table thead th {
    position: sticky;
    top: var(--dot-ntable-head-top, 0px);
    z-index: 5;
    background-color: var(--dot-ntable-bg, hsl(var(--card, 0 0% 100%)));
  }
  .dot-ntable .dot-ntable-table .dot-ntable-rowhead,
  .dot-ntable .dot-ntable-table .dot-ntable-frozen {
    position: sticky;
    left: 0;
    z-index: 2;
    background-color: var(--dot-ntable-bg, hsl(var(--card, 0 0% 100%)));
  }
  .dot-ntable .dot-ntable-table thead .dot-ntable-corner,
  .dot-ntable .dot-ntable-table thead .dot-ntable-frozen {
    left: 0;
    z-index: 7;
    background-color: var(--dot-ntable-bg, hsl(var(--card, 0 0% 100%)));
  }
  .dot-ntable .dot-ntable-table .dot-ntable-total > th,
  .dot-ntable .dot-ntable-table .dot-ntable-total > td {
    position: sticky;
    bottom: 0;
    z-index: 3;
    background-color: var(--dot-ntable-bg, hsl(var(--card, 0 0% 100%)));
  }
  .dot-ntable .dot-ntable-table .dot-ntable-total > .dot-ntable-rowhead,
  .dot-ntable .dot-ntable-table .dot-ntable-total > .dot-ntable-frozen {
    z-index: 4;
  }
  /* A spacer row stands for the rows the virtual window leaves out: its height is the window's
     offset, so nothing a cell rule adds (padding, a border, a legacy `td:last-child::after
     { content: "%" }`) may grow it, and nothing drawn there may show. */
  .dot-ntable .dot-ntable-table > tbody > tr.dot-ntable-spacer {
    height: auto;
    background: none;
  }
  .dot-ntable .dot-ntable-table > tbody > tr.dot-ntable-spacer > td {
    padding: 0;
    border: 0;
    background: none;
    box-shadow: none;
  }
  .dot-ntable .dot-ntable-table > tbody > tr.dot-ntable-spacer > td::before,
  .dot-ntable .dot-ntable-table > tbody > tr.dot-ntable-spacer > td::after,
  .dot-ntable .dot-ntable-table > tbody > tr.dot-ntable-nomatch > td::before,
  .dot-ntable .dot-ntable-table > tbody > tr.dot-ntable-nomatch > td::after {
    content: none;
  }
  .dot-ntable-head--start,
  .dot-ntable-cell--start {
    text-align: left !important;
  }
  .dot-ntable-head--center,
  .dot-ntable-cell--center {
    text-align: center !important;
  }
  .dot-ntable-head-inner {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 2px;
    min-width: 0;
  }
  /* A member's chevron is taller than its label's line: it adds nothing to the line, so the
     label rests on the same baseline as the headers beside it. */
  .dot-ntable-head-inner > .dot-ntable-toggle {
    margin-block: -3px;
  }
  .dot-ntable-head--start .dot-ntable-head-inner,
  .dot-ntable-head--start .dot-ntable-sort {
    justify-content: flex-start;
  }
  .dot-ntable-head--center .dot-ntable-head-inner,
  .dot-ntable-head--center .dot-ntable-sort {
    justify-content: center;
  }
  .dot-ntable-sort {
    display: inline-flex;
    max-width: 100%;
    min-width: 0;
    align-items: center;
    justify-content: flex-end;
    gap: 4px;
    font: inherit;
    color: inherit;
    text-align: inherit;
    border-radius: 4px;
  }
  .dot-ntable-sort--start {
    justify-content: flex-start;
  }
  .dot-ntable-sort:hover {
    color: hsl(var(--foreground));
  }
  .dot-ntable-head-label {
    display: block;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* A figure's header keeps one line while the box has room and wraps to two balanced lines only
     to save the table from scrolling (tableMeasure.js), its longest word always whole. It is never
     clamped: a cut line would drop words without a mark. */
  .dot-ntable-head--wrap .dot-ntable-head-label {
    white-space: normal;
    text-wrap: balance;
  }
  /* A wrapped header's sort arrow sits beside its last line, as it does beside a one-line label. */
  .dot-ntable-head--wrap .dot-ntable-sort,
  .dot-ntable-corner .dot-ntable-sort {
    align-items: flex-end;
  }
  .dot-ntable-head--wrap .dot-ntable-sort-icon,
  .dot-ntable-corner .dot-ntable-sort-icon {
    margin-bottom: 1.5px;
  }
  /* A defined header carries the shared dotted line (`dot-defined`, index.css), as a defined card
     title does. The label clips its own overflow: the line below its last baseline stays inside it. */
  .dot-ntable-head-label.dot-defined {
    padding-bottom: 4px;
    margin-bottom: -4px;
  }
  /* Its tooltip sits on the sort button around it, so the line darkens with the button's hover. */
  .dot-ntable-sort:hover .dot-defined,
  .dot-ntable-sort:focus-visible .dot-defined {
    text-decoration-color: color-mix(in srgb, currentColor 75%, transparent);
  }
  .dot-ntable-resize {
    position: absolute;
    top: 0;
    right: -3px;
    z-index: 3;
    width: 6px;
    height: 100%;
    cursor: col-resize;
  }
  /* At the table's right edge a handle reaching past it would make every table overflow by 3px. */
  .dot-ntable-table th:last-child > .dot-ntable-resize {
    right: 0;
  }

  /* Column groups and opened pivot members: the label sits in a box over its span, so a long
     label never widens the columns, and it stays in view beside the frozen labels while they scroll. */
  .dot-ntable-table .dot-ntable-head--group {
    text-align: left;
  }
  .dot-ntable-group {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    padding: 0 var(--dot-ntable-pad-x);
    overflow: clip;
  }
  .dot-ntable-group-label {
    position: sticky;
    left: calc(var(--dot-ntable-rowhead-w, 0px) + var(--dot-ntable-pad-x));
    display: flex;
    align-items: center;
    gap: 2px;
    min-width: 0;
    max-width: 100%;
  }
  /* A label longer than its span wraps to a second line inside it (its first word always fits,
     tableMeasure.js), and only then ends in an ellipsis. */
  .dot-ntable-group-text {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    min-width: 0;
    overflow: hidden;
    white-space: normal;
    line-height: 1.15;
    overflow-wrap: anywhere;
  }
  /* A label whose columns run under the frozen labels keeps one line beside them and ends in an
     ellipsis there (paintEdges): its first word never slides under them. */
  .dot-ntable-group-label--clipped .dot-ntable-group-text {
    display: block;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  /* Row header column and a flat table's identity column: frozen (pinned above), opaque so scrolled
     values never bleed through. Their widths come from the width model (tableMeasure.js); until
     the fonts can be measured, their text caps at about half the box so the figures stay in view. */
  .dot-ntable-corner,
  .dot-ntable-rowhead {
    text-align: left !important;
  }
  .dot-ntable-table:not(.dot-ntable-table--fixed) .dot-ntable-label,
  .dot-ntable-table:not(.dot-ntable-table--fixed) .dot-ntable-identity .dot-ntable-ellipsis {
    max-width: max(64px, calc(48cqw - 28px));
  }
  /* The label and the room it may grow into share one cell: the label rests on the rule, its arrow
     beside it, while the room takes the corner's whole width. */
  .dot-ntable-corner-text {
    display: grid;
    min-width: 0;
  }
  .dot-ntable-corner-text > * {
    grid-area: 1 / 1;
    align-self: end;
    justify-self: start;
  }
  .dot-ntable-corner-text > .dot-ntable-corner-room {
    justify-self: stretch;
    visibility: hidden;
  }
  /* The corner wraps between its words before it cuts, the value's name keeping a line of its own. */
  .dot-ntable-corner-label {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    min-width: 0;
    overflow: hidden;
    white-space: normal;
    text-align: left;
  }
  /* Once the box scrolls, the frozen labels end on a hairline with a soft edge shadow so scrolled columns slide cleanly underneath. */
  .dot-ntable-scroll--x .dot-ntable-corner,
  .dot-ntable-scroll--x .dot-ntable-rowhead,
  .dot-ntable-scroll--x .dot-ntable-frozen {
    box-shadow:
      1px 0 0 var(--dot-ntable-rule),
      4px 0 8px -4px var(--dot-ntable-edge-shade);
  }
  .dot-ntable-rowhead {
    padding-left: calc(var(--dot-ntable-pad-x) / 2 + var(--dot-ntable-depth, 0) * var(--dot-ntable-indent)) !important;
    outline: none;
  }
  /* Without a chevron gutter the labels line up under their header. */
  .dot-ntable--no-gutter .dot-ntable-rowhead {
    padding-left: calc(var(--dot-ntable-pad-x) + var(--dot-ntable-depth, 0) * var(--dot-ntable-indent)) !important;
  }
  .dot-ntable-rowhead-inner {
    display: flex;
    align-items: center;
    gap: 2px;
    min-width: 0;
  }
  .dot-ntable-row--parent .dot-ntable-rowhead {
    font-weight: 500;
  }
  /* A (blank) or (empty) member among real ones reads as the absence it is: slanted even where the
     theme loads no italic face. */
  .dot-ntable-rowhead--blank .dot-ntable-label {
    font-style: italic;
    font-synthesis-style: auto;
    color: hsl(var(--muted-foreground));
  }
  .dot-ntable-toggle,
  .dot-ntable-toggle-space {
    display: inline-flex;
    flex: none;
    height: 20px;
    width: 20px;
    align-items: center;
    justify-content: center;
    border-radius: 4px;
    color: hsl(var(--muted-foreground));
  }
  .dot-ntable-toggle:hover {
    background: hsl(var(--foreground) / 0.07);
    color: hsl(var(--foreground));
  }
  .dot-ntable-ellipsis {
    display: block;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* Text ellipsizes at its cell's edge: the width model gives each column its room. Until the
     fonts can be measured, and on paper, text other than the label column's caps at a share of the box. */
  .dot-ntable-table:not(.dot-ntable-table--fixed) td.dot-ntable-fit .dot-ntable-ellipsis {
    max-width: clamp(160px, 42cqw, 600px);
  }
  /* The root takes focus only to hold the overlay's keyboard; it draws no ring of its own. */
  .dot-ntable:focus {
    outline: none;
  }

  /* A card whose markup names a height fills it: the rows scroll inside, the header stays. */
  .dot-ntable--fill {
    flex: 1 1 auto;
    height: 100%;
  }
  .dot-ntable--fill .dot-ntable-frame,
  .dot-ntable--fullscreen .dot-ntable-frame {
    flex: 1 1 auto;
  }
  .dot-ntable--fill .dot-ntable-scroll {
    flex: 1 1 auto;
    min-height: 0;
  }

  /* A row reached by keyboard scrolls clear of the frozen header and total. */
  .dot-ntable-rowhead {
    scroll-margin-top: var(--dot-ntable-head-h);
    scroll-margin-bottom: var(--dot-ntable-row-h);
  }

  /* table-border="full" rules every cell; "none" draws no rules at all. */
  .dot-ntable--border-full .dot-ntable-table th,
  .dot-ntable--border-full .dot-ntable-table td {
    border-right: 1px solid var(--dot-ntable-rule);
  }
  .dot-ntable--border-full .dot-ntable-table tr > :first-child {
    border-left: 1px solid var(--dot-ntable-rule);
  }
  .dot-ntable--border-full .dot-ntable-table thead tr:first-child > * {
    border-top: 1px solid var(--dot-ntable-rule);
  }
  .dot-ntable--border-none .dot-ntable-table th,
  .dot-ntable--border-none .dot-ntable-table td {
    border-color: transparent !important;
  }

  /* table-striped: every other row tinted, counted on the rows, not on what is drawn. */
  .dot-ntable--striped .dot-ntable-row--even > th,
  .dot-ntable--striped .dot-ntable-row--even > td {
    background-image: linear-gradient(var(--dot-ntable-stripe), var(--dot-ntable-stripe));
  }

  .dot-ntable-table .dot-ntable-sized {
    width: var(--dot-ntable-col-w);
    min-width: var(--dot-ntable-col-w);
    max-width: var(--dot-ntable-col-w);
  }
  .dot-ntable-table .dot-ntable-sized .dot-ntable-ellipsis {
    max-width: calc(var(--dot-ntable-col-w) - 2 * var(--dot-ntable-pad-x));
  }

  /* Body */
  .dot-ntable-cell {
    position: relative;
  }
  /* A statement's layout: a column takes only its own width; the one left without this
     (the row labels, else the first text column) takes the room the figures leave. */
  .dot-ntable-fit {
    width: 1px;
  }
  /* Figures line up in numeric columns, and so do the digits of codes, times and durations; words
     and dates keep their own spacing. */
  .dot-ntable-cell--tabular,
  .dot-ntable-total > td {
    font-variant-numeric: tabular-nums;
  }
  /* The bar sits beside its own figure. Every row's number box is as wide as the column's
     widest figure as drawn, so the lanes, and their zero lines, align down the column. The lane
     narrows with the box, so a bar never shows while its figure is cut. */
  .dot-ntable-barcell {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: var(--dot-ntable-bar-gap);
  }
  .dot-ntable-barcell .dot-ntable-value {
    flex: none;
    min-width: var(--dot-ntable-num-w, 0);
    text-align: right;
  }
  .dot-ntable-track {
    position: relative;
    flex: none;
    width: var(--dot-table-bar-width, clamp(24px, 14cqw, 72px));
    height: 10px;
  }
  /* The zero line where the column's own extents put it, in the separator's tone so it reads on dark cards. */
  .dot-ntable-track--diverging::before {
    content: '';
    position: absolute;
    left: var(--dot-ntable-zero, 50%);
    top: -4px;
    bottom: -4px;
    width: 1px;
    background: var(--dot-ntable-separator);
  }
  .dot-ntable-row:hover > th,
  .dot-ntable-row:hover > td {
    /* An opaque base under the tint: a frozen cell must hide what scrolls under it. */
    background-image: linear-gradient(var(--dot-ntable-hover), var(--dot-ntable-hover));
  }
  .dot-ntable-cell--positive {
    color: var(--dot-ntable-positive);
  }
  .dot-ntable-row--clickable {
    cursor: pointer;
  }
  .dot-ntable-cell--negative {
    color: var(--dot-ntable-negative);
  }
  .dot-ntable-cell--warning {
    color: var(--dot-ntable-warning);
  }
  .dot-ntable-cell--neutral {
    color: var(--dot-ntable-neutral);
  }
  /* A status word keeps the text colour; a dot before it carries the tone. */
  .dot-ntable-dot {
    display: inline-block;
    width: 6px;
    height: 6px;
    margin-right: 6px;
    border-radius: 50%;
    vertical-align: middle;
    position: relative;
    top: -1px;
    background: var(--dot-ntable-tone, var(--dot-ntable-neutral));
  }
  .dot-ntable-dot--positive {
    --dot-ntable-tone: var(--dot-ntable-positive);
  }
  .dot-ntable-dot--negative {
    --dot-ntable-tone: var(--dot-ntable-negative);
  }
  .dot-ntable-dot--warning {
    --dot-ntable-tone: var(--dot-ntable-warning);
  }
  .dot-ntable-dot--neutral {
    --dot-ntable-tone: var(--dot-ntable-neutral);
  }
  .dot-ntable-dot--none {
    visibility: hidden;
  }
  /* The cell's own text is the link to its record: quiet until pointed at. */
  .dot-ntable-link {
    color: inherit;
    text-decoration: underline;
    text-decoration-thickness: 1px;
    text-decoration-color: hsl(var(--foreground) / 0.3);
    text-underline-offset: 2px;
  }
  /* Pointed at, the underline takes the theme's colour and the text keeps its own: a gold text
     would fade on a light card just as the reader acts on it. */
  .dot-ntable-link:hover,
  .dot-ntable-link:focus-visible {
    text-decoration-color: hsl(var(--primary));
    text-decoration-thickness: 2px;
  }
  .dot-ntable-link:focus-visible {
    outline: 2px solid hsl(var(--primary));
    outline-offset: 1px;
    border-radius: 2px;
  }
  /* A search match reads bold, without a highlighter's background. */
  .dot-ntable-mark {
    background: none;
    color: inherit;
    font-weight: 700;
  }
  .dot-ntable-nomatch > td {
    text-align: left;
    color: hsl(var(--muted-foreground));
  }
  .dot-ntable-nomatch span {
    display: inline-block;
    position: sticky;
    left: var(--dot-ntable-pad-x);
  }
  .dot-ntable-bar {
    position: absolute;
    top: 0;
    bottom: 0;
    border-radius: 2px;
    background: var(--dot-ntable-bar);
  }
  .dot-ntable-bar--positive {
    background: var(--dot-ntable-bar-positive);
  }
  .dot-ntable-bar--negative {
    background: var(--dot-ntable-bar-negative);
  }
  .dot-ntable-edge {
    box-shadow: inset 1px 0 0 var(--dot-ntable-separator);
  }
  /* Where the outermost member changes among ruled members (2023 to 2024), a stronger rule. */
  .dot-ntable-table .dot-ntable-edge--top {
    box-shadow: inset 2px 0 0 var(--dot-ntable-separator);
  }
  /* Total columns, a pivot's subtotals among them, take the total band's tint and weight (the
     weight above the cells' own), and their headers the tint, so "Q1 Q2 Q3 Q4 Total" reads as one block. */
  .dot-ntable-table td.dot-ntable-cell--total {
    font-weight: 600;
  }
  .dot-ntable-cell--total,
  .dot-ntable-table thead th.dot-ntable-head--total {
    background-image: linear-gradient(var(--dot-ntable-total-bg), var(--dot-ntable-total-bg));
  }
  .dot-ntable-row:hover > .dot-ntable-cell--total,
  .dot-ntable--striped .dot-ntable-row--even > .dot-ntable-cell--total {
    background-image:
      linear-gradient(var(--dot-ntable-hover), var(--dot-ntable-hover)),
      linear-gradient(var(--dot-ntable-total-bg), var(--dot-ntable-total-bg));
  }

  /* Totals: one quiet band at the bottom, frozen (pinned above) while the body scrolls. */
  .dot-ntable-total > th,
  .dot-ntable-total > td {
    font-weight: 600;
    border-top: 1px solid var(--dot-ntable-separator);
    border-bottom: 0;
    background-image: linear-gradient(var(--dot-ntable-total-bg), var(--dot-ntable-total-bg));
  }

  /* The count's right edge sits on the figures' right edge. */
  .dot-ntable-foot {
    margin: 6px var(--dot-ntable-pad-x) 0 2px;
    font-size: 12px;
    text-align: right;
    color: hsl(var(--muted-foreground));
  }

  /* Full screen: the page's own background, a title, room to read. */
  .dot-ntable--fullscreen {
    position: fixed;
    inset: 0;
    z-index: 70;
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 20px 24px;
    background: var(--dot-ntable-overlay-bg, hsl(var(--background)));
    --dot-ntable-bg: var(--dot-ntable-overlay-bg, hsl(var(--background)));
  }
  .dot-ntable-fullscreen-title {
    flex: 1 1 0;
    min-width: min(14rem, 100%);
    font-size: 15px;
    font-weight: 600;
  }
  .dot-ntable--fullscreen .dot-ntable-scroll {
    flex: 1;
    min-height: 0;
  }
  /* A card whose app CSS sets contain, a transform or a filter would hold the overlay inside it:
     while the table fills the screen, its ancestors let go of them. */
  :global(:has(.dot-ntable--fullscreen)) {
    contain: none !important;
    transform: none !important;
    translate: none !important;
    rotate: none !important;
    scale: none !important;
    perspective: none !important;
    filter: none !important;
    backdrop-filter: none !important;
    will-change: auto !important;
  }

  @media print {
    /* Paper cannot scroll sideways: tighter cells, and headers wrap at their spaces, so a wide table fits the page. */
    .dot-ntable {
      --dot-ntable-pad-x: 6px;
    }
    .dot-ntable-table thead th {
      white-space: normal;
    }
    /* Paper opens no level. */
    .dot-ntable-corner-room {
      display: none;
    }
    .dot-ntable-head--num .dot-ntable-head-label,
    .dot-ntable-group-text,
    .dot-ntable-corner-label {
      display: block;
      min-width: 0;
      max-width: none;
      -webkit-line-clamp: none;
      overflow: visible;
    }
    .dot-ntable .dot-ntable-scroll {
      overflow: visible;
      max-height: none !important;
    }
    /* As wide as its columns, the page at most (paperWidths): a list of prices stays beside its
       SKUs. A table taller than a page runs on across pages, its header repeated. */
    .dot-ntable-table {
      width: auto;
      min-width: 0;
      break-inside: auto;
    }
    /* A table, or a band, shorter than a page moves whole to the next page rather than break. */
    .dot-ntable .dot-ntable-table--whole {
      break-inside: avoid;
    }
    /* Each band of a wide table is a complete table of its own, set a little apart. */
    .dot-ntable-table + .dot-ntable-table {
      margin-top: 14px;
    }
    /* The total prints once, at the end, not at the foot of every page as a page subtotal. */
    .dot-ntable .dot-ntable-table > tfoot {
      display: table-row-group;
    }
    .dot-ntable-table tr {
      break-inside: avoid;
    }
    /* A band's header keeps its first two rows below it, and the last two rows keep the total: no
       page opens on a lone row and the total. */
    .dot-ntable-table .dot-ntable-total,
    .dot-ntable-table tbody > tr:nth-child(-n + 2),
    .dot-ntable-table tbody > tr:last-child {
      break-before: avoid;
    }
    /* Nothing is frozen on paper. */
    .dot-ntable .dot-ntable-table thead th,
    .dot-ntable .dot-ntable-table .dot-ntable-rowhead,
    .dot-ntable .dot-ntable-table .dot-ntable-frozen,
    .dot-ntable .dot-ntable-table .dot-ntable-total > th,
    .dot-ntable .dot-ntable-table .dot-ntable-total > td {
      position: static;
      box-shadow: none;
    }
    /* Paper has no hover to show what an ellipsis cut: labels and text wrap within their column
       instead, once the page is full (paperWidths), and a group's label wraps within its span. A
       word longer than its column (a URL, a code) breaks inside it rather than run into the next. */
    .dot-ntable-group,
    .dot-ntable-group-label {
      position: static;
      padding: 0;
    }
    .dot-ntable-table .dot-ntable-ellipsis,
    .dot-ntable-table thead .dot-ntable-head-label {
      white-space: normal;
      overflow: visible;
      overflow-wrap: break-word;
    }
    /* A header wraps between its words into balanced lines; a group's label never inside a word. */
    .dot-ntable-table thead .dot-ntable-head-label {
      text-wrap: balance;
    }
    .dot-ntable-table .dot-ntable-group-text {
      overflow-wrap: normal;
    }
    /* A figure, a code, a date or a time keeps one line on paper, as on screen: "2026-" over "01"
       or "Q-2026-" over "0001" reads as two values. Its column is as wide as it needs. */
    .dot-ntable-table .dot-ntable-cell--whole .dot-ntable-ellipsis {
      white-space: nowrap;
      overflow-wrap: normal;
    }
    /* Nothing to click on paper: no sort arrows, and a chevron only where a level was left closed,
       so a closed group never reads as a row with nothing under it. */
    .dot-ntable-table tr[aria-expanded='true'] .dot-ntable-toggle {
      visibility: hidden;
    }
    .dot-ntable-table thead .dot-ntable-toggle[aria-expanded='true'],
    .dot-ntable-sort-icon {
      display: none;
    }
    .dot-ntable .dot-ntable-table thead th.dot-ntable-edge,
    .dot-ntable .dot-ntable-table td.dot-ntable-edge {
      box-shadow: inset 1px 0 0 var(--dot-ntable-separator);
    }
    .dot-ntable .dot-ntable-table thead th.dot-ntable-edge--top,
    .dot-ntable .dot-ntable-table td.dot-ntable-edge--top {
      box-shadow: inset 2px 0 0 var(--dot-ntable-separator);
    }
    .dot-ntable-link {
      color: inherit;
      text-decoration: none;
    }
    .dot-ntable-tools,
    .dot-ntable-resize,
    .dot-ntable-edge-cue {
      display: none;
    }
  }
</style>
