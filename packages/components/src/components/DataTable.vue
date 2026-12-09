<template>
  <div ref="outerDiv" :class="[fullscreenClass, { 'reveal-scope': quietControls }]" style="container-type: inline-size">
    <div
      v-if="tableData.length > 0"
      class="dt-card relative w-full overflow-x-auto rounded-xl bg-white text-[13px] dark:bg-gray-900"
      style="font-family: 'Inter', 'Inter Fallback', sans-serif"
    >
      <!-- Subtle loading bar -->
      <div
        v-if="loading"
        class="absolute left-0 top-0 z-[10] h-0.5 w-full overflow-hidden bg-gray-200 dark:bg-gray-700"
      >
        <div class="h-full w-1/3 animate-[shimmer_1s_ease-in-out_infinite] bg-gray-400 dark:bg-gray-400" />
      </div>

      <div
        ref="virtualScrollRef"
        v-scroll-fade
        class="dt-scroll w-full overflow-auto"
        :class="{ 'max-h-[700px]': !fullscreen }"
        :style="scrollStyle"
      >
        <table data-test="data-table" class="w-max min-w-full table-fixed rounded-xl" :style="tableStyle">
          <thead data-test="data-table-header" class="thead-sticky sticky -top-[1px] z-[2] bg-white dark:bg-gray-900">
            <tr class="border-b border-gray-200 dark:border-gray-800">
              <th
                v-if="tableHeaders.length > 0"
                class="border-r border-gray-200 p-2 text-left font-normal text-gray-400 opacity-0 dark:border-gray-800 dark:text-gray-500"
                :style="{ width: numberColumnWidth }"
              />
              <th
                v-for="(header, index) in tableHeaders"
                :key="header"
                v-tooltip="`Sort by ${header}`"
                class="relative w-auto break-words border-r border-gray-200 p-2 text-xs font-semibold last:border-r-0 dark:border-gray-800"
                :class="isNumericColumn(header) ? 'text-right' : 'text-left'"
                :style="columnWidths && { width: `${columnWidths[index + 1]}px` }"
                @click="sortData(header)"
              >
                <span
                  class="flex cursor-pointer items-center gap-1 overflow-hidden text-ellipsis whitespace-nowrap"
                  :class="{ 'justify-end': isNumericColumn(header) }"
                >
                  {{ header.replace('_PERCENT', ' %') }}
                  <Icon
                    v-if="sortKey === header"
                    :icon="sortDirection === 'desc' ? 'lucide:arrow-down' : 'lucide:arrow-up'"
                    class="size-3 shrink-0"
                  />
                </span>
                <div
                  class="absolute right-0 top-0 h-full w-[5px] cursor-col-resize"
                  @mousedown="startResize($event, index)"
                  @click.stop
                />
              </th>
            </tr>
          </thead>
          <tbody data-test="data-table-body">
            <!-- Virtual scroll: spacers stand in for the rows outside the window. -->
            <tr v-if="virtualPadding.top" aria-hidden="true">
              <td :style="{ height: virtualPadding.top + 'px', padding: 0, border: 'none' }" />
            </tr>
            <tr
              v-for="{ number, row } in visibleRows"
              :key="number"
              data-test="data-table-row"
              class="h-7 hover:bg-gray-100 dark:hover:bg-gray-800"
            >
              <td
                v-if="tableHeaders.length > 0"
                class="border-r border-gray-200 text-gray-400 dark:border-gray-800 dark:text-gray-500"
              >
                <div class="px-2 text-right tabular-nums">{{ number }}</div>
              </td>
              <td
                v-for="(value, colIndex) in Object.values(row)"
                :key="colIndex"
                class="relative w-max max-w-[300px] border-x border-gray-200 text-left last:border-r-0 dark:border-gray-800"
                :style="vizMode === 'heatmap' ? getHeatmapStyle(value, tableHeaders[colIndex]) : {}"
              >
                <!-- Mini bar overlay -->
                <div
                  v-if="vizMode === 'bars' && isNumericColumn(tableHeaders[colIndex])"
                  :style="getBarStyle(value, tableHeaders[colIndex])"
                />
                <!-- cell value, align right when it represents a number -->
                <!-- Waits for the pointer to rest, so sweeping across rows does not flash a bubble per cell. -->
                <!-- Sanitized like every cell; a link opens its record in a new tab, as in an app's native table. -->
                <span
                  v-tooltip="{ content: getCellTooltip(value, tableHeaders[colIndex]), delay: { show: 500, hide: 0 } }"
                  v-dompurify-html:tableCell="getCellHtml(value, tableHeaders[colIndex])"
                  class="relative block w-full overflow-hidden text-ellipsis whitespace-nowrap px-2 py-1"
                  :class="getCellTextClass(value)"
                />
                <div
                  class="absolute right-0 top-0 h-full w-[5px] cursor-col-resize"
                  @mousedown="startResize($event, colIndex)"
                  @click.stop
                />
              </td>
            </tr>
            <tr v-if="virtualPadding.bottom" aria-hidden="true">
              <td :style="{ height: virtualPadding.bottom + 'px', padding: 0, border: 'none' }" />
            </tr>
            <tr
              v-if="hasMoreThan20kRows && currentPage === totalPages"
              class="hover:bg-gray-100 dark:hover:bg-gray-800"
            >
              <td
                v-if="tableHeaders.length > 0"
                class="max-w-[40px] border-r border-gray-200 px-2 text-right text-gray-400 dark:border-gray-800 dark:text-gray-500"
              >
                {{ tableData.length + 1 }}
              </td>
              <td
                :colspan="tableHeaders.length"
                class="border border-gray-200 px-2 py-1 text-left dark:border-gray-800"
              >
                <span class="block w-full overflow-hidden text-ellipsis whitespace-nowrap px-2 py-1">
                  Download the full CSV to see all rows.
                </span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- Acting on the table and moving through it are separate rows: a host with a tab row
           (a chat answer) gives the actions a place there; everywhere else they lead the footer. -->
      <div
        class="dot-table-controls flex items-center gap-2 border-t border-gray-200 p-1 text-[12px] text-gray-500 dark:border-gray-800 dark:text-gray-400"
      >
        <Teleport defer :to="actionsTarget" :disabled="!actionsTarget || fullscreen">
          <DataTableActions
            ref="actions"
            class="reveal-on-hover"
            :copied="tableCopied"
            :downloading="downloading_csv || downloading_xlsx"
            :can-download="downloadable"
            :can-download-excel="canDownloadExcel"
            :fullscreen="fullscreen"
            @copy="copyTable"
            @download="download"
            @toggle-fullscreen="toggleFullscreen"
          />
        </Teleport>

        <!-- A long result arrives as its first rows. The download has every row where it comes from
             the saved answer (what Excel needs too); elsewhere it holds the rows shown. At phone width
             it wraps over two lines rather than cut off its numbers. -->
        <span
          v-if="isPreview"
          v-tooltip="canDownloadExcel ? `Download has all ${resultRows.toLocaleString()} rows` : null"
          data-test="data-table-preview"
          class="min-w-0 text-balance px-2"
        >
          First {{ tableData.length.toLocaleString() }} of {{ resultRows.toLocaleString() }} rows
        </span>

        <!-- The pick shows at once, with no fade: a frame the browser throttles (an MCP
             widget) ran the fade a second behind the cells it had already redrawn.
             Hovering only darkens the label, so it never reads as picked. -->
        <div v-if="hasNumericColumns" class="dt-viz-toggle reveal-on-hover flex items-center gap-0.5">
          <button
            v-for="mode in vizModes"
            :key="mode.key"
            v-tooltip="mode.tooltip"
            type="button"
            class="h-6 rounded-lg px-2"
            :aria-pressed="vizMode === mode.key"
            :class="
              vizMode === mode.key
                ? 'bg-gray-100 font-medium text-gray-800 dark:bg-gray-800 dark:text-gray-100'
                : 'hover:text-gray-800 dark:hover:text-gray-100'
            "
            @click="vizMode = vizMode === mode.key ? 'none' : mode.key"
          >
            <span class="dt-viz-label" :data-text="mode.label">{{ mode.label }}</span>
          </button>
        </div>

        <div class="ml-auto flex shrink-0 items-center gap-0.5">
          <Popover v-if="canChangePageSize" v-model:open="pageSizeMenuOpen">
            <PopoverTrigger as-child>
              <button
                type="button"
                data-test="data-table-range"
                class="dt-range flex h-6 items-center gap-1 rounded-lg px-2 tabular-nums transition-colors duration-150 hover:bg-gray-100 hover:text-gray-800 dark:hover:bg-gray-800 dark:hover:text-gray-100"
                :aria-label="`${rangeLabel}, rows per page`"
              >
                {{ rangeLabel }}
                <Icon icon="lucide:chevron-down" class="reveal-on-hover size-3.5" />
              </button>
            </PopoverTrigger>
            <!-- In native full screen only this table is drawn, so a menu portalled to <body> would not show. -->
            <PopoverContent class="!w-36 p-1" align="end" :disable-portal="fullscreen">
              <PopoverMenuItem
                v-for="size in pageSizeOptions"
                :key="size"
                :icon="size === itemsPerPage ? 'lucide:check' : ''"
                :aria-current="size === itemsPerPage"
                @click="setPageSize(size)"
              >
                {{ size.toLocaleString() }} per page
              </PopoverMenuItem>
              <PopoverMenuItem
                :icon="itemsPerPage >= tableData.length ? 'lucide:check' : ''"
                :aria-current="itemsPerPage >= tableData.length"
                @click="setPageSize(tableData.length)"
              >
                All rows
              </PopoverMenuItem>
            </PopoverContent>
          </Popover>
          <span v-else data-test="data-table-range" class="px-2 tabular-nums">{{ rangeLabel }}</span>

          <template v-if="totalPages > 1 && !isVirtualMode">
            <button
              v-tooltip="'Previous page'"
              type="button"
              class="dt-icon-btn reveal-on-hover"
              aria-label="Previous page"
              :disabled="currentPage === 1"
              @click="currentPage--"
            >
              <Icon icon="lucide:chevron-left" class="size-4" />
            </button>
            <button
              v-tooltip="'Next page'"
              type="button"
              class="dt-icon-btn reveal-on-hover"
              aria-label="Next page"
              :disabled="currentPage === totalPages"
              @click="currentPage++"
            >
              <Icon icon="lucide:chevron-right" class="size-4" />
            </button>
          </template>
        </div>
      </div>
    </div>
  </div>
