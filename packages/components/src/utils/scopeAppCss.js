// Best-effort scoping for author-authored <style> blocks in apps.
//
// Apps render inline in the host SPA (no iframe), so a raw `p { color: red }`
// would restyle the whole product shell. This prefixes every top-level selector
// with `.dot-app-scope` so author CSS only affects app content. It is
// deliberately CONSERVATIVE — full isolation would require an iframe (out of
// scope). It fails safe: any parse hiccup returns the original CSS unchanged.
//
// The scanner is comment- and string-aware: braces, semicolons, and commas
// inside `/* … */`, `"…"`, or `'…'` are treated as literals, never structural —
// so `content: "{"` or `/* } */` can't desync brace matching or leak a rule.
//
// Handled: normal rules (prefixed), selector lists (each prefixed), nested
// at-rules @media/@supports/@container/@layer (recursed into), passthrough
// at-rules @keyframes/@font-face/@import/@charset (left intact), and root
// selectors — `html`/`body`/`:root` become the scope, and `html.dark X`
// becomes `.dark .dot-app-scope X` (the dark class stays an ancestor).
//
// Dot's own tags never reach the DOM under their names — `<tabs>` renders as a
// div, `<data-table>` as a card — but every rendered root carries
// `data-dot-tag="<tag>"` (DashboardRenderer), so a type selector naming a Dot
// tag is rewritten to that attribute: `tabs [role="tab"]` reaches the real tab
// triggers. Fourteen of the nineteen production apps that restyle tabs wrote
// exactly that selector and it matched nothing; one of them then rebuilt the
// tabs in JavaScript (ENG-1793).
//
// Authors can opt a block out with `<style data-dot-unscoped>` (see DotHtmlAsset).

const SCOPE = '.dot-app-scope'
// Only the tags the renderer swallows. <section>, <header> and the rest render
// as themselves and need no rewrite.
const DOT_TAGS = new Set([
  'tabs',
  'tab',
  'kpis',
  'kpi',
  'chart',
  'data-table',
  'filter-bar',
  'control',
  'alert',
  'grid',
  'row',
])
const PASSTHROUGH_AT =
  /^@(-?\w+-)?(keyframes|font-face|page|charset|namespace|property|counter-style|font-feature-values)\b/i
const NESTED_AT = /^@(media|supports|container|layer|scope|document)\b/i

export function scopeAppCss(css, scope = SCOPE) {
  if (!css) return css
  try {
    return scopeRules(stripBadSlidesTop(String(css)), scope)
  } catch {
    return css
  }
}

// Older deck CSS (from the pre-fix presentations skill) pins
// `.slides { top: 0 !important }`, which collides with Reveal's center mode
// (`top: 50%` + `translate(-50%, -50%)`) and pushes slide titles above the
// viewport. Strip the bad declaration so cached decks self-heal without
// requiring an agent re-edit. Future decks won't carry the pattern.
function stripBadSlidesTop(css) {
  return css.replace(/(\.slides\s*\{[^}]*?)\btop\s*:\s*0(?:px|%)?\s*(!important)?\s*;?/gi, '$1')
}

// If a comment or quoted string starts at `i`, return the index just past it
// (so callers copy it verbatim and skip structural chars inside). Else return i.
function skipNoise(css, i) {
  const c = css[i]
  if (c === '/' && css[i + 1] === '*') {
    const end = css.indexOf('*/', i + 2)
    return end === -1 ? css.length : end + 2
  }
  if (c === '"' || c === "'") {
    let j = i + 1
    while (j < css.length) {
      if (css[j] === '\\') {
        j += 2
        continue
      }
      if (css[j] === c) return j + 1
      j++
    }
    return css.length
  }
  return i
}

function scopeRules(css, scope) {
  let out = ''
  let i = 0
  const n = css.length
  while (i < n) {
    let prelude = ''
    while (i < n) {
      const c = css[i]
      if ((c === '/' && css[i + 1] === '*') || c === '"' || c === "'") {
        const e = skipNoise(css, i)
        prelude += css.slice(i, e)
        i = e
        continue
      }
      if (c === '{' || c === '}' || c === ';') break
      prelude += c
      i++
    }
    if (i >= n) {
      out += prelude
      break
    }
    const ch = css[i]
    if (ch === ';' || ch === '}') {
      // Drop @import — it pulls in an external, unscoped stylesheet (the same
      // global leak as a <link rel=stylesheet>, which we also block). Other
      // bare statements (@charset, @namespace) pass through unchanged.
      if (ch === ';' && /^@import\b/i.test(prelude.trim())) {
        i++
        continue
      }
      out += prelude + ch
      i++
      continue
    }
    // ch === '{' — a block. Extract its matched body.
    const { body, end } = readBlock(css, i)
    const trimmed = prelude.trim()
    if (PASSTHROUGH_AT.test(trimmed)) {
      out += prelude + '{' + body + '}'
    } else if (NESTED_AT.test(trimmed)) {
      out += prelude + '{' + scopeRules(body, scope) + '}'
    } else {
      out += prefixSelectorList(prelude, scope) + '{' + body + '}'
    }
    i = end
  }
  return out
}

