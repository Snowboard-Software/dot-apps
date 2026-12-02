/**
 * A tree filter's selection: the paths a viewer picked through a hierarchy
 * (Category → Subcategory → Product), kept minimal so the SQL stays short.
 *
 *   [['Food'], ['Beverages', 'Water']]   all of Food, and Water under Beverages
 *   null                                 nothing narrows: every row
 *
 * Picking every child of a node folds them into the node; unpicking one child
 * of a picked node splits the node into its remaining children; picking every
 * top-level node is the same as picking nothing, unless the tree was cut off
 * at OPTIONS_LIMIT and "every" may not be every. Mirrors
 * `normalize_tree_value` in app/params/rewrite.py, which renders the paths as
 * one SQL predicate.
 */

// app_compiler's _OPTIONS_LIMIT, the most options any filter lists (a dropdown's values, a
// tree's paths): an options query returns one row more when it cuts.
export const OPTIONS_LIMIT = 10000
// A long list opens fast: a filter draws this many matching rows and asks for a search to reach the rest.
export const SHOWN_OPTIONS = 400
const BLANK = '(blank)'
// An empty string is a value of its own: picking it reads `= ''`, never `IS NULL`.
const EMPTY = '(empty)'
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

const isScalar = v => v === null || ['string', 'number', 'boolean'].includes(typeof v)
const startsWith = (path, prefix) => prefix.length <= path.length && prefix.every((v, i) => v === path[i])
export const pathKey = path => JSON.stringify(path)
// Plain ASCII folds to its lowercase, letter for letter, so its positions need no map.
const PLAIN_ASCII = /^[\x20-\x7e]*$/

/** Text as a search reads it: no accents, no case, so "Turchen" finds "Türchen". */
export function foldText(text) {
  const source = String(text ?? '')
  return PLAIN_ASCII.test(source)
    ? source.toLowerCase()
    : source
        .normalize('NFD')
        .replace(/\p{Mn}+/gu, '')
        .toLowerCase()
}

/** The words a search box holds, folded. A match holds every one of them. */
export function searchWords(query) {
  return foldText(query).split(/\s+/).filter(Boolean)
}

/**
 * Where any of `words` occurs in `text`, as [start, end) ranges in the text as
 * written (an accented letter counts as the letter it folds to), sorted and
 * merged; null when none occurs. Used to set matches in bold.
 */
export function matchRanges(text, words) {
  const source = String(text ?? '')
  const wanted = (words || []).map(foldText).filter(Boolean)
  if (!source || !wanted.length) return null
  let folded = foldText(source)
  let start = null // folded position -> where its letter starts in the source
  let end = null // folded position -> where its letter, with any marks after it, ends
  // "Türchen" folds letter for letter ("turchen"); only text with combining marks or
  // letters that fold to more than one needs the map.
  if (folded.length !== source.length || /\p{Mn}/u.test(source)) {
    folded = ''
    start = []
    end = []
    for (let i = 0; i < source.length; ) {
      const char = String.fromCodePoint(source.codePointAt(i))
      const piece = foldText(char)
      for (let k = 0; k < piece.length; k++) {
        start.push(i)
        end.push(i + char.length)
      }
      // A combining mark folds to nothing: it stays with the letter before it.
      if (!piece && end.length) end[end.length - 1] = i + char.length
      folded += piece
      i += char.length
    }
  }
  const ranges = []
  for (const word of wanted) {
    for (let at = folded.indexOf(word); at >= 0; at = folded.indexOf(word, at + word.length)) {
      const last = at + word.length - 1
      ranges.push(start ? [start[at], end[last]] : [at, last + 1])
    }
  }
  if (!ranges.length) return null
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const merged = [ranges[0]]
  for (const range of ranges.slice(1)) {
    const previous = merged[merged.length - 1]
    if (range[0] <= previous[1]) previous[1] = Math.max(previous[1], range[1])
    else merged.push(range)
  }
  return merged
}

/** Paths as the canonical, minimal list, or null when nothing narrows. */
export function normalizeTreeValue(value) {
  if (value === null || value === undefined || value === '') return null
  let list = value
  if (typeof list === 'string') {
    try {
      list = JSON.parse(list)
    } catch {
      return null
    }
    // A link holding one path reads back as that path itself: ["Food"].
    const onePath = Array.isArray(list) && list.length && list.every(isScalar)
    if (onePath && !list.some(v => typeof v === 'string' && v.trim().startsWith('['))) list = [list]
  }
  if (!Array.isArray(list)) return null
  const paths = []
  for (let item of list) {
    if (typeof item === 'string') {
      try {
        item = JSON.parse(item)
      } catch {
        continue
      }
    }
    if (!Array.isArray(item) || !item.length || !item.every(isScalar)) continue
    paths.push(item)
  }
  // A path under a picked ancestor adds nothing; looking up its own prefixes keeps this linear.
  const byKey = new Map(paths.map(p => [pathKey(p), p]))
  const kept = [...byKey.values()].filter(path => {
    for (let depth = 1; depth < path.length; depth++) if (byKey.has(pathKey(path.slice(0, depth)))) return false
    return true
  })
  return kept.length ? kept : null
}

function resolveColumn(name, keys) {
  if (keys.includes(name)) return name
  const folded = keys.filter(k => k.toLowerCase() === String(name).toLowerCase())
  return folded.length === 1 ? folded[0] : null
}

/**
 * The hierarchy from the options rows (one row per leaf path). Children sort
 * by label, blanks last. Every node knows its path, depth and leaf count.
 */
