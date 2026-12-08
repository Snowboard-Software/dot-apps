<template>
  <section
    class="dot-gallery"
    :class="{ 'dot-gallery--wide': wide, dark }"
    aria-label="Dot Apps"
    data-test="gallery-home"
  >
    <!-- Calm Editorial Header -->
    <header class="dot-gallery-header">
      <div class="dot-gallery-heading">
        <div class="dot-gallery-heading-copy">
          <h1 class="dot-gallery-title">{{ title || 'Dot Apps' }}</h1>
          <p class="dot-gallery-subtitle">
            Declarative SQL, Malloy &amp; Python data apps — zero LLM tokens required.
          </p>
        </div>

        <div class="dot-gallery-search-wrap">
          <input
            v-model="searchQuery"
            type="search"
            class="dot-gallery-search-input"
            placeholder="Search…"
            aria-label="Search gallery"
            data-test="gallery-search"
          />
          <button
            v-if="searchQuery"
            type="button"
            class="dot-gallery-search-clear"
            aria-label="Clear gallery search"
            data-test="gallery-search-clear"
            @click="searchQuery = ''"
          >
            ×
          </button>
        </div>
      </div>

      <!-- Underlined Category Tabs -->
      <div v-if="categories.length" class="dot-gallery-toolbar">
        <div
          class="dot-gallery-tabs"
          role="group"
          aria-label="Filter by category"
          data-test="gallery-category-pills"
        >
          <button
            type="button"
            class="dot-gallery-tab"
            :class="{ 'dot-gallery-tab--active': selectedCategory === 'All' }"
            :aria-pressed="String(selectedCategory === 'All')"
            data-test="gallery-category-all"
            @click="selectedCategory = 'All'"
          >
            All
          </button>

          <button
            v-for="cat in categories"
            :key="cat.name"
            type="button"
            class="dot-gallery-tab"
            :class="{ 'dot-gallery-tab--active': selectedCategory === cat.name }"
            :aria-pressed="String(selectedCategory === cat.name)"
            :data-test="`gallery-category-${slugify(cat.name)}`"
            @click="selectedCategory = cat.name"
          >
            {{ cat.name }}
          </button>
        </div>
      </div>
    </header>

    <!-- Responsive 1/2/3-Column Typographic Card Grid -->
    <div v-if="filteredApps.length" class="dot-gallery-grid" data-test="gallery-grid">
      <a
        v-for="app in filteredApps"
        :key="app.id"
        :href="cardHref(app.id)"
        class="dot-gallery-card"
        :data-test="`gallery-card-${app.id}`"
        @click="onCardClick($event, app.id)"
      >
        <span v-if="categoryLabel(app)" class="dot-gallery-card-category" data-test="gallery-card-category">
          {{ categoryLabel(app) }}
        </span>

        <h2 class="dot-gallery-card-title">{{ app.title || app.id }}</h2>

        <p class="dot-gallery-card-desc">{{ descriptionFor(app) }}</p>

        <span class="dot-gallery-card-meta" data-test="gallery-card-meta">{{ cardMetaFor(app) }}</span>
      </a>
    </div>

    <!-- Empty Filter Result State -->
    <div v-else class="dot-gallery-empty" data-test="gallery-empty">
      <p class="dot-gallery-empty-title">No apps match your filter</p>
      <p class="dot-gallery-empty-hint">Try a different keyword or switch back to all categories.</p>
      <button
        type="button"
        class="dot-gallery-reset-btn"
        data-test="gallery-reset-filters"
        @click="resetFilters"
      >
        Reset filters
      </button>
    </div>
  </section>
</template>

