/** Base color presets: neutral palettes for backgrounds, borders, cards. */
const BASE_COLORS = {
  stone: {
    light: {
      background: '0 0% 100%',
      foreground: '24 10% 10%',
      card: '0 0% 100%',
      'card-foreground': '24 10% 10%',
      border: '24 6% 90%',
      input: '24 6% 90%',
      muted: '30 10% 96%',
      'muted-foreground': '24 5% 45%',
      accent: '30 15% 93%',
      'accent-foreground': '24 10% 10%',
      secondary: '30 10% 96%',
      'secondary-foreground': '24 10% 10%',
      popover: '0 0% 100%',
      'popover-foreground': '24 10% 10%',
    },
    // Dark: Dot's warm grays at the lightness the hue-less values had.
    dark: {
      background: '20 14% 4%',
      foreground: '33.3 27.3% 93.5%',
      card: '20 14% 4%',
      'card-foreground': '33.3 27.3% 93.5%',
      border: '33.3 12% 14.7%',
      input: '33.3 12% 14.7%',
      muted: '34.3 14.3% 9.6%',
      'muted-foreground': '30 7.5% 63.5%',
      accent: '33.3 12% 14.7%',
      'accent-foreground': '33.3 27.3% 93.5%',
      secondary: '34.3 14.3% 9.6%',
      'secondary-foreground': '33.3 27.3% 93.5%',
      popover: '20 14% 4%',
      'popover-foreground': '33.3 27.3% 93.5%',
    },
  },
  zinc: {
    light: {
      background: '0 0% 100%',
      foreground: '240 10% 3.9%',
      card: '0 0% 100%',
      'card-foreground': '240 10% 3.9%',
      border: '240 5.9% 90%',
      input: '240 5.9% 90%',
      muted: '240 4.8% 95.9%',
      'muted-foreground': '240 3.8% 46.1%',
      accent: '240 4.8% 95.9%',
      'accent-foreground': '240 5.9% 10%',
      secondary: '240 4.8% 95.9%',
      'secondary-foreground': '240 5.9% 10%',
      popover: '0 0% 100%',
      'popover-foreground': '240 10% 3.9%',
    },
    dark: {
      background: '240 10% 3.9%',
      foreground: '0 0% 98%',
      card: '240 10% 3.9%',
      'card-foreground': '0 0% 98%',
      border: '240 3.7% 15.9%',
      input: '240 3.7% 15.9%',
      muted: '240 3.7% 15.9%',
      'muted-foreground': '240 5% 64.9%',
      accent: '240 3.7% 15.9%',
      'accent-foreground': '0 0% 98%',
      secondary: '240 3.7% 15.9%',
      'secondary-foreground': '0 0% 98%',
      popover: '240 10% 3.9%',
      'popover-foreground': '0 0% 98%',
    },
  },
  slate: {
    light: {
      background: '0 0% 100%',
      foreground: '222.2 84% 4.9%',
      card: '0 0% 100%',
      'card-foreground': '222.2 84% 4.9%',
      border: '214.3 31.8% 91.4%',
      input: '214.3 31.8% 91.4%',
      muted: '210 40% 96.1%',
      'muted-foreground': '215.4 16.3% 46.9%',
      accent: '210 40% 96.1%',
      'accent-foreground': '222.2 47.4% 11.2%',
      secondary: '210 40% 96.1%',
      'secondary-foreground': '222.2 47.4% 11.2%',
      popover: '0 0% 100%',
      'popover-foreground': '222.2 84% 4.9%',
    },
    dark: {
      background: '222.2 84% 4.9%',
      foreground: '210 40% 98%',
      card: '222.2 84% 4.9%',
      'card-foreground': '210 40% 98%',
      border: '217.2 32.6% 17.5%',
      input: '217.2 32.6% 17.5%',
      muted: '217.2 32.6% 17.5%',
      'muted-foreground': '215 20.2% 65.1%',
      accent: '217.2 32.6% 17.5%',
      'accent-foreground': '210 40% 98%',
      secondary: '217.2 32.6% 17.5%',
      'secondary-foreground': '210 40% 98%',
      popover: '222.2 84% 4.9%',
      'popover-foreground': '210 40% 98%',
    },
  },
  gray: {
    light: {
      background: '0 0% 100%',
      foreground: '224 71.4% 4.1%',
      card: '0 0% 100%',
      'card-foreground': '224 71.4% 4.1%',
      border: '220 13% 91%',
      input: '220 13% 91%',
      muted: '220 14.3% 95.9%',
      'muted-foreground': '220 8.9% 46.1%',
      accent: '220 14.3% 95.9%',
      'accent-foreground': '220.9 39.3% 11%',
      secondary: '220 14.3% 95.9%',
      'secondary-foreground': '220.9 39.3% 11%',
      popover: '0 0% 100%',
      'popover-foreground': '224 71.4% 4.1%',
    },
    dark: {
      background: '224 71.4% 4.1%',
      foreground: '210 20% 98%',
      card: '224 71.4% 4.1%',
      'card-foreground': '210 20% 98%',
      border: '215 27.9% 16.9%',
      input: '215 27.9% 16.9%',
      muted: '215 27.9% 16.9%',
      'muted-foreground': '217.9 10.6% 64.9%',
      accent: '215 27.9% 16.9%',
      'accent-foreground': '210 20% 98%',
      secondary: '215 27.9% 16.9%',
      'secondary-foreground': '210 20% 98%',
      popover: '224 71.4% 4.1%',
      'popover-foreground': '210 20% 98%',
    },
  },
  neutral: {
    light: {
      background: '0 0% 100%',
      foreground: '0 0% 3.9%',
      card: '0 0% 100%',
      'card-foreground': '0 0% 3.9%',
      border: '0 0% 89.8%',
      input: '0 0% 89.8%',
      muted: '0 0% 96.1%',
      'muted-foreground': '0 0% 45.1%',
      accent: '0 0% 96.1%',
      'accent-foreground': '0 0% 9%',
      secondary: '0 0% 96.1%',
      'secondary-foreground': '0 0% 9%',
      popover: '0 0% 100%',
      'popover-foreground': '0 0% 3.9%',
    },
    dark: {
      background: '0 0% 3.9%',
      foreground: '0 0% 98%',
      card: '0 0% 3.9%',
      'card-foreground': '0 0% 98%',
      border: '0 0% 14.9%',
      input: '0 0% 14.9%',
      muted: '0 0% 14.9%',
      'muted-foreground': '0 0% 63.9%',
      accent: '0 0% 14.9%',
      'accent-foreground': '0 0% 98%',
      secondary: '0 0% 14.9%',
      'secondary-foreground': '0 0% 98%',
      popover: '0 0% 3.9%',
      'popover-foreground': '0 0% 98%',
    },
  },
}

