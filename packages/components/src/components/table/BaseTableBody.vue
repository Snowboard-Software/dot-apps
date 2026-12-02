<template>
  <tbody class="table-body" :class="bodyClass">
    <slot />
  </tbody>
</template>

<script>
  import { defineComponent } from 'vue'

  export default defineComponent({
    name: 'BaseTableBody',
    props: {
      /**
       * Additional classes for the tbody element
       */
      bodyClass: {
        type: [String, Object, Array],
        default: '',
      },
    },
  })
</script>
