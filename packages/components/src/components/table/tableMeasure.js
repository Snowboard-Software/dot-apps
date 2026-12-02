/**
 * Column widths for every table on screen, from one model. The engine names
 * each figure, code and date column's widest texts, every row's text and
 * labels are read here, and a canvas measures them in the table's own fonts
 * (measureTable). allocateWidths then shares the box out, as a statement does:
 *   - figures, codes, dates, times and durations at their content width, never cut;
 *   - text and the row labels at theirs, every row counted, while there is room;
 *   - the table spans its box: the room left goes to one column (the caller's
 *     absorber: the row labels, or a flat table's identity), so the figures
 *     sit together on the right; a pivot instead shares it across its columns;
 *   - when the table would overflow, long figure headers take a second line,
 *     then all text gives way at one level, the widest first, each down to a
 *     floor, then short headers wrap too; only then does the box scroll;
 *   - a box that scrolls ends its first screen on a column's edge, and past
 *     it text keeps its whole width, so a reader who scrolls to it reads it whole;
 *   - an authored width is drawn as written, a reading never cut aside, unless
 *     its column is the one that takes the room.
 * Measuring from every row also keeps a long virtual window's columns still
 * while the reader scrolls: auto layout would size them from the rows in view.
 */

let context = null

function canvas() {
  if (!context) {
    try {
      context = document.createElement('canvas').getContext('2d') || null
    } catch {
      context = null
    }
  }
  return context
}

/** The canvas font string for an element: canvas has no shorthand of its own to read. */
export function fontOf(el) {
  if (!el) return null
  const style = getComputedStyle(el)
  if (!style.fontSize || !style.fontFamily) return null
  return `${style.fontStyle || 'normal'} ${style.fontWeight || 400} ${style.fontSize} ${style.fontFamily}`
}

const weighted = (font, weight) => font.replace(/^(\S+) \S+ /, `$1 ${weight} `)

/** A drawn cell's padding left and right, in px: app CSS may pad cells more than the density does. */
export function paddingOf(el) {
  if (!el) return null
  const style = getComputedStyle(el)
  const pad = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
  return Number.isFinite(pad) ? pad : null
}

// A unit glyph stays on its word's line when a header wraps: "Revenue (€)", "Margin %",
// "First response (min)", "% growth", "€ 36 months". A lone symbol binds to both its
// neighbours, so "LTV : CAC" never leaves its colon alone at the end of a line.
const UNIT_AFTER = / (?=(?:[%€$£¥₹]|\([^()\s]{1,10}\))$)/
const UNIT_BEFORE = /^([%€$£¥₹]) /
const LONE_SYMBOL = / ([:/&+=×]) /g
export const headLabel = label =>
  String(label ?? '')
    .replace(UNIT_AFTER, '\u00a0')
    .replace(UNIT_BEFORE, '$1\u00a0')
    .replace(LONE_SYMBOL, '\u00a0$1\u00a0')

// A label breaks only at plain spaces: a no-break space holds a unit to its word.
const wordsOf = text =>
  String(text ?? '')
    .split(/[ \t\r\n]+/)
    .filter(Boolean)

// The sort arrow beside the sorted header's label (12px and its 4px gap), and a member's chevron (20px and 2px).
const SORT_ICON = 16
const CHEVRON = 22
// A two-line figure header grows no wider than this many digit widths; past it, it takes a third line.
const HEAD_CAP_CH = 24
// A figure header this short keeps one line while every header does.
const SHORT_LABEL = 12
// The floors text gives way to: the column that takes the room (the row labels, a flat table's
// identity) keeps 160px, or 30% of a narrow box; any other text 120px, or 22%.
const ABSORB_FLOOR = 160
const ABSORB_SHARE = 0.3
const TEXT_FLOOR = 120
const TEXT_SHARE = 0.22
// The deepest row labels keep 64px beside their indent (six-digit accounts need less), within
// about half the box.
const DEEP_FLOOR = 64
const DEEP_SHARE = 0.48
// Past a scrolling box's first screen, text keeps its whole width up to what the box shows beside
// the frozen labels, less this much.
const PEEK = 24

