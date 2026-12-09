<template>
  <div
    class="dot-filter-bar"
    :class="{
      'dot-filter-bar--inline': inline,
      'dot-filter-bar--vertical': orientation === 'vertical',
      'dot-filter-bar--sticky': sticky,
    }"
    data-test="dot-filter-bar"
  >
    <div
      :class="orientation === 'vertical' ? 'flex flex-col items-stretch gap-2' : 'flex flex-wrap items-center gap-2'"
    >
      <template v-for="(param, name) in scopedParams" :key="name">
        <!-- Segmented: a connected single-select button row. The polished
             primitive for view controls (Linear/Log, a time window, a metric)
             — and a prettier data select. `widget` is orthogonal to `type`. -->
        <div
          v-if="param.widget === 'segmented'"
          class="dot-segmented"
          :class="{ 'dot-control-disabled': isDisabled(name) }"
          v-bind="pillSelectionAttrs(name)"
          :data-test="`filter-${name}`"
          role="group"
          :aria-label="`${formatLabel(name)}`"
          :aria-disabled="isDisabled(name)"
          :title="disabledTitle(name)"
        >
          <span v-if="labelShown(param, name)" class="dot-segmented-label">{{ labelShown(param, name) }}</span>
          <div class="dot-segmented-track">
            <button
              v-for="opt in shownOptions(param, name)"
              :key="optionValue(opt)"
              type="button"
              class="dot-segmented-btn"
              :class="{ 'dot-segmented-btn-active': String(valueFor(name)) === String(optionValue(opt)) }"
              :disabled="isDisabled(name)"
              :aria-pressed="String(valueFor(name)) === String(optionValue(opt))"
              :data-test="`segment-${name}-${optionValue(opt)}`"
              @click="handleChange(name, optionValue(opt))"
            >
              {{ optionLabel(opt) }}
            </button>
          </div>
        </div>

        <!-- Slider: a numeric track (smoothing window, top-N, threshold). -->
        <div
          v-else-if="param.widget === 'slider'"
          class="dot-filter-pill dot-slider"
          :class="{ 'dot-control-disabled': isDisabled(name) }"
          v-bind="pillSelectionAttrs(name)"
          :data-test="`filter-${name}`"
          :aria-disabled="isDisabled(name)"
          :title="disabledTitle(name)"
        >
          <span class="dot-filter-label">{{ formatLabel(name) }}</span>
          <input
            type="range"
            class="dot-slider-input"
            :min="param.min ?? 0"
            :max="param.max ?? 100"
            :step="param.step || 1"
            :value="sliderValue(param, name)"
            :disabled="isDisabled(name)"
            :aria-label="formatLabel(name)"
            :data-test="`slider-${name}`"
            @input="handleContinuousChange(name, Number($event.target.value))"
            @change="flushContinuousChange(name)"
          />
          <span class="dot-slider-value" :style="{ minWidth: sliderValueWidth(param) }">
            {{ sliderValue(param, name) }}
          </span>
        </div>

        <!-- Pills: a multi-toggle chip row (which series to overlay, etc.). -->
        <div
          v-else-if="param.widget === 'pills'"
          class="dot-segmented"
          :class="{ 'dot-control-disabled': isDisabled(name) }"
          v-bind="pillSelectionAttrs(name)"
          :data-test="`filter-${name}`"
          role="group"
          :aria-label="formatLabel(name)"
          :aria-disabled="isDisabled(name)"
          :title="disabledTitle(name)"
        >
          <span v-if="labelShown(param, name)" class="dot-segmented-label">{{ labelShown(param, name) }}</span>
          <div class="dot-segmented-track">
            <button
              v-for="opt in shownOptions(param, name)"
              :key="optionValue(opt)"
              type="button"
              class="dot-segmented-btn"
              :class="{ 'dot-segmented-btn-active': pillArray(name).includes(String(optionValue(opt))) }"
              :disabled="isDisabled(name)"
              :aria-pressed="pillArray(name).includes(String(optionValue(opt)))"
              :data-test="`pill-${name}-${optionValue(opt)}`"
              @click="togglePill(name, optionValue(opt))"
            >
              {{ optionLabel(opt) }}
            </button>
          </div>
        </div>

        <!-- Tree: one dropdown over a hierarchy (Category → Subcategory →
             Product), searchable across every level. -->
        <DotTreeFilter
          v-else-if="param.type === 'tree'"
          :name="name"
          :param="param"
          :value="valueFor(name)"
          :rows="treeRows(param)"
          :label="formatLabel(name)"
          :pill-attrs="pillSelectionAttrs(name)"
          :disabled="isDisabled(name)"
          :disabled-title="disabledTitle(name)"
          @commit="handleChange(name, $event)"
        />

        <!-- File upload filter: click or drop a file to upload to /api/apps/{id}/uploads -->
        <div
          v-else-if="param.type === 'file'"
          class="dot-filter-pill dot-file-filter"
          :class="{
            'dot-filter-active': Boolean(valueFor(name)),
            'dot-file-filter--dragging': fileDragOver[name] && !isDisabled(name),
            'dot-control-disabled': isDisabled(name),
          }"
          v-bind="pillSelectionAttrs(name)"
          :aria-disabled="isDisabled(name)"
          :title="disabledTitle(name)"
          :data-test="`filter-${name}`"
          @dragover.prevent="!isDisabled(name) && (fileDragOver[name] = true)"
          @dragleave.prevent="fileDragOver[name] = false"
          @drop.prevent="onFileDrop(name, param, $event)"
        >
          <span class="dot-filter-label">{{ formatLabel(name) }}</span>
          <input
            :ref="el => setFileInputRef(name, el)"
            type="file"
            class="sr-only"
            :accept="param.accept || undefined"
            :disabled="isDisabled(name) || fileUploading[name]"
            @change="onFilePicked(name, param, $event)"
          />
          <template v-if="fileUploading[name]">
            <span class="dot-file-status">
              <span class="dot-inline-spinner" aria-hidden="true" />
              Uploading…
            </span>
          </template>
          <template v-else-if="fileDisplayName(name)">
            <button
              type="button"
              class="dot-file-chip"
              :disabled="isDisabled(name)"
              :title="isDisabled(name) ? disabledTitle(name) : fileDisplayName(name)"
              @click="triggerFilePicker(name)"
            >
              <span class="dot-file-chip-name">{{ fileDisplayName(name) }}</span>
            </button>
            <button
              type="button"
              class="dot-file-clear"
              :disabled="isDisabled(name)"
              aria-label="Clear uploaded file"
              title="Remove file"
              @click.stop="clearFile(name)"
            >
              ×
            </button>
          </template>
          <template v-else>
            <button
              type="button"
              class="dot-file-pick-btn"
              :disabled="isDisabled(name)"
              @click="triggerFilePicker(name)"
            >
              {{ param.placeholder || 'Choose or drop file…' }}
            </button>
          </template>
        </div>

        <Popover
          v-else-if="
            param.type === 'select' || param.type === 'multi_select' || param.type === 'searchable_multi_select'
          "
          :open="isDisabled(name) ? false : openState[name]"
          @update:open="!isDisabled(name) && (openState[name] = $event)"
        >
          <PopoverTrigger as-child>
            <button
              class="dot-filter-pill"
              v-bind="pillSelectionAttrs(name)"
              :class="{ 'dot-filter-active': isActive(name), 'dot-control-disabled': isDisabled(name) }"
              :disabled="isDisabled(name)"
              :aria-disabled="isDisabled(name)"
              :title="disabledTitle(name)"
              :data-test="`filter-${name}`"
              role="combobox"
              aria-haspopup="listbox"
              :aria-expanded="!isDisabled(name) && !!openState[name]"
              :aria-label="`${formatLabel(name)} filter`"
            >
              <span class="dot-filter-label">{{ formatLabel(name) }}</span>
              <span class="dot-filter-value">{{ dropdownDisplayText(param, name) }}</span>
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                class="shrink-0 opacity-50"
              >
                <path d="m6 9 6 6 6-6" />
              </svg>
            </button>
          </PopoverTrigger>
          <PopoverContent class="w-56 p-0" align="start" disable-portal>
            <!-- Search bar (show when > 8 options) -->
            <div v-if="paramOptions(param).length > 8" class="p-2" style="border-bottom: 1px solid hsl(var(--border))">
              <input
                type="text"
                class="dot-search-input w-full px-2.5 py-1.5 text-xs outline-none"
                placeholder="Search..."
                :value="searchQueries[name] || ''"
                @input="searchQueries[name] = $event.target.value"
              />
            </div>
            <div class="max-h-48 overflow-y-auto p-1" role="listbox" :aria-label="`${formatLabel(name)} options`">
              <!-- "All" option: always present. Clearing a single-select
                sets value to ''; clearing a multi-select sets it to []. Also
                the dropdown's safety net: if options_from returns no rows
                the user still has one click-target and a way out. -->
              <button
                class="dot-search-option flex w-full cursor-pointer items-center justify-between px-2 py-1.5 text-xs transition-colors"
                role="option"
                :aria-selected="isAllSelected(param, name)"
                :data-test="`option-${name}-all`"
                @click="handleChange(name, param.type === 'select' ? '' : [])"
              >
                All
                <svg
                  v-if="isAllSelected(param, name)"
                  xmlns="http://www.w3.org/2000/svg"
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2.5"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  style="color: hsl(var(--primary))"
                >
                  <path d="M20 6 9 17l-5-5" />
                </svg>
              </button>
              <!-- Options -->
              <button
                v-for="opt in shownOptions(param, name)"
                :key="optionValue(opt)"
                class="dot-search-option flex w-full cursor-pointer items-center gap-2.5 px-2 py-1.5 text-xs transition-colors"
                role="option"
                :aria-selected="
                  param.type === 'select'
                    ? valueFor(name) === optionValue(opt)
                    : isMultiSelected(name, optionValue(opt))
                "
                :data-test="`option-${name}-${optionValue(opt)}`"
                @click="
                  param.type === 'select'
                    ? handleChange(name, optionValue(opt))
                    : handleMultiChange(name, optionValue(opt), !isMultiSelected(name, optionValue(opt)))
                "
              >
                <!-- Multi-select: checkbox -->
                <span
                  v-if="param.type !== 'select'"
                  class="dot-search-checkbox flex h-4 w-4 shrink-0 items-center justify-center border"
                  :class="isMultiSelected(name, optionValue(opt)) ? 'dot-search-checkbox-checked' : ''"
                  style="border-radius: calc(var(--radius, 0.5rem) - 6px); border-color: hsl(var(--border))"
                >
                  <svg
                    v-if="isMultiSelected(name, optionValue(opt))"
                    xmlns="http://www.w3.org/2000/svg"
                    width="10"
                    height="10"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="3"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  >
                    <path d="M20 6 9 17l-5-5" />
                  </svg>
                </span>
                <!-- Label -->
                <span class="flex-1 text-left">{{ optionLabel(opt) }}</span>
                <!-- Single select: checkmark -->
                <svg
                  v-if="param.type === 'select' && valueFor(name) === optionValue(opt)"
                  xmlns="http://www.w3.org/2000/svg"
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2.5"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  style="color: hsl(var(--primary))"
                >
                  <path d="M20 6 9 17l-5-5" />
                </svg>
              </button>
              <div
                v-if="filteredOptions(param, name).length === 0"
                class="px-2 py-3 text-center text-xs"
                style="color: hsl(var(--muted-foreground))"
              >
                <template v-if="isFilterMisconfigured(param)">
                  <div class="font-medium" style="color: hsl(var(--foreground))">Filter not configured</div>
                  <div class="mt-1">
                    Add
                    <code class="rounded bg-[hsl(var(--muted))] px-1 py-0.5">lead-table</code>
                    to the filter so options auto-populate.
                  </div>
                </template>
                <template v-else>No results</template>
              </div>
            </div>
            <!-- Below the scroll, where it is always seen, in the tree filter's words: how much of a
                 long list is drawn, and that a list cut at the options cap stops there. Divs, not
                 paragraphs: the app's prose style would set a <p> larger than the options. Balanced,
                 so a note that wraps in this narrow list leaves no word alone on its last line. -->
            <div
              v-if="filteredOptions(param, name).length > SHOWN_OPTIONS || optionSource(param).cut"
              class="text-balance px-2.5 py-1.5 text-xs"
              style="border-top: 1px solid hsl(var(--border)); color: hsl(var(--muted-foreground))"
            >
              <div
                v-if="filteredOptions(param, name).length > SHOWN_OPTIONS"
                :data-test="`filter-options-shown-${name}`"
              >
                {{ shownOptions(param, name).length.toLocaleString() }} of
                {{ filteredOptions(param, name).length.toLocaleString() }} shown. Search to narrow.
              </div>
              <div v-if="optionSource(param).cut" :data-test="`filter-options-cut-${name}`">
                The list stops at {{ OPTIONS_LIMIT.toLocaleString() }} values.
              </div>
            </div>
            <!-- Clear all for multi-select -->
            <div
              v-if="param.type !== 'select' && Array.isArray(valueFor(name)) && valueFor(name).length"
              class="p-1.5"
              style="border-top: 1px solid hsl(var(--border))"
            >
              <button
                class="dot-search-option w-full px-2 py-1 text-xs transition-colors"
                style="color: hsl(var(--muted-foreground))"
                @click="handleChange(name, [])"
              >
                Clear all
              </button>
            </div>
          </PopoverContent>
        </Popover>

        <!-- Date: single day picker -->
        <Popover
          v-else-if="param.type === 'date'"
          :open="isDisabled(name) ? false : openState[name]"
          @update:open="!isDisabled(name) && (openState[name] = $event)"
        >
          <PopoverTrigger as-child>
            <button
              class="dot-filter-pill"
              v-bind="pillSelectionAttrs(name)"
              :class="{ 'dot-filter-active': isActive(name), 'dot-control-disabled': isDisabled(name) }"
              :disabled="isDisabled(name)"
              :aria-disabled="isDisabled(name)"
              :title="disabledTitle(name)"
              :data-test="`filter-${name}`"
              :aria-expanded="!isDisabled(name) && !!openState[name]"
            >
              <span class="dot-filter-label">{{ formatLabel(name) }}</span>
              <span class="dot-filter-value">{{ valueFor(name) || 'Pick date' }}</span>
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                class="shrink-0 opacity-50"
              >
                <rect width="18" height="18" x="3" y="4" rx="2" ry="2" />
                <line x1="16" x2="16" y1="2" y2="6" />
                <line x1="8" x2="8" y1="2" y2="6" />
                <line x1="3" x2="21" y1="10" y2="10" />
              </svg>
            </button>
          </PopoverTrigger>
          <PopoverContent class="w-auto p-0" align="start" disable-portal>
            <Calendar :model-value="valueFor(name) || ''" @update:model-value="handleChange(name, $event)" />
          </PopoverContent>
        </Popover>

        <!-- Date range: two-month range calendar -->
        <Popover
          v-else-if="param.type === 'date_range'"
          :open="isDisabled(name) ? false : openState[name]"
          @update:open="!isDisabled(name) && (openState[name] = $event)"
        >
          <PopoverTrigger as-child>
            <button
              class="dot-filter-pill"
              v-bind="pillSelectionAttrs(name)"
              :class="{ 'dot-filter-active': isActive(name), 'dot-control-disabled': isDisabled(name) }"
              :disabled="isDisabled(name)"
              :aria-disabled="isDisabled(name)"
              :title="disabledTitle(name)"
              :data-test="`filter-${name}`"
              :aria-expanded="!isDisabled(name) && !!openState[name]"
            >
              <span class="dot-filter-label">{{ formatLabel(name) }}</span>
              <span class="dot-filter-value">{{ formatDateRange(valueFor(name)) }}</span>
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                class="shrink-0 opacity-50"
              >
                <rect width="18" height="18" x="3" y="4" rx="2" ry="2" />
                <line x1="16" x2="16" y1="2" y2="6" />
                <line x1="8" x2="8" y1="2" y2="6" />
                <line x1="3" x2="21" y1="10" y2="10" />
              </svg>
            </button>
          </PopoverTrigger>
          <PopoverContent class="w-auto p-0" align="start" disable-portal>
            <RangeCalendar
              :number-of-months="2"
              :model-value="dateRangeAsCalendarValue(name)"
              :placeholder="dateRangePlaceholder(name)"
              @update:model-value="handleDateRangeCalendar(name, $event)"
            />
            <div v-if="isActive(name)" class="border-t p-1.5" style="border-color: hsl(var(--border))">
              <button
                class="dot-search-option w-full px-2 py-1 text-xs transition-colors"
                style="color: hsl(var(--muted-foreground))"
                :data-test="`option-${name}-clear`"
                @click="handleChange(name, { start: null, end: null })"
              >
                Clear dates
              </button>
            </div>
          </PopoverContent>
        </Popover>

        <!-- Month / Year picker -->
        <Popover
          v-else-if="param.type === 'month'"
          :open="isDisabled(name) ? false : openState[name]"
          @update:open="!isDisabled(name) && (openState[name] = $event)"
        >
          <PopoverTrigger as-child>
            <button
              class="dot-filter-pill"
              v-bind="pillSelectionAttrs(name)"
              :class="{ 'dot-filter-active': isActive(name), 'dot-control-disabled': isDisabled(name) }"
              :disabled="isDisabled(name)"
              :aria-disabled="isDisabled(name)"
              :title="disabledTitle(name)"
              :data-test="`filter-${name}`"
              :aria-expanded="!isDisabled(name) && !!openState[name]"
            >
              <span class="dot-filter-label">{{ formatLabel(name) }}</span>
              <span class="dot-filter-value">{{ formatMonth(valueFor(name)) }}</span>
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                class="shrink-0 opacity-50"
              >
                <rect width="18" height="18" x="3" y="4" rx="2" ry="2" />
                <line x1="16" x2="16" y1="2" y2="6" />
                <line x1="8" x2="8" y1="2" y2="6" />
                <line x1="3" x2="21" y1="10" y2="10" />
              </svg>
            </button>
          </PopoverTrigger>
          <PopoverContent class="w-56 p-3" align="start" disable-portal>
            <div class="mb-2 flex items-center justify-between">
              <button
                class="dot-search-option inline-flex h-7 w-7 items-center justify-center text-sm"
                @click="monthPickerYear[name] = (monthPickerYear[name] || currentYear) - 1"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                >
                  <path d="m15 18-6-6 6-6" />
                </svg>
              </button>
              <span class="text-sm font-medium">{{ monthPickerYear[name] || currentYear }}</span>
              <button
                class="dot-search-option inline-flex h-7 w-7 items-center justify-center text-sm"
                @click="monthPickerYear[name] = (monthPickerYear[name] || currentYear) + 1"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                >
                  <path d="m9 18 6-6-6-6" />
                </svg>
              </button>
            </div>
            <div class="grid grid-cols-3 gap-1">
              <button
                v-for="(mName, mIdx) in monthNames"
                :key="mIdx"
                class="dot-search-option px-2 py-1.5 text-center text-xs"
                :style="
                  isSelectedMonth(name, mIdx)
                    ? 'background: hsl(var(--primary)); color: hsl(var(--primary-foreground))'
                    : ''
                "
                @click="
                  handleChange(name, `${monthPickerYear[name] || currentYear}-${String(mIdx + 1).padStart(2, '0')}`)
                "
              >
                {{ mName }}
              </button>
            </div>
          </PopoverContent>
        </Popover>

        <!-- Relative date: Last N days / presets, plus a custom-range sub-option -->
        <Popover
          v-else-if="param.type === 'relative_date'"
          :open="isDisabled(name) ? false : openState[name]"
          @update:open="!isDisabled(name) && setRelativeDateOpen(name, $event)"
        >
          <PopoverTrigger as-child>
            <button
              class="dot-filter-pill"
              v-bind="pillSelectionAttrs(name)"
              :class="{ 'dot-filter-active': isActive(name), 'dot-control-disabled': isDisabled(name) }"
              :disabled="isDisabled(name)"
              :aria-disabled="isDisabled(name)"
              :title="disabledTitle(name)"
              :data-test="`filter-${name}`"
              role="combobox"
              aria-haspopup="listbox"
              :aria-expanded="!isDisabled(name) && !!openState[name]"
              :aria-label="`${formatLabel(name)} filter`"
            >
              <span class="dot-filter-label">{{ formatLabel(name) }}</span>
              <span class="dot-filter-value">{{ formatRelativeDate(param, valueFor(name)) }}</span>
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                class="shrink-0 opacity-50"
              >
                <path d="m6 9 6 6 6-6" />
              </svg>
            </button>
          </PopoverTrigger>
          <PopoverContent :class="customRangeOpen[name] ? 'w-auto p-0' : 'w-56 p-0'" align="start" disable-portal>
            <div v-if="!customRangeOpen[name]" class="p-1" role="listbox" :aria-label="`${formatLabel(name)} options`">
              <button
                v-for="opt in paramOptions(param)"
                :key="optionValue(opt)"
                class="dot-search-option flex w-full items-center justify-between px-2 py-1.5 text-xs"
                role="option"
                :aria-selected="valueFor(name) === optionValue(opt)"
                :data-test="`option-${name}-${optionValue(opt)}`"
                @click="handleChange(name, optionValue(opt))"
              >
                {{ optionLabel(opt) }}
                <svg
                  v-if="valueFor(name) === optionValue(opt)"
                  xmlns="http://www.w3.org/2000/svg"
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2.5"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  style="color: hsl(var(--primary))"
                >
                  <path d="M20 6 9 17l-5-5" />
                </svg>
              </button>
              <div class="my-1 border-t" style="border-color: hsl(var(--border))" />
              <button
                class="dot-search-option flex w-full items-center justify-between px-2 py-1.5 text-xs"
                role="option"
                :aria-selected="isCustomRange(name)"
                :data-test="`option-${name}-custom-range`"
                @click="customRangeOpen[name] = true"
              >
                Custom range…
                <svg
                  v-if="isCustomRange(name)"
                  xmlns="http://www.w3.org/2000/svg"
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2.5"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  style="color: hsl(var(--primary))"
                >
                  <path d="M20 6 9 17l-5-5" />
                </svg>
              </button>
            </div>
            <div v-else>
              <button
                class="dot-search-option flex w-full items-center gap-1.5 px-2 py-1.5 text-xs"
                :data-test="`option-${name}-back-to-presets`"
                @click="customRangeOpen[name] = false"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  width="12"
                  height="12"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                >
                  <path d="m15 18-6-6 6-6" />
                </svg>
                Presets
              </button>
              <RangeCalendar
                :number-of-months="2"
                :model-value="dateRangeAsCalendarValue(name)"
                :placeholder="dateRangePlaceholder(name)"
                @update:model-value="handleDateRangeCalendar(name, $event)"
              />
            </div>
          </PopoverContent>
        </Popover>

        <!-- Non-popover filter types (number, number_range, toggle, text) use a plain div pill -->
        <div
          v-else
          class="dot-filter-pill"
          v-bind="pillSelectionAttrs(name)"
          :class="{
            'dot-filter-active': isActive(name),
            'dot-filter-pill-clickable': param.type === 'toggle' && !isDisabled(name),
            'dot-control-disabled': isDisabled(name),
          }"
          :aria-disabled="isDisabled(name)"
          :title="disabledTitle(name)"
          :data-test="`filter-${name}`"
          @click="param.type === 'toggle' && !isDisabled(name) ? flipToggle(name) : undefined"
        >
          <span class="dot-filter-label">{{ formatLabel(name) }}</span>

          <!-- Number input -->
          <UiInput
            v-if="param.type === 'number'"
            :id="'filter-' + name"
            type="number"
            class="dot-filter-input w-20"
            :disabled="isDisabled(name)"
            :model-value="valueFor(name) ?? ''"
            :placeholder="param.placeholder || '...'"
            @update:model-value="handleContinuousChange(name, Number($event))"
            @blur="flushContinuousChange(name)"
            @keydown.enter="flushContinuousChange(name)"
          />

          <!-- Number range — dual inputs with separator -->
          <div v-else-if="param.type === 'number_range'" class="inline-flex items-center gap-1">
            <span v-if="param.prefix" class="text-xs opacity-50">{{ param.prefix }}</span>
            <input
              type="number"
              class="dot-filter-input w-16"
              :disabled="isDisabled(name)"
              :value="valueFor(name)?.min ?? param.min ?? 0"
              :min="param.min"
              :max="param.max"
              :step="param.step || 1"
              @change="handleNumberRangeChange(name, 'min', Number($event.target.value))"
            />
            <span class="text-xs opacity-40">–</span>
            <span v-if="param.prefix" class="text-xs opacity-50">{{ param.prefix }}</span>
            <input
              type="number"
              class="dot-filter-input w-16"
              :disabled="isDisabled(name)"
              :value="valueFor(name)?.max ?? param.max ?? 100"
              :min="param.min"
              :max="param.max"
              :step="param.step || 1"
              @change="handleNumberRangeChange(name, 'max', Number($event.target.value))"
            />
          </div>

          <!-- Toggle / switch — pill itself is clickable -->
          <span
            v-else-if="param.type === 'toggle'"
            class="dot-filter-toggle"
            :class="{ 'dot-filter-toggle-active': valueFor(name) }"
          >
            <span class="dot-filter-toggle-track">
              <span class="dot-filter-toggle-thumb" />
            </span>
          </span>

          <!-- Text input (default) -->
          <UiInput
            v-else
            :id="'filter-' + name"
            type="text"
            class="dot-filter-input"
            :disabled="isDisabled(name)"
            :model-value="valueFor(name) || ''"
            :placeholder="param.placeholder || '...'"
            @update:model-value="handleContinuousChange(name, $event)"
            @blur="flushContinuousChange(name)"
            @keydown.enter="flushContinuousChange(name)"
          />
        </div>
      </template>
      <!-- The app editor's handle, while the author lays the page out by hand: right after the
           last filter, not at the page-wide bar's edge. -->
      <span v-if="$slots.default" class="dot-filter-bar-handle"><slot /></span>
    </div>
  </div>
