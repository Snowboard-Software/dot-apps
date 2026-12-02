/**
 * Currency symbols for columns whose name ends in a currency code, like
 * "revenue_eur". App tables, and chat tables saved before the backend sent
 * display specs (`column_formats`), are formatted this way.
 */
const SYMBOLS = {
  aed: 'د.إ',
  afn: '؋',
  all: 'L',
  amd: '֏',
  ang: 'ƒ',
  aoa: 'Kz',
  ars: '$',
  aud: '$',
  awg: 'ƒ',
  azn: '₼',
  bam: 'KM',
  bbd: '$',
  bdt: '৳',
  bgn: 'лв',
  bhd: '.د.ب',
  bif: 'FBu',
  bmd: '$',
  bnd: '$',
  bob: 'Bs.',
  brl: 'R$',
  bsd: '$',
  btn: 'Nu.',
  bwp: 'P',
  byn: 'Br',
  bzd: '$',
  cad: '$',
  cdf: 'FC',
  chf: 'CHF',
  clp: '$',
  cny: '¥',
  cop: '$',
  crc: '₡',
  cup: '$',
  cve: '$',
  czk: 'Kč',
  djf: 'Fdj',
  dkk: 'kr',
  dop: 'RD$',
  dzd: 'د.ج',
  egp: '£',
  ern: 'Nfk',
  etb: 'Br',
  eur: '€',
  fjd: '$',
  fkp: '£',
  gbp: '£',
  gel: '₾',
  ghs: '₵',
  gip: '£',
  gnf: 'FG',
  gtq: 'Q',
  hkd: '$',
  hnl: 'L',
  hrk: 'kn',
  huf: 'Ft',
  idr: 'Rp',
  ils: '₪',
  inr: '₹',
  iqd: 'ع.د',
  irr: '﷼',
  isk: 'kr',
  jmd: '$',
  jpy: '¥',
  kes: 'KSh',
  kzt: '₸',
  ngn: '₦',
  nok: 'kr',
  nzd: '$',
  php: '₱',
  pln: 'zł',
  rub: '₽',
  sar: '﷼',
  usd: '$',
  zar: 'R',
}

// Codes that are also words or acronyms: users_all, net_irr, revenue_std. Each
// names a currency only beside a word for money (revenue_cad, cost_all).
const AMBIGUOUS_CODES = new Set([
  'all',
  'try',
  'cup',
  'gel',
  'bob',
  'top',
  'ern',
  'mad',
  'pen',
  'sos',
  'irr',
  'std',
  'cdf',
  'gip',
  'cad',
])
// Words that name an amount. "net" and "gross" only qualify one: a net_irr is a rate.
const MONEY_WORDS = new Set([
  'revenue',
  'sales',
  'price',
  'prices',
  'cost',
  'costs',
  'amount',
  'amounts',
  'spend',
  'budget',
  'income',
  'profit',
  'fee',
  'fees',
  'payment',
  'payments',
  'salary',
  'arr',
  'mrr',
  'gmv',
  'aov',
  'ltv',
  'cac',
  'value',
])

/**
 * The words of a column name, lowercased: split on anything that is not a
 * letter or digit and at camelCase seams, so "OrderID", "Order ID" and
 * "order_id" all read [order, id].
 */
export function columnWords(name) {
  return String(name ?? '')
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2')
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
}

/**
 * The currency code a column's name declares as its last word ("revenue_eur"
 * gives "EUR"), or null. An ambiguous code counts only beside a money word.
 */
export function currencyCode(columnName) {
  if (typeof columnName !== 'string') return null
  const words = columnWords(columnName)
  const code = words[words.length - 1]
  if (!code || !Object.hasOwn(SYMBOLS, code)) return null
  if (AMBIGUOUS_CODES.has(code) && !words.slice(0, -1).some(word => MONEY_WORDS.has(word))) return null
  return code.toUpperCase()
}

/** The symbol for a currency code ("EUR" gives "€"), or null for a code this list lacks. */
export function symbolForCurrency(code) {
  const key = typeof code === 'string' ? code.toLowerCase() : ''
  return Object.hasOwn(SYMBOLS, key) ? SYMBOLS[key] : null
}

/** The symbol for a column named like "amount_eur", or null when the name carries no currency code. */
export function currencySymbol(columnName) {
  return symbolForCurrency(currencyCode(columnName))
}
