<template>
  <Teleport to="body">
    <div
      v-if="visible"
      class="dot-dev-overlay-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="App parse errors"
      @click.self="$emit('dismiss')"
      @keydown.esc="$emit('dismiss')"
    >
      <div ref="panelRef" class="dot-dev-overlay-panel" tabindex="-1">
        <div class="dot-dev-overlay-header">
          <div class="dot-dev-overlay-title-row">
            <span class="dot-dev-overlay-badge">
              {{ errors.length }} {{ errors.length === 1 ? 'Parse Error' : 'Parse Errors' }}
            </span>
            <code v-if="filePath" class="dot-dev-overlay-filepath">{{ filePath }}</code>
          </div>
          <div class="dot-dev-overlay-header-actions">
            <button
              type="button"
              class="dot-dev-overlay-copy-ai"
              data-test="dev-copy-error-ai"
              @click="copyErrorForAi"
            >
              {{ copied ? 'Copied!' : 'Copy error for AI' }}
            </button>
            <button
              type="button"
              class="dot-dev-overlay-close"
              aria-label="Dismiss error overlay"
              title="Dismiss (Esc)"
              @click="$emit('dismiss')"
            >
              ×
            </button>
          </div>
        </div>

        <div class="dot-dev-overlay-body">
          <div v-for="(err, idx) in errors" :key="idx" class="dot-dev-error-card">
            <div class="dot-dev-error-meta">
              <span v-if="err.start_line" class="dot-dev-error-loc">
                Line {{ err.start_line }}<template v-if="err.end_line && err.end_line !== err.start_line">–{{ err.end_line }}</template>
              </span>
              <code v-if="err.element" class="dot-dev-error-tag">&lt;{{ err.element }}&gt;</code>
              <code v-if="err.attr" class="dot-dev-error-attr">{{ err.attr }}</code>
            </div>

            <p class="dot-dev-error-message">{{ err.message || err.detail || String(err) }}</p>

            <div v-if="snippetFor(err).length" class="dot-dev-code-frame">
              <div
                v-for="row in snippetFor(err)"
                :key="row.lineNumber"
                class="dot-dev-code-line"
                :class="{ 'dot-dev-code-line--highlight': row.isError }"
              >
                <span class="dot-dev-code-gutter">{{ row.isError ? '>' : ' ' }}</span>
                <span class="dot-dev-code-lineno">{{ row.lineNumber }}</span>
                <pre class="dot-dev-code-text">{{ row.text }}</pre>
              </div>
            </div>
          </div>
        </div>

        <div class="dot-dev-overlay-footer">
          <span class="dot-dev-overlay-hint">
            Fix the issue in your <code>.app</code> file — the page will hot-reload automatically.
          </span>
          <button type="button" class="dot-dev-overlay-dismiss-btn" @click="$emit('dismiss')">Dismiss</button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup>
  import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
  import { useModalFocus } from '@/composables/useModalFocus'

  const props = defineProps({
    errors: { type: Array, default: () => [] },
    sourceLines: { type: Array, default: () => [] },
    filePath: { type: String, default: '' },
    dismissed: { type: Boolean, default: false },
  })

  const emit = defineEmits(['dismiss'])

  const panelRef = ref(null)
  const copied = ref(false)
  let copiedTimer = null

  const visible = computed(() => !props.dismissed && Array.isArray(props.errors) && props.errors.length > 0)

  useModalFocus(visible, panelRef)

  function snippetFor(err) {
    if (!props.sourceLines?.length || !err?.start_line) return []
    const startLine = Math.max(1, Number(err.start_line))
    const endLine = Math.max(startLine, Number(err.end_line || startLine))
    const from = Math.max(1, startLine - 3)
    const to = Math.min(props.sourceLines.length, endLine + 3)
    const out = []
    for (let ln = from; ln <= to; ln++) {
      out.push({
        lineNumber: ln,
        text: props.sourceLines[ln - 1] ?? '',
        isError: ln >= startLine && ln <= endLine,
      })
    }
    return out
  }

  function formatErrorMarkdown() {
    const header = props.filePath
      ? `## Dot App Parse Errors — \`${props.filePath}\``
      : '## Dot App Parse Errors'
    const blocks = [header]
    for (const [idx, err] of (props.errors || []).entries()) {
      const locParts = []
      if (err?.start_line) {
        const range =
          err.end_line && err.end_line !== err.start_line
            ? `Lines ${err.start_line}–${err.end_line}`
            : `Line ${err.start_line}`
        locParts.push(range)
      }
      if (err?.element) locParts.push(`\`<${err.element}>\``)
      if (err?.attr) locParts.push(`attr \`${err.attr}\``)
      const heading = locParts.length ? `### ${idx + 1}. ${locParts.join(' · ')}` : `### ${idx + 1}. Error`
      const message = err?.message || err?.detail || String(err)
      const parts = ['', heading, message]
      const frame = snippetFor(err)
      if (frame.length) {
        const padWidth = String(frame[frame.length - 1].lineNumber).length
        const codeLines = frame.map(
          row => `${row.isError ? '>' : ' '} ${String(row.lineNumber).padStart(padWidth, ' ')} | ${row.text}`
        )
        parts.push('', '```html', ...codeLines, '```')
      }
      blocks.push(parts.join('\n'))
    }
    return blocks.join('\n')
  }

  async function copyErrorForAi() {
    const markdown = formatErrorMarkdown()
    try {
      await navigator.clipboard?.writeText(markdown)
      copied.value = true
      clearTimeout(copiedTimer)
      copiedTimer = window.setTimeout(() => {
        copied.value = false
      }, 2000)
    } catch {
      /* clipboard may be unavailable */
    }
  }

  function onGlobalKeydown(e) {
    if (e.key === 'Escape' && visible.value) emit('dismiss')
  }

  onMounted(() => window.addEventListener('keydown', onGlobalKeydown))
  onBeforeUnmount(() => {
    clearTimeout(copiedTimer)
    window.removeEventListener('keydown', onGlobalKeydown)
  })

  defineExpose({ formatErrorMarkdown })