</template>

<script>
  import { formatParamName } from './cardMixin.js'
  import { Input as UiInput } from '@/components/ui/input'
  import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover'
  import { Calendar } from '@/components/ui/calendar'
  import { RangeCalendar } from '@/components/ui/range-calendar'
  import { parseDate } from '@internationalized/date'
  import { toggleOffValue } from '@/composables/useAppStream'
  import { useAppStore } from '@/stores/appStore'
  import { useGlobalStore } from '@/stores/globalStore'
  import { APP_CONTEXT_KEY } from '@/composables/appContext'
  import { getApiBaseUrl } from '@/axiosInstance'
  import { isStaticBundleMode } from '@/utils/staticBundle'
  import { normalizeTreeValue, OPTIONS_LIMIT, SHOWN_OPTIONS } from '@/utils/treeSelection'
  import DotTreeFilter from './DotTreeFilter.vue'

  const CONTINUOUS_COMMIT_DELAY_MS = 250
  // The dropdowns: controls that offer their options as a list to pick from.
  const DROPDOWN_TYPES = new Set(['select', 'multi_select', 'searchable_multi_select'])

  export default {
    name: 'DotFilterBar',
    components: {
      UiInput,
      Popover,
      PopoverTrigger,
      PopoverContent,
      Calendar,
      RangeCalendar,
      DotTreeFilter,
    },
    props: {
      params: {
        type: Object,
        default: () => ({}),
      },
      paramValues: {
        type: Object,
        default: () => ({}),
      },
      datasets: {
        type: Object,
        default: () => ({}),
      },
      filters: {
        type: String,
        default: null,
      },
      // Layout: 'horizontal' (default bar) or 'vertical' (stacked, for a side
      // rail). `inline` drops the bar's bottom margin so a single control can
      // sit inline anywhere in the body.
      orientation: {
        type: String,
        default: 'horizontal',
      },
      inline: {
        type: Boolean,
        default: false,
      },
      // `<filter-bar sticky>`: the bar stays in view while the page scrolls.
      sticky: {
        type: Boolean,
        default: false,
      },
    },
    inject: {
      appContext: { from: APP_CONTEXT_KEY, default: null },
    },
    emits: ['update:paramValues'],
    setup() {
      // Shared client-side display state for scope="view" controls. Writing a
      // view control here restyles bound charts via Plotly.react with no
      // server round-trip; data filters still flow through update:paramValues.
      return { appStore: useAppStore(), globalStore: useGlobalStore(), OPTIONS_LIMIT, SHOWN_OPTIONS }
    },
    data() {
      return {
        searchQueries: {},
        monthPickerYear: {},
        openState: {},
        customRangeOpen: {},
        continuousDraftValues: {},
        continuousCommitTimers: {},
        fileUploading: {},
        fileDragOver: {},
        fileInputRefs: {},
        currentYear: new Date().getFullYear(),
        monthNames: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
      }
    },
    computed: {
      scopedParams() {
        if (!this.filters) return this.params
        const wanted = new Set(
          this.filters
            .split(',')
            .map(s => s.trim())
            .filter(Boolean)
        )
        return Object.fromEntries(Object.entries(this.params).filter(([k]) => wanted.has(k)))
      },
    },
    beforeUnmount() {
      Object.values(this.continuousCommitTimers).forEach(timer => clearTimeout(timer))
    },
    methods: {
      // A filter's `label=` names it; without one, its name reads as words.
      formatLabel(name) {
        return this.params?.[name]?.label || formatParamName(name)
      },
      // A tree's options query returns one row per leaf path, one column per level.
      treeRows(param) {
        const queryName = param.options_query || param.options_from
        return (queryName && this.datasets?.[queryName]?.rows) || []
      },
      // Per-filter selection metadata for DashboardSelectionOverlay. A filter's
      // declared key is unique, so `filter:<key>` is a stable, granular id, and the
      // one the agent's view_app takes. `data-dot-state` is what this control
      // computed about itself, which view_app reads instead of re-deriving it.
      pillSelectionAttrs(name) {
        return {
          'data-dot-id': `filter:${this.declaredKey(name)}`,
          'data-dot-tag': 'filter',
          'data-dot-label': `Filter: ${this.formatLabel(name)}`,
          'data-dot-state': JSON.stringify(this.controlState(name)),
        }
      },
      // Inside its section a section's filter shows under its bare name; it is
      // declared, set and asked for as `section.name`.
      declaredKey(name) {
        const param = this.params[name]
        return param?.section ? `${param.section}.${param.name || name}` : name
      },
      controlState(name) {
        const param = this.params[name] || {}
        if (param.type === 'tree') {
          const rows = this.treeRows(param)
          const top = [...new Set(rows.map(row => Object.values(row)[0]))]
          return {
            value: normalizeTreeValue(this.valueFor(name)),
            // The tree lists the first OPTIONS_LIMIT paths; a longer query result was cut there.
            count: Math.min(rows.length, OPTIONS_LIMIT),
            cut: rows.length > OPTIONS_LIMIT,
            sample: top.slice(0, 5).map(String),
            misconfigured: rows.length === 0 && !param.options_query,
            source: param.options_query ? `query:${param.options_query}` : 'none',
            label: this.formatLabel(name),
          }
        }
        const { source, options, cut } = this.optionSource(param)
        // A row of buttons has no search, so the buttons it draws are all it offers.
        const offered = this.isButtonRow(param) ? this.shownOptions(param, name) : options
        return {
          value: this.valueFor(name) ?? null,
          count: offered.length,
          cut: cut || offered.length < options.length,
          sample: offered.slice(0, 5).map(opt => String(this.optionLabel(opt))),
          // Only a control that lists options can lack them (a dropdown then says
          // "Filter not configured"); a toggle, date or number bound to a column lists none.
          misconfigured: this.listsOptions(param) && this.isFilterMisconfigured(param),
          source,
          label: this.labelShown(param, name),
        }
      },
      isButtonRow(param) {
        return param.widget === 'segmented' || param.widget === 'pills'
      },
      // A dropdown, or a segmented or pill row of buttons.
      listsOptions(param) {
        return DROPDOWN_TYPES.has(param.type) || this.isButtonRow(param)
      },
      // A segmented or pill row declared with label="" shows no label.
      labelShown(param, name) {
        return this.isButtonRow(param) && param.label === '' ? '' : this.formatLabel(name)
      },
      // Nothing picked reads as the filter's `placeholder` ("All regions",
      // "(All)"), as a tree's pill does, else All.
      dropdownDisplayText(param, name) {
        const val = this.valueFor(name)
        const all = param.placeholder || 'All'
        if (param.type === 'select') return this.isAllSelected(param, name) ? all : String(val)
        // multi-select: show actual values up to ~30 chars, then truncate
        if (Array.isArray(val) && val.length > 0) {
          const joined = val.join(', ')
          if (joined.length <= 30) return joined
          // Show as many full values as fit
          let text = ''
          for (let i = 0; i < val.length; i++) {
            const next = text ? `${text}, ${val[i]}` : val[i]
            if (next.length > 30) {
              return text ? `${text} +${val.length - i}` : `${String(val[0]).slice(0, 20)}… +${val.length - 1}`
            }
            text = next
          }
          return text
        }
        return all
      },
      formatDateRange(range) {
        if (!range?.start && !range?.end) return 'Pick dates'
        const fmt = d => (d ? String(d).slice(0, 10) : '...')
        return `${fmt(range?.start)} – ${fmt(range?.end)}`
      },
      // Scope-aware current value: view controls read the client-side store;
      // data filters read the (server-bound) paramValues prop.
      valueFor(name) {
        const def = this.params[name]
        if (def?.scope === 'view') return this.appStore.viewValues[name]
        if (Object.prototype.hasOwnProperty.call(this.continuousDraftValues, name)) {
          return this.continuousDraftValues[name]
        }
        return this.paramValues?.[name]
      },
      isStaticMode() {
        return Boolean(this.appContext?.staticMode || isStaticBundleMode())
      },
      // Data-scoped filters require a backend re-query, so they are frozen in
      // offline static HTML snapshots; view-scoped controls stay 100% live.
      isFrozenInStatic(name) {
        if (!this.isStaticMode()) return false
        return this.params[name]?.scope !== 'view'
      },
      disabledTitle(name) {
        if (this.isFrozenInStatic(name)) return 'Frozen in static snapshot'
        return this.isDisabled(name) ? 'Unavailable with the current view' : null
      },
      // Conditional disable: `disabled-when="other=v1,v2"` (disabled when control
      // `other`'s value is in the list) or `other!=v"` (disabled unless equal).
      // Greys the control + ignores input — e.g. Scale `disabled-when="basis!=Raw"`
      // since % change / rebase force a linear axis. Display-only.
      isDisabled(name) {
        if (this.isFrozenInStatic(name)) return true
        const expr = this.params[name]?.disabled_when
        if (!expr) return false
        if (expr.includes('!=')) {
          const [c, v] = expr.split('!=')
          return String(this.valueFor(c.trim()) ?? '') !== v.trim()
        }
        if (expr.includes('=')) {
          const [c, v] = expr.split('=')
          const vals = v.split(',').map(s => s.trim())
          return vals.includes(String(this.valueFor(c.trim()) ?? ''))
        }
        const cur = this.valueFor(expr.trim())
        return !!cur && cur !== ''
      },
      // Scope-aware write: view controls update the client store (no re-query);
      // data filters emit up to trigger a server re-query, as before.
      commit(name, value) {
        if (this.isDisabled(name)) return
        if (this.params[name]?.scope === 'view') {
          this.appStore.setViewValue(name, value)
          return
        }
        this.$emit('update:paramValues', { ...this.paramValues, [name]: value })
      },
      sliderValue(param, name) {
        const v = this.valueFor(name)
        return v ?? param.default ?? param.min ?? 0
      },
      // The widest reading the track can show, so dragging it never resizes the pill and
      // moves the controls after it. Digits are tabular, one `ch` each.
      sliderValueWidth(param) {
        const decimals = String(param.step ?? 1).split('.')[1]?.length || 0
        const chars = bound => {
          const n = Number(bound) || 0
          return String(Math.trunc(Math.abs(n))).length + (n < 0 ? 1 : 0)
        }
        const width = Math.max(chars(param.min ?? 0), chars(param.max ?? 100)) + (decimals ? decimals + 1 : 0)
        return `max(1.5rem, ${width}ch)`
      },
      pillArray(name) {
        let v = this.valueFor(name)
        if (typeof v === 'string')
          v = v
            .split(',')
            .map(s => s.trim())
            .filter(Boolean)
        return Array.isArray(v) ? v.map(String) : []
      },
      togglePill(name, value) {
        const cur = this.pillArray(name)
        const sv = String(value)
        const next = cur.includes(sv) ? cur.filter(x => x !== sv) : [...cur, sv]
        this.commit(name, next)
      },
      handleChange(name, value) {
        this.commit(name, value)
        const type = this.params[name]?.type
        if (
          type === 'select' ||
          type === 'relative_date' ||
          type === 'date' ||
          type === 'month' ||
          type === 'date_range'
        ) {
          this.openState[name] = false
        }
      },
      // Off is `toggleOffValue`: a plain toggle clears, so an off chip never
      // filters to the false rows.
      flipToggle(name) {
        this.commit(name, this.valueFor(name) ? toggleOffValue(this.params[name]) : true)
      },
      setFileInputRef(name, el) {
        if (el) this.fileInputRefs[name] = el
        else delete this.fileInputRefs[name]
      },
      triggerFilePicker(name) {
        if (this.isStaticMode() || this.isDisabled(name) || this.fileUploading[name]) return
        this.fileInputRefs[name]?.click()
      },
      fileDisplayName(name) {
        const v = this.valueFor(name)
        if (!v) return ''
        if (typeof v === 'object') return v.filename || v.name || v.upload_id || ''
        return String(v)
      },
      clearFile(name) {
        if (this.isStaticMode() || this.isDisabled(name)) return
        if (this.fileInputRefs[name]) this.fileInputRefs[name].value = ''
        this.commit(name, null)
      },
      onFilePicked(name, param, event) {
        if (this.isStaticMode() || this.isDisabled(name)) return
        const file = event?.target?.files?.[0]
        if (file) this.uploadFile(name, param, file)
      },
      onFileDrop(name, param, event) {
        this.fileDragOver[name] = false
        if (this.isStaticMode() || this.isDisabled(name) || this.fileUploading[name]) return
        const file = event?.dataTransfer?.files?.[0]
        if (file) this.uploadFile(name, param, file)
      },
      async uploadFile(name, _param, file) {
        if (this.isStaticMode() || this.isDisabled(name)) return
        const appId = this.appContext?.appId
        const rawBase = this.appContext?.baseUrl ?? getApiBaseUrl() ?? ''
        const baseUrl = String(rawBase).replace(/\/+$/, '')
        if (!appId) {
          this.globalStore?.notify?.error('File upload requires an active app context.')
          return
        }
        this.fileUploading = { ...this.fileUploading, [name]: true }
        try {
          const form = new FormData()
          form.append('file', file)
          const encodedAppId = String(appId).split('/').map(encodeURIComponent).join('/')
          const res = await fetch(`${baseUrl}/api/apps/${encodedAppId}/uploads`, {
            method: 'POST',
            body: form,
            credentials: 'same-origin',
          })
          const payload = await res.json().catch(() => null)
          if (!res.ok) {
            const msg = payload?.detail || payload?.error || `Upload failed (HTTP ${res.status})`
            throw new Error(msg)
          }
          const value =
            payload && typeof payload === 'object'
              ? {
                  upload_id: payload.upload_id ?? payload.id,
                  filename: payload.filename || file.name,
                  size: payload.size ?? file.size,
                  rows_preview: payload.rows_preview ?? null,
                }
              : { upload_id: String(payload || ''), filename: file.name, size: file.size }
          this.commit(name, value)
        } catch (err) {
          this.globalStore?.notify?.error(err?.message || 'File upload failed')
        } finally {
          this.fileUploading = { ...this.fileUploading, [name]: false }
          if (this.fileInputRefs[name]) this.fileInputRefs[name].value = ''
        }
      },
      handleContinuousChange(name, value) {
        if (this.isDisabled(name)) return

        // View-scoped controls never hit the server, so keep them immediate.
        if (this.params[name]?.scope === 'view') {
          this.commit(name, value)
          return
        }

        // Keep the control responsive while coalescing rapid input into one
        // server-bound update. Each filter has its own timer so editing one
        // control never delays another.
        this.continuousDraftValues = { ...this.continuousDraftValues, [name]: value }
        clearTimeout(this.continuousCommitTimers[name])
        this.continuousCommitTimers[name] = setTimeout(() => {
          delete this.continuousCommitTimers[name]
          this.commitContinuousChange(name)
        }, CONTINUOUS_COMMIT_DELAY_MS)
      },
      flushContinuousChange(name) {
        if (!this.continuousCommitTimers[name]) return
        clearTimeout(this.continuousCommitTimers[name])
        delete this.continuousCommitTimers[name]
        this.commitContinuousChange(name)
      },
      commitContinuousChange(name) {
        if (!Object.prototype.hasOwnProperty.call(this.continuousDraftValues, name)) return
        const value = this.continuousDraftValues[name]
        this.commit(name, value)
        // The parent synchronously adopts update:paramValues in both the
        // published and editor surfaces. Drop the draft on the next render so
        // subsequent external param changes remain authoritative.
        this.$nextTick(() => {
          if (!this.continuousCommitTimers[name]) {
            const remainingDrafts = { ...this.continuousDraftValues }
            delete remainingDrafts[name]
            this.continuousDraftValues = remainingDrafts
          }
        })
      },
      handleNumberRangeChange(name, field, value) {
        const current = this.valueFor(name) || {}
        this.commit(name, { ...current, [field]: value })
      },
      handleDateRangeCalendar(name, range) {
        // Reka emits the in-progress range after the first click. Committing
        // that partial value triggers an App re-query and remounts the
        // calendar before the second click can complete the selection.
        if (!range?.start || !range?.end) return
        const fmt = d => (d ? `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}` : null)
        this.commit(name, { start: fmt(range.start), end: fmt(range.end) })
        this.openState[name] = false
      },
      dateRangeAsCalendarValue(name) {
        // Convert {start: "YYYY-MM-DD", end: "YYYY-MM-DD"} to RangeCalendar's
        // {start, end} CalendarDate shape so the picker opens at the selected
        // range and highlights the chosen days. Without this the calendar
        // defaults to today (e.g. 2026-06) regardless of the actual selection.
        const v = this.valueFor(name)
        if (!v || (!v.start && !v.end)) return undefined
        const safeParse = s => {
          try {
            return s ? parseDate(s) : undefined
          } catch {
            return undefined
          }
        }
        const start = safeParse(v.start)
        const end = safeParse(v.end)
        if (!start && !end) return undefined
        return { start, end }
      },
      dateRangePlaceholder(name) {
        // Even when the user hasn't selected anything yet, the picker should
        // open at the filter's `default=` start (or end, if the default has
        // only an end). That keeps historical-data dashboards from forcing
        // a multi-year scroll back from "today".
        const v = this.valueFor(name)
        const candidate = v?.start || v?.end || this.params?.[name]?.default
        if (!candidate) return undefined
        const start = typeof candidate === 'string' ? candidate.split('..')[0] : candidate
        try {
          return start ? parseDate(start) : undefined
        } catch {
          return undefined
        }
      },
      handleMultiChange(name, value, checked) {
        const current = Array.isArray(this.valueFor(name)) ? [...this.valueFor(name)] : []
        if (checked) {
          current.push(value)
        } else {
          const idx = current.indexOf(value)
          if (idx !== -1) current.splice(idx, 1)
        }
        this.commit(name, current)
      },
      isMultiSelected(name, value) {
        const current = this.valueFor(name)
        return Array.isArray(current) && current.includes(value)
      },
      isAllSelected(param, name) {
        const val = this.valueFor(name)
        if (param.type === 'select') {
          return val === undefined || val === null || val === '' || val === '__all__'
        }
        return !val || (Array.isArray(val) && val.length === 0)
      },
      isActive(name) {
        const val = this.valueFor(name)
        if (val === undefined || val === null) return false
        // Toggle: active when true
        if (this.params[name]?.type === 'toggle') return !!val
        // Select: active when any value is chosen (not empty/__all__)
        if (this.params[name]?.type === 'select') return val !== '' && val !== '__all__'
        // Multi-select: active when any items selected
        if (Array.isArray(val)) return val.length > 0
        // Range controls are active only when an endpoint is present.  The
        // explicit {start:null,end:null} clear value must stay inactive.
        if (['date_range', 'relative_date'].includes(this.params[name]?.type) && typeof val === 'object') {
          return !!(val.start || val.end)
        }
        // Others: active when non-empty
        return val !== ''
      },
      paramOptions(param) {
        return this.optionSource(param).options
      },
      // A control's options and where they come from: its literal `options=`,
      // the first column of its options query, its `enum`, or nothing. `cut`
      // when the query had more rows than a filter lists (OPTIONS_LIMIT).
      optionSource(param) {
        if (param.options?.length) return { source: 'options', options: this.nonNullOptions(param.options), cut: false }
        // v2 renamed `options_from` → `options_query` on DotParam; also accept
        // the v1 names so hand-authored fixtures and the agent's transitional
        // output still resolve.
        const queryName = param.options_query || param.options_from || param.optionsFrom
        if (queryName && this.datasets?.[queryName]?.rows?.length) {
          const rows = this.datasets[queryName].rows
          const firstCol = Object.keys(rows[0])[0]
          // An options query Dot writes asks for one row past the cap, so a longer result was cut.
          const cut = rows.length > OPTIONS_LIMIT
          const listed = cut ? rows.slice(0, OPTIONS_LIMIT) : rows
          return { source: `query:${queryName}`, options: this.nonNullOptions(listed.map(row => row[firstCol])), cut }
        }
        if (param.enum?.length) return { source: 'enum', options: this.nonNullOptions(param.enum), cut: false }
        return { source: 'none', options: [], cut: false }
      },
      // Option queries can legitimately encounter NULL source values (and a
      // malformed literal list can contain undefined).  Neither is a usable
      // filter value: String(null) rendered a misleading literal "null" row
      // and selecting it sent the text back to the semantic connector.
      nonNullOptions(options) {
        return options.filter(opt => {
          const value = this.optionValue(opt)
          return value !== null && value !== undefined
        })
      },
      isFilterMisconfigured(param) {
        // Backend's `validate_filter_options_resolvable` only warns the agent.
        // Mirror that check on the frontend so end-users see why their
        // dropdown is empty instead of a generic "No results". A filter is
        // misconfigured when it could auto-populate from a column but has
        // neither hardcoded `options=` nor an `options-query=` nor a
        // `lead-table=` to enumerate from.
        if (param.options?.length) return false
        if (param.options_query || param.options_from || param.optionsFrom) return false
        if (!param.column && !param.options_column) return false
        if (param.lead_table || param.leadTable) return false
        return this.paramOptions(param).length === 0
      },
      optionValue(opt) {
        return opt && typeof opt === 'object' ? opt.value : opt
      },
      optionLabel(opt) {
        return opt && typeof opt === 'object' ? opt.label || opt.value : opt
      },
      formatMonth(val) {
        if (!val) return 'Pick month'
        const [y, m] = val.split('-')
        return `${this.monthNames[parseInt(m) - 1]} ${y}`
      },
      isSelectedMonth(name, monthIdx) {
        const val = this.valueFor(name)
        if (!val) return false
        const [y, m] = val.split('-')
        return parseInt(m) === monthIdx + 1 && parseInt(y) === (this.monthPickerYear[name] || this.currentYear)
      },
      formatRelativeDate(param, val) {
        if (!val) return 'Select period'
        if (this.isRangeValue(val)) {
          const range = typeof val === 'string' ? { start: val.split('..')[0], end: val.split('..')[1] } : val
          return this.formatDateRange(range)
        }
        const opt = this.paramOptions(param).find(o => this.optionValue(o) === val)
        return opt ? this.optionLabel(opt) : String(val)
      },
      // A relative-date filter's custom sub-option: {start,end} or "a..b".
      isRangeValue(val) {
        return (typeof val === 'object' && val !== null) || (typeof val === 'string' && val.includes('..'))
      },
      isCustomRange(name) {
        const val = this.valueFor(name)
        return !!val && this.isRangeValue(val)
      },
      setRelativeDateOpen(name, open) {
        this.openState[name] = open
        // Reopen on presets — unless a custom range is selected, which the
        // user most likely wants to adjust.
        if (open) this.customRangeOpen[name] = this.isCustomRange(name)
      },
      filteredOptions(param, name) {
        const all = this.paramOptions(param)
        const q = (this.searchQueries[name] || '').toLowerCase().trim()
        if (!q) return all
        return all.filter(opt => String(this.optionLabel(opt)).toLowerCase().includes(q))
      },
      // The options a control draws: drawing 10,000 took seconds, so a long list draws
      // SHOWN_OPTIONS of its matches, as the tree filter does, and a dropdown's search reaches the
      // rest. Picks get a row before any other option does (the first SHOWN_OPTIONS of them), so
      // what is picked stays in view; the first other matches fill the rows left, in the list's
      // order, and a pick past the first rows is drawn on top.
      shownOptions(param, name) {
        const matches = this.filteredOptions(param, name)
        if (matches.length <= SHOWN_OPTIONS) return matches
        const value = this.valueFor(name)
        const multi = Array.isArray(value) ? value : []
        const chosen = new Set(param.type === 'select' ? [value] : multi)
        const picks = matches.filter(opt => chosen.has(this.optionValue(opt))).slice(0, SHOWN_OPTIONS)
        const drawn = new Set(picks)
        for (const opt of matches) {
          if (drawn.size >= SHOWN_OPTIONS) break
          drawn.add(opt)
        }
        const first = matches.slice(0, SHOWN_OPTIONS)
        return [...picks.filter(opt => !first.includes(opt)), ...first.filter(opt => drawn.has(opt))]
      },
    },
  }
