<template>
  <div class="dt-actions flex items-center gap-0.5">
    <button
      v-tooltip="copied ? 'Copied' : 'Copy table'"
      data-test="data-table-copy"
      type="button"
      class="dt-icon-btn"
      :aria-label="copied ? 'Copied' : 'Copy table'"
      @click="emit('copy')"
    >
      <IconSwap :swapped="copied" icon="lucide:copy" swapped-icon="lucide:check" />
    </button>

    <Popover v-if="canDownload && canDownloadExcel" v-model:open="downloadMenuOpen">
      <PopoverTrigger as-child>
        <button
          v-tooltip="'Download'"
          type="button"
          class="dt-icon-btn"
          aria-label="Download table"
          :disabled="downloading"
          :aria-busy="downloading"
        >
          <Icon v-bind="downloadIcon" />
        </button>
      </PopoverTrigger>
      <!-- In native full screen only the table is drawn, so a menu portalled to <body> would not show. -->
      <PopoverContent class="!w-28 p-1" align="end" :disable-portal="fullscreen">
        <PopoverMenuItem @click="download('csv')">CSV</PopoverMenuItem>
        <PopoverMenuItem @click="download('excel')">Excel</PopoverMenuItem>
      </PopoverContent>
    </Popover>
    <!-- CSV is the only format without a saved chat behind the table, so there is nothing to choose. -->
    <button
      v-else-if="canDownload"
      v-tooltip="'Download CSV'"
      type="button"
      class="dt-icon-btn"
      aria-label="Download table"
      :disabled="downloading"
      :aria-busy="downloading"
      @click="download('csv')"
    >
      <Icon v-bind="downloadIcon" />
    </button>

    <button
      ref="fullscreenButton"
      v-tooltip="fullscreen ? 'Exit full screen' : 'Full screen'"
      data-test="data-table-fullscreen"
      type="button"
      class="dt-icon-btn"
      :aria-label="fullscreen ? 'Exit full screen' : 'Full screen'"
      @click="emit('toggle-fullscreen')"
    >
      <Icon :icon="fullscreen ? 'lucide:minimize' : 'lucide:maximize'" class="size-4" />
    </button>
  </div>
</template>

<script setup>
  import { computed, ref } from 'vue'
  import { Icon } from '@iconify/vue'
  import { IconSwap } from '@/components/ui/icon-swap'
  import { Popover, PopoverContent, PopoverMenuItem, PopoverTrigger } from '@/components/ui/popover'

  const props = defineProps({
    copied: { type: Boolean, default: false },
    downloading: { type: Boolean, default: false },
    canDownload: { type: Boolean, default: true },
    canDownloadExcel: { type: Boolean, default: false },
    fullscreen: { type: Boolean, default: false },
  })

  const emit = defineEmits(['copy', 'download', 'toggle-fullscreen'])

  const downloadMenuOpen = ref(false)
  const fullscreenButton = ref(null)

  // Entering or leaving full screen moves this row between the host and the table, which drops focus.
  defineExpose({ focusFullscreenButton: () => fullscreenButton.value?.focus() })

  const downloadIcon = computed(() =>
    props.downloading
      ? { icon: 'lucide:loader-circle', class: 'size-4 animate-spin' }
      : { icon: 'lucide:download', class: 'size-4' }
  )

  function download(format) {
    downloadMenuOpen.value = false
    emit('download', format)
  }
</script>
