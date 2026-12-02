/**
 * Copy a table so it pastes as a real table: HTML for Docs, Slides, Notion and
 * email; tab-separated text for Sheets, Excel and plain-text targets.
 */

import { copyViaEvent } from '@/utils/clipboard'
import { escapeHtml } from '@/utils/html'

// A tab or line break inside a value would split it across cells or rows.
const tsvCell = value => String(value).replace(/[\t\r\n]+/g, ' ')

const CELL_STYLE = 'border:1px solid #d6d3d1;padding:4px 8px'

/**
 * A leading apostrophe makes Sheets and Excel keep a pasted value as text, and
 * they hide it. Two kinds of cell need one:
 * - text that starts like a formula (= + - @), or `=HYPERLINK(...)` would run;
 * - number-shaped text they would change: "00123" loses its zeros, an ID
 *   past 15 digits is rounded, and "+4917612345678" loses its plus (a real
 *   number never arrives with a "+", so that is always text).
 * An ordinary number ("-1,000.50" shown for raw "-1000.5") pastes as a number.
 *
 * @param {string} shown the value as displayed
 * @param {string} raw the cell's underlying text, which decides if it is a number
 */
export function asSpreadsheetText(shown, raw = shown) {
  const isNumber = raw.trim() !== '' && Number.isFinite(Number(raw))
  const keepAsText = isNumber ? /^(\+|-?0\d|-?\d{16,}$)/.test(raw) : /^[=+\-@\t\r]/.test(shown)
  return keepAsText ? `'${shown}` : shown
}

// A figure a spreadsheet reads as a number: a sign, a currency symbol, grouped digits, a percent.
const FIGURE = /^([+-]?)[^\p{L}\d\s=@+<>-]{0,3}(\d[\d,]*(?:\.\d+)?)%?$/u

/**
 * A formatted figure ("-€1,234.50", "+12%") where only its text is at hand: its own
 * digits decide, as `raw` does above, so a negative or signed figure still pastes as
 * a number. A figure no spreadsheet reads as one ("€1.2M", "<0.1%", "-<€1") is
 * guarded like any text, since a leading minus would run as a formula.
 *
 * @param {string} shown the figure as displayed, with an ASCII minus
 */
function asSpreadsheetFigure(shown) {
  const figure = FIGURE.exec(shown)
  if (!figure) return asSpreadsheetText(shown)
  // The plus is the table's own sign on a positive change, never part of the number.
  return asSpreadsheetText(shown, `${figure[1] === '-' ? '-' : ''}${figure[2].replace(/,/g, '')}`)
}

/**
 * @param {string[]} headers display headers, in column order
 * @param {string[][]} rows display values, one array per row
 * @param {boolean[]} rightAlign per column, true for numeric columns
 * @param {object} [options]
 * @param {(string|null)[][]} [options.links] per cell, the http(s) address its text links to
 * @param {number} [options.footRows] how many of the last rows are totals, set in bold
 */
export function buildTableClipboard(headers, rows, rightAlign = [], { links = null, footRows = 0 } = {}) {
  const align = i => (rightAlign[i] ? ';text-align:right' : ';text-align:left')
  const weight = r => (r >= rows.length - footRows ? ';font-weight:600' : '')
  const content = (value, r, i) => {
    const href = links?.[r]?.[i]
    // Only a web address becomes an anchor: a pasted javascript: link would run in the target.
    if (!href || !/^https?:\/\//i.test(href)) return escapeHtml(value)
    return `<a href="${escapeHtml(href)}">${escapeHtml(value)}</a>`
  }
  const head = headers.map((h, i) => `<th style="${CELL_STYLE}${align(i)}">${escapeHtml(h)}</th>`).join('')
  const body = rows
    .map(
      (row, r) =>
        `<tr>${row.map((v, i) => `<td style="${CELL_STYLE}${align(i)}${weight(r)}">${content(v, r, i)}</td>`).join('')}</tr>`
    )
    .join('')
  const html = `<table style="border-collapse:collapse"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`
  const text = [headers, ...rows].map(row => row.map(tsvCell).join('\t')).join('\n')
  return { html, text }
}

/**
 * The clipboard flavours of a table as the reader sees it (a native table's exportView):
 * formatted figures that still paste as numbers, text guarded against running as a
 * formula, links as anchors, the total row in bold.
 */
export function viewClipboard(view) {
  const { rows } = view
  const cells = rows.map(row =>
    row.cells.map((cell, c) => {
      const text = String(cell.text ?? '')
      return view.numeric[c] ? asSpreadsheetFigure(text) : asSpreadsheetText(text)
    })
  )
  return buildTableClipboard(
    view.head.map(text => asSpreadsheetText(String(text ?? ''))),
    cells,
    view.numeric,
    { links: rows.map(row => row.cells.map(cell => cell.href || null)), footRows: rows.filter(row => row.total).length }
  )
}

// Excel reads a CSV as UTF-8 only when it opens with a byte order mark.
const BYTE_ORDER_MARK = String.fromCharCode(0xfeff)

/** Rows of raw values as CSV: numbers stay numbers, text a spreadsheet would run as a formula stays text. */
export function csvText(lines) {
  const cell = value => {
    const text =
      value === null || value === undefined
        ? ''
        : typeof value === 'number'
          ? String(value)
          : asSpreadsheetText(String(value))
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
  }
  return BYTE_ORDER_MARK + lines.map(line => line.map(cell).join(',')).join('\n')
}

/** Resolves true when the clipboard holds the table. */
export async function writeTableToClipboard({ html, text }) {
  if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob([text], { type: 'text/plain' }),
        }),
      ])
      return true
    } catch {
      // Fall through to the copy event, which works where the async API is missing
      // or blocked (a sandboxed app frame has no clipboard-write).
    }
  }
  return copyViaEvent({ html, text })
}