// The likeliest widest of `items` by a length in characters: the `keep` longest and those that tie
// the last of them (texts of one length differ in width, "Wien" against "Graz"), twelve at most,
// each once.
function longest(items, length, keep, id = item => item) {
  const top = []
  for (const item of items) {
    const n = length(item)
    if (!n || (top.length >= keep && n < length(top[keep - 1]))) continue
    if (top.length >= 12 && n <= length(top[11])) continue
    if (top.some(held => id(held) === id(item))) continue
    top.push(item)
    top.sort((a, b) => length(b) - length(a))
    while (top.length > 12 || (top.length > keep && length(top[top.length - 1]) < length(top[keep - 1]))) top.pop()
  }
  return top
}

/**
 * What each column needs, measured once per model and font. Null when text cannot
 * be measured here (no canvas, or nothing drawn to read a font from).
 *
 *   model    buildTableModel's result (columns[].widest, tabular, whole, code, header, rows,
 *            corner, totalRow); a column the model keeps whole (a figure, a code, a date, a time)
 *            is never cut, and a code (an id, a year, a GTIN) keeps its header on one line. Text
 *            and the row labels are measured from every row: a label the box has room for is
 *            never cut, however far it runs past the rest
 *   options  { cellFont, headFont, padX, cellPads, headPad, rowHeadPad, tabular, digits, indent, gutter,
 *              dotted, sorted, rowLimit }
 *            cellPads: per column, its drawn cells' padding left and right (paddingOf); headPad and
 *            rowHeadPad the same for a header cell and a top-level row label; each falls back to
 *            the density's padX
 *            tabular: app CSS sets every cell's digits at one width (font-variant-numeric), not only
 *            the columns the model sets so
 *            digits: { regular, bold } the advance of one tabular digit as the cells draw it
 *            gutter: the chevron gutter before each row label, in px (0 when nothing can open)
 *            dotted: value ids whose cells draw a tone dot before their text
 *            sorted: the key of the column whose header draws the sort arrow ('__rowhead__': the corner)
 *            rowLimit: how many of the rows are drawn (paper prints the first few hundred)
 *
 * Returns { columns: [{ key, numeric, whole, frozen, bar, authored, content, number, head,
 *           headWrapped, firstWord, short }], rowHead: { need, deepFrame, deepLabel } | null,
 *           groups: [{ start, colspan, need }] }, in whole px: content the widest text with its
 *           padding (a bar column's without its lane), number a bar column's widest body figure (its
 *           number box), head the header on one line and headWrapped on two, firstWord the header's
 *           first word with its padding, short whether the label is short enough to keep one line,
 *           frozen whether the column is a flat table's leading label (frozen once it scrolls),
 *           deepFrame what the deepest row label shown stands in (padding, indent, chevron gutter)
 *           and deepLabel what the longest label at that depth needs.
 */
