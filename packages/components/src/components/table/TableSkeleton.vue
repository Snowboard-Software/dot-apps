<template>
  <!-- A table's rows while its first answer is on its way. `dense` draws compact list rows (41px,
       12px cell padding, a bar where each column's text starts) and shows only once the wait can
       be felt (motion-wait-in): an answer that comes sooner replaces it before it was seen. -->
  <tbody :class="{ 'motion-wait-in': dense }" :data-test="dense ? 'table-skeleton' : undefined">
    <tr
      v-for="row in rows"
      :key="row"
      :class="
        dense
          ? 'border-b border-line bg-white last:border-b-0 dark:bg-gray-950'
          : 'border-b bg-white dark:border-gray-800 dark:bg-gray-950'
      "
    >
      <template v-if="dense">
        <td v-for="(column, col) in denseColumns" :key="col" class="px-3 py-2" :class="column.class">
          <div
            class="flex min-h-6 items-center"
            :class="{ 'pl-6': col === 0, 'justify-end': column.align === 'right' }"
          >
            <Skeleton
              v-if="column.bar !== false"
              class="h-3 rounded !bg-gray-200 dark:!bg-gray-800"
              :style="{ width: col === 0 ? randomWidth(row, col) : column.width || '60%' }"
            />
          </div>
        </td>
      </template>
      <td v-for="col in columns" v-else :key="col" :class="cellClass">
        <Skeleton class="h-4 rounded !bg-gray-200 dark:!bg-gray-800" :style="{ width: randomWidth(row, col) }" />
      </td>
    </tr>
  </tbody>
</template>

<script>
  import { defineComponent } from 'vue'
  import { Skeleton } from '@/components/ui/skeleton'

  export default defineComponent({
    name: 'TableSkeleton',
    components: { Skeleton },
    props: {
      rows: {
        type: Number,
        default: 5,
      },
      // How many columns; with `dense`, the table's columns themselves:
      // [{ class, width, align, bar }], `class` hiding a column where the table hides it.
      columns: {
        type: [Number, Array],
        default: 10,
      },
      // The padding of the table's own cells, so a skeleton row stands as tall as a real one.
      cellClass: {
        type: String,
        default: 'px-6 py-4',
      },
      dense: {
        type: Boolean,
        default: false,
      },
    },
    computed: {
      denseColumns() {
        return Array.isArray(this.columns) ? this.columns : Array.from({ length: this.columns }, () => ({}))
      },
    },
    methods: {
      randomWidth(row, col) {
        // Deterministic pseudo-random width based on row and col for visual variety
        const seed = (row * 7 + col * 13) % 5
        const widths = ['40%', '60%', '75%', '50%', '85%']
        return widths[seed]
      },
    },
  })
</script>
