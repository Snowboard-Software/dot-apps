<template>
  <tr
    class="border-b bg-white hover:bg-gray-50 dark:border-gray-800 dark:bg-gray-950 dark:hover:bg-gray-900"
    :class="rowClass"
  >
    <slot />
  </tr>
</template>

<script>
  import { defineComponent } from 'vue'

  export default defineComponent({
    name: 'BaseTableRow',
    props: {
      /**
       * Additional classes for the tr element
       */
      rowClass: {
        type: [String, Object, Array],
        default: '',
      },
    },
  })
</script>
