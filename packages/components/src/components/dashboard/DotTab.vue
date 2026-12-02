<template>
  <div v-if="active">
    <slot />
  </div>
</template>

<script>
  export default {
    name: 'DotTab',
    props: {
      node: {
        type: Object,
        default: null,
      },
      active: {
        type: Boolean,
        default: true,
      },
    },
  }
</script>
