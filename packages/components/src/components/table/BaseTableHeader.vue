<template>
  <thead class="table-header" :class="headerClass">
    <tr>
      <slot />
    </tr>
  </thead>
</template>

<script>
  import { defineComponent } from 'vue'

  export default defineComponent({
    name: 'BaseTableHeader',
    props: {
      /**
       * Additional classes for the thead element
       */
      headerClass: {
        type: [String, Object, Array],
        default: '',
      },
    },
  })
</script>