<script setup>
  import { computed, ref, watch } from 'vue'

  const props = defineProps({
    apps: { type: Array, default: () => [] },
    title: { type: String, default: 'Dot Apps' },
    wide: { type: Boolean, default: false },
    dark: { type: Boolean, default: false },
    hrefForApp: {
      type: Function,
      default: id =>
        `/app/${String(id || '')
          .split('/')
          .map(seg => encodeURIComponent(seg))
          .join('/')}`,
    },
  })

  const emit = defineEmits(['select'])

  const searchQuery = ref('')
  const selectedCategory = ref('All')

  function slugify(label) {
    return String(label || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
  }

  function folderOf(app) {
    if (app?.folder) return String(app.folder)
    const p = String(app?.rel_path || app?.path || app?.id || '')
    const parts = p.split('/').filter(Boolean)
    return parts.length > 1 ? parts.slice(0, -1).join('/') : ''
  }

  function categoryLabel(app) {
    const cat = typeof app?.category === 'string' ? app.category.trim() : ''
    if (cat) return cat
    return folderOf(app)
  }

  function normalizeQueryKind(kind) {
    const k = String(kind || '').trim().toLowerCase()
    if (!k) return null
    if (k === 'malloy') return { key: 'malloy', label: 'Malloy' }
    if (k === 'sql' || k === 'raw-sql' || k === 'raw_sql' || k === 'duckdb' || k === 'duckdb-sql' || k === 'sql-duckdb') {
      return { key: 'duckdb-sql', label: 'DuckDB SQL' }
    }
    if (k === 'python' || k === 'py') return { key: 'python', label: 'Python' }
    return {
      key: slugify(k) || k,
      label: k.replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase()),
    }
  }

  function capabilitiesFor(app) {
    const seen = new Set()
    const items = []
    const push = cap => {
      if (!cap || seen.has(cap.key)) return
      seen.add(cap.key)
      items.push(cap)
    }

    const kinds = Array.isArray(app?.query_kinds) ? app.query_kinds : []
    for (const kind of kinds) {
      push(normalizeQueryKind(kind))
    }

    if (app?.has_plotly) {
      push({ key: 'plotly', label: 'Plotly' })
    }
    if (app?.has_markdown) {
      push({ key: 'markdown', label: 'Markdown' })
    }
    if (app?.has_lock) {
      push({ key: 'lockfile', label: 'Lockfile' })
    }
    return items
  }

  function descriptionFor(app) {
    const desc = typeof app?.description === 'string' ? app.description.trim() : ''
    if (desc) return desc
    const caps = capabilitiesFor(app)
      .map(c => c.label)
      .slice(0, 2)
    if (caps.length) {
      return `Interactive ${caps.join(' & ')} analytics app.`
    }
    const folder = folderOf(app)
    if (folder) {
      return `Interactive analytics app in ${folder}.`
    }
    return 'Declarative interactive analytics app powered by Dot Apps.'
  }

  function cardMetaFor(app) {
    const parts = []
    const seen = new Set()

    const kinds = Array.isArray(app?.query_kinds) ? app.query_kinds : []
    for (const kind of kinds) {
      const norm = normalizeQueryKind(kind)
      if (norm && !seen.has(norm.key)) {
        seen.add(norm.key)
        parts.push(norm.label)
      }
    }

    if (app?.has_lock && !seen.has('lockfile')) {
      seen.add('lockfile')
      parts.push('Lockfile')
    }

    const hasQ = typeof app?.query_count === 'number' && Number.isFinite(app.query_count)
    const hasC = typeof app?.chart_count === 'number' && Number.isFinite(app.chart_count)
    if (hasQ) {
      const q = Math.max(0, Math.round(app.query_count))
      if (q > 0 || !hasC) {
        parts.push(`${q} ${q === 1 ? 'query' : 'queries'}`)
      }
    }
    if (hasC && !hasQ) {
      const c = Math.max(0, Math.round(app.chart_count))
      parts.push(`${c} ${c === 1 ? 'chart' : 'charts'}`)
    }

    if (parts.length) return parts.join(' · ')
    return app?.rel_path || app?.id || ''
  }

  const categories = computed(() => {
    const counts = new Map()
    for (const app of props.apps) {
      const cat = typeof app?.category === 'string' ? app.category.trim() : ''
      if (!cat) continue
      counts.set(cat, (counts.get(cat) || 0) + 1)
    }
    return [...counts.entries()].map(([name, count]) => ({ name, count }))
  })

  // If the selected category disappears after a hot-reload refresh, return to All
  watch(categories, next => {
    if (selectedCategory.value !== 'All' && !next.some(c => c.name === selectedCategory.value)) {
      selectedCategory.value = 'All'
    }
  })

  const filteredApps = computed(() => {
    const q = searchQuery.value.trim().toLowerCase()
    const cat = selectedCategory.value

    return props.apps.filter(app => {
      if (cat !== 'All') {
        const appCat = typeof app?.category === 'string' ? app.category.trim() : ''
        if (appCat !== cat) return false
      }
      if (!q) return true
      const capText = capabilitiesFor(app)
        .map(c => c.label)
        .join(' ')
      const hay = [
        app?.title || '',
        app?.id || '',
        app?.description || '',
        app?.category || '',
        app?.folder || '',
        app?.rel_path || '',
        capText,
      ]
        .join(' ')
        .toLowerCase()
      return hay.includes(q)
    })
  })

  function cardHref(id) {
    return typeof props.hrefForApp === 'function' ? props.hrefForApp(id) : `/app/${encodeURIComponent(id)}`
  }

  function onCardClick(event, id) {
    // Allow Cmd/Ctrl/Shift/Alt/middle-click to open natively in a new tab/window
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      return
    }
    event.preventDefault()
    emit('select', id)
  }

  function resetFilters() {
    searchQuery.value = ''
    selectedCategory.value = 'All'
  }
