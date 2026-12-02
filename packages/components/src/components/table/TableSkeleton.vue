<template>
  <tbody>
    <tr v-for="row in rows" :key="row" class="border-b bg-white dark:border-gray-800 dark:bg-gray-950">
      <td v-for="col in columns" :key="col" class="px-6 py-4">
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
      columns: {
        type: Number,
        default: 10,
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