</script>

<style scoped>
  .dot-dev-overlay-backdrop {
    position: fixed;
    inset: 0;
    z-index: 9990;
    background: rgba(12, 10, 9, 0.72);
    backdrop-filter: blur(4px);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 1.5rem;
  }

  .dot-dev-overlay-panel {
    width: 100%;
    max-width: 48rem;
    max-height: 85vh;
    display: flex;
    flex-direction: column;
    border-radius: 0.75rem;
    border: 1px solid rgba(239, 68, 68, 0.35);
    background: #141210;
    color: #f5f5f4;
    box-shadow: 0 24px 64px rgba(0, 0, 0, 0.55);
    overflow: hidden;
    font-family: Inter, system-ui, -apple-system, sans-serif;
  }

  .dot-dev-overlay-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    padding: 0.875rem 1.25rem;
    background: rgba(239, 68, 68, 0.12);
    border-bottom: 1px solid rgba(239, 68, 68, 0.22);
  }

  .dot-dev-overlay-title-row {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    min-width: 0;
  }

  .dot-dev-overlay-badge {
    flex-shrink: 0;
    padding: 0.2rem 0.55rem;
    border-radius: 9999px;
    background: #ef4444;
    color: #ffffff;
    font-size: 0.75rem;
    font-weight: 600;
    letter-spacing: 0.01em;
  }

  .dot-dev-overlay-filepath {
    font-family: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.8125rem;
    color: #e7e5e4;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .dot-dev-overlay-header-actions {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    flex-shrink: 0;
  }

  .dot-dev-overlay-copy-ai {
    padding: 0.3rem 0.68rem;
    border-radius: 0.375rem;
    border: 1px solid rgba(255, 255, 255, 0.2);
    background: rgba(255, 255, 255, 0.08);
    color: #fafaf9;
    font-size: 0.72rem;
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
  }

  .dot-dev-overlay-copy-ai:hover {
    background: rgba(255, 255, 255, 0.16);
  }

  .dot-dev-overlay-close {
    width: 1.75rem;
    height: 1.75rem;
    border-radius: 0.375rem;
    border: none;
    background: transparent;
    color: #a8a29e;
    font-size: 1.25rem;
    line-height: 1;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .dot-dev-overlay-close:hover {
    background: rgba(255, 255, 255, 0.08);
    color: #fafaf9;
  }

  .dot-dev-overlay-body {
    padding: 1.25rem;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  .dot-dev-error-card {
    border-radius: 0.5rem;
    border: 1px solid rgba(255, 255, 255, 0.09);
    background: rgba(255, 255, 255, 0.03);
    padding: 0.875rem 1rem;
    display: flex;
    flex-direction: column;
    gap: 0.625rem;
  }

  .dot-dev-error-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
    font-size: 0.75rem;
  }

  .dot-dev-error-loc {
    color: #fca5a5;
    font-weight: 600;
  }

  .dot-dev-error-tag,
  .dot-dev-error-attr {
    font-family: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
    padding: 0.1rem 0.4rem;
    border-radius: 0.25rem;
    background: rgba(255, 255, 255, 0.07);
    color: #fde68a;
  }

  .dot-dev-error-attr {
    color: #93c5fd;
  }

  .dot-dev-error-message {
    margin: 0;
    font-size: 0.875rem;
    line-height: 1.5;
    color: #fafaf9;
  }

  .dot-dev-code-frame {
    border-radius: 0.375rem;
    background: #0c0a09;
    border: 1px solid rgba(255, 255, 255, 0.08);
    padding: 0.5rem 0;
    overflow-x: auto;
    font-family: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.78rem;
    line-height: 1.55;
  }

  .dot-dev-code-line {
    display: flex;
    align-items: baseline;
    padding: 0 0.75rem 0 0.5rem;
    color: #a8a29e;
  }

  .dot-dev-code-line--highlight {
    background: rgba(239, 68, 68, 0.18);
    color: #fef2f2;
  }

  .dot-dev-code-gutter {
    width: 1rem;
    flex-shrink: 0;
    color: #ef4444;
    font-weight: 700;
    user-select: none;
  }

  .dot-dev-code-lineno {
    width: 2.5rem;
    flex-shrink: 0;
    text-align: right;
    padding-right: 0.75rem;
    color: #78716c;
    user-select: none;
  }

  .dot-dev-code-line--highlight .dot-dev-code-lineno {
    color: #fca5a5;
  }

  .dot-dev-code-text {
    margin: 0;
    white-space: pre;
    font-family: inherit;
  }

  .dot-dev-overlay-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    padding: 0.75rem 1.25rem;
    border-top: 1px solid rgba(255, 255, 255, 0.08);
    background: rgba(255, 255, 255, 0.02);
  }

  .dot-dev-overlay-hint {
    font-size: 0.75rem;
    color: #a8a29e;
  }

  .dot-dev-overlay-hint code {
    font-family: 'JetBrains Mono', ui-monospace, monospace;
    color: #e7e5e4;
  }

  .dot-dev-overlay-dismiss-btn {
    padding: 0.35rem 0.8rem;
    border-radius: 0.375rem;
    border: 1px solid rgba(255, 255, 255, 0.15);
    background: rgba(255, 255, 255, 0.06);
    color: #fafaf9;
    font-size: 0.75rem;
    font-weight: 500;
    cursor: pointer;
  }

  .dot-dev-overlay-dismiss-btn:hover {
    background: rgba(255, 255, 255, 0.12);
  }

  @media print {
    .dot-dev-overlay-backdrop {
      display: none !important;
    }
  }
</style>