</script>

<style scoped>
  .dot-gallery {
    width: 100%;
    max-width: 1080px;
    margin: 0 auto;
    padding: 2.5rem 2rem 3.5rem;
    color: hsl(var(--foreground, 24 10% 10%));
    transition: max-width 0.16s ease;
  }

  .dot-gallery--wide {
    max-width: 100%;
  }

  /* ── Header ── */
  .dot-gallery-header {
    display: flex;
    flex-direction: column;
    gap: 1.5rem;
    margin-bottom: 1.75rem;
  }

  .dot-gallery-heading {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: 1rem;
    flex-wrap: wrap;
  }

  .dot-gallery-heading-copy {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
  }

  .dot-gallery-title {
    margin: 0;
    font-size: 1.5rem;
    font-weight: 600;
    letter-spacing: -0.02em;
    line-height: 1.25;
    color: hsl(var(--foreground, 24 10% 10%));
  }

  .dot-gallery.dark .dot-gallery-title {
    color: #fafaf9;
  }

  .dot-gallery-subtitle {
    margin: 0;
    font-size: 0.875rem;
    line-height: 1.5;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
  }

  .dot-gallery.dark .dot-gallery-subtitle {
    color: #a8a29e;
  }

  /* ── Single-Row Filter Bar ── */
  .dot-gallery-toolbar {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: 1rem;
    flex-wrap: wrap;
    border-bottom: 1px solid hsl(var(--border, 20 5.9% 90%));
    padding-bottom: 0;
  }

  .dot-gallery.dark .dot-gallery-toolbar {
    border-bottom-color: rgba(255, 255, 255, 0.1);
  }

  .dot-gallery-tabs {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 1.25rem;
    margin-bottom: -1px;
  }

  .dot-gallery-tab {
    position: relative;
    padding: 0.4rem 0 0.65rem;
    border: none;
    border-bottom: 1.5px solid transparent;
    background: transparent;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    font-size: 0.8125rem;
    font-weight: 450;
    cursor: pointer;
    transition: color 0.14s ease, border-color 0.14s ease;
    white-space: nowrap;
  }

  .dot-gallery-tab:hover {
    color: hsl(var(--foreground, 24 10% 10%));
  }

  .dot-gallery-tab:focus-visible {
    outline: none;
    color: hsl(var(--foreground, 24 10% 10%));
    border-bottom-color: hsl(var(--foreground, 24 10% 10%) / 0.45);
  }

  .dot-gallery-tab--active {
    color: hsl(var(--foreground, 24 10% 10%));
    font-weight: 550;
    border-bottom-color: hsl(var(--foreground, 24 10% 10%));
  }

  .dot-gallery.dark .dot-gallery-tab {
    color: #a8a29e;
  }

  .dot-gallery.dark .dot-gallery-tab:hover {
    color: #fafaf9;
  }

  .dot-gallery.dark .dot-gallery-tab--active {
    color: #fafaf9;
    border-bottom-color: #fafaf9;
  }

  /* ── Minimal Hairline Search ── */
  .dot-gallery-search-wrap {
    position: relative;
    width: 14rem;
    flex-shrink: 0;
    margin-left: auto;
    padding-bottom: 0.45rem;
  }

  .dot-gallery-search-input {
    width: 100%;
    height: 1.95rem;
    padding: 0 1.6rem 0 0.6rem;
    border-radius: 0.375rem;
    border: 1px solid hsl(var(--border, 20 5.9% 90%));
    background: transparent;
    color: inherit;
    font-size: 0.8rem;
    outline: none;
    transition: border-color 0.14s ease;
  }

  .dot-gallery-search-input::placeholder {
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    opacity: 0.75;
  }

  .dot-gallery-search-input:focus {
    border-color: hsl(var(--foreground, 24 10% 10%) / 0.38);
  }

  .dot-gallery.dark .dot-gallery-search-input {
    border-color: rgba(255, 255, 255, 0.12);
    color: #f5f5f4;
  }

  .dot-gallery.dark .dot-gallery-search-input:focus {
    border-color: rgba(255, 255, 255, 0.32);
  }

  .dot-gallery-search-clear {
    position: absolute;
    right: 0.3rem;
    top: calc(50% - 0.225rem);
    transform: translateY(-50%);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 1.35rem;
    height: 1.35rem;
    border: none;
    border-radius: 0.25rem;
    background: transparent;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    font-size: 0.95rem;
    line-height: 1;
    cursor: pointer;
  }

  .dot-gallery-search-clear:hover {
    color: hsl(var(--foreground, 24 10% 10%));
  }

  .dot-gallery.dark .dot-gallery-search-clear:hover {
    color: #fafaf9;
  }

  /* ── Responsive 1/2/3-Column Card Grid ── */
  .dot-gallery-grid {
    display: grid;
    grid-template-columns: 1fr;
    gap: 1rem;
  }

  @media (min-width: 640px) {
    .dot-gallery-grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }

  @media (min-width: 1024px) {
    .dot-gallery-grid {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
  }

  /* ── Editorial Card ── */
  .dot-gallery-card {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    min-width: 0;
    padding: 20px 22px;
    border-radius: 0.5rem;
    border: 1px solid hsl(var(--border, 20 5.9% 90%));
    background: hsl(var(--card, 0 0% 100%));
    color: inherit;
    text-decoration: none;
    transition: border-color 0.14s ease, background 0.14s ease;
  }

  .dot-gallery-card:hover {
    border-color: hsl(var(--foreground, 24 10% 10%) / 0.24);
    background: hsl(var(--muted, 60 4.8% 95.9%) / 0.38);
  }

  .dot-gallery-card:focus-visible {
    outline: none;
    box-shadow: 0 0 0 2px hsl(var(--foreground, 24 10% 10%) / 0.22);
  }

  .dot-gallery.dark .dot-gallery-card {
    border-color: rgba(255, 255, 255, 0.1);
    background: #171513;
  }

  .dot-gallery.dark .dot-gallery-card:hover {
    border-color: rgba(255, 255, 255, 0.22);
    background: #1e1b18;
  }

  .dot-gallery-card-category {
    font-size: 0.75rem;
    font-weight: 450;
    line-height: 1.3;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .dot-gallery.dark .dot-gallery-card-category {
    color: #a8a29e;
  }

  .dot-gallery-card-title {
    margin: 0;
    font-size: 1rem;
    font-weight: 560;
    letter-spacing: -0.012em;
    line-height: 1.35;
    color: hsl(var(--foreground, 24 10% 10%));
  }

  .dot-gallery.dark .dot-gallery-card-title {
    color: #fafaf9;
  }

  .dot-gallery-card-desc {
    margin: 0;
    font-size: 0.84375rem;
    line-height: 1.52;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  .dot-gallery.dark .dot-gallery-card-desc {
    color: #a8a29e;
  }

  .dot-gallery-card-meta {
    margin-top: auto;
    padding-top: 0.75rem;
    font-size: 0.75rem;
    line-height: 1.3;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    opacity: 0.85;
    font-variant-numeric: tabular-nums;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .dot-gallery.dark .dot-gallery-card-meta {
    color: #a8a29e;
  }

  /* ── Empty State ── */
  .dot-gallery-empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0.4rem;
    padding: 3.5rem 1.5rem;
    border-radius: 0.5rem;
    border: 1px dashed hsl(var(--border, 20 5.9% 90%));
    text-align: center;
  }

  .dot-gallery.dark .dot-gallery-empty {
    border-color: rgba(255, 255, 255, 0.14);
  }

  .dot-gallery-empty-title {
    margin: 0;
    font-size: 0.92rem;
    font-weight: 560;
  }

  .dot-gallery-empty-hint {
    margin: 0;
    font-size: 0.8125rem;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
  }

  .dot-gallery-reset-btn {
    margin-top: 0.65rem;
    height: 1.9rem;
    padding: 0 0.75rem;
    border-radius: 0.375rem;
    border: 1px solid hsl(var(--border, 20 5.9% 90%));
    background: transparent;
    color: inherit;
    font-size: 0.78rem;
    font-weight: 500;
    cursor: pointer;
  }

  .dot-gallery-reset-btn:hover {
    background: hsl(var(--accent, 60 4.8% 95.9%));
  }

  .dot-gallery.dark .dot-gallery-reset-btn {
    border-color: rgba(255, 255, 255, 0.16);
  }

  .dot-gallery.dark .dot-gallery-reset-btn:hover {
    background: rgba(255, 255, 255, 0.06);
  }

  @media (max-width: 640px) {
    .dot-gallery {
      padding: 1.5rem 1rem 2.5rem;
    }

    .dot-gallery-title {
      font-size: 1.35rem;
    }

    .dot-gallery-search-wrap {
      width: 100%;
      margin-left: 0;
    }
  }
</style>
