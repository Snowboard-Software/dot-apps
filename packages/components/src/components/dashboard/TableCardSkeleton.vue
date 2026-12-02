<template>
  <div class="dot-skeleton-table" aria-hidden="true">
    <Skeleton class="dot-skeleton-row dot-skeleton-header" />
    <Skeleton class="dot-skeleton-row" style="width: 90%" />
    <Skeleton class="dot-skeleton-row" style="width: 75%" />
    <Skeleton class="dot-skeleton-row" style="width: 85%" />
    <Skeleton class="dot-skeleton-row" style="width: 60%" />
  </div>
</template>

<script setup>
  import { Skeleton } from '@/components/ui/skeleton'

  // Also the native table's loadingComponent, which is handed the table's
  // props; on the root div `dataset` is a read-only DOM property.
  defineOptions({ inheritAttrs: false })
</script>

<style scoped>
  /* Shape only: colour and pulse come from the base Skeleton component. */
  .dot-skeleton-table {
    display: flex;
    flex-direction: column;
    gap: 0.625rem;
    padding: 0.5rem 0;
  }

  .dot-skeleton-row {
    height: 0.75rem;
    border-radius: 0.25rem;
  }

  .dot-skeleton-header {
    height: 0.875rem;
    width: 100%;
    margin-bottom: 0.25rem;
    opacity: 0.85;
  }
</style>
