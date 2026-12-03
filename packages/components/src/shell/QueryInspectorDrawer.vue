<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="dot-inspector-backdrop"
      :class="{ dark }"
      role="dialog"
      aria-modal="true"
      aria-label="Query Execution Inspector"
      data-test="query-inspector-drawer"
      @click.self="$emit('close')"
    >
      <aside ref="drawerRef" class="dot-inspector-drawer" tabindex="-1">
        <header class="dot-inspector-header">
          <div class="dot-inspector-title-group">
            <Icon icon="lucide:activity" class="h-4 w-4 shrink-0 opacity-75" />
            <div class="min-w-0">
              <h2 class="dot-inspector-title">Query Inspector</h2>
              <p v-if="appTitle" class="dot-inspector-subtitle">{{ appTitle }}</p>
            </div>
          </div>
          <div class="dot-inspector-header-actions">
            <button
              type="button"
              class="dot-inspector-action-btn"
              :disabled="streaming"
              title="Rerun queries (R)"
              @click="$emit('rerun')"
            >
              <Icon icon="lucide:refresh-cw" class="h-3.5 w-3.5" :class="{ 'animate-spin': streaming }" />
              <span>Rerun</span>
            </button>
            <button
              type="button"
              class="dot-inspector-close-btn"
              aria-label="Close Query Inspector"
              title="Close (Esc)"
              @click="$emit('close')"
            >
              <Icon icon="lucide:x" class="h-4 w-4" />
            </button>
          </div>
        </header>

        <!-- Summary strip -->
        <div class="dot-inspector-summary" data-test="inspector-summary">
          <div class="dot-inspector-stat">
            <span class="dot-inspector-stat-label">Queries</span>
            <span class="dot-inspector-stat-value">{{ summary.total }}</span>
          </div>
          <div class="dot-inspector-stat">
            <span class="dot-inspector-stat-label">Cached</span>
            <span class="dot-inspector-stat-value">{{ summary.cached }}</span>
          </div>
          <div class="dot-inspector-stat" :class="{ 'dot-inspector-stat--error': summary.failed > 0 }">
            <span class="dot-inspector-stat-label">Failed</span>
            <span class="dot-inspector-stat-value">{{ summary.failed }}</span>
          </div>
          <div class="dot-inspector-stat">
            <span class="dot-inspector-stat-label">Wall time</span>
            <span class="dot-inspector-stat-value">{{ formatDuration(summary.wallMs) }}</span>
          </div>
        </div>

        <!-- Query list -->
        <div class="dot-inspector-body">
          <div v-if="!items.length" class="dot-inspector-empty">
            <Icon icon="lucide:database" class="h-6 w-6 opacity-40" />
            <p>No queries executed for this app yet.</p>
          </div>

          <article
            v-for="item in items"
            :key="item.name"
            class="dot-inspector-card"
            :class="`dot-inspector-card--${item.status}`"
            :data-test="`inspector-query-${item.name}`"
          >
            <div class="dot-inspector-card-top">
              <span
                class="dot-inspector-status-dot"
                :class="`dot-inspector-status-dot--${item.status}`"
                :title="item.status"
                aria-hidden="true"
              />
              <code class="dot-inspector-query-name">{{ item.name }}</code>
              <span class="dot-inspector-lang-badge" :class="`dot-inspector-lang-badge--${item.langKey}`">
                {{ item.langLabel }}
              </span>
              <span v-if="item.cached" class="dot-inspector-cached-pill" data-test="inspector-cached-pill">
                <Icon icon="lucide:zap" class="h-2.5 w-2.5" />
                cached
              </span>
              <span v-if="item.onDemand" class="dot-inspector-ondemand-pill">on-demand</span>
              <span class="dot-inspector-metrics">
                <span class="dot-inspector-ms">{{ formatDuration(item.durationMs) }}</span>
                <span class="dot-inspector-sep" aria-hidden="true">·</span>
                <span class="dot-inspector-rows">{{ formatRows(item.rowCount) }}</span>
              </span>
            </div>

            <!-- Proportional waterfall bar -->
            <div class="dot-inspector-waterfall" :title="waterfallTooltip(item)">
              <div
                class="dot-inspector-waterfall-bar"
                :class="{
                  'dot-inspector-waterfall-bar--cached': item.cached,
                  'dot-inspector-waterfall-bar--failed': item.status === 'failed',
                  'dot-inspector-waterfall-bar--running': item.status === 'running',
                }"
                :style="waterfallBarStyle(item)"
              />
            </div>

            <!-- Upstream inputs -->
            <div v-if="item.inputs.length" class="dot-inspector-inputs">
              <span class="dot-inspector-inputs-label">Inputs:</span>
              <span v-for="inp in item.inputs" :key="inp" class="dot-inspector-input-tag">
                ← {{ inp }}
              </span>
            </div>

            <!-- Error panel + Copy error for AI -->
            <div v-if="item.error" class="dot-inspector-error-box" data-test="inspector-error-box">
              <div class="dot-inspector-error-head">
                <span class="dot-inspector-error-title">
                  <Icon icon="lucide:alert-circle" class="h-3.5 w-3.5 shrink-0" />
                  Query failed
                </span>
                <button
                  type="button"
                  class="dot-inspector-copy-ai-btn"
                  data-test="inspector-copy-error-ai"
                  @click="copyErrorForAi(item)"
                >
                  <Icon :icon="copiedKey === `err:${item.name}` ? 'lucide:check' : 'lucide:copy'" class="h-3 w-3" />
                  <span>{{ copiedKey === `err:${item.name}` ? 'Copied!' : 'Copy error for AI' }}</span>
                </button>
              </div>
              <pre class="dot-inspector-error-text">{{ item.error }}</pre>
            </div>

            <!-- Python stdout panel -->
            <div v-if="item.stdout" class="dot-inspector-stdout" data-test="inspector-stdout">
              <div class="dot-inspector-section-head">
                <span class="dot-inspector-section-label">
                  <Icon icon="lucide:terminal" class="h-3 w-3" />
                  Python stdout
                </span>
                <button
                  type="button"
                  class="dot-inspector-mini-btn"
                  @click="copyText(`stdout:${item.name}`, item.stdout)"
                >
                  <Icon :icon="copiedKey === `stdout:${item.name}` ? 'lucide:check' : 'lucide:copy'" class="h-3 w-3" />
                  <span>{{ copiedKey === `stdout:${item.name}` ? 'Copied' : 'Copy' }}</span>
                </button>
              </div>
              <pre class="dot-inspector-code-pre">{{ item.stdout }}</pre>
            </div>

            <!-- Expandable compiled query / warehouse SQL -->
            <div v-if="item.compiledQuery || item.warehouseSql" class="dot-inspector-code-section">
              <div class="dot-inspector-expand-row">
                <button
                  v-if="item.compiledQuery"
                  type="button"
                  class="dot-inspector-expand-btn"
                  :aria-expanded="Boolean(expanded[`compiled:${item.name}`])"
                  @click="toggleExpand(`compiled:${item.name}`)"
                >
                  <Icon
                    :icon="expanded[`compiled:${item.name}`] ? 'lucide:chevron-down' : 'lucide:chevron-right'"
                    class="h-3.5 w-3.5"
                  />
                  <Icon icon="lucide:code-2" class="h-3.5 w-3.5 opacity-70" />
                  <span>Compiled {{ item.langLabel }}</span>
                </button>
                <button
                  v-if="item.warehouseSql && item.warehouseSql !== item.compiledQuery"
                  type="button"
                  class="dot-inspector-expand-btn"
                  :aria-expanded="Boolean(expanded[`sql:${item.name}`])"
                  @click="toggleExpand(`sql:${item.name}`)"
                >
                  <Icon
                    :icon="expanded[`sql:${item.name}`] ? 'lucide:chevron-down' : 'lucide:chevron-right'"
                    class="h-3.5 w-3.5"
                  />
                  <Icon icon="lucide:database" class="h-3.5 w-3.5 opacity-70" />
                  <span>Warehouse SQL</span>
                </button>
              </div>

              <div v-if="item.compiledQuery && expanded[`compiled:${item.name}`]" class="dot-inspector-code-panel">
                <div class="dot-inspector-section-head">
                  <span class="dot-inspector-section-label">Compiled {{ item.langLabel }}</span>
                  <button
                    type="button"
                    class="dot-inspector-mini-btn"
                    @click="copyText(`compiled:${item.name}`, item.compiledQuery)"
                  >
                    <Icon
                      :icon="copiedKey === `compiled:${item.name}` ? 'lucide:check' : 'lucide:copy'"
                      class="h-3 w-3"
                    />
                    <span>{{ copiedKey === `compiled:${item.name}` ? 'Copied' : 'Copy' }}</span>
                  </button>
                </div>
                <pre class="dot-inspector-code-pre">{{ item.compiledQuery }}</pre>
              </div>

              <div
                v-if="item.warehouseSql && item.warehouseSql !== item.compiledQuery && expanded[`sql:${item.name}`]"
                class="dot-inspector-code-panel"
              >
                <div class="dot-inspector-section-head">
                  <span class="dot-inspector-section-label">Warehouse SQL</span>
                  <button
                    type="button"
                    class="dot-inspector-mini-btn"
                    @click="copyText(`sql:${item.name}`, item.warehouseSql)"
                  >
                    <Icon :icon="copiedKey === `sql:${item.name}` ? 'lucide:check' : 'lucide:copy'" class="h-3 w-3" />
                    <span>{{ copiedKey === `sql:${item.name}` ? 'Copied' : 'Copy' }}</span>
                  </button>
                </div>
                <pre class="dot-inspector-code-pre">{{ item.warehouseSql }}</pre>
              </div>
            </div>
          </article>
        </div>
      </aside>
    </div>
  </Teleport>