</script>

<style scoped>
  .dot-filter-bar {
    margin-bottom: 0.75rem;
  }

  /* Sticky: the bar stays in view while the page scrolls beneath it, under the
     page's own top bar (`--dot-sticky-top`) and over the cards and their
     tools. It wears the page's background so the cards pass under it, and it
     sticks only within its parent, so a section's bar leaves with its section.
     A phone, upright or on its side, keeps it in the flow, where a few rows of
     pills under the top bar would cover a third of the screen or more; print
     keeps it where it stands. */
  @media screen and (min-width: 640px) and (min-height: 600px) {
    .dot-filter-bar--sticky {
      position: sticky;
      top: var(--dot-sticky-top, 0px);
      z-index: 15;
      align-self: start;
      margin-bottom: 0.25rem;
      padding-block: 0.5rem;
      background: hsl(var(--background, 0 0% 100%));
    }
  }

  /* Where the editor's handle hangs: a point right after the last filter that takes no room
     (its negative margin cancels the row's gap), so the filters wrap exactly as published. */
  .dot-filter-bar-handle {
    position: relative;
    width: 0;
    height: 0;
    margin-left: -0.5rem;
  }
  .dot-filter-bar--vertical .dot-filter-bar-handle {
    align-self: flex-start;
    margin-left: 0;
    margin-top: -0.5rem;
  }

  /* Inline: a single control placed anywhere in the body (no bar margin). */
  .dot-filter-bar--inline {
    margin-bottom: 0;
    display: inline-flex;
    vertical-align: top;
  }

  /* Vertical: stacked controls for a side rail / sidebar. Fill the container
     (e.g. a fixed-width aside) and stack each control label-above-options so a
     wide control (many pills) wraps within the rail instead of overflowing. */
  .dot-filter-bar--vertical {
    display: block;
    width: 100%;
    margin-bottom: 0;
  }
  .dot-filter-bar--vertical .dot-segmented {
    flex-direction: column;
    align-items: stretch;
    gap: 0.25rem;
  }
  .dot-filter-bar--vertical .dot-slider,
  .dot-filter-bar--vertical .dot-filter-pill,
  .dot-filter-bar--vertical :deep(.dot-filter-pill) {
    width: 100%;
  }
  .dot-filter-bar--vertical .dot-slider-input {
    flex: 1;
  }

  /* The tree filter is its own component: :deep() lets its pill wear the same chip. */
  .dot-filter-pill,
  .dot-filter-bar :deep(.dot-filter-pill) {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    padding: calc(0.25rem * var(--dot-spacing, 1)) calc(0.5rem * var(--dot-spacing, 1))
      calc(0.25rem * var(--dot-spacing, 1)) calc(0.625rem * var(--dot-spacing, 1));
    border-radius: var(--radius, 0.75rem);
    background: var(--dot-filter-bg, hsl(var(--muted)));
    border: var(--dot-filter-border, 1px solid hsl(var(--border)));
    font-size: 0.75rem;
    transition:
      background-color 0.15s ease,
      border-color 0.15s ease;
    cursor: pointer;
  }

  button.dot-filter-pill,
  .dot-filter-bar :deep(button.dot-filter-pill) {
    font-family: inherit;
    line-height: inherit;
    color: inherit;
    text-align: left;
  }

  .dot-filter-value,
  .dot-filter-bar :deep(.dot-filter-value) {
    white-space: nowrap;
    max-width: 200px;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .dot-filter-pill:hover,
  .dot-filter-bar :deep(.dot-filter-pill:hover) {
    border-color: hsl(var(--ring));
  }

  .dot-filter-active,
  .dot-filter-bar :deep(.dot-filter-active) {
    background: hsl(var(--primary) / 0.1);
    border-color: hsl(var(--primary));
  }

  /* Segmented control — a connected single-select button row. Track matches
     the filter-chip surface; the active segment uses the primary accent so it
     reads as one family with the data chips. */
  .dot-segmented {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    font-size: 0.75rem;
  }
  /* Conditionally disabled control (disabled-when): greyed + input ignored, so
     it can't misrepresent a state another control overrides (e.g. Scale while
     % change forces a linear axis). The commit() guard blocks keyboard input. */
  .dot-control-disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
  .dot-control-disabled * {
    pointer-events: none;
  }

  .dot-segmented-label {
    color: hsl(var(--muted-foreground));
    font-weight: 500;
    white-space: nowrap;
  }

  .dot-segmented-track {
    display: inline-flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 2px;
    padding: 2px;
    border-radius: var(--radius, 0.75rem);
    background: var(--dot-filter-bg, hsl(var(--muted)));
    border: var(--dot-filter-border, 1px solid hsl(var(--border)));
  }

  .dot-segmented-btn {
    appearance: none;
    border: 0;
    background: transparent;
    color: hsl(var(--muted-foreground));
    font: inherit;
    font-size: 0.75rem;
    font-weight: 500;
    line-height: 1;
    padding: 0.3rem 0.6rem;
    border-radius: calc(var(--radius, 0.75rem) - 3px);
    cursor: pointer;
    white-space: nowrap;
    transition:
      color 0.15s ease,
      background 0.15s ease,
      box-shadow 0.15s ease;
  }
  /* Keyboard focus ring (segmented/pills buttons + slider). :focus-visible so
     mouse clicks don't show a ring but keyboard/SR users get a clear one. */
  .dot-segmented-btn:focus-visible,
  .dot-slider-input:focus-visible {
    outline: 2px solid hsl(var(--primary));
    outline-offset: 2px;
  }

  .dot-segmented-btn:hover {
    color: hsl(var(--foreground));
  }

  .dot-segmented-btn-active {
    background: hsl(var(--primary) / 0.14);
    color: hsl(var(--primary));
    box-shadow: inset 0 0 0 1px hsl(var(--primary) / 0.35);
  }

  /* Slider — numeric track for smoothing window / top-N / threshold. */
  .dot-slider {
    gap: 0.5rem;
  }

  .dot-slider-input {
    appearance: none;
    -webkit-appearance: none;
    width: 7rem;
    height: 4px;
    border-radius: 999px;
    background: hsl(var(--border));
    outline: none;
    cursor: pointer;
  }

  .dot-slider-input::-webkit-slider-thumb {
    -webkit-appearance: none;
    appearance: none;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: hsl(var(--primary));
    border: 2px solid hsl(var(--background));
    box-shadow: 0 1px 2px hsl(var(--foreground) / 0.2);
    cursor: pointer;
  }

  .dot-slider-input::-moz-range-thumb {
    width: 14px;
    height: 14px;
    border: 2px solid hsl(var(--background));
    border-radius: 50%;
    background: hsl(var(--primary));
    cursor: pointer;
  }

  .dot-slider-value {
    min-width: 1.5rem;
    text-align: right;
    font-variant-numeric: tabular-nums;
    font-weight: 600;
    color: hsl(var(--foreground));
  }

  .dot-filter-label,
  .dot-filter-bar :deep(.dot-filter-label) {
    color: hsl(var(--muted-foreground));
    font-weight: 500;
    white-space: nowrap;
  }

  .dot-filter-active .dot-filter-label,
  .dot-filter-bar :deep(.dot-filter-active .dot-filter-label) {
    color: hsl(var(--primary));
  }

  /* Compact shadcn Input for inline pill use */
  .dot-filter-input {
    height: auto !important;
    min-height: unset !important;
    border: none !important;
    background: transparent !important;
    box-shadow: none !important;
    padding: 0 0.25rem !important;
    font-size: 0.75rem !important;
    min-width: 3rem;
    color: inherit !important;
  }

  .dot-filter-input:focus,
  .dot-filter-input:focus-visible {
    ring: none !important;
    outline: none !important;
    --tw-ring-color: transparent !important;
  }

  /* Dropdown search + options */
  .dot-search-input {
    background: hsl(var(--background));
    border: 1px solid hsl(var(--border));
    border-radius: calc(var(--radius, 0.5rem) - 4px);
    color: hsl(var(--foreground));
    transition: border-color 0.15s;
  }

  .dot-search-input::placeholder {
    color: hsl(var(--muted-foreground));
  }

  .dot-search-input:focus {
    border-color: hsl(var(--primary));
  }

  .dot-search-option {
    border-radius: calc(var(--radius, 0.5rem) - 4px);
  }

  .dot-search-option:hover {
    background: hsl(var(--accent));
  }

  .dot-search-checkbox-checked {
    background: hsl(var(--primary)) !important;
    border-color: hsl(var(--primary)) !important;
    color: hsl(var(--primary-foreground));
  }

  /* Toggle switch — pill is the clickable element */
  .dot-filter-pill-clickable {
    cursor: pointer;
  }

  .dot-filter-toggle {
    display: inline-flex;
    align-items: center;
    pointer-events: none;
    padding: 0;
  }

  .dot-filter-toggle-track {
    display: inline-block;
    width: 1.75rem;
    height: 1rem;
    border-radius: 9999px;
    background: hsl(var(--border));
    position: relative;
    transition: background 0.15s ease;
  }

  .dot-filter-toggle-active .dot-filter-toggle-track {
    background: hsl(var(--primary));
  }

  .dot-filter-toggle-thumb {
    display: block;
    width: 0.75rem;
    height: 0.75rem;
    border-radius: 9999px;
    background: white;
    position: absolute;
    top: 0.125rem;
    left: 0.125rem;
    transition: transform 0.15s ease;
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.15);
  }

  .dot-filter-toggle-active .dot-filter-toggle-thumb {
    transform: translateX(0.75rem);
  }

  /* File upload filter pill/dropzone */
  .dot-file-filter {
    gap: 0.375rem;
    border-style: dashed;
  }

  .dot-file-filter.dot-filter-active {
    border-style: solid;
  }

  .dot-file-filter--dragging {
    border-color: hsl(var(--primary));
    background: hsl(var(--primary) / 0.08);
  }

  .dot-file-pick-btn {
    font-size: 0.75rem;
    color: hsl(var(--muted-foreground));
    background: transparent;
    border: none;
    cursor: pointer;
    padding: 0;
  }

  .dot-file-pick-btn:hover {
    color: hsl(var(--foreground));
  }

  .dot-file-chip {
    display: inline-flex;
    align-items: center;
    max-width: 11rem;
    font-size: 0.75rem;
    font-weight: 500;
    color: hsl(var(--foreground));
    background: transparent;
    border: none;
    cursor: pointer;
    padding: 0;
  }

  .dot-file-chip-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .dot-file-clear {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 1.125rem;
    height: 1.125rem;
    border-radius: 9999px;
    border: none;
    background: transparent;
    color: hsl(var(--muted-foreground));
    font-size: 0.875rem;
    line-height: 1;
    cursor: pointer;
    padding: 0;
  }

  .dot-file-clear:hover {
    background: hsl(var(--accent));
    color: hsl(var(--foreground));
  }

  .dot-file-status {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    font-size: 0.75rem;
    color: hsl(var(--muted-foreground));
  }

  .dot-inline-spinner {
    display: inline-block;
    width: 0.75rem;
    height: 0.75rem;
    border-radius: 9999px;
    border: 2px solid currentColor;
    border-right-color: transparent;
    animation: dot-spin 0.6s linear infinite;
  }

  @keyframes dot-spin {
    to {
      transform: rotate(360deg);
    }
  }
</style>