export function measureTable(model, options) {
  const ctx = canvas()
  const { cellFont, headFont } = options
  if (!ctx || !cellFont || !headFont) return null
  const measure = (font, text) => {
    ctx.font = font
    return ctx.measureText(String(text ?? '')).width
  }
  const { padX, cellPads = [], tabular = false, indent = 16, gutter = 0 } = options
  const { dotted = new Set(), sorted = null } = options
  const headPad = options.headPad ?? 2 * padX
  const head = text => measure(headFont, text)
  const bold = weighted(cellFont, 600)
  const medium = weighted(cellFont, 500)
  // Tabular digits share one advance, which a canvas cannot apply: a figure is measured with its
  // digits as zeros (the punctuation keeps its spacing), each zero then counted at the advance the
  // drawn cells use (options.digits, per weight). Without it, a digit counts as a zero.
  const digits = options.digits || {}
  const figureWidth = (font, text) => {
    const zeros = String(text).replace(/\d/g, '0')
    const advance = digits[font === bold ? 'bold' : 'regular']
    const count = advance ? (zeros.match(/0/g) || []).length : 0
    return measure(font, zeros) + (count ? count * (advance - measure(font, '0')) : 0)
  }
  // A code or a date set in the font's own digits: each digit counted as the widest one, so the
  // longest of many equally long texts ("23 May 2026, 05:43:59") is never a pixel short.
  const widestDigit = new Map()
  const codeWidth = (font, text) => {
    if (!widestDigit.has(font)) {
      const all = '0123456789'.split('')
      widestDigit.set(
        font,
        all.reduce((most, d) => (measure(font, d) > measure(font, most) ? d : most), '0')
      )
    }
    return measure(font, String(text).replace(/\d/g, widestDigit.get(font)))
  }

  // The header over each column: its own label, or a pivot member's when one value shows.
  const leaves = new Map()
  model.header.forEach((row, h) => {
    for (const cell of row) {
      if ((cell.colspan || 1) === 1 && h + (cell.rowspan || 1) >= model.header.length) leaves.set(cell.start, cell)
    }
  })

  const flat = model.mode === 'flat'
  const rows = (model.rows || []).slice(0, options.rowLimit ?? Infinity)
  const textLength = text => String(text ?? '').length
  const columns = model.columns.map((column, i) => {
    const leaf = leaves.get(i)
    const pad = cellPads[i] ?? 2 * padX
    const total = model.totalRow?.cells?.[i]?.text || ''
    const whole = Boolean(column.whole ?? column.tabular)
    // Figures, codes, times and durations run in tabular digits; the total row is set bolder.
    const drawn = column.tabular || tabular ? figureWidth : whole ? codeWidth : measure
    // A reading never cut is measured from the engine's list of its widest; text from every row.
    const widest = whole
      ? column.widest || []
      : longest(
          rows.map(row => row.cells?.[i]?.text),
          textLength,
          5
        )
    let body = 0
    for (const text of widest) if (text !== total) body = Math.max(body, drawn(cellFont, text))
    const content = Math.max(body, total ? drawn(bold, total) : 0) + (dotted.has(column.valueId) ? 12 : 0)
    const label = headLabel(leaf?.label ?? column.label)
    const extra = (column.key === sorted ? SORT_ICON : 0) + (leaf?.expandable ? CHEVRON : 0) + headPad + 2
    const words = wordsOf(label)
    const longestWord = Math.max(0, ...words.map(word => head(word)))
    // The narrowest two-line break: each split measured, the longer line kept.
    let twoLines = head(label)
    for (let k = 1; k < words.length; k++) {
      const first = head(words.slice(0, k).join(' '))
      const second = head(words.slice(k).join(' '))
      twoLines = Math.min(twoLines, Math.max(first, second))
    }
    const cap = HEAD_CAP_CH * head('0')
    const oneLine = Math.ceil(head(label) + extra)
    return {
      key: column.key,
      numeric: Boolean(column.numeric),
      // A reading never cut: cut, an amount, a code, a date or a time reads as another one.
      whole,
      frozen: flat && i === 0 && (!column.numeric || Boolean(column.code)),
      bar: Boolean(column.bar),
      authored: column.width || null,
      // A figure is a line that cannot right-align once it overflows its box: a pixel spare, never
      // one short. Text keeps two pixels spare, since a hair short its widest entry would be cut.
      content: column.numeric ? Math.ceil(content + pad) + 1 : Math.ceil(content + pad + 2),
      // One px spare: a figure drawn a hair wider than measured would still push its bar off the line.
      number: Math.ceil(body) + 1,
      head: oneLine,
      // A code's label keeps one line; a short one until a long one has given the header a second.
      headWrapped: column.code ? oneLine : Math.ceil(Math.max(longestWord, Math.min(twoLines, cap)) + extra),
      firstWord: Math.ceil(head(words[0] || '') + extra),
      short: label.length <= SHORT_LABEL,
    }
  })

  let rowHead = null
  if (!flat) {
    // A chevron gutter sits inside half the padding; without one the label keeps the full padding.
    const frame = (options.rowHeadPad ?? (gutter ? padX * 1.5 : padX * 2)) + gutter
    let need = 0
    // The labels likeliest to set the column's width, from every row: long, or deep in the indent.
    // Labels of rows that open are set at 500, the total's at 600: measured at the heavier of each.
    const labels = model.totalRow ? [...rows, { label: 'Total', depth: 1 }] : rows
    const reach = row => (row.label ? String(row.label).length + 2 * (row.depth || 1) : 0)
    for (const row of longest(labels, reach, 8, row => `${row.depth}\u0000${row.label}`)) {
      const depth = Math.max(0, (row.depth || 1) - 1)
      const font = row.label === 'Total' ? bold : medium
      need = Math.max(need, measure(font, row.label) + depth * indent + frame)
    }
    // The corner wraps between its words, so only its longest word asks for width.
    const corner = cornerText(model.corner?.label)
    const arrow = sorted === '__rowhead__' ? SORT_ICON : 0
    need = Math.max(need, Math.max(0, ...wordsOf(corner).map(word => head(word))) + headPad + arrow)
    // The deepest labels shown, and the longest of them: six-digit accounts need less than 64px.
    let deepest = 1
    let deep = []
    for (const row of rows) {
      const depth = row.depth || 1
      if (depth > deepest) [deepest, deep] = [depth, []]
      if (depth === deepest && row.label && !deep.includes(row.label)) {
        deep.push(row.label)
        deep.sort((a, b) => b.length - a.length)
        if (deep.length > 3) deep.pop()
      }
    }
    const deepLabel = Math.ceil(Math.max(0, ...deep.map(text => measure(medium, text))) + 2)
    rowHead = { need: Math.ceil(need + 2), deepFrame: frame + (deepest - 1) * indent, deepLabel }
  }

  // A label over several columns never sizes them, but always shows its first word.
  const groups = []
  for (const row of model.header) {
    for (const cell of row) {
      if (!cell.label || ((cell.colspan || 1) < 2 && cell.kind !== 'group')) continue
      const first = wordsOf(cell.label)[0] || ''
      groups.push({
        start: cell.start,
        colspan: cell.colspan,
        need: Math.ceil(head(first) + 2 * padX + (cell.expandable ? CHEVRON : 0) + 2),
      })
    }
  }
  return { columns, rowHead, groups }
}

