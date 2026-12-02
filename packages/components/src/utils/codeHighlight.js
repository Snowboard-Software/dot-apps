// Render-time syntax highlighting for chat code blocks.
//
// Highlighting used to be applied post-hoc by document-wide
// `hljs.highlightElement()` passes that rewrote the innerHTML of every
// `pre#code` on the page. Those mutations replaced live DOM nodes that Vue's
// vnodes still referenced, so during streaming (when v-dompurify-html re-sets
// the subtree on every token) the reconciler dereferenced a destroyed node and
// crashed with "Cannot read properties of null (reading 'style')" (ENG-1039).
//
// The fix: highlight while the HTML string is being generated, so Vue only ever
// sees already-highlighted markup and never has to be raced by an imperative
// mutation. This module is the single source of that logic.

import hljs from 'highlight.js/lib/core'
import hljsSql from 'highlight.js/lib/languages/sql'
import hljsPython from 'highlight.js/lib/languages/python'
import hljsBash from 'highlight.js/lib/languages/bash'

if (!hljs.getLanguage('sql')) hljs.registerLanguage('sql', hljsSql)
if (!hljs.getLanguage('python')) hljs.registerLanguage('python', hljsPython)
if (!hljs.getLanguage('bash')) hljs.registerLanguage('bash', hljsBash)

// hljs' SQL grammar treats a `--` anywhere on a line as the start of a comment,
// so a backtick-quoted or dotted identifier like `my--col` or events--prod gets
// greyed out together with the rest of the line. Swap `--` for a non-breaking
// hyphen before highlighting, then restore it after — the highlighter then sees
// no comment, but the rendered text is unchanged. Genuine trailing `-- comment`
// (with surrounding whitespace) is left untouched and still highlights.
const NB_HYPHEN = '‑'
const NB_HYPHEN_RE = new RegExp(NB_HYPHEN, 'g')

function protectSqlDashes(code) {
  return code
    .replace(/`([^`]*--[^`]*)`/g, (_m, inner) => '`' + inner.replace(/--/g, NB_HYPHEN) + '`')
    .replace(/(\w+--[\w.-]+)/g, match => match.replace(/--/g, NB_HYPHEN))
}

function escapeHtml(str) {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

// Streaming re-renders re-highlight the same finished blocks on every update;
// hljs output is deterministic for (code, lang), so memoize with a small cap.
const highlightCache = new Map()
const HIGHLIGHT_CACHE_MAX = 300

// Highlight a raw code string and return the inner HTML (hljs <span>s). Falls
// back to plain escaped text when the language is unknown or highlighting fails,
// so an unexpected language tag can never throw.
export function highlightCodeInner(code, lang) {
  if (typeof code !== 'string') return ''
  if (!lang || !hljs.getLanguage(lang)) return escapeHtml(code)
  const key = `${lang} ${code}`
  const cached = highlightCache.get(key)
  if (cached !== undefined) return cached
  let html
  try {
    const source = lang === 'sql' ? protectSqlDashes(code) : code
    html = hljs.highlight(source, { language: lang, ignoreIllegals: true }).value
    if (lang === 'sql') html = html.replace(NB_HYPHEN_RE, '--')
  } catch {
    html = escapeHtml(code)
  }
  if (highlightCache.size >= HIGHLIGHT_CACHE_MAX) {
    highlightCache.delete(highlightCache.keys().next().value)
  }
  highlightCache.set(key, html)
  return html
}

// markdown-it `highlight` callback. Emits the full <pre><code> wrapper so that
// fenced blocks parsed by markdown-it (logs, agentic results, tool output) are
// highlighted at render time. The <pre> is left attribute-free so existing
// `.replace(/<pre>/g, ...)` spacing post-processing keeps working; the hljs +
// language classes live on the inner <code> (markdown-it's native fence shape).
export function mdHighlight(str, lang) {
  const cls = lang ? `hljs language-${lang}` : 'hljs'
  return `<pre><code class="${cls}">${highlightCodeInner(str, lang)}</code></pre>`
}

// Highlight `<pre ... class="...language-X...">RAW</pre>` blocks produced by the
// regex-based `replace_backticks` helpers, replacing the raw body with hljs
// spans and stamping the `hljs` class. Blocks already carrying `hljs` (or with
// no recognised language) are left as-is.
const PRE_BLOCK_RE = /(<pre\b[^>]*\bclass="([^"]*)"[^>]*>)([\s\S]*?)(<\/pre>)/g

export function highlightPreBlocks(html) {
  if (typeof html !== 'string' || !html) return html
  return html.replace(PRE_BLOCK_RE, (match, openTag, classList, body, closeTag) => {
    if (/\bhljs\b/.test(classList)) return match
    const langMatch = classList.match(/language-([\w-]+)/)
    const lang = langMatch?.[1]
    if (!lang || !hljs.getLanguage(lang)) return match
    const openWithHljs = openTag.replace(`class="${classList}"`, `class="${classList} hljs"`)
    return `${openWithHljs}${highlightCodeInner(body, lang)}${closeTag}`
  })
}