export function buildTree(rows, levels) {
  const root = { key: '[]', path: [], depth: 0, children: [], parent: null, label: 'All' }
  if (!rows?.length || !levels?.length) return { root, nodes: new Map(), levels: 0, complete: true }
  const complete = rows.length <= OPTIONS_LIMIT
  if (!complete) rows = rows.slice(0, OPTIONS_LIMIT)
  const keys = Object.keys(rows[0])
  const columns = levels.map(level => resolveColumn(level, keys))
  const byKey = new Map()
  for (const row of rows) {
    let parent = root
    for (let depth = 0; depth < columns.length; depth++) {
      const column = columns[depth]
      if (!column) break
      const raw = row[column]
      const value = raw === undefined ? null : raw
      const path = [...parent.path, value]
      const key = pathKey(path)
      let node = byKey.get(key)
      if (!node) {
        const label = value === null ? BLANK : value === '' ? EMPTY : String(value)
        node = { key, path, value, label, depth: depth + 1, children: [], parent, search: foldText(label) }
        byKey.set(key, node)
        parent.children.push(node)
      }
      parent = node
    }
  }
  const unnamed = node => node.value === null || node.value === ''
  const order = (a, b) => unnamed(a) - unnamed(b) || collator.compare(a.label, b.label)
  const sortDeep = node => {
    node.children.sort(order)
    node.children.forEach(sortDeep)
    node.leaves = node.children.length ? node.children.reduce((n, c) => n + c.leaves, 0) : 1
  }
  sortDeep(root)
  return { root, nodes: byKey, levels: columns.filter(Boolean).length, complete }
}

/** 'all' when the node or an ancestor is picked, 'some' when a descendant is, else 'none'. */
export function nodeState(node, selection) {
  if (!selection) return 'none'
  if (selection.some(p => startsWith(node.path, p))) return 'all'
  if (selection.some(p => p.length > node.path.length && startsWith(p, node.path))) return 'some'
  return 'none'
}

/** Pick or unpick a node; returns the new minimal selection (null = all rows). */
export function toggleNode(selection, node, tree) {
  const current = selection ? selection.map(p => [...p]) : []
  let next
  if (nodeState(node, selection) === 'all') {
    // Unpick: replace the picked ancestor (or the node) with everything on the
    // way down except this node's own branch.
    const ancestor = current.find(p => startsWith(node.path, p))
    next = current.filter(p => p !== ancestor)
    let walker = tree.nodes.get(pathKey(ancestor)) || tree.root
    for (let depth = ancestor.length; depth < node.path.length; depth++) {
      const towards = node.path[depth]
      for (const child of walker.children) {
        if (child.value !== towards) next.push(child.path)
      }
      walker = walker.children.find(c => c.value === towards)
      if (!walker) break
    }
    next = next.filter(p => !startsWith(p, node.path))
  } else {
    next = current.filter(p => !startsWith(p, node.path))
    next.push(node.path)
  }
  return foldSelection(next, tree)
}

/** Fold fully picked siblings into their parent, all the way up, when the tree is whole. */
function foldSelection(paths, tree) {
  let selection = normalizeTreeValue(paths) || []
  let changed = tree.complete !== false
  while (changed && selection.length) {
    changed = false
    const picked = new Set(selection.map(pathKey))
    for (const path of selection) {
      const parent = path.length > 1 ? tree.nodes.get(pathKey(path.slice(0, -1))) : tree.root
      if (!parent || parent.children.length === 0) continue
      if (parent.children.every(child => picked.has(child.key))) {
        if (parent === tree.root) return null
        selection = normalizeTreeValue([...selection.filter(p => !startsWith(p, parent.path)), parent.path]) || []
        changed = true
        break
      }
    }
  }
  return selection.length ? selection : null
}

/**
 * The rows the dropdown shows: top-level nodes and the children of open ones,
 * or, while searching, every match with its ancestors (opened). A match's own
 * children stay folded until opened, so "linsen" lists the products called
 * Linsen… and the categories holding them, not the whole tree. A node matches
 * when its label holds every word typed, ignoring case and accents.
 */
export function visibleNodes(tree, { expanded = new Set(), query = '' } = {}) {
  const words = searchWords(query)
  const out = []
  if (!words.length) {
    const walk = (node, depth) => {
      for (const child of node.children) {
        out.push({ node: child, depth, open: expanded.has(child.key), hasChildren: child.children.length > 0 })
        if (child.children.length && expanded.has(child.key)) walk(child, depth + 1)
      }
    }
    walk(tree.root, 0)
    return out
  }
  const matches = new Set()
  const opened = new Set()
  for (const node of tree.nodes.values()) {
    if (!words.every(word => node.search.includes(word))) continue
    matches.add(node.key)
    for (let n = node.parent; n && n.depth > 0; n = n.parent) opened.add(n.key)
  }
  // An ancestor of a match opens to show the matches; one opened by hand shows everything.
  const walk = (node, depth, showAll) => {
    for (const child of node.children) {
      if (!showAll && !matches.has(child.key) && !opened.has(child.key)) continue
      const open = opened.has(child.key) || expanded.has(child.key)
      out.push({ node: child, depth, open, match: matches.has(child.key), hasChildren: child.children.length > 0 })
      if (child.children.length && open) walk(child, depth + 1, expanded.has(child.key))
    }
  }
  walk(tree.root, 0, false)
  return out
}

/** What the filter pill says: "Beverages › Water", "Food +2", or '' for all. */
export function summarizeSelection(selection, tree) {
  if (!selection?.length) return ''
  const label = path => {
    const node = tree?.nodes?.get(pathKey(path))
    const labels = node ? [] : path.map(v => (v === null ? BLANK : v === '' ? EMPTY : String(v)))
    for (let n = node; n && n.depth > 0; n = n.parent) labels.unshift(n.label)
    return labels.join(' › ')
  }
  const first = label(selection[0])
  return selection.length === 1 ? first : `${first} +${selection.length - 1}`
}