</template>

<script>
  import { useVirtualizer } from '@tanstack/vue-virtual'
  import { ref, computed, nextTick } from 'vue'
  import { Icon } from '@iconify/vue'
  import axios from '@/axiosInstance'
  import DataTableActions from './DataTableActions.vue'
  import { Popover, PopoverContent, PopoverMenuItem, PopoverTrigger } from '@/components/ui/popover'
  import { useGlobalStore } from '@/stores/globalStore'
  import { useOrgStore } from '@/stores/orgStore'
  import { useUserStore } from '@/stores/userStore'
  import { tableFromIPC } from 'apache-arrow'
  import { columnFormatter, decimalsCarried } from '@/components/table/tableFormat'
  import { isIdentifierLike } from '@/components/table/tableIdentifiers'
  import { compactUrls, httpUrl } from '@/components/table/tableLinks'
  import {
    EN_US_SEPARATORS,
    formatCell,
    namedAsWritten,
    plotlySeparators,
    separatorsForReader,
    styleSeparators,
    UNGROUPED,
    unpadded,
    withSeparators,
  } from '@/utils/displayFormat'
  import { currencySymbol } from '@/utils/currencyColumns'
  import { escapeHtml } from '@/utils/html'
  import { downloadText, saveFile, signInToDownloadPath } from '@/utils/download'
  import { asSpreadsheetText, buildTableClipboard, csvText, writeTableToClipboard } from '@/utils/tableClipboard'
  import { supportsNativeFullscreen, enterNativeFullscreen, exitNativeFullscreen } from '@/utils/fullscreen'

  // Threshold above which "All" uses virtual scrolling instead of rendering every DOM row
  const VIRTUAL_SCROLL_THRESHOLD = 1000

  // Cell bars and heatmap shading. The colors and their strength are CSS variables set per
  // theme on .dt-card (see <style>), so dark mode can fill harder than light and the fill
  // follows the brand color of the surface the table sits on.
  const VIZ_BAR_FILL = {
    positive: 'rgb(var(--dt-viz-pos) / var(--dt-bar-alpha))',
    negative: 'rgb(var(--dt-viz-neg) / var(--dt-bar-alpha))',
  }
  // Every value gets some tint, so a page of the column's low end still reads as a
  // heatmap rather than a near-blank column (a 60-row table sorted ascending).
  const HEAT_FLOOR = 0.25
  const heatmapFill = (sign, intensity) => ({
    backgroundColor: `rgb(var(--dt-viz-${sign}) / calc(var(--dt-heat-alpha) * ${HEAT_FLOOR + (1 - HEAT_FLOOR) * intensity}))`,
  })
  // A missing value as a chat answer's rows spell it (df_to_arrow_bytes writes text columns with
  // astype(str), pandas' HTML writes NaN): a blank cell, never a value that keeps a column of
  // addresses from linking or a column of figures from reading as figures.
  const MISSING_TEXT = new Set(['None', 'nan', 'NaN', '<NA>', 'NaT'])
  // A figure as a database writes one. A leading zero ("02134"), a sign, an exponent or more
  // than 15 digits make it a code, which stays as written.
  const PLAIN_NUMBER = /^-?(0|[1-9]\d{0,14})(\.\d+)?$/
  // The most decimals a figure without a spec keeps on screen; its tooltip has the rest.
  const DECIMALS_KEPT = 4
  // Spec kinds formatCell writes without separators ("1.5 KB", "2h 14m", "52.52001"), as Python does
  const UNSEPARATED_KINDS = new Set(['duration', 'bytes', 'timestamp', 'year', 'coordinate'])

  export default {
    name: 'DataTable',
    components: {
      DataTableActions,
      Icon,
      Popover,
      PopoverContent,
      PopoverMenuItem,
      PopoverTrigger,
    },
    props: {
      // A surface that cannot download in the page (an MCP view's sandbox)
      // exports through its host instead: (format: 'csv' | 'excel') => Promise.
      downloadHandler: {
        type: Function,
        default: null,
      },
      // Off where the page can neither download nor hand the file to a host.
      downloadable: {
        type: Boolean,
        default: true,
      },
      tableDataString: {
        type: String,
        required: true,
      },
      is_agentic: {
        type: Boolean,
        default: false,
      },
      csv_filename: {
        type: String,
        default: 'table_data.csv',
      },
      df_key: {
        type: String, // Or potentially null if you prefer, but String is common for keys/IDs
        default: null,
      },
      chat_id: {
        type: String,
        default: null,
      },
      message_uuid: {
        type: String,
        default: null,
      },
      pd_dataframe_type: {
        type: String,
        default: 'html',
        validator: function (v) {
          return ['html', 'arrow', 'parquet'].includes(v)
        },
      },
      initialVizMode: {
        type: String,
        default: 'none',
        validator: function (v) {
          return ['none', 'bars', 'heatmap'].includes(v)
        },
      },
      // Per-column display specs resolved by the backend (app/display_format.py).
      // Absent for pre-existing messages, which keep the legacy rendering.
      column_formats: {
        type: Object,
        default: null,
      },
      default_rows_per_page: {
        type: Number,
        default: 10,
      },
      // The separators the host writes its own figures in ({thousands, decimal}), for a table
      // the backend sent no specs for. An app card's Data pane passes the app's, so it reads like
      // the card it sits behind. Unset, the org's choice applies (plainSeparators).
      separators: {
        type: Object,
        default: null,
      },
      // Secondary controls (cell modes, pager) wait for the pointer. Off where hover is
      // unreliable or easy to miss, as in an MCP widget, which shows them throughout.
      quietControls: {
        type: Boolean,
        default: true,
      },
      // Id of an element in the host's tab row that should hold Copy / Download / Full screen.
      // Without one they lead the table's own footer.
      actionsTargetId: {
        type: String,
        default: null,
      },
    },
    setup() {
      const globalStore = useGlobalStore()
      const orgStore = useOrgStore()
      const userStore = useUserStore()
      const notify = globalStore.notify

      const virtualScrollRef = ref(null)
      // Rows the virtualizer windows: the whole table in "All rows" mode, 0 when paged.
      // With 0 it also detaches from the scroll area, which paged tables share.
      const virtualRowCount = ref(0)
      const rowVirtualizer = useVirtualizer(
        computed(() => ({
          count: virtualRowCount.value,
          getScrollElement: () => (virtualRowCount.value ? virtualScrollRef.value : null),
          estimateSize: () => 28,
          overscan: 20,
        }))
      )

      return {
        notify,
        orgStore,
        userStore,
        virtualScrollRef,
        virtualRowCount,
        rowVirtualizer,
      }
    },
    data() {
      return {
        tableData: [],
        tableHeaders: [],
        currentPage: 1,
        itemsPerPage: this.default_rows_per_page,
        pageSizeMenuOpen: false,
        // Held once the rows on screen first change, so paging, sorting and scrolling
        // never move the columns or the pager (see holdLayout).
        columnWidths: null,
        pageMinHeight: 0,
        rowsReplaced: false,
        sortKey: '',
        sortDirection: 'asc',
        loading: false,
        fullscreen: false,
        nativeFullscreen: false,
        resizeIndex: null,
        resizing: false,
        initialX: 0,
        initialWidth: 0,
        hasMoreThan20kRows: false,
        // Rows in the result behind the table: more than it holds when it is a preview.
        resultRows: 0,
        downloading_csv: false,
        downloading_xlsx: false,
        tableCopied: false,
        tableCopiedTimer: null,
        currencyDecimalCache: {}, // Cache for currency decimal decisions per column
        columnStats: {}, // Per-column stats: { min, max, isNumeric, hasNegatives, urlText, numberFormat }
        vizMode: this.initialVizMode,
        vizModes: [
          { key: 'bars', label: 'Bars', tooltip: 'Show inline data bars' },
          { key: 'heatmap', label: 'Heatmap', tooltip: 'Show heatmap coloring' },
        ],
      }
    },
    computed: {
      totalPages() {
        return Math.ceil(this.tableData.length / this.itemsPerPage)
      },
      isPreview() {
        return this.resultRows > this.tableData.length
      },
      canDownloadExcel() {
        if (this.downloadHandler) return true
        return Boolean(this.chat_id && (this.is_agentic ? this.df_key : this.message_uuid))
      },
      // The share route's org owns the rendered chat; the stores still hold the
      // viewer's own org after an in-app navigation to another org's share page.
      downloadOrgId() {
        return this.$route?.query?.org_id || this.orgStore.org?.id || this.userStore.user?.org_id
      },
      // The separators the org's notes chose ("1.234,5"), or null. A shared chat brings its own org's.
      orgSeparators() {
        return /^\/(share|embed\/viz)\//.test(window.location.pathname)
          ? plotlySeparators(this.orgStore.publicNumberSeparators)
          : styleSeparators(this.orgStore.org?.display_style_cache?.style)
      },
      /**
       * The separators of a table without specs: the host's, else the org's, else the en-US its
       * answer's chart is written in, as this reader is shown them (separatorsForReader). UNGROUPED
       * leaves plain figures as written: "12,345" reads to a German reader as twelve point three,
       * while "12345" reads right to everyone.
       */
      plainSeparators() {
        return separatorsForReader(this.separators || this.orgSeparators || EN_US_SEPARATORS, this.orgSeparators)
      },
      // The backend's specs in the separators this reader is shown (separatorsForReader). A spec
      // shown UNGROUPED keeps no three-decimal padding (unpadded).
      shownFormats() {
        if (!this.column_formats) return null
        return Object.fromEntries(
          Object.entries(this.column_formats).map(([name, spec]) => {
            const pair = { thousands: spec.thousands ?? ',', decimal: spec.decimal ?? '.' }
            const shown = separatorsForReader(pair, this.orgSeparators)
            return [name, { ...spec, ...shown, unpad: shown === UNGROUPED && spec.decimals === 3 }]
          })
        )
      },
      hasNumericColumns() {
        return Object.values(this.columnStats).some(s => s.isNumeric)
      },
      // Teleport target for the actions. Full screen shows only this component, so they come home.
      actionsTarget() {
        return this.actionsTargetId ? `#${CSS.escape(this.actionsTargetId)}` : null
      },
      // A table that already fits on its default page has no page size worth choosing.
      canChangePageSize() {
        return this.tableData.length > this.default_rows_per_page
      },
      // Only sizes that split the table; "All rows" covers the rest. The configured
      // size is always among them, so a 5-row tile can come back to 5.
      pageSizeOptions() {
        const sizes = new Set([this.default_rows_per_page, 10, 50, 100, 500, 1000])
        return [...sizes].filter(size => size < this.tableData.length).sort((a, b) => a - b)
      },
      rangeLabel() {
        const total = this.tableData.length
        if (this.itemsPerPage >= total) return total === 1 ? '1 row' : `${total.toLocaleString()} rows`
        const first = (this.currentPage - 1) * this.itemsPerPage + 1
        const last = Math.min(this.currentPage * this.itemsPerPage, total)
        return `${first.toLocaleString()}–${last.toLocaleString()} of ${total.toLocaleString()}`
      },
      // "All rows" on a long table renders only the rows in view.
      isVirtualMode() {
        return this.itemsPerPage >= this.tableData.length && this.tableData.length > VIRTUAL_SCROLL_THRESHOLD
      },
      windowedRowCount() {
        return this.isVirtualMode ? this.tableData.length : 0
      },
      virtualItems() {
        return this.isVirtualMode ? this.rowVirtualizer.getVirtualItems() : []
      },
      // One row list for both modes: the virtual window, or the current page.
      visibleRows() {
        if (this.isVirtualMode) {
          return this.virtualItems.map(v => ({ number: v.index + 1, row: this.tableData[v.index] }))
        }
        const offset = (this.currentPage - 1) * this.itemsPerPage
        return this.tableData
          .slice(offset, offset + this.itemsPerPage)
          .map((row, i) => ({ number: offset + i + 1, row }))
      },
      virtualPadding() {
        const items = this.virtualItems
        if (!items.length) return { top: 0, bottom: 0 }
        return { top: items[0].start, bottom: this.rowVirtualizer.getTotalSize() - items[items.length - 1].end }
      },
      // Shared by the parse watcher and CSV download: callers may default
      // pd_dataframe_type to 'html' while sending Arrow, so sniff content too
      isArrowSource() {
        return this.pd_dataframe_type === 'arrow' || this.isArrowData(this.tableDataString)
      },
      // Wide enough for the last row's number, so the column never grows while paging.
      numberColumnWidth() {
        const digits = String(this.tableData.length + 1).length
        return `calc(${digits + 0.5}ch + 17px)`
      },
      tableStyle() {
        if (!this.columnWidths) return null
        return { width: `${this.columnWidths.reduce((sum, width) => sum + width, 0)}px` }
      },
      scrollStyle() {
        return this.pageMinHeight && !this.isVirtualMode ? { minHeight: `${this.pageMinHeight}px` } : null
      },
      fullscreenClass() {
        if (!this.fullscreen) return ''
        const base = 'dt-fullscreen bg-white p-4 dark:bg-gray-900'
        // Native fullscreen lets the browser fill the screen; the CSS fallback
        // (iOS, where the API is absent) has to paint its own fixed overlay.
        return this.nativeFullscreen ? `relative ${base}` : `fixed inset-0 z-50 ${base}`
      },
    },
    watch: {
      tableDataString: {
        immediate: true,
        handler(newData, oldData) {
          if (newData && typeof newData === 'string' && newData.trim().startsWith('<table')) {
            this.parseTableData(newData)
          } else if (this.isArrowSource) {
            this.parseArrowData(newData)
          } else {
            this.parseTableData(newData)
          }
          // New rows, first page: a page kept from the old data can lie past the
          // end of the new one and render an empty slice with no way back.
          if (oldData !== undefined) {
            this.currentPage = 1
            // The rows still on screen are the old data's; its layout is not the new one's.
            this.columnWidths = null
            this.pageMinHeight = 0
            this.rowsReplaced = true
          }
        },
      },
      sortKey() {
        this.sortRows()
      },
      sortDirection() {
        this.sortRows()
      },
      itemsPerPage() {
        this.currentPage = 1
        this.pageMinHeight = 0
      },
      // Runs before the new rows render, while the old ones can still be measured.
      visibleRows: {
        flush: 'pre',
        handler() {
          this.holdLayout()
        },
      },
      windowedRowCount: {
        immediate: true,
        handler(count) {
          this.virtualRowCount = count
        },
      },
      // Full screen moves the actions between the host's tab row and the table,
      // which drops keyboard focus; hand it back to the button that was pressed.
      async fullscreen() {
        this.pageMinHeight = 0
        const actions = this.$refs.actions
        const hadFocus = actions?.$el.contains(document.activeElement)
        await nextTick()
        if (hadFocus) actions.focusFullscreenButton()
      },
      initialVizMode(newVal) {
        if (newVal !== this.vizMode) this.vizMode = newVal
      },
    },
    mounted() {
      document.addEventListener('fullscreenchange', this.onFullscreenChange)
    },
    beforeUnmount() {
      document.removeEventListener('fullscreenchange', this.onFullscreenChange)
      clearTimeout(this.tableCopiedTimer)
    },
    methods: {
      isArrowData(data) {
        // Detect Arrow IPC data by checking for the magic bytes after base64 decoding
        if (!data || typeof data !== 'string') return false
        // Arrow IPC stream messages start with 0xFFFFFFFF which encodes to "/////" in base64
        if (data.startsWith('/////')) return true
        // Arrow IPC file format starts with "ARROW1" magic which encodes to "QVJST1cx" in base64
        if (data.startsWith('QVJST1cx')) return true
        return false
      },
      /** The table's HTML, decoded when it arrived base64-encoded. */
      decodeTableHtml(tableDataString) {
        if (!tableDataString || typeof tableDataString !== 'string') return tableDataString
        try {
          const decoded = atob(tableDataString)
          if (decoded.includes('<html') || decoded.includes('<!DOCTYPE') || decoded.includes('<table')) return decoded
        } catch {
          // Not base64
        }
        return tableDataString
      },
      parseTableData(tableDataString) {
        // Clear currency decimal cache when parsing new data
        this.currencyDecimalCache = {}
        this.resultRows = 0

        const htmlContent = this.decodeTableHtml(tableDataString)

        const allRows = htmlContent.match(/<tr[^>]*>(.*?)<\/tr>/gs)

        // Limit parsing to 20k rows for performance
        this.hasMoreThan20kRows = allRows && allRows.length >= 20000

        const parser = new DOMParser()
        const doc = parser.parseFromString(htmlContent, 'text/html')

        // Extract table headers
        this.tableHeaders = Array.from(doc.querySelectorAll('thead tr th'))
          .map(el => el.textContent?.trim() ?? '')
          .filter(header => header !== '') // Filter out empty header (S/N column)

        // If no headers found, try to extract from table body or show error
        if (this.tableHeaders.length === 0) {
          // Check if this is an error page
          const errorText = doc.body?.textContent || doc.documentElement?.textContent || ''
          if (errorText.includes('Error') || errorText.includes('Not Found') || errorText.includes('unavailable')) {
            this.tableHeaders = ['Error']
            this.tableData = [
              {
                Error: {
                  text: 'An error occurred. Try again later.',
                  html: 'An error occurred. Try again later.',
                },
              },
            ]
            this.sortRows()
            return
          }

          // Try to extract headers from first row if no thead
          const firstRow = doc.querySelector('tbody tr')
          if (firstRow) {
            this.tableHeaders = Array.from(firstRow.querySelectorAll('td'))
              .map(el => el.textContent?.trim() ?? '')
              .filter(header => header !== '')
          }

          // If still no headers, create generic ones
          if (this.tableHeaders.length === 0) {
            this.tableHeaders = ['Data']
          }
        }

        // Extract table rows
        let rows = Array.from(doc.querySelectorAll('tbody tr'))

        // if has more than 5k rows, remove the last row which is a message
        if (this.hasMoreThan20kRows) {
          rows = rows.slice(0, -1)
        }

        this.tableData = rows.map(row => {
          const rowData = Array.from(row.querySelectorAll('td')).map(el => ({
            html: el.innerHTML?.trim() ?? '',
            text: el.textContent?.trim() ?? '',
          }))

          // Frozen like the Arrow path: keeps Vue from deep-proxying every cell.
          // Null prototype so a "__proto__" header can't reparent the row.
          return Object.freeze(
            this.tableHeaders.reduce((acc, header, index) => {
              acc[header] = rowData[index] || { html: '', text: '' }
              return acc
            }, Object.create(null))
          )
        })

        // Initial sort and slice
        this.sortRows()
        this.computeColumnStats()
      },
      parseArrowData(base64) {
        // Clear currency decimal cache when parsing new data
        this.currencyDecimalCache = {}
        this.resultRows = 0

        this.loading = true
        try {
          // Handle empty or invalid base64 input
          if (!base64 || typeof base64 !== 'string') {
            console.error('Invalid Arrow data: base64 string expected', typeof base64)
            this.tableData = []
            this.tableHeaders = []
            this.sortRows()
            return
          }

          // An HTML error page starts with its markup, so a prefix sniff suffices:
          // decoding the whole multi-MB payload just for this doubles parse cost.
          try {
            const prefix = atob(base64.slice(0, 256))
            if (prefix.includes('<html') || prefix.includes('<!DOCTYPE')) {
              console.warn('Base64 contains HTML error content, falling back to HTML parsing')
              // Try to parse as HTML table instead
              this.parseTableData(base64)
              return
            }
          } catch (decodeError) {
            console.warn('Failed to decode base64, trying HTML parsing', decodeError)
            // If base64 decoding fails, try parsing as HTML
            this.parseTableData(base64)
            return
          }

          // Convert base64 to byte array with an indexed loop:
          // Uint8Array.from(str, mapFn) invokes the mapper per byte and is ~30x slower
          const binary = atob(base64)
          const bytes = new Uint8Array(binary.length)
          for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)

          // Create Arrow Table from IPC format
          const table = tableFromIPC(bytes)
          // A long result is sent as its first rows, which record how many rows the result has.
          this.resultRows = Number(table.schema.metadata.get('dot_total_rows')) || table.numRows

          // Extract headers from schema
          const headers = table.schema.fields.map(f => f.name)
          this.tableHeaders = headers

          // Materialise column-wise: iterating vectors avoids Arrow's per-row
          // proxy objects, which cost a proxy hit per cell access
          const columns = headers.map(h => {
            const values = new Array(table.numRows)
            let i = 0
            for (const value of table.getChild(h)) {
              values[i++] = value === null || value === undefined ? '' : String(value)
            }
            return values
          })
          const rows = new Array(table.numRows)
          for (let i = 0; i < rows.length; i++) {
            // Null prototype so a column literally named __proto__ becomes a
            // real own property instead of reparenting the row via [[Set]]
            const row = Object.create(null)
            for (let j = 0; j < headers.length; j++) {
              const text = columns[j][i]
              row[headers[j]] = { text, html: text }
            }
            // Frozen rows skip Vue's deep reactivity: proxied cells make every
            // full-table pass (stats, sort, CSV) several times slower
            rows[i] = Object.freeze(row)
          }
          this.tableData = rows

          this.sortRows()
          this.computeColumnStats()
        } catch (error) {
          console.error('Error parsing Arrow data:', error)
          // If Arrow parsing fails, try parsing as HTML table
          try {
            console.log('Falling back to HTML parsing due to Arrow parsing error')
            this.parseTableData(base64)
          } catch (htmlError) {
            console.error('Both Arrow and HTML parsing failed:', htmlError)
            this.tableData = []
            this.tableHeaders = []
            this.sortRows()
          }
        } finally {
          this.loading = false
        }
      },
      setPageSize(size) {
        this.itemsPerPage = size
        this.pageSizeMenuOpen = false
      },
      sortData(header) {
        // If the same column header is clicked again, toggle the sorting direction
        if (header === this.sortKey) {
          this.sortDirection = this.sortDirection === 'asc' ? 'desc' : 'asc'
        } else {
          this.sortKey = header
          this.sortDirection = 'asc'
        }
      },
      async sortRows() {
        try {
          this.loading = true
          await nextTick()
          if (this.sortKey) {
            // Invariants: '' keys as numeric 0 (legacy isNaN(Number) semantics);
            // date-shaped strings Date.parse rejects sort as plain strings.
            const sign = this.sortDirection === 'asc' ? 1 : -1
            const dateRegex = /^\d{4}-\d{2}-\d{2}$/
            const collator = new Intl.Collator()
            const keyed = this.tableData.map(row => {
              const cell = row[this.sortKey] || { text: '', html: '' }
              const text = String(cell.text || cell.html || '')
              const isDate = dateRegex.test(text)
              const num = Number(text)
              return {
                row,
                text,
                date: isDate ? Date.parse(text) : NaN,
                num: !isDate && !Number.isNaN(num) ? num : NaN,
              }
            })
            keyed.sort((a, b) => {
              if (!Number.isNaN(a.date) && !Number.isNaN(b.date)) return sign * (a.date - b.date)
              if (!Number.isNaN(a.num) && !Number.isNaN(b.num)) return sign * (a.num - b.num)
              return sign * collator.compare(a.text, b.text)
            })
            this.tableData = keyed.map(k => k.row)
          }
        } catch (error) {
          console.error(error)
        } finally {
          this.loading = false
        }
      },

      toggleFullscreen() {
        if (this.fullscreen && !this.nativeFullscreen) {
          this.fullscreen = false
          return
        }
        if (this.fullscreen) {
          // Leave only once the browser has: it will not focus the actions back in the
          // tab row while the table is still the full-screen element.
          exitNativeFullscreen().finally(() => this.onFullscreenChange())
          return
        }
        this.fullscreen = true
        const el = this.$refs.outerDiv
        if (supportsNativeFullscreen(el)) {
          enterNativeFullscreen(el)
            .then(() => {
              this.nativeFullscreen = true
            })
            .catch(() => {
              this.fullscreen = false
              this.nativeFullscreen = false
            })
        }
        // No native API (iOS): the CSS fallback overlay is driven by `fullscreen`.
      },
      onFullscreenChange() {
        const active = document.fullscreenElement === this.$refs.outerDiv
        // Only react when this table is the one driving native fullscreen, so a
        // sibling's exit can't clobber our CSS fallback overlay.
        if (!this.nativeFullscreen && !active) return
        this.fullscreen = active
        this.nativeFullscreen = active
      },
      // Moving through the table never moves the table. The first time the rows on screen
      // change, the columns keep the widths those rows gave them (a later, wider value
      // truncates with its tooltip), and a full page's height is kept so a short last
      // page leaves the pager where it was.
      holdLayout() {
        if (this.rowsReplaced) {
          this.rowsReplaced = false
          return
        }
        const scroll = this.virtualScrollRef
        if (!scroll?.offsetWidth) return // hidden behind another tab, or not rendered yet
        this.holdColumnWidths()
        const rowsShown = scroll.querySelectorAll('[data-test="data-table-row"]').length
        if (!this.isVirtualMode && rowsShown === this.itemsPerPage) {
          this.pageMinHeight = Math.max(this.pageMinHeight, scroll.offsetHeight)
        }
      },
      holdColumnWidths() {
        if (this.columnWidths) return
        const headerCells = this.virtualScrollRef?.querySelectorAll('thead th') ?? []
        if (headerCells.length) this.columnWidths = Array.from(headerCells, th => th.getBoundingClientRect().width)
      },
      startResize(event, index) {
        this.holdColumnWidths()
        if (!this.columnWidths) return
        this.resizing = true
        // Widths include the row-number column first.
        this.resizeIndex = index + 1
        this.initialX = event.clientX
        this.initialWidth = this.columnWidths[this.resizeIndex]
        // Prevent text selection during resizing
        document.body.style.userSelect = 'none'
        window.addEventListener('mousemove', this.handleResize)
        window.addEventListener('mouseup', this.stopResize)
      },
      handleResize(event) {
        if (!this.resizing) return
        this.columnWidths[this.resizeIndex] = Math.max(this.initialWidth + event.clientX - this.initialX, 50)
      },
      stopResize() {
        this.resizing = false
        this.resizeIndex = null
        // Restore text selection ability
        document.body.style.userSelect = ''
        window.removeEventListener('mousemove', this.handleResize)
        window.removeEventListener('mouseup', this.stopResize)
      },
      downloadCsvData(filename = this.csv_filename, df_key = this.df_key) {
        this.notify.info('Downloading data...')

        // For large tables, and a preview of one, try API download first: it has every row
        if (this.tableData.length >= 20000 || this.isPreview) {
          let endpoint, params

          if (this.is_agentic && df_key && this.chat_id) {
            endpoint = '/api/download_big_csv_agentic'
            params = {
              chat_id: this.chat_id,
              df_key,
              org_id: this.downloadOrgId,
            }
          } else if (this.chat_id && this.message_uuid) {
            endpoint = '/api/download_big_csv'
            params = {
              chat_id: this.chat_id,
              message_uuid: this.message_uuid,
              org_id: this.downloadOrgId,
            }
          }

          if (endpoint) {
            this.downloading_csv = true
            axios
              .get(endpoint, { params, responseType: 'blob' })
              .then(async response => {
                if (!(await saveFile(new Blob([response.data]), filename))) throw new Error('Not saved')
              })
              .catch(error => {
                console.error('Error downloading large CSV:', error)
                this.notifyDownloadFailed(error, endpoint, params, 'Failed to download data.')
              })
              .finally(() => {
                this.downloading_csv = false
              })
            return
          }
        }

        // Local CSV for smaller tables or when API params aren't available, with text a
        // spreadsheet would run as a formula kept as text. An HTML table is read cell by
        // cell, so a repeated or empty header keeps its own column.
        const lines = this.isArrowSource
          ? [this.tableHeaders, ...this.tableData.map(row => this.tableHeaders.map(h => row[h]?.text ?? ''))]
          : Array.from(
              new DOMParser()
                .parseFromString(this.decodeTableHtml(this.tableDataString) || '', 'text/html')
                .querySelectorAll('tr'),
              tr => Array.from(tr.children, cell => cell.textContent?.trim() ?? '')
            )
        // Saved as this surface saves files: a framed app's (a share link, an embed,
        // Dot's widget in Claude) has no downloads of its own and asks its host.
        downloadText(csvText(lines), filename).then(saved => {
          if (!saved) this.notify.error("Couldn't download the data.")
        })
      },
      downloadExcelData(filename = this.csv_filename, df_key = this.df_key) {
        let endpoint, params

        if (this.is_agentic && df_key && this.chat_id) {
          endpoint = '/api/download_excel_agentic'
          params = {
            chat_id: this.chat_id,
            df_key,
            org_id: this.downloadOrgId,
          }
        } else if (this.chat_id && this.message_uuid) {
          endpoint = '/api/download_excel'
          params = {
            chat_id: this.chat_id,
            message_uuid: this.message_uuid,
            org_id: this.downloadOrgId,
          }
        } else {
          this.notify.error('Excel download is not available.')
          return
        }

        // Convert .csv extension to .xlsx
        const xlsx_filename = filename.replace(/\.csv$/i, '.xlsx')

        this.notify.info('Downloading Excel file...')
        this.downloading_xlsx = true

        axios
          .get(endpoint, { params, responseType: 'blob' })
          .then(async response => {
            if (!(await saveFile(new Blob([response.data]), xlsx_filename))) throw new Error('Not saved')
          })
          .catch(error => {
            console.error('Error downloading Excel:', error)
            this.notifyDownloadFailed(error, endpoint, params, 'Failed to download Excel file.')
          })
          .finally(() => {
            this.downloading_xlsx = false
          })
      },
      // Downloads are for signed-in members. A share link's or an embed's viewer who is signed
      // out is offered sign-in in a new tab, which then downloads the file (DownloadPage) and
      // leaves this page as it is; a frame cannot sign in itself.
      notifyDownloadFailed(error, endpoint, params, fallback) {
        if (error.response?.status !== 401) return this.notify.error(fallback)
        this.notify.info('Only signed-in members can download this data.', {
          link: { href: signInToDownloadPath(endpoint, params), label: 'Sign in' },
        })
      },
      download(format) {
        if (this.downloadHandler) return this.downloadThroughHandler(format)
        if (format === 'excel') this.downloadExcelData()
        else this.downloadCsvData()
      },
      async downloadThroughHandler(format) {
        const flag = format === 'excel' ? 'downloading_xlsx' : 'downloading_csv'
        this[flag] = true
        try {
          await this.downloadHandler(format)
        } catch (error) {
          this.notify.error(error?.message || 'Failed to download data.')
        } finally {
          this[flag] = false
        }
      },
      // Copies what the reader sees: display headers and formatted values, every loaded row
      // in the current sort, without the row-number column. A figure in its column's default
      // format (see getDisplayValue) pastes as written, so a spreadsheet reads the number itself.
      async copyTable() {
        const cellText = (cell, header) => {
          const shown = this.getFormattedCellValue(cell, header)
          // The unformatted fallback is the cell's markup; paste its text.
          return asSpreadsheetText(shown === cell?.html ? cell.text : shown, cell?.text ?? '')
        }
        const headers = this.tableHeaders.map(h => asSpreadsheetText(h.replace('_PERCENT', ' %')))
        const rows = this.tableData.map(row => this.tableHeaders.map(h => cellText(row[h], h)))
        const rightAlign = this.tableHeaders.map(h => this.isNumericColumn(h))

        const copied = await writeTableToClipboard(buildTableClipboard(headers, rows, rightAlign))
        if (!copied) {
          this.notify.error("Couldn't copy the table. Try Download Data instead.")
          return
        }
        if (this.hasMoreThan20kRows || this.isPreview) {
          this.notify.info(`Copied the first ${rows.length.toLocaleString()} rows. Download for the full table.`)
        }
        this.tableCopied = true
        clearTimeout(this.tableCopiedTimer)
        this.tableCopiedTimer = setTimeout(() => {
          this.tableCopied = false
        }, 2000)
      },
      // Legacy currency columns drop the cents once the sampled amounts reach 100k.
      // Decided once per column and parse, so re-sorting never flips the format.
      formatCurrencyValue(value, columnName) {
        const numValue = Number(value)
        if (!Number.isFinite(numValue)) return value

        if (!(columnName in this.currencyDecimalCache)) {
          const sample = this.tableData.slice(0, 10).map(row => Number(row[columnName]?.text))
          this.currencyDecimalCache[columnName] = sample.some(n => Number.isFinite(n) && Math.abs(n) >= 100000)
        }
        const decimals = this.currencyDecimalCache[columnName] ? 0 : 2
        const amount = numValue.toLocaleString('en-US', {
          minimumFractionDigits: decimals,
          maximumFractionDigits: decimals,
        })
        return `${currencySymbol(columnName)}${withSeparators(amount, this.plainSeparators)}`
      },
      // The backend's display spec for a column as this reader is shown it (shownFormats), or
      // null. hasOwnProperty guard: a column named "constructor" must not resolve to a prototype member.
      columnSpec(columnName) {
        return this.shownFormats && Object.prototype.hasOwnProperty.call(this.shownFormats, columnName)
          ? this.shownFormats[columnName]
          : null
      },
      // A cell as it reads and as copy pastes it: the backend's spec (columnSpec) or a legacy
      // currency column (plainSeparators). Columns without either render as-is.
      getFormattedCellValue(cellData, columnName) {
        if (!cellData) return ''
        const spec = this.columnSpec(columnName)
        if (spec) return spec.unpad ? unpadded(formatCell(cellData.text, spec)) : formatCell(cellData.text, spec)
        if (!this.column_formats && currencySymbol(columnName)) {
          return this.formatCurrencyValue(cellData.text, columnName)
        }
        return cellData.html || cellData.text || ''
      },
      /**
       * The cell as it reads. A table the backend sent no specs for also shows its figures in the
       * column's default number format, on screen only: copy, download and sort keep the value.
       */
      getDisplayValue(cellData, columnName) {
        const format = this.groupsFigures(columnName) && this.columnStats[columnName]?.numberFormat
        const text = cellData?.text?.trim()
        // Escaped: a figure too small for the column's decimals reads "<0.01".
        return format && PLAIN_NUMBER.test(text)
          ? escapeHtml(withSeparators(format(Number(text)), this.plainSeparators))
          : this.getFormattedCellValue(cellData, columnName)
      },
      // Whether a column's plain figures are formatted (getDisplayValue): only in a table without
      // specs, and only in separators its reader cannot misread (plainSeparators).
      groupsFigures(columnName) {
        return (
          !this.column_formats &&
          this.plainSeparators !== UNGROUPED &&
          Boolean(this.columnStats[columnName]?.numberFormat)
        )
      },
      /**
       * What a cell says on hover: a figure the table formats, in full and with the decimal mark
       * it is shown with ("1234,5678" under "1.234,57"); anything else as written.
       */
      getCellTooltip(cellData, columnName) {
        const text = cellData?.text ?? ''
        const figure = text.trim()
        if (!PLAIN_NUMBER.test(figure)) return text
        const spec = this.columnSpec(columnName)
        if (spec) return UNSEPARATED_KINDS.has(spec.kind) ? text : figure.replace('.', spec.decimal ?? '.')
        if (this.column_formats) return text
        if (currencySymbol(columnName)) return figure.replace('.', this.plainSeparators.decimal)
        return this.groupsFigures(columnName) ? figure.replace('.', this.plainSeparators.decimal) : text
      },
      /** The cell as it renders: in a column of web addresses, a link that reads short. */
      getCellHtml(cellData, columnName) {
        const urlText = this.columnStats[columnName]?.urlText
        const href = urlText && httpUrl(cellData?.text)
        if (!href) return this.getDisplayValue(cellData, columnName)
        const label = escapeHtml(urlText(cellData.text.trim()))
        return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" class="dt-link">${label}</a>`
      },
      /**
       * A column of nothing but web addresses links itself, as an app's table does: value => the
       * address short (the whole one shows on hover). Null when a filled cell holds anything else.
       */
      urlColumnText(header) {
        const texts = []
        for (const row of this.tableData) {
          const text = row[header]?.text?.trim()
          if (!text || MISSING_TEXT.has(text)) continue
          if (!httpUrl(text)) return null
          texts.push(text)
        }
        return texts.length ? compactUrls(texts) : null
      },
      /**
       * How a column's figures read when the backend sent no specs: the way an app's table reads
       * a query column (columnFormatter), grouped, with one count of decimals down the column. A
       * data table is where people come for the exact figures, so a column also keeps the decimals
       * that write its typical figure to three significant digits, as far as its values carry
       * them (up to four): 0.27 beside 0.274 reads 0.270, not 0.27 twice, while an average fare
       * of 84.1547 still reads 84.15.
       * Null leaves it as written: words, flags, codes, the columns the backend sends no spec for
       * by their name (timestamps, epochs, years, ids), and the ids and calendar numbers an app's
       * table keeps plain.
       */
      defaultNumberFormat(header) {
        if (currencySymbol(header)) return null // the legacy currency format has it
        if (namedAsWritten(header)) return null
        const texts = []
        for (const row of this.tableData) {
          const text = row[header]?.text?.trim()
          if (!text || MISSING_TEXT.has(text)) continue
          if (!PLAIN_NUMBER.test(text)) return null
          texts.push(text)
        }
        const rows = texts.map(text => ({ [header]: text }))
        if (!texts.length || isIdentifierLike(header, rows)) return null
        const numbers = texts.map(Number)
        const formatter = columnFormatter({}, numbers)
        const magnitudes = numbers
          .map(Math.abs)
          .filter(magnitude => magnitude > 0)
          .sort((a, b) => a - b)
        if (!magnitudes.length) return formatter.format
        const typical = magnitudes[Math.floor(magnitudes.length / 2)]
        const needed = Math.min(DECIMALS_KEPT, Math.max(0, 2 - Math.floor(Math.log10(typical))))
        let decimals = 0
        for (const magnitude of magnitudes) {
          decimals = Math.max(decimals, decimalsCarried(magnitude, needed))
          if (decimals === needed) break
        }
        return decimals > formatter.decimals ? columnFormatter({ decimals }, numbers).format : formatter.format
      },
      isNumericColumn(header) {
        return Boolean(this.columnStats[header]?.isNumeric)
      },
      /** Parse a cell's text as a finite number, or return null. */
      parseCellNumber(value) {
        const text = value?.text
        if (text == null || text.trim() === '') return null
        const num = Number(text)
        return Number.isFinite(num) ? num : null
      },
      computeColumnStats() {
        const stats = {}
        for (const header of this.tableHeaders) {
          let min = Infinity
          let max = -Infinity
          let numericCount = 0
          let hasNegatives = false

          for (const row of this.tableData) {
            const val = this.parseCellNumber(row[header])
            if (val === null) continue
            numericCount++
            if (val < min) min = val
            if (val > max) max = val
            if (val < 0) hasNegatives = true
          }

          const totalRows = this.tableData.length
          stats[header] = {
            min: min === Infinity ? 0 : min,
            max: max === -Infinity ? 0 : max,
            isNumeric: totalRows > 0 && numericCount / totalRows > 0.5,
            hasNegatives,
            urlText: this.urlColumnText(header),
            numberFormat: this.defaultNumberFormat(header),
          }
        }
        this.columnStats = stats
      },
      getBarStyle(value, columnName) {
        const stats = this.columnStats[columnName]
        if (!stats?.isNumeric) return {}

        const numValue = this.parseCellNumber(value)
        if (numValue === null) return {}

        const { min, max, hasNegatives } = stats

        // Shared base style for all bar overlays
        const baseStyle = {
          position: 'absolute',
          top: '2px',
          bottom: '2px',
          pointerEvents: 'none',
        }

        if (hasNegatives) {
          const absMax = Math.max(Math.abs(min), Math.abs(max))
          if (absMax === 0) return {}

          const barWidth = (Math.abs(numValue) / absMax) * 50
          const isPositive = numValue >= 0

          return {
            ...baseStyle,
            left: isPositive ? '50%' : 50 - barWidth + '%',
            width: barWidth + '%',
            backgroundColor: isPositive ? VIZ_BAR_FILL.positive : VIZ_BAR_FILL.negative,
            borderRadius: isPositive ? '0 2px 2px 0' : '2px 0 0 2px',
          }
        }

        if (max === 0) return {}
        return {
          ...baseStyle,
          left: '0',
          width: (numValue / max) * 100 + '%',
          backgroundColor: VIZ_BAR_FILL.positive,
          borderRadius: '2px',
        }
      },
      getHeatmapStyle(value, columnName) {
        const stats = this.columnStats[columnName]
        if (!stats?.isNumeric) return {}

        const numValue = this.parseCellNumber(value)
        if (numValue === null) return {}

        const { min, max, hasNegatives } = stats

        if (hasNegatives) {
          const absMax = Math.max(Math.abs(min), Math.abs(max))
          if (absMax === 0 || numValue === 0) return {}
          return heatmapFill(numValue > 0 ? 'pos' : 'neg', Math.abs(numValue) / absMax)
        }

        const range = max - min
        if (range === 0) return {}
        return heatmapFill('pos', (numValue - min) / range)
      },
      // Figures line up in tabular numerals. Anything else keeps Inter's own: tabular figures
      // widen the hyphen, so a "2026-01" in a text column would read "2026 - 01".
      getCellTextClass(value) {
        const numValue = this.parseCellNumber(value)
        if (numValue === null) return ''

        const isNegativeWithViz = this.vizMode !== 'none' && numValue < 0
        if (isNegativeWithViz) return 'text-right tabular-nums text-red-600 dark:text-red-300'
        return 'text-right tabular-nums'
      },
    },
  }
