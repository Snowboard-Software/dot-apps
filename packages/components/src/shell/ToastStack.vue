<template>
  <Teleport to="body">
    <div v-if="toasts.length" class="dot-toast-stack" role="region" aria-label="Notifications">
      <div
        v-for="toast in toasts"
        :key="toast.id"
        class="dot-toast"
        :class="[`dot-toast--${toast.type}`, { 'dot-toast--dark': userStore.isDarkMode }]"
        role="status"
      >
        <span class="dot-toast-dot" aria-hidden="true" />
        <span class="dot-toast-message">{{ toast.message }}</span>
        <button
          type="button"
          class="dot-toast-close"
          aria-label="Dismiss notification"
          @click="globalStore.dismissToast(toast.id)"
        >
          ×
        </button>
      </div>
    </div>
  </Teleport>
</template>

<script setup>
  import { storeToRefs } from 'pinia'
  import { useGlobalStore } from '@/stores/globalStore'
  import { useUserStore } from '@/stores/userStore'

  const globalStore = useGlobalStore()
  const userStore = useUserStore()
  const { toasts } = storeToRefs(globalStore)
</script>

<style scoped>
  .dot-toast-stack {
    position: fixed;
    right: 1rem;
    bottom: 1rem;
    z-index: 9980;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    max-width: 24rem;
    pointer-events: none;
  }

  .dot-toast {
    pointer-events: auto;
    display: flex;
    align-items: center;
    gap: 0.625rem;
    padding: 0.625rem 0.875rem;
    border-radius: 0.5rem;
    border: 1px solid rgba(120, 113, 108, 0.25);
    background: #ffffff;
    color: #1c1917;
    box-shadow: 0 10px 28px rgba(0, 0, 0, 0.14);
    font-size: 0.8125rem;
    line-height: 1.4;
  }

  .dot-toast--dark,
  :global(.dark) .dot-toast {
    background: #1c1917;
    color: #f5f5f4;
    border-color: rgba(255, 255, 255, 0.14);
    box-shadow: 0 10px 28px rgba(0, 0, 0, 0.5);
  }

  .dot-toast-dot {
    width: 0.5rem;
    height: 0.5rem;
    border-radius: 9999px;
    flex-shrink: 0;
    background: #3b82f6;
  }

  .dot-toast--success .dot-toast-dot {
    background: #10b981;
  }

  .dot-toast--error .dot-toast-dot {
    background: #ef4444;
  }

  .dot-toast--warning .dot-toast-dot {
    background: #f59e0b;
  }

  .dot-toast-message {
    flex: 1;
    min-width: 0;
    word-break: break-word;
  }

  .dot-toast-close {
    flex-shrink: 0;
    border: none;
    background: transparent;
    color: inherit;
    opacity: 0.55;
    cursor: pointer;
    font-size: 1rem;
    line-height: 1;
    padding: 0 0.15rem;
  }

  .dot-toast-close:hover {
    opacity: 1;
  }

  @media print {
    .dot-toast-stack {
      display: none !important;
    }
  }
</style>
