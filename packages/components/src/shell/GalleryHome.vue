<template>
  <section
    class="dot-gallery"
    :class="{ 'dot-gallery--wide': wide, dark }"
    aria-label="Dot Apps Gallery"
    data-test="gallery-home"
  >
    <!-- Editorial Hero Header -->
    <header class="dot-gallery-hero">
      <div class="dot-gallery-hero-top">
        <div class="dot-gallery-hero-copy">
          <div class="dot-gallery-title-row">
            <h1 class="dot-gallery-title">{{ title || 'Dot Apps Gallery' }}</h1>
            <span class="dot-gallery-count-pill" data-test="gallery-count">
              {{ filteredApps.length === apps.length ? `${apps.length} ${apps.length === 1 ? 'app' : 'apps'}` : `${filteredApps.length} of ${apps.length}` }}
            </span>
          </div>
          <p class="dot-gallery-subtitle">
            Declarative SQL, Malloy &amp; Python data apps — zero LLM tokens required.
          </p>
        </div>

        <!-- Live Search Input -->
        <div class="dot-gallery-search-wrap">
          <Icon icon="lucide:search" class="dot-gallery-search-icon h-4 w-4" aria-hidden="true" />
          <input
            v-model="searchQuery"
            type="search"
            class="dot-gallery-search-input"
            placeholder="Search gallery..."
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
            <Icon icon="lucide:x" class="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <!-- Category Filter Pills -->
      <div
        v-if="categories.length"
        class="dot-gallery-categories"
        role="group"
        aria-label="Filter by category"
        data-test="gallery-category-pills"
      >
        <button
          type="button"
          class="dot-gallery-cat-pill"
          :class="{ 'dot-gallery-cat-pill--active': selectedCategory === 'All' }"
          :aria-pressed="String(selectedCategory === 'All')"
          data-test="gallery-category-all"
          @click="selectedCategory = 'All'"
        >
          <span>All</span>
          <span class="dot-gallery-cat-count">{{ apps.length }}</span>
        </button>

        <button
          v-for="cat in categories"
          :key="cat.name"
          type="button"
          class="dot-gallery-cat-pill"
          :class="{ 'dot-gallery-cat-pill--active': selectedCategory === cat.name }"
          :aria-pressed="String(selectedCategory === cat.name)"
          :data-test="`gallery-category-${slugify(cat.name)}`"
          @click="selectedCategory = cat.name"
        >
          <span>{{ cat.name }}</span>
          <span class="dot-gallery-cat-count">{{ cat.count }}</span>
        </button>
      </div>
    </header>

    <!-- Responsive 1/2/3-Column Card Grid -->
    <div v-if="filteredApps.length" class="dot-gallery-grid" data-test="gallery-grid">
      <a
        v-for="app in filteredApps"
        :key="app.id"
        :href="cardHref(app.id)"
        class="dot-gallery-card"
        :style="{ '--gallery-accent': accentColor(app) }"
        :data-test="`gallery-card-${app.id}`"
        @click="onCardClick($event, app.id)"
      >
        <div class="dot-gallery-card-accent" aria-hidden="true" />

        <div class="dot-gallery-card-body">
          <div v-if="categoryLabel(app)" class="dot-gallery-card-eyebrow">
            <span class="dot-gallery-card-dot" aria-hidden="true" />
            <span class="dot-gallery-card-category" data-test="gallery-card-category">{{ categoryLabel(app) }}</span>
          </div>

          <h2 class="dot-gallery-card-title">{{ app.title || app.id }}</h2>

          <p class="dot-gallery-card-desc">{{ descriptionFor(app) }}</p>

          <div
            v-if="capabilitiesFor(app).length"
            class="dot-gallery-card-caps"
            data-test="gallery-card-caps"
            aria-label="App capabilities"
          >
            <span
              v-for="cap in capabilitiesFor(app)"
              :key="cap.key"
              class="dot-gallery-cap-pill"
              :class="`dot-gallery-cap-pill--${cap.tone}`"
              :data-cap="cap.key"
            >
              <Icon v-if="cap.key === 'lockfile'" icon="lucide:lock" class="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
              <span>{{ cap.label }}</span>
            </span>
          </div>
        </div>

        <footer class="dot-gallery-card-footer">
          <span class="dot-gallery-card-meta" data-test="gallery-card-meta">{{ footerMetaFor(app) }}</span>
          <span class="dot-gallery-card-open">
            <span>Open</span>
            <span class="dot-gallery-card-arrow" aria-hidden="true">→</span>
          </span>
        </footer>
      </a>
    </div>

    <!-- Empty Filter Result State -->
    <div v-else class="dot-gallery-empty" data-test="gallery-empty">
      <p class="dot-gallery-empty-title">No apps match your filter</p>
      <p class="dot-gallery-empty-hint">
        Try a different keyword or switch back to all categories.
      </p>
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
  import { Icon } from '@iconify/vue'

  const DEFAULT_ACCENT = '#0F766E'

  const props = defineProps({
    apps: { type: Array, default: () => [] },
    title: { type: String, default: 'Dot Apps Gallery' },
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

  function accentColor(app) {
    const raw = typeof app?.theme_color === 'string' ? app.theme_color.trim() : ''
    return raw || DEFAULT_ACCENT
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
    if (k === 'malloy') return { key: 'malloy', label: 'Malloy', tone: 'malloy' }
    if (k === 'sql' || k === 'raw-sql' || k === 'raw_sql' || k === 'duckdb' || k === 'duckdb-sql' || k === 'sql-duckdb') {
      return { key: 'duckdb-sql', label: 'DuckDB SQL', tone: 'sql' }
    }
    if (k === 'python' || k === 'py') return { key: 'python', label: 'Python', tone: 'python' }
    return {
      key: slugify(k) || k,
      label: k.replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase()),
      tone: 'neutral',
    }
  }

  function capabilitiesFor(app) {
    const seen = new Set()
    const pills = []
    const push = cap => {
      if (!cap || seen.has(cap.key)) return
      seen.add(cap.key)
      pills.push(cap)
    }

    const kinds = Array.isArray(app?.query_kinds) ? app.query_kinds : []
    for (const kind of kinds) {
      push(normalizeQueryKind(kind))
    }

    if (app?.has_plotly) {
      push({ key: 'plotly', label: 'Plotly', tone: 'plotly' })
    }
    if (app?.has_markdown) {
      push({ key: 'markdown', label: 'Markdown', tone: 'markdown' })
    }
    if (app?.has_lock) {
      push({ key: 'lockfile', label: 'Lockfile', tone: 'lock' })
    }
    return pills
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

  function footerMetaFor(app) {
    const hasQ = typeof app?.query_count === 'number' && Number.isFinite(app.query_count)
    const hasC = typeof app?.chart_count === 'number' && Number.isFinite(app.chart_count)
    const parts = []
    if (hasQ) {
      const q = Math.max(0, Math.round(app.query_count))
      if (q > 0 || !hasC) {
        parts.push(`${q} ${q === 1 ? 'query' : 'queries'}`)
      }
    }
    if (hasC) {
      const c = Math.max(0, Math.round(app.chart_count))
      if (c > 0 || !hasQ) {
        parts.push(`${c} ${c === 1 ? 'chart' : 'charts'}`)
      }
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
    max-width: 1120px;
    margin: 0 auto;
    padding: 2.25rem 2rem 3.5rem;
    color: hsl(var(--foreground, 24 10% 10%));
    transition: max-width 0.16s ease;
  }

  .dot-gallery--wide {
    max-width: 100%;
  }

  /* ── Hero Header ── */
  .dot-gallery-hero {
    display: flex;
    flex-direction: column;
    gap: 1.25rem;
    margin-bottom: 1.85rem;
    padding-bottom: 1.5rem;
    border-bottom: 1px solid hsl(var(--border, 20 5.9% 90%));
  }

  .dot-gallery.dark .dot-gallery-hero {
    border-bottom-color: rgba(255, 255, 255, 0.1);
  }

  .dot-gallery-hero-top {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: 1.25rem;
    flex-wrap: wrap;
  }

  .dot-gallery-hero-copy {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    min-width: 0;
  }

  .dot-gallery-title-row {
    display: flex;
    align-items: center;
    gap: 0.65rem;
    flex-wrap: wrap;
  }

  .dot-gallery-title {
    margin: 0;
    font-size: 1.75rem;
    font-weight: 700;
    letter-spacing: -0.025em;
    line-height: 1.2;
    color: hsl(var(--foreground, 24 10% 10%));
  }

  .dot-gallery.dark .dot-gallery-title {
    color: #fafaf9;
  }

  .dot-gallery-count-pill {
    display: inline-flex;
    align-items: center;
    padding: 0.18rem 0.58rem;
    border-radius: 9999px;
    border: 1px solid hsl(var(--border, 20 5.9% 90%));
    background: hsl(var(--muted, 60 4.8% 95.9%));
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    font-size: 0.72rem;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .dot-gallery.dark .dot-gallery-count-pill {
    border-color: rgba(255, 255, 255, 0.12);
    background: rgba(255, 255, 255, 0.06);
    color: #a8a29e;
  }

  .dot-gallery-subtitle {
    margin: 0;
    font-size: 0.9375rem;
    line-height: 1.5;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
  }

  .dot-gallery.dark .dot-gallery-subtitle {
    color: #a8a29e;
  }

  /* ── Search ── */
  .dot-gallery-search-wrap {
    position: relative;
    width: 100%;
    max-width: 19rem;
    flex-shrink: 0;
  }

  .dot-gallery-search-icon {
    position: absolute;
    left: 0.75rem;
    top: 50%;
    transform: translateY(-50%);
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    pointer-events: none;
  }

  .dot-gallery-search-input {
    width: 100%;
    height: 2.35rem;
    padding: 0 2rem 0 2.25rem;
    border-radius: 0.55rem;
    border: 1px solid hsl(var(--border, 20 5.9% 90%));
    background: hsl(var(--background, 0 0% 100%));
    color: inherit;
    font-size: 0.84rem;
    outline: none;
    transition: border-color 0.14s ease, box-shadow 0.14s ease;
  }

  .dot-gallery-search-input::placeholder {
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    opacity: 0.8;
  }

  .dot-gallery-search-input:focus {
    border-color: hsl(var(--foreground, 24 10% 10%) / 0.4);
    box-shadow: 0 0 0 3px hsl(var(--foreground, 24 10% 10%) / 0.07);
  }

  .dot-gallery.dark .dot-gallery-search-input {
    border-color: rgba(255, 255, 255, 0.13);
    background: rgba(255, 255, 255, 0.04);
    color: #f5f5f4;
  }

  .dot-gallery.dark .dot-gallery-search-input:focus {
    border-color: rgba(255, 255, 255, 0.34);
    box-shadow: 0 0 0 3px rgba(255, 255, 255, 0.08);
  }

  .dot-gallery-search-clear {
    position: absolute;
    right: 0.45rem;
    top: 50%;
    transform: translateY(-50%);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 1.5rem;
    height: 1.5rem;
    border: none;
    border-radius: 0.35rem;
    background: transparent;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    cursor: pointer;
  }

  .dot-gallery-search-clear:hover {
    background: hsl(var(--accent, 60 4.8% 95.9%));
    color: hsl(var(--foreground, 24 10% 10%));
  }

  /* ── Category Pills ── */
  .dot-gallery-categories {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.45rem;
  }

  .dot-gallery-cat-pill {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    height: 1.9rem;
    padding: 0 0.72rem;
    border-radius: 9999px;
    border: 1px solid hsl(var(--border, 20 5.9% 90%));
    background: transparent;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    font-size: 0.775rem;
    font-weight: 500;
    cursor: pointer;
    transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
  }

  .dot-gallery-cat-pill:hover {
    background: hsl(var(--accent, 60 4.8% 95.9%));
    color: hsl(var(--foreground, 24 10% 10%));
  }

  .dot-gallery-cat-pill:focus-visible {
    outline: none;
    box-shadow: 0 0 0 2px hsl(var(--foreground, 24 10% 10%) / 0.25);
  }

  .dot-gallery-cat-pill--active {
    border-color: hsl(var(--foreground, 24 10% 10%));
    background: hsl(var(--foreground, 24 10% 10%));
    color: hsl(var(--background, 0 0% 100%));
    font-weight: 600;
  }

  .dot-gallery-cat-pill--active:hover {
    background: hsl(var(--foreground, 24 10% 10%) / 0.9);
    color: hsl(var(--background, 0 0% 100%));
  }

  .dot-gallery.dark .dot-gallery-cat-pill {
    border-color: rgba(255, 255, 255, 0.12);
    color: #a8a29e;
  }

  .dot-gallery.dark .dot-gallery-cat-pill:hover {
    background: rgba(255, 255, 255, 0.08);
    color: #f5f5f4;
  }

  .dot-gallery.dark .dot-gallery-cat-pill--active {
    border-color: #f5f5f4;
    background: #f5f5f4;
    color: #171412;
  }

  .dot-gallery-cat-count {
    font-size: 0.68rem;
    font-variant-numeric: tabular-nums;
    opacity: 0.65;
  }

  /* ── Responsive 1/2/3-Column Card Grid ── */
  .dot-gallery-grid {
    display: grid;
    grid-template-columns: 1fr;
    gap: 1.15rem;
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

  /* ── Card ── */
  .dot-gallery-card {
    --gallery-accent: #0f766e;
    position: relative;
    display: flex;
    flex-direction: column;
    min-width: 0;
    border-radius: 0.75rem;
    border: 1px solid hsl(var(--border, 20 5.9% 90%));
    background: hsl(var(--card, 0 0% 100%));
    color: inherit;
    text-decoration: none;
    overflow: hidden;
    box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
    transition: transform 0.16s ease, box-shadow 0.16s ease, border-color 0.16s ease;
  }

  .dot-gallery-card:hover {
    transform: translateY(-2px);
    border-color: color-mix(in srgb, var(--gallery-accent) 45%, hsl(var(--border, 20 5.9% 90%)));
    box-shadow: 0 10px 26px -10px rgba(15, 23, 42, 0.14);
  }

  .dot-gallery-card:focus-visible {
    outline: none;
    box-shadow: 0 0 0 2px var(--gallery-accent);
  }

  .dot-gallery.dark .dot-gallery-card {
    border-color: rgba(255, 255, 255, 0.1);
    background: #1a1816;
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.35);
  }

  .dot-gallery.dark .dot-gallery-card:hover {
    border-color: color-mix(in srgb, var(--gallery-accent) 55%, rgba(255, 255, 255, 0.18));
    box-shadow: 0 14px 30px -10px rgba(0, 0, 0, 0.6);
  }

  @media (prefers-reduced-motion: reduce) {
    .dot-gallery-card,
    .dot-gallery-card-arrow {
      transition: none !important;
    }
    .dot-gallery-card:hover {
      transform: none;
    }
  }

  .dot-gallery-card-accent {
    height: 3.5px;
    width: 100%;
    flex-shrink: 0;
    background: var(--gallery-accent);
    opacity: 0.92;
  }

  .dot-gallery-card-body {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 0.55rem;
    padding: 1.05rem 1.2rem 1rem;
  }

  .dot-gallery-card-eyebrow {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    min-width: 0;
  }

  .dot-gallery-card-dot {
    width: 0.42rem;
    height: 0.42rem;
    border-radius: 9999px;
    flex-shrink: 0;
    background: var(--gallery-accent);
  }

  .dot-gallery-card-category {
    font-size: 0.6875rem;
    font-weight: 600;
    letter-spacing: 0.03em;
    text-transform: uppercase;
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
    font-weight: 650;
    letter-spacing: -0.012em;
    line-height: 1.32;
    color: hsl(var(--foreground, 24 10% 10%));
  }

  .dot-gallery.dark .dot-gallery-card-title {
    color: #fafaf9;
  }

  .dot-gallery-card-desc {
    margin: 0;
    font-size: 0.8125rem;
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

  /* ── Capability Pills ── */
  .dot-gallery-card-caps {
    display: flex;
    flex-wrap: wrap;
    gap: 0.35rem;
    margin-top: 0.25rem;
  }

  .dot-gallery-cap-pill {
    display: inline-flex;
    align-items: center;
    gap: 0.24rem;
    padding: 0.14rem 0.48rem;
    border-radius: 9999px;
    font-size: 0.68rem;
    font-weight: 600;
    line-height: 1.35;
    border: 1px solid transparent;
  }

  .dot-gallery-cap-pill--malloy {
    background: rgba(15, 118, 110, 0.1);
    color: #0f766e;
    border-color: rgba(15, 118, 110, 0.2);
  }

  .dot-gallery-cap-pill--sql {
    background: rgba(37, 99, 235, 0.09);
    color: #1d4ed8;
    border-color: rgba(37, 99, 235, 0.18);
  }

  .dot-gallery-cap-pill--python {
    background: rgba(217, 119, 6, 0.11);
    color: #b45309;
    border-color: rgba(217, 119, 6, 0.22);
  }

  .dot-gallery-cap-pill--plotly {
    background: rgba(124, 58, 237, 0.09);
    color: #6d28d9;
    border-color: rgba(124, 58, 237, 0.18);
  }

  .dot-gallery-cap-pill--markdown {
    background: hsl(var(--muted, 60 4.8% 95.9%));
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    border-color: hsl(var(--border, 20 5.9% 90%));
  }

  .dot-gallery-cap-pill--lock {
    background: rgba(5, 150, 105, 0.1);
    color: #047857;
    border-color: rgba(5, 150, 105, 0.22);
  }

  .dot-gallery-cap-pill--neutral {
    background: hsl(var(--muted, 60 4.8% 95.9%));
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    border-color: hsl(var(--border, 20 5.9% 90%));
  }

  .dot-gallery.dark .dot-gallery-cap-pill--malloy {
    background: rgba(45, 212, 191, 0.13);
    color: #5eead4;
    border-color: rgba(45, 212, 191, 0.22);
  }

  .dot-gallery.dark .dot-gallery-cap-pill--sql {
    background: rgba(96, 165, 250, 0.13);
    color: #93c5fd;
    border-color: rgba(96, 165, 250, 0.22);
  }

  .dot-gallery.dark .dot-gallery-cap-pill--python {
    background: rgba(251, 191, 36, 0.13);
    color: #fcd34d;
    border-color: rgba(251, 191, 36, 0.22);
  }

  .dot-gallery.dark .dot-gallery-cap-pill--plotly {
    background: rgba(167, 139, 250, 0.14);
    color: #c4b5fd;
    border-color: rgba(167, 139, 250, 0.24);
  }

  .dot-gallery.dark .dot-gallery-cap-pill--markdown,
  .dot-gallery.dark .dot-gallery-cap-pill--neutral {
    background: rgba(255, 255, 255, 0.06);
    color: #d6d3d1;
    border-color: rgba(255, 255, 255, 0.11);
  }

  .dot-gallery.dark .dot-gallery-cap-pill--lock {
    background: rgba(52, 211, 153, 0.13);
    color: #6ee7b7;
    border-color: rgba(52, 211, 153, 0.24);
  }

  /* ── Card Footer ── */
  .dot-gallery-card-footer {
    margin-top: auto;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    padding: 0.72rem 1.2rem;
    border-top: 1px solid hsl(var(--border, 20 5.9% 90%) / 0.7);
    background: hsl(var(--muted, 60 4.8% 95.9%) / 0.3);
    font-size: 0.74rem;
  }

  .dot-gallery.dark .dot-gallery-card-footer {
    border-top-color: rgba(255, 255, 255, 0.08);
    background: rgba(255, 255, 255, 0.02);
  }

  .dot-gallery-card-meta {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
    font-variant-numeric: tabular-nums;
  }

  .dot-gallery.dark .dot-gallery-card-meta {
    color: #a8a29e;
  }

  .dot-gallery-card-open {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    flex-shrink: 0;
    font-weight: 600;
    color: hsl(var(--foreground, 24 10% 10%));
  }

  .dot-gallery.dark .dot-gallery-card-open {
    color: #f5f5f4;
  }

  .dot-gallery-card-arrow {
    display: inline-block;
    transition: transform 0.16s ease;
  }

  .dot-gallery-card:hover .dot-gallery-card-arrow,
  .dot-gallery-card:focus-visible .dot-gallery-card-arrow {
    transform: translateX(3px);
  }

  /* ── Empty State ── */
  .dot-gallery-empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0.45rem;
    padding: 3.5rem 1.5rem;
    border-radius: 0.75rem;
    border: 1px dashed hsl(var(--border, 20 5.9% 90%));
    text-align: center;
  }

  .dot-gallery.dark .dot-gallery-empty {
    border-color: rgba(255, 255, 255, 0.14);
  }

  .dot-gallery-empty-title {
    margin: 0;
    font-size: 0.95rem;
    font-weight: 600;
  }

  .dot-gallery-empty-hint {
    margin: 0;
    font-size: 0.82rem;
    color: hsl(var(--muted-foreground, 25 5.3% 44.7%));
  }

  .dot-gallery-reset-btn {
    margin-top: 0.65rem;
    height: 2rem;
    padding: 0 0.85rem;
    border-radius: 0.45rem;
    border: 1px solid hsl(var(--border, 20 5.9% 90%));
    background: hsl(var(--background, 0 0% 100%));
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
    background: rgba(255, 255, 255, 0.05);
  }

  @media (max-width: 640px) {
    .dot-gallery {
      padding: 1.5rem 1rem 2.5rem;
    }

    .dot-gallery-title {
      font-size: 1.4rem;
    }

    .dot-gallery-search-wrap {
      max-width: none;
    }
  }
</style>