/**
 * The corner's text, set to break after a level's "›" or before the value's name, never inside
 * one: "Category ›" over "ABC class › Article", not "ABC" over "class".
 */
export function cornerText(label) {
  return String(label ?? '')
    .split(/ ([·›]) /)
    .map((part, i) => (i % 2 ? part : part.replace(/ /g, '\u00a0')))
    .reduce((text, part, i) => (i % 2 ? `${text}\u00a0${part} ` : text + part), '')
}

/** The corner of a one-value pivot cut before the value's name: { lead, value }, or null. */
export function cornerSplit(label) {
  const text = cornerText(label)
  const cut = text.lastIndexOf('\u00a0· ')
  return cut < 0 ? null : { lead: text.slice(0, cut + 3), value: text.slice(cut + 3) }
}

/**
 * What text gives way to when the box is short of room, per key: the column that takes the room
 * (`absorb`, and the row labels, which always do) keeps min(160px, 30%) of a box `width` px wide,
 * any other text min(120px, 22%), and the row labels' deepest level 64px beside its indent.
 */
function floorsOf(sizes, width, absorb) {
  const at = (key, frozen = false) =>
    Math.floor(
      key === absorb || key === '__rowhead__' || frozen
        ? Math.min(ABSORB_FLOOR, ABSORB_SHARE * width)
        : Math.min(TEXT_FLOOR, TEXT_SHARE * width)
    )
  const floors = {}
  for (const column of sizes.columns) {
    if (!column.whole) floors[column.key] = at(column.key, column.frozen)
  }
  if (sizes.rowHead) {
    const { deepFrame, deepLabel } = sizes.rowHead
    const deep = Math.min(deepFrame + Math.min(DEEP_FLOOR, deepLabel || Infinity), DEEP_SHARE * width)
    floors.__rowhead__ = Math.floor(Math.max(at('__rowhead__'), deep))
  }
  return floors
}