</script>

<style scoped>
  /* Cell bars and heatmap. On Dot's stone-900 surface the light-mode strengths composite to a
     brown a shade off the card, so dark mode uses the lighter brand step, filled harder. */
  .dt-card {
    --dt-viz-pos: var(--primary-500, 232 150 10);
    --dt-viz-neg: 239 68 68; /* red-500 */
    --dt-bar-alpha: 0.18;
    --dt-heat-alpha: 0.3;
  }

  .dark .dt-card {
    --dt-viz-pos: var(--primary-400, 245 178 58);
    --dt-viz-neg: 248 113 113; /* red-400 */
    --dt-bar-alpha: 0.3;
    --dt-heat-alpha: 0.55;
  }

  /* A picked mode reads in medium weight. Each label is as wide as its medium copy in every
     state, so picking one never nudges the modes beside it. */
  .dt-viz-label {
    display: inline-flex;
    flex-direction: column;
  }
  .dt-viz-label::after {
    content: attr(data-text);
    /* Out of the button's accessible name where the alt-text syntax is understood. */
    content: attr(data-text) / '';
    height: 0;
    overflow: hidden;
    visibility: hidden;
    font-weight: 500;
    user-select: none;
    pointer-events: none;
  }
  @media speech {
    .dt-viz-label::after {
      display: none;
    }
  }

  .thead-sticky::after {
    content: '';
    position: absolute;
    bottom: 0;
    left: 0;
    right: 0;
    /* Theme-driven so tinted dashboard cards override --border inline and the
     * sticky thead underline follows the card tint. Fallbacks match the
     * previous hardcoded `border-gray-200` / `border-gray-800` values. */
    border-bottom: 1px solid hsl(var(--border, 0 0% 92%));
  }

  .dark .thead-sticky::after {
    border-color: hsl(var(--border, 0 0% 22%));
  }

  /* A web address reads as an app table's links do: the cell's own colour, a quiet underline. */
  .dt-card :deep(.dt-link) {
    color: inherit;
    text-decoration: underline;
    text-decoration-thickness: 1px;
    text-decoration-color: hsl(var(--foreground) / 0.3);
    text-underline-offset: 2px;
  }

  .dt-card :deep(.dt-link:hover),
  .dt-card :deep(.dt-link:focus-visible) {
    text-decoration-color: hsl(var(--primary));
    text-decoration-thickness: 2px;
  }

  /* Full screen: the scroll area takes whatever the footer leaves. */
  .dt-fullscreen {
    display: flex;
    flex-direction: column;
  }

  .dt-fullscreen > .dt-card {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-height: 0;
  }

  .dt-fullscreen .dt-scroll {
    flex: 1;
    min-height: 0;
  }

  /* Actions and cell modes share the footer when there is no tab row to hold the actions. */
  .dt-actions + .dt-viz-toggle {
    @apply border-l border-gray-200 pl-2 dark:border-gray-800;
  }

  @keyframes shimmer {
    0% {
      transform: translateX(-100%);
    }
    100% {
      transform: translateX(400%);
    }
  }

  /* Narrow tables (dashboard tiles, phones) keep the count and pager, not the cell modes. */
  @container (max-width: 400px) {
    .dt-viz-toggle {
      display: none;
    }
  }
</style>
