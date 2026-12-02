/**
 * Value formulas for the native table: arithmetic over aggregated measures.
 *
 *   ACTUAL / TARGET - 1        % vs target
 *   ACTUAL - LY                € vs last year
 *   ACTUAL / total(ACTUAL)     share of the column total
 *   ACTUAL / parent(ACTUAL)    share of the parent row
 *   rank(ACTUAL)               place among the row's siblings, largest first
 *
 * A formula never reads raw rows: every name is the aggregate of that measure
 * in the cell being computed, so a ratio is recomputed at every level (a
 * category's % vs target is its actual over its target, never a sum of its
 * products' percentages).
 *
 * Blank: in + and - a blank measure counts as 0 against another measure, as in
 * Power BI, so a product with no target is over by its whole actual and the
 * variances still add up to their category. A blank never turns into a number
 * through a constant, though: with no target, ACTUAL / TARGET - 1 stays blank
 * instead of reading -100%. * and / propagate blank, and x / 0 is blank.
 *
 * Names are dataset columns or other value ids; `[Revenue EUR]` quotes a name
 * that is not a plain identifier. The grammar is mirrored in
 * app/app_table_spec.py so a bad formula fails the build, not the viewer.
 */

export class FormulaError extends Error {
  constructor(message, position) {
    super(message)
    this.name = 'FormulaError'
    this.position = position
  }
}

const FORMULA_FUNCTIONS = ['total', 'parent', 'abs', 'rank']

const NUMBER_RE = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*/

function tokenize(source) {
  const tokens = []
  let i = 0
  while (i < source.length) {
    const ch = source[i]
    if (/\s/.test(ch)) {
      i++
      continue
    }
    const rest = source.slice(i)
    const number = rest.match(NUMBER_RE)
    if (number) {
      tokens.push({ type: 'num', value: Number(number[0]), pos: i })
      i += number[0].length
      continue
    }
    const name = rest.match(NAME_RE)
    if (name) {
      tokens.push({ type: 'name', value: name[0], pos: i })
      i += name[0].length
      continue
    }
    if (ch === '[') {
      const end = source.indexOf(']', i + 1)
      if (end === -1) throw new FormulaError('A [name] is missing its closing ]', i)
      const quoted = source.slice(i + 1, end).trim()
      if (!quoted) throw new FormulaError('[] needs a column name inside', i)
      tokens.push({ type: 'name', value: quoted, pos: i, quoted: true })
      i = end + 1
      continue
    }
    if ('+-*/()'.includes(ch)) {
      tokens.push({ type: ch, pos: i })
      i++
      continue
    }
    throw new FormulaError(`Unexpected character "${ch}"`, i)
  }
  return tokens
}

/** Parse a formula into a small AST. Throws FormulaError with a position. */
export function parseFormula(source) {
  const text = String(source ?? '')
  const tokens = tokenize(text)
  let index = 0
  const peek = () => tokens[index]
  const take = () => tokens[index++]

  function expect(type) {
    const token = take()
    if (!token || token.type !== type) {
      throw new FormulaError(`Expected "${type}"`, token ? token.pos : text.length)
    }
    return token
  }

  function primary() {
    const token = take()
    if (!token) throw new FormulaError('The formula ends too early', text.length)
    if (token.type === 'num') return { type: 'num', value: token.value }
    if (token.type === '(') {
      const inner = additive()
      expect(')')
      return inner
    }
    if (token.type === 'name') {
      const next = peek()
      if (!token.quoted && next && next.type === '(') {
        const fn = token.value.toLowerCase()
        if (!FORMULA_FUNCTIONS.includes(fn)) {
          throw new FormulaError(`Unknown function "${token.value}" (use ${FORMULA_FUNCTIONS.join(', ')})`, token.pos)
        }
        take()
        const arg = additive()
        expect(')')
        return { type: 'call', fn, arg }
      }
      return { type: 'ref', name: token.value }
    }
    throw new FormulaError(`Unexpected "${token.type}"`, token.pos)
  }

  function unary() {
    const token = peek()
    if (token && token.type === '-') {
      take()
      return { type: 'neg', arg: unary() }
    }
    if (token && token.type === '+') {
      take()
      return unary()
    }
    return primary()
  }

  function multiplicative() {
    let node = unary()
    while (peek() && (peek().type === '*' || peek().type === '/')) {
      const op = take().type
      node = { type: 'bin', op, left: node, right: unary() }
    }
    return node
  }

  function additive() {
    let node = multiplicative()
    while (peek() && (peek().type === '+' || peek().type === '-')) {
      const op = take().type
      node = { type: 'bin', op, left: node, right: multiplicative() }
    }
    return node
  }

  if (!tokens.length) throw new FormulaError('The formula is empty', 0)
  const ast = additive()
  if (index < tokens.length) throw new FormulaError('Unexpected text after the formula', tokens[index].pos)
  return ast
}

