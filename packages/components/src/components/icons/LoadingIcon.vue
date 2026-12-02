<template>
  <span aria-hidden="true" class="dot-loading-icon" :class="classList">
    <span class="dot-loading-icon-dot" />
    <span class="dot-loading-icon-dot" />
    <span class="dot-loading-icon-dot" />
  </span>
</template>

<script>
  export default {
    name: 'LoadingIcon',
    props: {
      classList: {
        type: String,
        default: '',
      },
    },
  }
</script>

<!-- Unscoped so :where() keeps the defaults at zero specificity: any caller class
     (h-4 w-4, size-3.5, text-*) wins. The dots scale rather than redraw, so the
     animation runs off the main thread. -->
<style>
  /* Block-level and 24px unless the caller sizes it. */
  :where(.dot-loading-icon) {
    display: flex;
    flex-shrink: 0;
    align-items: center;
    width: 1.5rem;
    height: 1.5rem;
    vertical-align: middle;
  }

  /* An inline span ignores width and height, so `inline` callers get inline-flex. */
  .dot-loading-icon.inline {
    display: inline-flex;
  }

  /* Three dots 6/24 wide with 1/24 margins, centred at 4, 12 and 20 of 24. */
  .dot-loading-icon-dot {
    width: 25%;
    aspect-ratio: 1;
    margin-inline: 4.1667%;
    border-radius: 9999px;
    background-color: currentColor;
    animation: dot-loading-icon-pulse 1.2s linear infinite;
  }
  .dot-loading-icon-dot:nth-child(2) {
    animation-delay: -0.9s;
  }
  .dot-loading-icon-dot:nth-child(3) {
    animation-delay: -0.6s;
  }

  @keyframes dot-loading-icon-pulse {
    0%,
    80%,
    100% {
      scale: 1;
    }
    40% {
      scale: 0.0667;
    }
  }
</style>