</template>

<script setup>
  import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
  import { Icon } from '@iconify/vue'
  import { useModalFocus } from '@/composables/useModalFocus'

  const props = defineProps({
    open: { type: Boolean, default: false },
    queries: { type: Array, default: () => [] },
    telemetry: { type: Object, default: () => ({}) },
    datasets: { type: Object, default: () => ({}) },
    wallTimeMs: { type: Number, default: 0 },
    streaming: { type: Boolean, default: false },
    appTitle: { type: String, default: '' },
    dark: { type: Boolean, default: false },
  })

  const emit = defineEmits(['close', 'rerun'])

  const drawerRef = ref(null)
  const expanded = ref({})
  const copiedKey = ref('')
  let copiedTimer = null

  useModalFocus(() => props.open, drawerRef)

  function normalizeLanguage(raw) {
    const val = String(raw || '').toLowerCase().trim()
    if (val === 'malloy') return { key: 'malloy', label: 'Malloy' }
    if (val === 'python' || val === 'py') return { key: 'python', label: 'Python' }
    if (val === 'data' || val === 'csv' || val === 'json' || val === 'inline') return { key: 'data', label: 'Data' }
    return { key: 'sql', label: 'SQL' }
  }

  const items = computed(() => {
    const byName = new Map()
    for (const q of props.queries || []) {
      if (!q?.name) continue
      byName.set(q.name, q)
    }
    const order = []
    for (const q of props.queries || []) {
      if (q?.name && !order.includes(q.name)) order.push(q.name)
    }
    for (const name of Object.keys(props.telemetry || {})) {
      if (!order.includes(name)) order.push(name)
    }
    for (const name of Object.keys(props.datasets || {})) {
      if (!order.includes(name)) order.push(name)
    }

    return order.map(name => {
      const qDef = byName.get(name) || null
      const tel = props.telemetry?.[name] || {}
      const ds = props.datasets?.[name] || {}
      const lang = normalizeLanguage(tel.query_language || ds.query_language || tel.language || qDef?.type)
      const status =
        tel.status || ds.status || (ds.error || tel.error ? 'failed' : qDef?.on_demand || qDef?.trigger === 'action' ? 'idle' : 'pending')
      const durationMs =
        typeof tel.execution_time_ms === 'number'
          ? tel.execution_time_ms
          : typeof ds.execution_time_ms === 'number'
            ? ds.execution_time_ms
            : 0
      const offsetMs =
        typeof tel.started_offset_ms === 'number'
          ? tel.started_offset_ms
          : typeof tel.offset_ms === 'number'
            ? tel.offset_ms
            : 0
      const servedFrom = tel.served_from ?? ds.served_from ?? null
      const rowCount =
        typeof tel.row_count === 'number'
          ? tel.row_count
          : typeof ds.row_count === 'number'
            ? ds.row_count
            : Array.isArray(ds.rows)
              ? ds.rows.length
              : 0
      const stdout = String(tel.stdout ?? ds.stdout ?? '').trimEnd()
      const error = tel.error || ds.error || null
      const compiledQuery = tel.compiled_query || ds.compiled_query || qDef?.body || null
      const warehouseSql = tel.warehouse_sql || ds.warehouse_sql || null
      const inputs = Array.isArray(tel.inputs) && tel.inputs.length ? tel.inputs : Array.isArray(qDef?.inputs) ? qDef.inputs : []

      return {
        name,
        langKey: lang.key,
        langLabel: lang.label,
        status,
        durationMs,
        offsetMs,
        cached: servedFrom === 'memo',
        servedFrom,
        rowCount,
        stdout,
        error,
        compiledQuery: compiledQuery ? String(compiledQuery).trim() : null,
        warehouseSql: warehouseSql ? String(warehouseSql).trim() : null,
        inputs,
        onDemand: Boolean(qDef?.on_demand || qDef?.trigger === 'action'),
      }
    })
  })

  const timelineSpanMs = computed(() => {
    let maxEnd = Number(props.wallTimeMs) || 0
    for (const item of items.value) {
      const end = (item.offsetMs || 0) + (item.durationMs || 0)
      if (end > maxEnd) maxEnd = end
    }
    return Math.max(maxEnd, 1)
  })

  const summary = computed(() => {
    const executed = items.value.filter(i => !i.onDemand || i.status === 'completed' || i.status === 'failed')
    const cached = executed.filter(i => i.cached).length
    const failed = executed.filter(i => i.status === 'failed').length
    const wallMs = Number(props.wallTimeMs) > 0 ? Number(props.wallTimeMs) : timelineSpanMs.value
    return {
      total: executed.length,
      cached,
      failed,
      wallMs: executed.length ? wallMs : 0,
    }
  })

  function formatDuration(ms) {
    const n = Number(ms) || 0
    if (n < 1000) return `${Math.round(n)}ms`
    return `${(n / 1000).toFixed(2)}s`
  }

  function formatRows(count) {
    const n = Number(count) || 0
    return `${n.toLocaleString('en-US')} ${n === 1 ? 'row' : 'rows'}`
  }

  function waterfallBarStyle(item) {
    const span = timelineSpanMs.value
    const leftPct = Math.min(96, Math.max(0, ((item.offsetMs || 0) / span) * 100))
    const rawWidth = ((item.durationMs || 0) / span) * 100
    const widthPct = item.status === 'idle' || item.status === 'pending' ? 0 : Math.min(100 - leftPct, Math.max(2.5, rawWidth))
    return {
      left: `${leftPct}%`,
      width: `${widthPct}%`,
    }
  }

  function waterfallTooltip(item) {
    const start = Math.round(item.offsetMs || 0)
    const end = Math.round((item.offsetMs || 0) + (item.durationMs || 0))
    return `${start}ms → ${end}ms (${formatDuration(item.durationMs)})`
  }

  function toggleExpand(key) {
    expanded.value = {
      ...expanded.value,
      [key]: !expanded.value[key],
    }
  }

  async function copyText(key, text) {
    try {
      await navigator.clipboard?.writeText(text)
      copiedKey.value = key
      clearTimeout(copiedTimer)
      copiedTimer = window.setTimeout(() => {
        if (copiedKey.value === key) copiedKey.value = ''
      }, 1800)
    } catch {
      /* clipboard may be unavailable */
    }
  }

  function buildErrorMarkdown(item) {
    const lines = [
      `## Query Error: \`${item.name}\` (${item.langLabel})`,
      props.appTitle ? `App: ${props.appTitle}` : null,
      '',
      '### Error',
      '```',
      String(item.error || 'Unknown error'),
      '```',
    ].filter(v => v !== null)
    if (item.compiledQuery) {
      const fence = item.langKey === 'python' ? 'python' : item.langKey === 'malloy' ? 'malloy' : 'sql'
      lines.push('', `### Compiled ${item.langLabel}`, `\`\`\`${fence}`, item.compiledQuery, '```')
    }
    if (item.warehouseSql && item.warehouseSql !== item.compiledQuery) {
      lines.push('', '### Warehouse SQL', '```sql', item.warehouseSql, '```')
    }
    return lines.join('\n')
  }

  function copyErrorForAi(item) {
    return copyText(`err:${item.name}`, buildErrorMarkdown(item))
  }

  function onGlobalKeydown(e) {
    if (e.key === 'Escape' && props.open) {
      e.preventDefault()
      emit('close')
    }
  }

  onMounted(() => window.addEventListener('keydown', onGlobalKeydown))
  onBeforeUnmount(() => {
    clearTimeout(copiedTimer)
    window.removeEventListener('keydown', onGlobalKeydown)
  })
