<template>
  <div ref="wrapperRef" v-scroll-fade class="table-wrapper" :class="wrapperClass">
    <table
      ref="tableRef"
      class="primary-table"
      :class="tableClass"
      :data-rtc-resizable-table="resizable ? tableId : undefined"
    >
      <slot />
    </table>
  </div>
</template>

<script>
  import { defineComponent, provide, ref, onMounted, onBeforeUnmount } from 'vue'
  import { ResizableConstants, ResizableTableColumns } from '@validide/resizable-table-columns'
  import '../../assets/resizable-table-columns.css'

  let tableIdCounter = 0

  // Column borders cannot be dragged with a finger, and the resizer's fixed layout only ever
  // widens a table: on a phone it pushed the last column out of the frame. Touch screens get the
  // browser's own table layout.
  const touchOnly = () => !!window.matchMedia?.('(hover: none)').matches

  // A column is never narrower than its label, at the start or after a drag: headers never cut.
  const labelWidths = new WeakMap()

  /**
   * The width a header needs to show its whole label on one line, padding included. The probe
   * sits outside the table, so it takes the header's font and padding as drawn there (a
   * header's `[&_th]:px-3` reaches only cells inside it).
   */
  function labelWidth(th) {
    const probe = th.cloneNode(true)
    const { fontFamily, fontSize, fontWeight, letterSpacing, paddingLeft, paddingRight } = getComputedStyle(th)
    Object.assign(probe.style, {
      position: 'absolute',
      visibility: 'hidden',
      width: 'auto',
      whiteSpace: 'nowrap',
      fontFamily,
      fontSize,
      fontWeight,
      letterSpacing,
      paddingLeft,
      paddingRight,
    })
    probe.removeAttribute('id')
    document.body.appendChild(probe)
    const width = Math.ceil(probe.getBoundingClientRect().width)
    probe.remove()
    return width
  }

  class LabelFitColumns extends ResizableTableColumns {
    // The library pins each column to its offsetWidth, a whole number. A column laid out at
    // 149.08px for its widest value was pinned at 149px and cut that value with an ellipsis.
    // Pin it at the width it was laid out at (the computed width, which an opening dialog's
    // scale does not shrink), rounded up to the hundredth the library writes.
    setHeaderWidths() {
      for (const el of this.tableHeaders) {
        // A column the layout hides (a phone's `hidden sm:table-cell`) takes no room. Pinning it
        // at minWidth would also widen the table by that much, pushing the last column out.
        if (getComputedStyle(el).display === 'none') continue
        const computed = parseFloat(getComputedStyle(el).width)
        // A hidden header computes to 'auto'; fall back to the library's own measure
        const width = Number.isFinite(computed) ? Math.ceil(computed * 100) / 100 : el.offsetWidth
        this.updateWidth(el, this.constrainWidth(el, width), true, false)
      }
    }

    constrainWidth(el, width) {
      return super.constrainWidth(el, Math.max(width, labelWidths.get(el) ?? 0))
    }
  }

  export default defineComponent({
    name: 'BaseTable',
    props: {
      /**
       * Additional classes for the wrapper div
       */
      wrapperClass: {
        type: [String, Object, Array],
        default: '',
      },
      /**
       * Additional classes for the table element
       */
      tableClass: {
        type: [String, Object, Array],
        default: '',
      },
      /**
       * Enable column resizing
       */
      resizable: {
        type: Boolean,
        default: true,
      },
      /**
       * Minimum column width in pixels
       */
      minWidth: {
        type: Number,
        default: 50,
      },
    },
    setup(props) {
      const tableRef = ref(null)
      const wrapperRef = ref(null)
      const tableId = `rtc-table-${++tableIdCounter}`
      let resizer = null
      let observer = null
      let visibilityObserver = null
      let initTimeout = null
      let lastColumns = null
      let lastBody = null
      let lastWidth = 0

      const followPointer = () => resizer?.syncHandleWidths()

      const columnSignature = () =>
        [...tableRef.value.querySelectorAll('thead [data-rtc-resizable]')]
          .map(th => th.getAttribute('data-rtc-resizable'))
          .join('|')

      const initResizer = () => {
        if (!props.resizable || touchOnly() || !tableRef.value || tableRef.value.offsetWidth === 0) return

        // Check if table has thead and tbody with content
        const thead = tableRef.value.querySelector('thead')
        const tbody = tableRef.value.querySelector('tbody')
        if (!thead || !tbody || tbody.children.length === 0) return

        // Skip reinitialization if an input inside the table is focused
        // This prevents focus loss when typing in inputs (like Groups component)
        const activeElement = document.activeElement
        if (activeElement && tableRef.value.contains(activeElement)) {
          const tagName = activeElement.tagName.toLowerCase()
          if (tagName === 'input' || tagName === 'textarea' || activeElement.isContentEditable) {
            return
          }
        }

        // Re-initializing re-wraps the table, detaching it from the DOM and restarting every
        // CSS animation inside it, including a row's saving spinner.
        const columns = columnSignature()
        if (columns === lastColumns && tbody === lastBody) return
        lastColumns = columns
        lastBody = tbody

        // Destroy existing resizer if any
        if (resizer) {
          resizer.dispose()
          resizer = null
        }

        // Initialize resizable-table-columns
        for (const th of thead.querySelectorAll('th')) labelWidths.set(th, labelWidth(th))
        resizer = new LabelFitColumns(tableRef.value, {
          resizeFromBody: false, // Only resize from header
          minWidth: props.minWidth,
          maxWidth: null,
          store: null, // Don't persist
        })
        tableRef.value.addEventListener(ResizableConstants.events.eventResize, followPointer)
      }

      const destroyResizer = () => {
        tableRef.value?.removeEventListener(ResizableConstants.events.eventResize, followPointer)
        if (resizer) {
          resizer.dispose()
          resizer = null
        }
      }

      onMounted(() => {
        // Small delay to ensure table is fully rendered
        initTimeout = setTimeout(initResizer, 100)

        // A kept-mounted view may start hidden. Measuring it then would pin every
        // column to minWidth; initialize only once layout becomes measurable.
        // The library pins each column in pixels and follows only the window's size: a table whose
        // box changes width on its own (a panel beside it closed or resized) lays its columns out
        // again, as when it first opened.
        if (tableRef.value) {
          visibilityObserver = new ResizeObserver(entries => {
            const box = entries?.find(entry => entry.target === wrapperRef.value)
            const width = box ? Math.round(box.contentRect.width) : lastWidth
            const resized = Boolean(box && resizer && lastWidth && width !== lastWidth)
            if (box) lastWidth = width
            if (!resized) return initResizer()
            lastColumns = null
            if (initTimeout) clearTimeout(initTimeout)
            initTimeout = setTimeout(initResizer, 100)
          })
          visibilityObserver.observe(tableRef.value)
          if (wrapperRef.value) visibilityObserver.observe(wrapperRef.value)
        }

        // Watch for changes in table content to reinitialize
        if (tableRef.value) {
          observer = new MutationObserver(() => {
            // Debounce reinitialization - clear previous timeout to avoid multiple calls
            if (initTimeout) {
              clearTimeout(initTimeout)
            }
            initTimeout = setTimeout(initResizer, 100)
          })
          observer.observe(tableRef.value, {
            childList: true,
            subtree: true,
          })
        }
      })

      onBeforeUnmount(() => {
        if (initTimeout) {
          clearTimeout(initTimeout)
          initTimeout = null
        }
        if (observer) {
          observer.disconnect()
          observer = null
        }
        visibilityObserver?.disconnect()
        destroyResizer()
      })

      // Provide resizable state to child components
      provide('resizable', props.resizable)
      provide('tableResize', null)

      return {
        tableRef,
        wrapperRef,
        tableId,
      }
    },
  })
</script>

<style>
  /* Override library styles for better UX */
  .table-wrapper .rtc-wrapper {
    overflow-x: visible;
  }

  .table-wrapper .rtc-wrapper .rtc-handle {
    transition: background-color 0.15s ease;
  }

  .table-wrapper .rtc-wrapper .rtc-handle:hover {
    background-color: rgba(138, 133, 127, 0.15);
  }

  .table-wrapper .rtc-wrapper .rtc-handle.rtc-column-resizing {
    background-color: rgba(138, 133, 127, 0.25);
  }
</style>