/** Space levels: density of the canvas: card padding, gaps, control sizing.
 *  Level 3 is the default; level 1 also shrinks the base font for true density. */
const SPACE_LEVELS = {
  1: { label: 'Compact', cardPadding: '0.5rem', spacing: '0.7', fontSize: '0.8125rem' },
  2: { label: 'Snug', cardPadding: '0.75rem', spacing: '0.85' },
  3: { label: 'Default', cardPadding: '1rem', spacing: '1' },
  4: { label: 'Relaxed', cardPadding: '1.25rem', spacing: '1.1' },
  5: { label: 'Airy', cardPadding: '1.5rem', spacing: '1.2' },
}

const DEFAULT_SPACE = 3

/** Pre-2026-06 themes stored a named style preset instead of a space level. */
const LEGACY_STYLE_TO_SPACE = { Nova: 3, Vega: 3, Maia: 5, Lyra: 3, Mira: 1 }

/** Resolve a theme's space level (1-5) from `space`, legacy `style`, or default. */
function resolveSpaceLevel(theme) {
  const space = Number(theme?.space)
  if (Number.isInteger(space) && space >= 1 && space <= 5) return space
  return LEGACY_STYLE_TO_SPACE[theme?.style] || DEFAULT_SPACE
}

/** Text levels, how big a chart's own type reads: ticks, labels, readings,
 *  legend, annotations. One scale moves every role together, so an author
 *  picks a reading size rather than seven numbers, and two cards on a page
 *  can never disagree about it. Level 3 is today's look exactly.
 *  `chartTypography.js` turns the scale into both the CSS custom properties
 *  the chart stylesheets read and the canvas font strings `measureText` takes.
 */
const TEXT_LEVELS = {
  1: { label: 'Fine', scale: 0.85 },
  2: { label: 'Small', scale: 0.92 },
  3: { label: 'Default', scale: 1 },
  4: { label: 'Large', scale: 1.15 },
  5: { label: 'Presentation', scale: 1.3 },
}

const DEFAULT_TEXT = 3

/** Resolve a theme's chart text level (1-5). It lives beside `colorPalette`
 *  in the theme's `viz` block, which the backend round-trips as free-form
 *  JSON, a chart setting belongs with the other chart settings. */
function resolveTextLevel(theme) {
  const level = Number(theme?.viz?.text)
  if (Number.isInteger(level) && level >= 1 && level <= 5) return level
  return DEFAULT_TEXT
}