</script>

<style scoped>
  .dot-inspector-backdrop {
    position: fixed;
    inset: 0;
    z-index: 9970;
    background: rgba(12, 10, 9, 0.38);
    backdrop-filter: blur(2px);
    display: flex;
    justify-content: flex-end;
    font-family: Inter, system-ui, -apple-system, sans-serif;
  }

  .dot-inspector-drawer {
    width: min(36rem, 94vw);
    height: 100%;
    display: flex;
    flex-direction: column;
    background: hsl(var(--background, 0 0% 100%));
    color: hsl(var(--foreground, 24 10% 10%));
    border-left: 1px solid hsl(var(--border, 24 6% 90%));
    box-shadow: -16px 0 44px rgba(0, 0, 0, 0.16);
    overflow: hidden;
  }

  .dark .dot-inspector-drawer {
    background: #141210;
    color: #f5f5f4;
    border-left-color: rgba(255, 255, 255, 0.1);
    box-shadow: -16px 0 44px rgba(0, 0, 0, 0.55);
  }

  .dot-inspector-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    padding: 0.875rem 1.1rem;
    border-bottom: 1px solid hsl(var(--border, 24 6% 90%));
    flex-shrink: 0;
  }

  .dark .dot-inspector-header {
    border-bottom-color: rgba(255, 255, 255, 0.09);
  }

  .dot-inspector-title-group {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    min-width: 0;
  }

  .dot-inspector-title {
    margin: 0;
    font-size: 0.9rem;
    font-weight: 600;
    line-height: 1.25;
  }

  .dot-inspector-subtitle {
    margin: 0.1rem 0 0;
    font-size: 0.72rem;
    opacity: 0.6;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .dot-inspector-header-actions {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    flex-shrink: 0;
  }

  .dot-inspector-action-btn {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    height: 1.85rem;
    padding: 0 0.6rem;
    border-radius: 0.4rem;
    border: 1px solid hsl(var(--border, 24 6% 90%));
    background: transparent;
    color: inherit;
    font-size: 0.75rem;
    font-weight: 500;
    cursor: pointer;
  }

  .dark .dot-inspector-action-btn {
    border-color: rgba(255, 255, 255, 0.14);
  }

  .dot-inspector-action-btn:hover:not(:disabled) {
    background: hsl(var(--accent, 30 15% 93%));
  }

  .dark .dot-inspector-action-btn:hover:not(:disabled) {
    background: rgba(255, 255, 255, 0.08);
  }

  .dot-inspector-action-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .dot-inspector-close-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 1.85rem;
    height: 1.85rem;
    border-radius: 0.4rem;
    border: none;
    background: transparent;
    color: inherit;
    opacity: 0.7;
    cursor: pointer;
  }

  .dot-inspector-close-btn:hover {
    opacity: 1;
    background: hsl(var(--accent, 30 15% 93%));
  }

  .dark .dot-inspector-close-btn:hover {
    background: rgba(255, 255, 255, 0.08);
  }

  .dot-inspector-summary {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 0.5rem;
    padding: 0.75rem 1.1rem;
    border-bottom: 1px solid hsl(var(--border, 24 6% 90%));
    background: hsl(var(--muted, 30 10% 96%) / 0.55);
    flex-shrink: 0;
  }

  .dark .dot-inspector-summary {
    border-bottom-color: rgba(255, 255, 255, 0.08);
    background: rgba(255, 255, 255, 0.03);
  }

  .dot-inspector-stat {
    display: flex;
    flex-direction: column;
    gap: 0.12rem;
  }

  .dot-inspector-stat-label {
    font-size: 0.68rem;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    opacity: 0.58;
    font-weight: 600;
  }

  .dot-inspector-stat-value {
    font-size: 0.9rem;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }

  .dot-inspector-stat--error .dot-inspector-stat-value {
    color: #dc2626;
  }

  .dark .dot-inspector-stat--error .dot-inspector-stat-value {
    color: #f87171;
  }

  .dot-inspector-body {
    flex: 1;
    overflow-y: auto;
    padding: 0.95rem 1.1rem 1.5rem;
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }

  .dot-inspector-empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0.5rem;
    padding: 3rem 1rem;
    font-size: 0.8125rem;
    opacity: 0.6;
  }

  .dot-inspector-card {
    border-radius: 0.55rem;
    border: 1px solid hsl(var(--border, 24 6% 90%));
    background: hsl(var(--card, 0 0% 100%));
    padding: 0.7rem 0.8rem;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  .dark .dot-inspector-card {
    border-color: rgba(255, 255, 255, 0.09);
    background: rgba(255, 255, 255, 0.025);
  }

  .dot-inspector-card--failed {
    border-color: rgba(239, 68, 68, 0.4);
  }

  .dot-inspector-card-top {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.4rem;
    min-width: 0;
  }

  .dot-inspector-status-dot {
    width: 0.5rem;
    height: 0.5rem;
    border-radius: 9999px;
    flex-shrink: 0;
    background: #a8a29e;
  }

  .dot-inspector-status-dot--completed {
    background: #10b981;
  }

  .dot-inspector-status-dot--failed {
    background: #ef4444;
  }

  .dot-inspector-status-dot--running {
    background: #3b82f6;
    animation: dot-inspector-pulse 1.2s ease-in-out infinite;
  }

  @keyframes dot-inspector-pulse {
    0%,
    100% {
      opacity: 0.45;
    }
    50% {
      opacity: 1;
    }
  }

  .dot-inspector-query-name {
    font-family: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.78rem;
    font-weight: 600;
  }

  .dot-inspector-lang-badge {
    font-size: 0.66rem;
    font-weight: 600;
    padding: 0.08rem 0.4rem;
    border-radius: 0.3rem;
    background: hsl(var(--muted, 30 10% 96%));
    color: hsl(var(--muted-foreground, 24 5% 45%));
  }

  .dark .dot-inspector-lang-badge {
    background: rgba(255, 255, 255, 0.08);
    color: #d6d3d1;
  }

  .dot-inspector-lang-badge--malloy {
    background: rgba(15, 118, 110, 0.12);
    color: #0f766e;
  }

  .dark .dot-inspector-lang-badge--malloy {
    background: rgba(45, 212, 191, 0.14);
    color: #5eead4;
  }

  .dot-inspector-lang-badge--python {
    background: rgba(124, 58, 237, 0.12);
    color: #6d28d9;
  }

  .dark .dot-inspector-lang-badge--python {
    background: rgba(167, 139, 250, 0.14);
    color: #c4b5fd;
  }

  .dot-inspector-lang-badge--sql {
    background: rgba(37, 99, 235, 0.12);
    color: #1d4ed8;
  }

  .dark .dot-inspector-lang-badge--sql {
    background: rgba(96, 165, 250, 0.14);
    color: #93c5fd;
  }

  .dot-inspector-cached-pill {
    display: inline-flex;
    align-items: center;
    gap: 0.2rem;
    font-size: 0.66rem;
    font-weight: 600;
    padding: 0.08rem 0.4rem;
    border-radius: 9999px;
    background: rgba(16, 185, 129, 0.14);
    color: #059669;
  }

  .dark .dot-inspector-cached-pill {
    color: #34d399;
  }

  .dot-inspector-ondemand-pill {
    font-size: 0.65rem;
    padding: 0.08rem 0.4rem;
    border-radius: 9999px;
    border: 1px solid hsl(var(--border, 24 6% 90%));
    opacity: 0.65;
  }

  .dot-inspector-metrics {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    font-size: 0.72rem;
    font-variant-numeric: tabular-nums;
    opacity: 0.72;
  }

  .dot-inspector-ms {
    font-weight: 600;
  }

  .dot-inspector-waterfall {
    position: relative;
    height: 6px;
    border-radius: 9999px;
    background: hsl(var(--muted, 30 10% 96%));
    overflow: hidden;
  }

  .dark .dot-inspector-waterfall {
    background: rgba(255, 255, 255, 0.08);
  }

  .dot-inspector-waterfall-bar {
    position: absolute;
    top: 0;
    bottom: 0;
    border-radius: 9999px;
    background: #2563eb;
    transition: width 0.2s ease;
  }

  .dot-inspector-waterfall-bar--cached {
    background: #10b981;
  }

  .dot-inspector-waterfall-bar--failed {
    background: #ef4444;
  }

  .dot-inspector-waterfall-bar--running {
    background: #3b82f6;
    opacity: 0.7;
  }

  .dot-inspector-inputs {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.35rem;
    font-size: 0.7rem;
  }

  .dot-inspector-inputs-label {
    opacity: 0.55;
  }

  .dot-inspector-input-tag {
    font-family: 'JetBrains Mono', ui-monospace, monospace;
    font-size: 0.68rem;
    padding: 0.06rem 0.38rem;
    border-radius: 0.28rem;
    background: hsl(var(--muted, 30 10% 96%));
    opacity: 0.85;
  }

  .dark .dot-inspector-input-tag {
    background: rgba(255, 255, 255, 0.08);
  }

  .dot-inspector-error-box {
    border-radius: 0.45rem;
    border: 1px solid rgba(239, 68, 68, 0.35);
    background: rgba(239, 68, 68, 0.08);
    overflow: hidden;
  }

  .dot-inspector-error-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    padding: 0.4rem 0.6rem;
    border-bottom: 1px solid rgba(239, 68, 68, 0.2);
  }

  .dot-inspector-error-title {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    font-size: 0.72rem;
    font-weight: 600;
    color: #dc2626;
  }

  .dark .dot-inspector-error-title {
    color: #fca5a5;
  }

  .dot-inspector-copy-ai-btn,
  .dot-inspector-mini-btn {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    padding: 0.18rem 0.48rem;
    border-radius: 0.3rem;
    border: 1px solid hsl(var(--border, 24 6% 90%));
    background: hsl(var(--background, 0 0% 100%));
    color: inherit;
    font-size: 0.68rem;
    font-weight: 500;
    cursor: pointer;
  }

  .dark .dot-inspector-copy-ai-btn,
  .dark .dot-inspector-mini-btn {
    border-color: rgba(255, 255, 255, 0.15);
    background: rgba(255, 255, 255, 0.06);
  }

  .dot-inspector-copy-ai-btn:hover,
  .dot-inspector-mini-btn:hover {
    background: hsl(var(--accent, 30 15% 93%));
  }

  .dark .dot-inspector-copy-ai-btn:hover,
  .dark .dot-inspector-mini-btn:hover {
    background: rgba(255, 255, 255, 0.12);
  }

  .dot-inspector-error-text {
    margin: 0;
    padding: 0.5rem 0.6rem;
    font-family: 'JetBrains Mono', ui-monospace, monospace;
    font-size: 0.72rem;
    line-height: 1.5;
    white-space: pre-wrap;
    word-break: break-word;
    color: #b91c1c;
    max-height: 12rem;
    overflow-y: auto;
  }

  .dark .dot-inspector-error-text {
    color: #fecaca;
  }

  .dot-inspector-stdout,
  .dot-inspector-code-panel {
    border-radius: 0.45rem;
    border: 1px solid hsl(var(--border, 24 6% 90%));
    background: hsl(var(--muted, 30 10% 96%) / 0.55);
    overflow: hidden;
  }

  .dark .dot-inspector-stdout,
  .dark .dot-inspector-code-panel {
    border-color: rgba(255, 255, 255, 0.09);
    background: #0c0a09;
  }

  .dot-inspector-section-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0.32rem 0.55rem;
    border-bottom: 1px solid hsl(var(--border, 24 6% 90%));
  }

  .dark .dot-inspector-section-head {
    border-bottom-color: rgba(255, 255, 255, 0.08);
  }

  .dot-inspector-section-label {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    font-size: 0.68rem;
    font-weight: 600;
    opacity: 0.72;
  }

  .dot-inspector-code-pre {
    margin: 0;
    padding: 0.55rem 0.65rem;
    font-family: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.72rem;
    line-height: 1.5;
    overflow-x: auto;
    max-height: 14rem;
    white-space: pre-wrap;
    word-break: break-word;
  }

  .dot-inspector-code-section {
    display: flex;
    flex-direction: column;
    gap: 0.45rem;
  }

  .dot-inspector-expand-row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
  }

  .dot-inspector-expand-btn {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    padding: 0.2rem 0.45rem;
    border-radius: 0.35rem;
    border: 1px solid hsl(var(--border, 24 6% 90%));
    background: transparent;
    color: inherit;
    font-size: 0.7rem;
    font-weight: 500;
    opacity: 0.8;
    cursor: pointer;
  }

  .dark .dot-inspector-expand-btn {
    border-color: rgba(255, 255, 255, 0.12);
  }

  .dot-inspector-expand-btn:hover {
    opacity: 1;
    background: hsl(var(--accent, 30 15% 93%));
  }

  .dark .dot-inspector-expand-btn:hover {
    background: rgba(255, 255, 255, 0.08);
  }

  @media print {
    .dot-inspector-backdrop {
      display: none !important;
    }
  }
</style>