/**
 * Text that gives way at one level, the widest first, each down to its floor: widths for
 * `entries` ([{ key, need, floor }]) that take at most `room` px in all, every one whole when they
 * fit. Null when even their floors take more.
 */
export function shareText(entries, room) {
  const at = level => entries.reduce((total, e) => total + Math.min(e.need, Math.max(e.floor, level)), 0)
  if (at(0) > room) return null
  let level = Math.max(0, ...entries.map(e => e.need))
  if (at(level) > room) {
    let low = 0
    for (let i = 0; i < 40 && level - low > 0.25; i++) {
      const mid = (low + level) / 2
      if (at(mid) > room) level = mid
      else low = mid
    }
    // Rounded down: the text takes every pixel it was given, never one more.
    level = Math.floor(low)
  }
  return Object.fromEntries(entries.map(e => [e.key, Math.min(e.need, Math.max(e.floor, level))]))
}

/**
 * Widths for a box `width` px wide, from measureTable's sizes.
 *
 *   options  { lane, laneGap, absorb, spread }: a bar's lane at this width, the room between it and its
 *            figure, and the key of the column that takes the room the box has to spare (the row
 *            labels, or a flat table's identity). `spread` gives spare room to the data columns
 *            at one width where their content allows, for a pivot's repeated periods.
 *
 * Returns { widths, wrapped, figures, overflow } in whole px: widths per column key (and
 * `__rowhead__`), spanning the box exactly while the table can fit; wrapped the figure columns whose
 * header takes two lines; figures what each column that is never cut needs on its own; overflow
 * whether the table is wider than the box even so.
 */
