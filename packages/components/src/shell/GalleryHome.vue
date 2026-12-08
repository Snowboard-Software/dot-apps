<template>
  <section class="dot-gallery" :class="{ dark }" aria-label="Dot Apps" data-test="gallery-home">
    <header class="dot-gallery-header">
      <div class="dot-gallery-heading-copy">
        <h1 class="dot-gallery-title">{{ title || 'Dot Apps' }}</h1>
        <p class="dot-gallery-subtitle">
          Declarative SQL, Malloy &amp; Python data apps.
        </p>
      </div>

      <div v-if="apps.length > 1" class="dot-gallery-search-wrap">
        <input
          v-model="searchQuery"
          type="search"
          class="dot-gallery-search-input"
          placeholder="Search…"
          aria-label="Search apps"
          data-test="gallery-search"
        />
        <button
          v-if="searchQuery"
          type="button"
          class="dot-gallery-search-clear"
          aria-label="Clear search"
          data-test="gallery-search-clear"
          @click="searchQuery = ''"
        >
          ×
        </button>
      </div>
    </header>

    <div v-if="filteredApps.length" class="dot-gallery-grid" data-test="gallery-grid">
      <a
        v-for="app in filteredApps"
        :key="app.id"
        :href="cardHref(app.id)"
        class="dot-gallery-card"
        :data-test="`gallery-card-${app.id}`"
        @click="onCardClick($event, app.id)"
      >
        <h2 class="dot-gallery-card-title">{{ app.title || app.id }}</h2>
        <p class="dot-gallery-card-desc">{{ descriptionFor(app) }}</p>
        <span class="dot-gallery-card-meta" data-test="gallery-card-meta">{{ cardMetaFor(app) }}</span>
      </a>
    </div>

    <div v-else class="dot-gallery-empty" data-test="gallery-empty">
      <p class="dot-gallery-empty-title">No matching apps</p>
      <button
        type="button"
        class="dot-gallery-reset-btn"
        data-test="gallery-reset-filters"
        @click="searchQuery = ''"
      >
        Clear search
      </button>
    </div>
  </section>
</template>