/** Shared chart palettes. Saved themes retain their explicit color arrays. */
const PALETTE_PRESETS = {
  // Paul Tol's qualitative schemes: https://sronpersonalpages.nl/~pault/
  Muted: ['#CC6677', '#332288', '#DDCC77', '#117733', '#88CCEE', '#882255', '#44AA99', '#999933', '#AA4499'],
  Bright: ['#4477AA', '#EE6677', '#228833', '#CCBB44', '#66CCEE', '#AA3377', '#BBBBBB'],
  'High contrast': ['#004488', '#DDAA33', '#BB5566'],
  Dot: ['#E8960A', '#6B4D35', '#B85C0A', '#1fa5de', '#57bebe', '#5e4a86', '#8e80b9', '#C44E52', '#59A14F', '#4E79A7'],
  // Northern lights, cold water and a little late-summer warmth.
  Nordic: [
    '#22A884',
    '#4263EB',
    '#A33A8F',
    '#389BC6',
    '#38556F',
    '#789465',
    '#CE6A9B',
    '#D8A044',
    '#A590C0',
    '#D7836F',
  ],
  Tableau: [
    '#4E79A7',
    '#F28E2B',
    '#E15759',
    '#76B7B2',
    '#59A14F',
    '#EDC949',
    '#AF7AA1',
    '#FF9DA7',
    '#9C755F',
    '#BAB0AB',
  ],
  'Power BI': [
    '#118DFF',
    '#12239E',
    '#E66C37',
    '#6B007B',
    '#E044A7',
    '#744EC2',
    '#D9B300',
    '#D64550',
    '#8a8b94',
    '#4a4c51',
  ],
  Streamlit: [
    '#0068c9',
    '#83c9ff',
    '#ff2b2b',
    '#ffabab',
    '#29b09d',
    '#7defa1',
    '#ff8700',
    '#ffd16a',
    '#6d3fc0',
    '#d5dae5',
  ],
  Fresh: ['#1f47e0', '#247ee8', '#1aabbb', '#1ead7a', '#29cd6c', '#3da832', '#a1d126', '#e5e51f', '#f5b821', '#f79723'],
  Strategy: [
    '#08226C',
    '#00A9F4',
    '#6DE3E8',
    '#2251FF',
    '#12B886',
    '#9C217D',
    '#F17E7E',
    '#108980',
    '#d661d6',
    '#b6b6b6',
  ],
  'Orange-blue': [
    '#1c5998',
    '#1c73b1',
    '#3a87b7',
    '#67add4',
    '#7bc8e2',
    '#fdab67',
    '#fd8938',
    '#f06511',
    '#d74401',
    '#a33202',
  ],
  Colorblind: [
    '#4477AA',
    '#EE6677',
    '#228833',
    '#CCBB44',
    '#66CCEE',
    '#AA3377',
    '#EE8866',
    '#44AA99',
    '#BBCC33',
    '#999933',
  ],
  Pastel: [
    '#66C2A5',
    '#FC8D62',
    '#8DA0CB',
    '#E78AC3',
    '#A6D854',
    '#FFD92F',
    '#E5C494',
    // Set2's own eighth colour is a grey the collapsed tail's wash reads as
    // (2.0 in Lab); Set3's orchid keeps the family and stays a colour.
    '#BC80BD',
    '#FDBF6F',
    '#B2DF8A',
  ],
  'Middle-earth': [
    '#8B6914', // One Ring gold
    '#2C3E1A', // Shire green
    '#4A0E0E', // Mordor crimson
    '#1A3A5C', // Mithril blue
    '#6B4226', // Rohan leather
    '#8FA9BC', // Gondor steel (silver read as the collapsed tail's wash)
    '#2E1A47', // Elven violet
    '#8B4513', // Ent bark
    '#1C3D3D', // Dead Marshes teal
    '#D4A437', // Rivendell amber
  ],
}

const PALETTE_DETAILS = {
  Dot: { description: 'Warm and friendly' },
  Nordic: { description: 'Cool and electric' },
  Strategy: { description: 'Cool and confident' },
  Streamlit: { description: 'Bright color pairs' },
  Tableau: { description: 'Familiar and balanced' },
  'Power BI': { description: 'Bold blue and purple' },
  Bright: { name: 'Paul Tol Bright', description: 'Clear color groups' },
  Muted: { name: 'Paul Tol Muted', description: 'Soft color groups' },
  'High contrast': { description: 'Three strong colors' },
  Fresh: { description: 'Green to gold' },
  'Orange-blue': { description: 'Blue and orange' },
  Colorblind: { description: 'Distinct color groups' },
  Pastel: { description: 'Soft and playful' },
  'Middle-earth': { description: 'Earthy and rich' },
}

const FEATURED_PALETTES = ['Dot', 'Streamlit', 'Tableau', 'Power BI', 'Nordic', 'Strategy']

export {
  BASE_COLORS,
  SPACE_LEVELS,
  DEFAULT_SPACE,
  resolveSpaceLevel,
  PALETTE_PRESETS,
  PALETTE_DETAILS,
  FEATURED_PALETTES,
  TEXT_LEVELS,
  DEFAULT_TEXT,
  resolveTextLevel,
}
