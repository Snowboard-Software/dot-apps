export const TABS_TAGS = new Set(['tabs', 'dot-tabs'])
export const TAB_TAGS = new Set(['tab', 'dot-tab'])

/** A tab's id, as DotTabs and the server (`app_parser._tab_entries`) both give it. */
export function tabEntryId(tab, index) {
  return tab?.attrs?.id || tab?.attrs?.label || tab?.attrs?.title || `tab-${index}`
}

/** The tab a `<tabs>` node shows: the viewer's choice, else its default tab, else its first. */
export function shownTabId(node, ids, choices) {
  const chosen = choices?.[node.id]
  if (ids.includes(chosen)) return chosen
  const fallback = node.attrs?.['default-tab']
  return ids.includes(fallback) ? fallback : ids[0]
}