export function allocateWidths(sizes, width, { lane = 72, laneGap = 10, absorb = null, spread = false } = {}) {
  const absorber =
    absorb ??
    (sizes.rowHead ? '__rowhead__' : (sizes.columns.find(column => !column.whole)?.key ?? sizes.columns[0]?.key))
  const widths = {}
  const figures = {}
  const wrapped = new Set()
  const withLane = column => column.content + (column.bar ? Math.ceil(lane + laneGap) : 0)
  // Text and the row labels, which give way: { key, need, floor }. The frozen labels among them
  // (the row labels, or a flat table's leading text) take back first what a scrolling box leaves.
  const text = []
  let label = null
  for (const column of sizes.columns) {
    const content = withLane(column)
    if (column.authored) {
      // Drawn as written, except that a reading never cut still fits, and its header's first word.
      widths[column.key] = Math.max(column.authored, column.whole ? content : 0, column.firstWord || 0)
      continue
    }
    widths[column.key] = Math.max(content, column.head)
    if (column.whole) {
      figures[column.key] = content
      continue
    }
    const entry = { key: column.key }
    if (column.frozen) label = entry
    text.push(entry)
  }
  if (sizes.rowHead) {
    widths.__rowhead__ = sizes.rowHead.need
    label = { key: '__rowhead__' }
    text.push(label)
  }
  const sum = () => Object.values(widths).reduce((total, w) => total + w, 0)

  // Figure headers wrap to two lines, the largest saving first, only as far as the box needs.
  const wrapHeaders = (short, excess) => {
    const savings = sizes.columns
      .filter(column => column.numeric && !column.authored && Boolean(column.short) === short)
      .map(column => ({ key: column.key, to: Math.max(withLane(column), column.headWrapped) }))
      .filter(saving => saving.to < widths[saving.key])
      .sort((a, b) => widths[b.key] - b.to - (widths[a.key] - a.to))
    const done = []
    for (const saving of savings) {
      if (excess <= 0) break
      done.push({ key: saving.key, from: widths[saving.key] })
      excess -= widths[saving.key] - saving.to
      widths[saving.key] = saving.to
      wrapped.add(saving.key)
    }
    return done
  }
  // Text gives way, all of it at one level, the widest first, each down to its floor: false when
  // even that leaves the table wider than the box.
  const fit = () => {
    const room = width - sum() + text.reduce((total, entry) => total + widths[entry.key], 0)
    const shared = shareText(text, room)
    if (shared) Object.assign(widths, shared)
    return Boolean(shared)
  }
  // A table wider than its box even then scrolls, and its first screen ends on a column's edge.
  // Its text stays at its floor, so the columns that then fit stand whole in it (on a phone the
  // first figure, whenever the floors allow), and the room left goes to the frozen labels while
  // they are cut, then to the text in view at one level, then evenly to the columns in view. Past
  // it, text keeps its whole width up to what the box shows beside the frozen labels, so a reader
  // who scrolls to it reads it whole.
  const firstScreen = () => {
    for (const entry of text) widths[entry.key] = entry.floor
    const keys = [...(sizes.rowHead ? ['__rowhead__'] : []), ...sizes.columns.map(column => column.key)]
    let shown = 0
    let left = width
    while (shown < keys.length && widths[keys[shown]] <= left) left -= widths[keys[shown++]]
    const inView = new Set(keys.slice(0, shown))
    if (label && inView.has(label.key)) {
      const give = Math.min(left, label.need - widths[label.key])
      widths[label.key] += give
      left -= give
    }
    const words = text.filter(entry => entry !== label && inView.has(entry.key))
    const before = words.reduce((total, entry) => total + widths[entry.key], 0)
    Object.assign(
      widths,
      shareText(
        words.map(entry => ({ ...entry, floor: widths[entry.key] })),
        before + left
      )
    )
    left = Math.floor(left - words.reduce((total, entry) => total + widths[entry.key], 0) + before)
    const frozen = sizes.rowHead ? '__rowhead__' : sizes.columns[0]?.frozen ? sizes.columns[0].key : null
    const canGrow = key => key === '__rowhead__' || !sizes.columns.find(column => column.key === key)?.authored
    const others = keys.slice(0, shown).filter(key => key !== frozen && canGrow(key))
    const spread = others.length ? others : keys.slice(0, shown).filter(canGrow)
    if (spread.length) {
      spread.forEach((key, i) => (widths[key] += Math.floor(left / spread.length) + (i < left % spread.length ? 1 : 0)))
    }
    const beside = frozen ? widths[frozen] : 0
    for (const entry of text) {
      if (!inView.has(entry.key)) widths[entry.key] = Math.min(entry.need, Math.max(entry.floor, width - beside - PEEK))
    }
  }

  // 1. Long figure headers take a second line before any text is cut.
  wrapHeaders(false, sum() - width)
  // 2. A label over several columns shows at least its first word: the last of them widens for it.
  for (const group of sizes.groups) {
    const spanned = sizes.columns.slice(group.start, group.start + group.colspan)
    const short = group.need - spanned.reduce((total, column) => total + (widths[column.key] || 0), 0)
    const grows = spanned.findLast(column => !column.authored)
    if (short > 0 && grows) widths[grows.key] += short
  }
  const floors = floorsOf(sizes, width, absorber)
  for (const entry of text) {
    entry.need = widths[entry.key]
    entry.floor = Math.min(entry.need, floors[entry.key])
  }
  // 3. Text gives way.
  if (!fit()) {
    // 4. Short figure headers take a second line too, for what the text cannot give.
    const room = text.reduce((total, entry) => total + entry.need - entry.floor, 0)
    const shortened = wrapHeaders(true, sum() - width - room)
    if (!fit()) {
      // 5. The table scrolls anyway: short headers keep their line unless a long one has given
      // the header a second.
      if (wrapped.size === shortened.length) {
        for (const { key, from } of shortened) {
          widths[key] = from
          wrapped.delete(key)
        }
      }
      firstScreen()
    }
  }
  // A matrix gives its periods balanced space, keeping the labels at their content width.
  // Wider readings remain whole and authored widths stay fixed. Only spare space is shared:
  // a narrow matrix keeps the same floors, wrapping and scroll boundaries as any other table.
  if (spread && sizes.rowHead) {
    const preferred = Math.max(widths.__rowhead__, Math.floor(Math.min(ABSORB_FLOOR, ABSORB_SHARE * width)))
    widths.__rowhead__ += Math.min(preferred - widths.__rowhead__, Math.max(0, width - sum()))
  }
  const slack = width - sum()
  const growing = spread ? sizes.columns.filter(column => !column.authored).map(column => column.key) : []
  if (slack > 0 && growing.length) {
    const budget = growing.reduce((total, key) => total + widths[key], 0) + Math.floor(slack)
    const at = level => growing.reduce((total, key) => total + Math.max(widths[key], level), 0)
    let low = Math.min(...growing.map(key => widths[key]))
    let high = Math.max(...growing.map(key => widths[key])) + Math.ceil(slack) + 1
    while (high - low > 1) {
      const mid = Math.floor((low + high) / 2)
      if (at(mid) <= budget) low = mid
      else high = mid
    }
    let left = budget - at(low)
    for (const key of growing) {
      const extra = widths[key] <= low && left > 0 ? 1 : 0
      widths[key] = Math.max(widths[key], low) + extra
      left -= extra
    }
  } else if (slack > 0 && absorber in widths) {
    widths[absorber] += slack
  }

  return { widths, wrapped, figures, overflow: sum() > width }
}

