import MarkdownIt from 'markdown-it'

const CHAT_MARKDOWN_POLICY_ATTRIBUTE = 'data-chat-markdown-target-policy'
const TABLE_CELL_POLICY_ATTRIBUTE = 'data-table-cell-target-policy'
const FALLBACK_ORIGIN = 'http://chat.local'
const SLACK_CONTROL_ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>' }

export const sanitizedHtmlConfig = {
  FORBID_TAGS: ['form', 'input', 'button', 'textarea', 'select', 'style'],
}
export const chatMarkdownSanitizerConfig = {
  ...sanitizedHtmlConfig,
  // The policy attribute identifies this named config inside DOMPurify's
  // hook. It is never written to the rendered HTML.
  ADD_ATTR: ['target', CHAT_MARKDOWN_POLICY_ATTRIBUTE],
}
// A data table's cells. A link there opens its record in a new tab, one of Dot's own pages too, as
// an app's native table does: the table, sorted and filtered, stays where the reader left it.
export const tableCellSanitizerConfig = {
  ...sanitizedHtmlConfig,
  ADD_ATTR: ['target', TABLE_CELL_POLICY_ATTRIBUTE],
}

function pageOrigin() {
  const currentOrigin = typeof window === 'undefined' ? '' : window.location.origin
  return currentOrigin && currentOrigin !== 'null' ? currentOrigin : FALLBACK_ORIGIN
}

/** The http(s) URL an href opens from this page, or null. */
function webUrl(href) {
  try {
    const url = new URL(href, pageOrigin())
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null
  } catch {
    return null
  }
}

function isExternalWebUrl(href) {
  const url = webUrl(href)
  return Boolean(url) && url.origin !== pageOrigin()
}

function safeExternalRel(rel) {
  const values = new Set((rel || '').split(/\s+/).filter(Boolean))
  values.delete('opener')
  values.add('noopener')
  values.add('noreferrer')
  return [...values].join(' ')
}

function withoutOpener(rel) {
  const values = (rel || '').split(/\s+/).filter(value => value && value !== 'opener')
  return values.join(' ')
}

/** Enforce safe values even when an answer or a table cell contains a raw HTML anchor. */
export const chatMarkdownSanitizerHooks = {
  afterSanitizeAttributes(node, _event, config) {
    const tableCell = config.ADD_ATTR?.includes(TABLE_CELL_POLICY_ATTRIBUTE)
    const isChatMarkdown = config.ADD_ATTR?.includes(CHAT_MARKDOWN_POLICY_ATTRIBUTE)
    if ((!tableCell && !isChatMarkdown) || node.nodeName !== 'A') return

    const href = node.getAttribute('href') || ''
    if (tableCell ? webUrl(href) : isExternalWebUrl(href)) {
      node.setAttribute('target', '_blank')
      node.setAttribute('rel', safeExternalRel(node.getAttribute('rel')))
      return
    }

    node.removeAttribute('target')
    const rel = withoutOpener(node.getAttribute('rel'))
    if (rel) node.setAttribute('rel', rel)
    else node.removeAttribute('rel')
  },
}

/**
 * Keep links to routes within Dot in the current tab, while opening links to
 * external web apps (including customer-specific Looker hosts) in a new tab.
 */
export function externalLinksInNewTab(md) {
  const renderLinkOpen =
    md.renderer.rules.link_open ||
    ((tokens, index, options, _env, renderer) => renderer.renderToken(tokens, index, options))

  md.renderer.rules.link_open = (tokens, index, options, env, renderer) => {
    const token = tokens[index]
    const href = token.attrGet('href') || ''

    if (isExternalWebUrl(href)) {
      token.attrSet('target', '_blank')
      token.attrSet('rel', safeExternalRel(token.attrGet('rel')))
    }

    return renderLinkOpen(tokens, index, options, env, renderer)
  }
}

/** Render Slack's labelled web-link syntax as ordinary Markdown links. */
export function slackLabeledLinks(md) {
  md.inline.ruler.before('autolink', 'slack_labeled_link', (state, silent) => {
    if (state.linkLevel > 0 || state.src.charCodeAt(state.pos) !== 0x3c /* < */) return false

    const match = state.src.slice(state.pos, state.posMax).match(/^<(https?:\/\/[^\s|<>]+)\|([^<>\n]+)>/)
    if (!match) return false

    const href = match[1].replace(/&(amp|lt|gt);/g, entity => SLACK_CONTROL_ENTITIES[entity])
    const content = match[2].replace(/&(amp|lt|gt);/g, entity => SLACK_CONTROL_ENTITIES[entity])
    if (!md.validateLink(href)) return false

    if (!silent) {
      const open = state.push('link_open', 'a', 1)
      open.attrSet('href', md.normalizeLink(href))
      open.markup = 'slack'

      const label = state.push('text', '', 0)
      label.content = content

      const close = state.push('link_close', 'a', -1)
      close.markup = 'slack'
    }

    state.pos += match[0].length
    return true
  })
}

/** Create a chat renderer with the external-link policy installed last. */
export function createChatMarkdown(options, ...plugins) {
  const md = new MarkdownIt(options)
  md.use(slackLabeledLinks)
  for (const plugin of plugins) md.use(plugin)
  return md.use(externalLinksInNewTab)
}