// openIdx points at '{'. Returns the body (between braces) and the index past
// the matching '}', skipping braces inside comments/strings.
function readBlock(css, openIdx) {
  let depth = 0
  let i = openIdx
  while (i < css.length) {
    const c = css[i]
    if ((c === '/' && css[i + 1] === '*') || c === '"' || c === "'") {
      i = skipNoise(css, i)
      continue
    }
    if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) return { body: css.slice(openIdx + 1, i), end: i + 1 }
    }
    i++
  }
  return { body: css.slice(openIdx + 1), end: css.length }
}

function prefixSelectorList(prelude, scope) {
  return splitTopLevel(prelude, ',')
    .map(sel => prefixOne(sel, scope))
    .join(',')
}

function prefixOne(sel, scope) {
  const lead = sel.slice(0, sel.length - sel.trimStart().length)
  const t = rewriteDotTags(sel.trim())
  if (!t) return sel
  if (t.startsWith(scope)) return lead + t
  // Root selectors: html / body / :root (require a boundary so `bodyguard`
  // or `:rooty` aren't matched). Any chained classes (e.g. html.dark) are
  // kept as an ancestor of the scope.
  const root = t.match(/^(?:html|body|:root)(?![\w-])((?:\.[\w-]+)*)(.*)$/i)
  if (root) {
    const classes = root[1] // e.g. ".dark"
    const rest = root[2] // e.g. " .slides-root"
    return classes ? `${lead}${classes.trim()} ${scope}${rest}` : `${lead}${scope}${rest}`
  }
  return `${lead}${scope} ${t}`
}

const COMBINATOR = /[\s>+~]/
const TYPE_SELECTOR = /^[a-zA-Z][\w-]*/

// A type selector can only open a compound selector, so a Dot tag name is
// recognised there: at the start, right after a combinator, or inside the
// selector-list pseudo-classes (`:is(tabs, kpis)`, `:not(chart)`), after their
// `(` or a `,`. Inside `[...]` or any other function it is left alone.
// Word-bounded, so `tab` never touches `table`, and case-insensitive like any
// type selector.
const SELECTOR_LIST_PSEUDO = /:(?:is|where|not|has|matches)$/i

function rewriteDotTags(sel) {
  let out = ''
  let i = 0
  // One entry per open bracket: true when it is a pseudo-class whose argument
  // is a selector list, so type selectors are legal inside it.
  const brackets = []
  let compoundStart = true
  const inSelectorContext = () => brackets.every(Boolean)
  while (i < sel.length) {
    const c = sel[i]
    if ((c === '/' && sel[i + 1] === '*') || c === '"' || c === "'") {
      const e = skipNoise(sel, i)
      out += sel.slice(i, e)
      i = e
      compoundStart = false
      continue
    }
    if (c === '(' || c === '[') {
      brackets.push(c === '(' && SELECTOR_LIST_PSEUDO.test(out))
      compoundStart = inSelectorContext()
      out += c
      i++
      continue
    }
    if (c === ')' || c === ']') {
      brackets.pop()
      out += c
      i++
      compoundStart = false
      continue
    }
    if (inSelectorContext() && (COMBINATOR.test(c) || (c === ',' && brackets.length))) {
      out += c
      i++
      compoundStart = true
      continue
    }
    if (inSelectorContext() && compoundStart) {
      const name = sel.slice(i).match(TYPE_SELECTOR)?.[0]
      if (name) {
        const tag = name.toLowerCase()
        out += DOT_TAGS.has(tag) ? `[data-dot-tag="${tag}"]` : name
        i += name.length
        compoundStart = false
        continue
      }
    }
    out += c
    i++
    compoundStart = false
  }
  return out
}

function splitTopLevel(str, delim) {
  const parts = []
  let depth = 0
  let cur = ''
  let i = 0
  while (i < str.length) {
    const c = str[i]
    if ((c === '/' && str[i + 1] === '*') || c === '"' || c === "'") {
      const e = skipNoise(str, i)
      cur += str.slice(i, e)
      i = e
      continue
    }
    if (c === '(' || c === '[') depth++
    else if (c === ')' || c === ']') depth--
    if (c === delim && depth === 0) {
      parts.push(cur)
      cur = ''
      i++
      continue
    }
    cur += c
    i++
  }
  parts.push(cur)
  return parts
}