/**
 * Widths for paper, where text wraps instead of ending in an ellipsis. Each column takes its
 * content: a figure, code or date whole and on one line, its header on two lines (`widths`) or on
 * one (`oneLine`), an authored one as written; the row labels and text on one line, from every row
 * they print, an authored text at least as written. `text` lists what wraps once the page is full,
 * as { key, need, floor }, its floor as on screen in a box `width` px wide.
 */
export function measureColumns(model, options) {
  const sizes = measureTable(model, options)
  if (!sizes) return null
  const { barWidth = 72, width = 0, absorb = null } = options
  const floors = floorsOf(sizes, width, absorb)
  const widths = {}
  const oneLine = {}
  const whole = new Set()
  const text = []
  for (const column of sizes.columns) {
    const content = column.content + (column.bar ? barWidth + 10 : 0)
    if (column.whole) {
      whole.add(column.key)
      if (column.authored) {
        widths[column.key] = oneLine[column.key] = Math.max(column.authored, content, column.firstWord || 0)
      } else {
        widths[column.key] = Math.max(content, column.headWrapped)
        oneLine[column.key] = Math.max(content, column.head)
      }
      continue
    }
    const need = Math.max(content, column.head, column.authored || 0)
    widths[column.key] = oneLine[column.key] = need
    text.push({ key: column.key, need, floor: Math.min(need, column.authored || floors[column.key]) })
  }
  if (sizes.rowHead) {
    const need = Math.max(sizes.rowHead.need, 64)
    widths.__rowhead__ = oneLine.__rowhead__ = need
    text.push({ key: '__rowhead__', need, floor: Math.min(need, floors.__rowhead__) })
  }
  return { widths, oneLine, whole, text }
}
