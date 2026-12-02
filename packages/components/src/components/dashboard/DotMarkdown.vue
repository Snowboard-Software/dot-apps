<template>
  <div
    class="dot-markdown"
    :class="node.attrs?.class"
    :style="node.attrs?.style"
    data-dot-tag="md"
    @click="onProseClick"
  >
    <!-- eslint-disable-next-line vue/no-v-html -->
    <div class="dot-markdown-body" v-html="renderedHtml" />

    <SourceModal
      v-if="citeTarget"
      :title="citeTarget.q + '.' + citeTarget.col"
      :body="queryBodyByName(datasets, queries, citeTarget.q)"
      :meta="queryMetaByName(queries, citeTarget.q, datasets)"
      :row-count="datasets?.[citeTarget.q]?.rows?.length ?? null"
      :can-view-lineage="lineage.enabled"
      @close="citeTarget = null"
      @view-lineage="viewLineage"
    />
  </div>
</template>

<script>
  import MarkdownIt from 'markdown-it'
  import SourceModal from './SourceModal.vue'
  import { segmentText, queryBodyByName, queryMetaByName } from '@/utils/appLineage'
  import { useLineage } from '@/components/lineage/useLineage'
  import { APP_CONTEXT_KEY } from '@/composables/appContext'

  // Strictly html: false for XSS safety — raw HTML tags in markdown prose are always escaped.
  const md = new MarkdownIt({
    html: false,
    linkify: true,
    typographer: true,
  })

  // Open external http(s) links safely in a new tab.
  const defaultLinkOpen =
    md.renderer.rules.link_open || ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options))

  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    const href = tokens[idx].attrGet('href') || ''
    if (/^https?:\/\//i.test(href)) {
      tokens[idx].attrSet('target', '_blank')
      tokens[idx].attrSet('rel', 'noopener noreferrer')
    }
    return defaultLinkOpen(tokens, idx, options, env, self)
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
  }

  /** Strip common leading indentation so indented <md> blocks in .app files render as prose, not code blocks. */
  function dedentMarkdown(raw) {
    if (!raw) return ''
    const lines = String(raw).replace(/\r\n?/g, '\n').split('\n')
    while (lines.length && lines[0].trim() === '') lines.shift()
    while (lines.length && lines[lines.length - 1].trim() === '') lines.pop()
    if (!lines.length) return ''
    let minIndent = Infinity
    for (const line of lines) {
      if (line.trim() === '') continue
      const match = line.match(/^[ \t]*/)
      if (match && match[0].length < minIndent) minIndent = match[0].length
    }
    if (!Number.isFinite(minIndent) || minIndent === 0) return lines.join('\n')
    return lines.map(line => line.slice(minIndent)).join('\n')
  }

  function extractRawMarkdown(node) {
    if (!node) return ''
    if (typeof node.text === 'string' && node.text.trim()) return node.text
    if (Array.isArray(node.children) && node.children.length) {
      const parts = []
      for (const child of node.children) {
        if (typeof child === 'string') parts.push(child)
        else if (typeof child?.text === 'string') parts.push(child.text)
      }
      if (parts.length) return parts.join('\n')
    }
    return typeof node.text === 'string' ? node.text : ''
  }

  export default {
    name: 'DotMarkdown',
    components: { SourceModal },
    inject: { appContext: { from: APP_CONTEXT_KEY, default: null } },
    props: {
      node: { type: Object, required: true },
      datasets: { type: Object, default: () => ({}) },
      queries: { type: Array, default: () => [] },
    },
    setup() {
      return { lineage: useLineage() }
    },
    data() {
      return { citeTarget: null }
    },
    computed: {
      declaredNames() {
        const names = new Set()
        for (const q of this.queries || []) {
          if (q?.name) names.add(q.name)
        }
        return names
      },
      rawMarkdown() {
        return dedentMarkdown(extractRawMarkdown(this.node))
      },
      renderedHtml() {
        const src = this.rawMarkdown
        if (!src) return ''

        const segments = segmentText(src, this.datasets, this.declaredNames)
        // Pick a placeholder prefix guaranteed absent from the source markdown.
        let prefix = 'DOTCITE'
        while (src.includes(prefix)) prefix += 'X'

        const tokens = []
        let composed = ''
        for (const seg of segments) {
          if (seg.cite) {
            const placeholder = `${prefix}${tokens.length}END`
            tokens.push({ placeholder, seg })
            composed += placeholder
          } else {
            composed += seg.text
          }
        }

        let html = md.render(composed)
        for (const { placeholder, seg } of tokens) {
          const isOutdated = this.outdated(seg.cite.q)
          const cls = isOutdated ? 'dot-cite dot-cite--outdated' : 'dot-cite'
          const btnHtml =
            `<button type="button" class="${cls}" ` +
            `data-cite-q="${escapeHtml(seg.cite.q)}" ` +
            `data-cite-col="${escapeHtml(seg.cite.col)}">` +
            `${escapeHtml(seg.text)}</button>`
          html = html.split(placeholder).join(btnHtml)
        }
        return html
      },
    },
    methods: {
      outdated(name) {
        const state = this.appContext?.freshnessOf?.(name)?.state
        return state === 'outdated' || state === 'mismatched'
      },
      onProseClick(event) {
        const btn = event.target?.closest?.('button.dot-cite')
        if (!btn) return
        const q = btn.getAttribute('data-cite-q')
        const col = btn.getAttribute('data-cite-col')
        if (q && col) {
          event.stopPropagation()
          this.citeTarget = { q, col }
        }
      },
      queryBodyByName,
      queryMetaByName,
      viewLineage() {
        const cite = this.citeTarget
        this.citeTarget = null
        this.lineage.open(cite)
      },
    },
  }
