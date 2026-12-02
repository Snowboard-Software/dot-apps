// What an app's page needs to know about hand edits even when nobody edits it: how a grid
// counts its columns, which words can be retyped, and the key that takes an edit back. The
// edit rules themselves (appLayoutEdit.js) load only with the app editor.

// Words on the page itself an author retypes in place: headings and paragraphs of plain text.
export const TEXT_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p'])

// A card made wider or narrower by hand is sized in twelfths of its row: the first such
// edit makes its grid `cols="12"` with every card's span written as the width it had.
export const TWELFTHS = 12

/** The columns a `<grid>` lays out at its widest (DashboardRenderer's GRID_COLS_CLASS). */
export function gridColumns(grid) {
  const cols = Number(grid?.attrs?.cols) || 2
  return Number.isInteger(cols) && ((cols >= 1 && cols <= 6) || cols === TWELFTHS) ? cols : 2
}

/** Cmd/Ctrl+Z, outside anything being typed in: the key that takes back the last hand edit. */
export function isUndoKey(event) {
  if (event.shiftKey || event.altKey || !(event.metaKey || event.ctrlKey) || event.key?.toLowerCase() !== 'z')
    return false
  return !event.target?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])')
}

/** Whether `node` is a heading or paragraph of plain text the author may retype. */
export function isEditableText(node) {
  return TEXT_TAGS.has(node?.tag) && !!node.text && !node.children?.length && !node.text.includes('{{')
}