/** Every name the formula reads, in first-use order. */
export function formulaNames(ast, out = []) {
  if (!ast) return out
  if (ast.type === 'ref' && !out.includes(ast.name)) out.push(ast.name)
  if (ast.type === 'bin') {
    formulaNames(ast.left, out)
    formulaNames(ast.right, out)
  }
  if (ast.type === 'neg' || ast.type === 'call') formulaNames(ast.arg, out)
  return out
}

function isBlank(value) {
  return value === null || value === undefined || Number.isNaN(value)
}

function isConstant(node) {
  if (node.type === 'num') return true
  if (node.type === 'neg') return isConstant(node.arg)
  if (node.type === 'bin') return isConstant(node.left) && isConstant(node.right)
  return false
}

/**
 * Competition rank, largest first: [5, 9, 9, 2] ranks [3, 1, 1, 4]. Blank values
 * rank blank; values within float noise of each other tie.
 */
export function competitionRanks(values) {
  const order = values
    .map((value, index) => ({ value, index }))
    .filter(entry => !isBlank(entry.value))
    .sort((a, b) => b.value - a.value)
  const ranks = new Array(values.length).fill(null)
  order.forEach((entry, position) => {
    const previous = order[position - 1]
    const tie =
      previous &&
      Math.abs(previous.value - entry.value) <= 1e-9 * Math.max(Math.abs(previous.value), Math.abs(entry.value))
    ranks[entry.index] = tie ? ranks[previous.index] : position + 1
  })
  return ranks
}

/**
 * Evaluate at a cell. `scope` supplies:
 *   read(name, cell)  → the aggregate of a measure (null when blank)
 *   total(cell)       → the cell at the column total (the root row)
 *   parent(cell)      → the cell one row level up
 *   rank(ast, cell)   → the cell's rank of `ast` among its sibling rows
 */
export function evaluateFormula(ast, cell, scope) {
  switch (ast.type) {
    case 'num':
      return ast.value
    case 'ref':
      return scope.read(ast.name, cell)
    case 'neg': {
      const value = evaluateFormula(ast.arg, cell, scope)
      return isBlank(value) ? null : -value
    }
    case 'call': {
      if (ast.fn === 'abs') {
        const value = evaluateFormula(ast.arg, cell, scope)
        return isBlank(value) ? null : Math.abs(value)
      }
      if (ast.fn === 'rank') return scope.rank ? scope.rank(ast.arg, cell) : null
      const moved = ast.fn === 'total' ? scope.total(cell) : scope.parent(cell)
      return moved ? evaluateFormula(ast.arg, moved, scope) : null
    }
    case 'bin': {
      const left = evaluateFormula(ast.left, cell, scope)
      const right = evaluateFormula(ast.right, cell, scope)
      if (ast.op === '+' || ast.op === '-') {
        if (isBlank(left) && isBlank(right)) return null
        if ((isBlank(left) && isConstant(ast.right)) || (isBlank(right) && isConstant(ast.left))) return null
        const a = isBlank(left) ? 0 : left
        const b = isBlank(right) ? 0 : right
        return ast.op === '+' ? a + b : a - b
      }
      if (isBlank(left) || isBlank(right)) return null
      if (ast.op === '*') return left * right
      if (right === 0) return null
      return left / right
    }
    default:
      return null
  }
}
