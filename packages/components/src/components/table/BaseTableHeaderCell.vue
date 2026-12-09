<template>
  <th
    ref="cellRef"
    scope="col"
    :class="cn('relative w-auto px-6 py-3 text-left', cellClass)"
    :data-rtc-resizable="resizable && !fixed ? `col-${index}` : undefined"
  >
    <slot />
  </th>
</template>

<script>
  import { defineComponent, inject, ref, onMounted } from 'vue'
  import { cn } from '@/lib/utils'

  export default defineComponent({
    name: 'BaseTableHeaderCell',
    props: {
      /**
       * Column index for resize tracking
       */
      index: {
        type: Number,
        required: true,
      },
      /**
       * Additional classes for the th element. They replace the defaults they conflict with
       * (px-2 over px-6), so a label can sit over its cell's content.
       */
      cellClass: {
        type: [String, Object, Array],
        default: '',
      },
      /**
       * Initial width of the column (applied once on mount, not reactive)
       */
      width: {
        type: String,
        default: null,
      },
      /**
       * A column that keeps its width (a column of switches): no resize handle, and a wider
       * table widens the other columns instead.
       */
      fixed: Boolean,
    },
    setup(props) {
      const resizable = inject('resizable', false)
      const cellRef = ref(null)

      // Apply initial width once on mount (not reactive, so resize won't be overwritten)
      onMounted(() => {
        if (props.width && cellRef.value) {
          cellRef.value.style.width = props.width
        }
      })

      return {
        cn,
        resizable,
        cellRef,
      }
    },
  })
</script>