</script>

<style scoped>
  .dot-markdown {
    color: hsl(var(--foreground));
    font-size: 0.9375rem;
    line-height: 1.65;
  }

  .dot-markdown-body :deep(> :first-child) {
    margin-top: 0;
  }

  .dot-markdown-body :deep(> :last-child) {
    margin-bottom: 0;
  }

  .dot-markdown-body :deep(h1),
  .dot-markdown-body :deep(h2),
  .dot-markdown-body :deep(h3),
  .dot-markdown-body :deep(h4) {
    color: hsl(var(--foreground));
    font-weight: 600;
    letter-spacing: -0.012em;
    line-height: 1.3;
    margin-top: 1.35em;
    margin-bottom: 0.5em;
  }

  .dot-markdown-body :deep(h1) {
    font-size: 1.4rem;
  }

  .dot-markdown-body :deep(h2) {
    font-size: 1.15rem;
  }

  .dot-markdown-body :deep(h3) {
    font-size: 1rem;
  }

  .dot-markdown-body :deep(h4) {
    font-size: 0.925rem;
  }

  .dot-markdown-body :deep(p) {
    margin-top: 0;
    margin-bottom: 0.75em;
  }

  .dot-markdown-body :deep(ul),
  .dot-markdown-body :deep(ol) {
    margin-top: 0;
    margin-bottom: 0.85em;
    padding-left: 1.4rem;
  }

  .dot-markdown-body :deep(ul) {
    list-style-type: disc;
  }

  .dot-markdown-body :deep(ol) {
    list-style-type: decimal;
  }

  .dot-markdown-body :deep(li) {
    margin-bottom: 0.3em;
  }

  .dot-markdown-body :deep(li > p) {
    margin-bottom: 0.35em;
  }

  .dot-markdown-body :deep(blockquote) {
    margin: 0.9em 0;
    padding: 0.35rem 0 0.35rem 0.95rem;
    border-left: 3px solid hsl(var(--primary) / 0.55);
    color: hsl(var(--muted-foreground));
  }

  .dot-markdown-body :deep(code) {
    font-family: 'JetBrains Mono', 'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.84em;
    padding: 0.12em 0.38em;
    border-radius: 0.3rem;
    background: hsl(var(--muted));
    color: hsl(var(--foreground));
  }

  .dot-markdown-body :deep(pre) {
    margin: 0.9em 0;
    padding: 0.75rem 0.95rem;
    border-radius: 0.5rem;
    border: 1px solid hsl(var(--border));
    background: hsl(var(--muted) / 0.65);
    overflow-x: auto;
    line-height: 1.5;
  }

  .dot-markdown-body :deep(pre code) {
    padding: 0;
    background: transparent;
    font-size: 0.8125rem;
  }

  .dot-markdown-body :deep(hr) {
    margin: 1.25em 0;
    border: 0;
    border-top: 1px solid hsl(var(--border));
  }

  .dot-markdown-body :deep(a) {
    color: hsl(var(--primary));
    text-decoration: underline;
    text-decoration-color: hsl(var(--primary) / 0.45);
    text-underline-offset: 3px;
  }

  .dot-markdown-body :deep(a:hover) {
    text-decoration-color: hsl(var(--primary));
  }

  .dot-markdown-body :deep(strong) {
    font-weight: 600;
    color: hsl(var(--foreground));
  }

  .dot-markdown-body :deep(table) {
    width: 100%;
    border-collapse: collapse;
    margin: 0.9em 0;
    font-size: 0.875rem;
  }

  .dot-markdown-body :deep(th),
  .dot-markdown-body :deep(td) {
    padding: 0.45rem 0.65rem;
    border-bottom: 1px solid hsl(var(--border));
    text-align: left;
  }

  .dot-markdown-body :deep(th) {
    font-weight: 600;
    font-size: 0.8125rem;
    color: hsl(var(--muted-foreground));
    border-bottom-width: 1.5px;
  }

  .dot-markdown-body :deep(button.dot-cite) {
    display: inline;
    padding: 0;
    margin: 0;
    border: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    line-height: inherit;
    letter-spacing: inherit;
    cursor: pointer;
    text-decoration: underline dotted 1px;
    text-decoration-color: color-mix(in srgb, currentColor 35%, transparent);
    text-underline-offset: 3px;
  }

  .dot-markdown-body :deep(button.dot-cite:hover),
  .dot-markdown-body :deep(button.dot-cite:focus-visible) {
    text-decoration-color: color-mix(in srgb, currentColor 80%, transparent);
    outline: none;
  }

  .dot-markdown-body :deep(button.dot-cite--outdated) {
    opacity: 0.6;
    transition: opacity 0.3s ease;
  }
</style>