<script setup>
  import { computed, ref } from 'vue'

  const props = defineProps({
    apps: { type: Array, default: () => [] },
    title: { type: String, default: 'Dot Apps' },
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

  function folderOf(app) {
    if (app?.folder) return String(app.folder)
    const p = String(app?.rel_path || app?.path || app?.id || '')
    const parts = p.split('/').filter(Boolean)
    return parts.length > 1 ? parts.slice(0, -1).join('/') : ''
  }

  function normalizeQueryKind(kind) {
    const k = String(kind || '').trim().toLowerCase()
    if (!k) return null
    if (k === 'malloy') return { key: 'malloy', label: 'Malloy' }
    if (k === 'sql_request' || k === 'sql-request') return { key: 'dot-cloud', label: 'SQL' }
    if (k === 'sql' || k === 'raw-sql' || k === 'raw_sql' || k === 'duckdb' || k === 'duckdb-sql' || k === 'sql-duckdb') {
      return { key: 'sql', label: 'SQL' }
    }
    if (k === 'python' || k === 'py') return { key: 'python', label: 'Python' }
    return {
      key: k,
      label: k.replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase()),
    }
  }

  function descriptionFor(app) {
    const desc = typeof app?.description === 'string' ? app.description.trim() : ''
    if (desc) return desc
    const folder = folderOf(app)
    if (folder) return `Analytics app in ${folder}.`
    return 'Interactive data app.'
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
    if (hasQ && app.query_count > 0) {
      const q = Math.round(app.query_count)
      parts.push(`${q} ${q === 1 ? 'query' : 'queries'}`)
    }

    if (parts.length) return parts.join(' · ')
    return app?.rel_path || app?.id || ''
  }

  const filteredApps = computed(() => {
    const q = searchQuery.value.trim().toLowerCase()
    if (!q) return props.apps
    return props.apps.filter(app => {
      const hay = [
        app?.title || '',
        app?.id || '',
        app?.description || '',
        app?.category || '',
        app?.folder || '',
        app?.rel_path || '',
        cardMetaFor(app),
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
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      return
    }
    event.preventDefault()
    emit('select', id)
  }
</script>

<style scoped>
  .dot-gallery {
    width: 100%;
    max-width: 1080px;
    margin: 0 auto;
    padding: 0.25rem 1.75rem 3.5rem;
    color: #1c1917;
    -webkit-font-smoothing: antialiased;
    -moz-osx-font-smoothing: grayscale;
  }

  .dot-gallery.dark {
    color: #fafaf9;
  }

  .dot-gallery-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    flex-wrap: wrap;
    margin-bottom: 1.75rem;
  }

  .dot-gallery-heading-copy {
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
  }

  .dot-gallery-title {
    margin: 0;
    font-size: 1.25rem;
    font-weight: 600;
    letter-spacing: -0.018em;
    line-height: 1.3;
    color: #1c1917;
  }

  .dot-gallery.dark .dot-gallery-title {
    color: #ffffff;
  }

  .dot-gallery-subtitle {
    margin: 0;
    font-size: 0.84rem;
    line-height: 1.5;
    color: #78716c;
  }

  .dot-gallery.dark .dot-gallery-subtitle {
    color: #a8a29e;
  }

  /* ── Pill Search Input (matches Dot prod AppListPage.vue) ── */
  .dot-gallery-search-wrap {
    position: relative;
    width: 13.5rem;
    flex-shrink: 0;
  }

  .dot-gallery-search-input {
    width: 100%;
    height: 2rem;
    padding: 0 1.85rem 0 0.875rem;
    border-radius: 9999px;
    border: 1px solid #e7e5e4;
    background: #ffffff;
    color: #1c1917;
    font-size: 0.8125rem;
    outline: none;
    transition:
      border-color 150ms cubic-bezier(0.23, 1, 0.32, 1),
      background-color 150ms cubic-bezier(0.23, 1, 0.32, 1);
  }

  .dot-gallery-search-input::placeholder {
    color: #a8a29e;
  }

  .dot-gallery-search-input:focus {
    border-color: #d6d3d1;
    background: #faf9f7;
  }

  .dot-gallery.dark .dot-gallery-search-input {
    border-color: #292524;
    background: #141210;
    color: #fafaf9;
  }

  .dot-gallery.dark .dot-gallery-search-input::placeholder {
    color: #78716c;
  }

  .dot-gallery.dark .dot-gallery-search-input:focus {
    border-color: #44403c;
    background: #1c1917;
  }

  .dot-gallery-search-clear {
    position: absolute;
    right: 0.4rem;
    top: 50%;
    transform: translateY(-50%);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 1.35rem;
    height: 1.35rem;
    border: none;
    border-radius: 9999px;
    background: transparent;
    color: #a8a29e;
    font-size: 0.95rem;
    line-height: 1;
    cursor: pointer;
  }

  .dot-gallery-search-clear:hover {
    color: #1c1917;
  }

  .dot-gallery.dark .dot-gallery-search-clear:hover {
    color: #ffffff;
  }

  .dot-gallery-grid {
    display: grid;
    grid-template-columns: 1fr;
    gap: 1.125rem;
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

  /* ── Warm-Stone Rounded-XL Cards (matches Dot prod surfaces) ── */
  .dot-gallery-card {
    display: flex;
    flex-direction: column;
    gap: 0.45rem;
    min-width: 0;
    padding: 1.3rem 1.4rem;
    border-radius: 0.75rem;
    border: 1px solid #e7e5e4;
    background: #ffffff;
    color: inherit;
    text-decoration: none;
    transition:
      border-color 160ms cubic-bezier(0.23, 1, 0.32, 1),
      background-color 160ms cubic-bezier(0.23, 1, 0.32, 1),
      box-shadow 160ms cubic-bezier(0.23, 1, 0.32, 1),
      transform 140ms cubic-bezier(0.23, 1, 0.32, 1);
  }

  .dot-gallery-card:hover {
    border-color: #d6d3d1;
    background: #faf9f7;
    box-shadow: 0 2px 10px rgba(28, 25, 23, 0.04);
  }

  .dot-gallery-card:active {
    transform: scale(0.99);
  }

  .dot-gallery-card:focus-visible {
    outline: none;
    box-shadow: 0 0 0 2px rgba(232, 150, 10, 0.35);
  }

  .dot-gallery.dark .dot-gallery-card {
    border-color: #292524;
    background: #141210;
  }

  .dot-gallery.dark .dot-gallery-card:hover {
    border-color: #44403c;
    background: #1c1917;
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.32);
  }

  .dot-gallery-card-title {
    margin: 0;
    font-size: 0.9375rem;
    font-weight: 600;
    letter-spacing: -0.014em;
    line-height: 1.35;
    color: #1c1917;
  }

  .dot-gallery.dark .dot-gallery-card-title {
    color: #ffffff;
  }

  .dot-gallery-card-desc {
    margin: 0;
    font-size: 0.83rem;
    line-height: 1.52;
    color: #78716c;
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
    color: #a8a29e;
    font-variant-numeric: tabular-nums;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .dot-gallery.dark .dot-gallery-card-meta {
    color: #78716c;
  }

  .dot-gallery-empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0.6rem;
    padding: 3.5rem 1.5rem;
    border-radius: 0.75rem;
    border: 1px solid #e7e5e4;
    text-align: center;
  }

  .dot-gallery.dark .dot-gallery-empty {
    border-color: #292524;
  }

  .dot-gallery-empty-title {
    margin: 0;
    font-size: 0.875rem;
    color: #78716c;
  }

  .dot-gallery-reset-btn {
    height: 2rem;
    padding: 0 0.875rem;
    border-radius: 9999px;
    border: 1px solid #e7e5e4;
    background: transparent;
    color: inherit;
    font-size: 0.8rem;
    font-weight: 500;
    cursor: pointer;
    transition: background-color 140ms cubic-bezier(0.23, 1, 0.32, 1);
  }

  .dot-gallery-reset-btn:hover {
    background: #f5f4f2;
  }

  .dot-gallery.dark .dot-gallery-reset-btn {
    border-color: #292524;
  }

  .dot-gallery.dark .dot-gallery-reset-btn:hover {
    background: #292524;
  }

  @media (max-width: 640px) {
    .dot-gallery {
      padding: 0.5rem 1rem 2.5rem;
    }

    .dot-gallery-search-wrap {
      width: 100%;
    }
  }
</style>
