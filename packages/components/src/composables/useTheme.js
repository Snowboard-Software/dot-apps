import { computed, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useOrgStore } from '@/stores/orgStore'
import { fontFamilyCSS } from '@/utils/fontLoader'
import { SPACE_LEVELS, resolveSpaceLevel, resolveTextLevel } from '@/config/themePresets'
import { chartTextCssVars } from '@/components/charts/chartTypography'

export const activePrimaryColor = ref(null)

/**
 * Convert a hex color string to { r, g, b }.
 */
function hexToRgb(hex) {
  const h = hex.replace('#', '')
  return {
    r: parseInt(h.substring(0, 2), 16),
    g: parseInt(h.substring(2, 4), 16),
    b: parseInt(h.substring(4, 6), 16),
  }
}

/**
 * Convert RGB to HSL. Returns { h: 0-360, s: 0-1, l: 0-1 }.
 */
function rgbToHsl(r, g, b) {
  r /= 255
  g /= 255
  b /= 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  let h,
    s,
    l = (max + min) / 2

  if (max === min) {
    h = s = 0
  } else {
    const d = max - min
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
    switch (max) {
      case r:
        h = ((g - b) / d + (g < b ? 6 : 0)) / 6
        break
      case g:
        h = ((b - r) / d + 2) / 6
        break
      case b:
        h = ((r - g) / d + 4) / 6
        break
    }
  }
  return { h: h * 360, s, l }
}

/**
 * Convert HSL to RGB. Returns { r, g, b } in 0-255 range.
 */
function hslToRgb(h, s, l) {
  h /= 360
  let r, g, b
  if (s === 0) {
    r = g = b = l
  } else {
    const hue2rgb = (p, q, t) => {
      if (t < 0) t += 1
      if (t > 1) t -= 1
      if (t < 1 / 6) return p + (q - p) * 6 * t
      if (t < 1 / 2) return q
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
      return p
    }
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s
    const p = 2 * l - q
    r = hue2rgb(p, q, h + 1 / 3)
    g = hue2rgb(p, q, h)
    b = hue2rgb(p, q, h - 1 / 3)
  }
  return {
    r: Math.round(r * 255),
    g: Math.round(g * 255),
    b: Math.round(b * 255),
  }
}

/**
 * Generate a 50–900 color scale from a single hex color.
 * The input hex becomes the 500 shade; lighter/darker shades are
 * derived by interpolating HSL lightness while preserving hue and
 * adjusting saturation slightly.
 */
function generateColorScale(hex) {
  const { r, g, b } = hexToRgb(hex)
  const { h, s, l } = rgbToHsl(r, g, b)

  // Target lightness for each shade (tuned to match the default gold scale)
  const shades = {
    50: { l: 0.97, sFactor: 0.3 },
    100: { l: 0.91, sFactor: 0.5 },
    200: { l: 0.82, sFactor: 0.65 },
    300: { l: 0.7, sFactor: 0.8 },
    400: { l: 0.59, sFactor: 0.9 },
    500: { l: l, sFactor: 1.0 },
    600: { l: l * 0.88, sFactor: 1.0 },
    700: { l: l * 0.76, sFactor: 1.0 },
    800: { l: l * 0.58, sFactor: 0.95 },
    900: { l: l * 0.42, sFactor: 0.9 },
  }

  const scale = {}
  for (const [shade, { l: targetL, sFactor }] of Object.entries(shades)) {
    const adjustedS = Math.min(1, s * sFactor)
    const { r: sr, g: sg, b: sb } = hslToRgb(h, adjustedS, targetL)
    scale[shade] = `${sr} ${sg} ${sb}`
  }
  return scale
}

/**
 * Derive rust (link) shades from a primary hex color.
 * Rust is a darker, warmer variant of the primary — hue shifts ~10° warmer,
 * with lower lightness and high saturation.
 *
 * Returns { DEFAULT, hover, dark, light } as space-separated RGB strings.
 */
function generateRustScale(hex) {
  const { r, g, b } = hexToRgb(hex)
  const { h, s, l } = rgbToHsl(r, g, b)

  // Shift hue ~10° warmer (towards red), clamp saturation high
  const rustH = h - 10
  const rustS = Math.min(1, s * 1.0)

  const variants = {
    DEFAULT: { l: l * 0.8, s: rustS },
    hover: { l: l * 0.67, s: rustS },
    dark: { l: l * 0.55, s: rustS },
    light: { l: l * 1.1, s: rustS * 0.65 },
  }

  const scale = {}
  for (const [name, { l: targetL, s: targetS }] of Object.entries(variants)) {
    const { r: sr, g: sg, b: sb } = hslToRgb(rustH, targetS, Math.min(1, targetL))
    scale[name] = `${sr} ${sg} ${sb}`
  }
  return scale
}

/**
 * Derive Fire's three gradient stops from a primary hex color, spaced like Dot's own
 * (#FFB21A, #F59408, #E85A19): the color itself in the middle, a lighter stop a few degrees
 * one way and a deeper one ~14° the other (toward red for warm colors, toward violet for cool).
 *
 * Returns { from, via, to } as space-separated RGB strings.
 */
function generateFireStops(hex) {
  const { r, g, b } = hexToRgb(hex)
  const { h, s, l } = rgbToHsl(r, g, b)
  const deeper = h < 90 || h > 300 ? -14 : 14
  const stop = (dh, sFactor, dl) => {
    const c = hslToRgb((h + dh + 360) % 360, Math.min(1, s * sFactor), Math.min(0.9, Math.max(0.1, l + dl)))
    return `${c.r} ${c.g} ${c.b}`
  }
  return { from: stop(-deeper / 3, 1.05, 0.06), via: `${r} ${g} ${b}`, to: stop(deeper, 0.92, -0.03) }
}

/**
 * WCAG relative luminance of an sRGB color with 0-255 channels.
 */
function relativeLuminance(r, g, b) {
  const toLinear = c => {
    c /= 255
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b)
}

/**
 * WCAG contrast ratio between two relative luminances.
 */
function contrastRatio(a, b) {
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

/**
 * Return a suitable contrast text color for an "R G B" string.
 */
function contrastTextColor(rgbString) {
  const [r, g, b] = rgbString.split(' ').map(Number)
  const luminance = relativeLuminance(r, g, b)
  const dark = contrastRatio(luminance, relativeLuminance(45, 35, 25))
  const light = contrastRatio(luminance, 1)
  if (light >= dark || luminance <= 0.28) return '#ffffff'
  if (dark < 4.5) return '#000000'
  return '#2D2319'
}

/**
 * Apply a primary color by setting CSS custom properties on :root.
 * Also derives and sets the rust scale, the Fire stops and the contrast text color.
 */
function applyPrimaryColor(hex) {
  const scale = generateColorScale(hex)
  const rustScale = generateRustScale(hex)
  const root = document.documentElement
  for (const [shade, value] of Object.entries(scale)) {
    root.style.setProperty(`--primary-${shade}`, value)
  }
  for (const [stop, value] of Object.entries(generateFireStops(hex))) {
    root.style.setProperty(`--fire-${stop}`, value)
  }
  root.style.setProperty('--rust', rustScale.DEFAULT)
  root.style.setProperty('--rust-hover', rustScale.hover)
  root.style.setProperty('--rust-dark', rustScale.dark)
  root.style.setProperty('--rust-light', rustScale.light)
  // Den on the primary takes the primary's hue, like the Den everywhere else.
  const tint = neutralTintOf(hex)
  const contrastText = contrastTextColor(scale[500])
  const btnText = tint && contrastText === '#2D2319' ? rehue(contrastText, tint) : contrastText
  root.style.setProperty('--primary-btn-text', btnText)
  const checkColor = encodeURIComponent(btnText)
  const glyph = path =>
    `url("data:image/svg+xml,%3csvg viewBox='0 0 16 16' fill='none' stroke='${checkColor}' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round' xmlns='http://www.w3.org/2000/svg'%3e%3cpath d='${path}'/%3e%3c/svg%3e")`
  root.style.setProperty('--primary-checkmark', glyph('M3.5 8.5l3 3 6-6'))
  // The dash of a partly picked set ("select all" with some left out), in the same contrast.
  root.style.setProperty('--primary-checkdash', glyph('M4 8h8'))
  applyNeutrals(hex)
  activePrimaryColor.value = hex
}

/**
 * Remove custom primary color properties, falling back to :root defaults.
 */
function resetToDefault() {
  const root = document.documentElement
  for (const shade of [50, 100, 200, 300, 400, 500, 600, 700, 800, 900]) {
    root.style.removeProperty(`--primary-${shade}`)
  }
  root.style.removeProperty('--rust')
  root.style.removeProperty('--rust-hover')
  root.style.removeProperty('--rust-dark')
  root.style.removeProperty('--rust-light')
  for (const stop of ['from', 'via', 'to']) {
    root.style.removeProperty(`--fire-${stop}`)
  }
  root.style.removeProperty('--primary-btn-text')
  root.style.removeProperty('--primary-checkmark')
  root.style.removeProperty('--primary-checkdash')
  applyNeutrals(null)
  activePrimaryColor.value = null
}

/**
 * Composable that manages the app's primary color theme.
 *
 * Priority chain:
 *   1. Embed `primaryColor` URL param (highest)
 *   2. `org.app_primary_color` from backend
 *   3. CSS :root defaults (gold)
 */
/**
 * Return a valid 6-digit hex (e.g. "#A1B2C3") from the embed `primaryColor`
 * URL param, or null when the param is absent or malformed.
 */
function getValidEmbedColor() {
  const raw = new URLSearchParams(window.location.search).get('primaryColor')
  if (!raw) return null
  const hex = raw.startsWith('#') ? raw : `#${raw}`
  return /^#[0-9a-fA-F]{6}$/.test(hex) ? hex : null
}

/**
 * Build a complete CSS variables object for a given theme configuration.
 * Single source of truth for theme → CSS variable computation.
 * Used by both AppPage (editCssVars) and themeConfigStore (cssVariables).
 *
 * @param {Object} params
 * @param {string} params.color - Primary hex color (e.g., '#E8960A')
 * @param {string} params.base - Base palette name ('stone', 'neutral', etc.)
 * @param {number} params.radius - Border radius in rem
 * @param {boolean} params.isDark - Dark mode flag
 * @param {Object} baseColors - BASE_COLORS lookup (import from themeConfigStore)
 * @returns {Object} CSS variables as { key: value } (without -- prefix)
 */
function buildThemeCssVars({ color, base, radius, isDark }, baseColors) {
  const scale = generateColorScale(color)
  const rustScale = generateRustScale(color)
  const fire = generateFireStops(color)
  const { r, g, b } = hexToRgb(color)
  const { h, s, l } = rgbToHsl(r, g, b)
  const btnText = contrastTextColor(scale[500])

  const mode = isDark ? 'dark' : 'light'
  const baseVars = baseColors[base]?.[mode] || baseColors.stone[mode]

  const primaryHsl = `${Math.round(h)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%`
  // A bar label and a button both read on the actual primary fill. A blue
  // theme needs light ink even when the page is light; page mode is not a
  // measure of contrast against the primary color.
  const fg = hexToRgb(contrastTextColor(`${r} ${g} ${b}`))
  const fgHsl = rgbToHsl(fg.r, fg.g, fg.b)
  const primaryFgHsl = `${Math.round(fgHsl.h)} ${Math.round(fgHsl.s * 100)}% ${Math.round(fgHsl.l * 100)}%`

  return {
    ...baseVars,
    primary: primaryHsl,
    'primary-foreground': primaryFgHsl,
    ring: primaryHsl,
    // One red in both modes. In an app it colors text, alerts and negative sparklines on the
    // card; the dark-mode fill value it replaced (0 63% 31%) read at 2:1 on a dark card.
    destructive: '0 84% 60%',
    'destructive-foreground': '0 0% 98%',
    radius: radius + 'rem',
    'primary-50': scale[50],
    'primary-100': scale[100],
    'primary-200': scale[200],
    'primary-300': scale[300],
    'primary-400': scale[400],
    'primary-500': scale[500],
    'primary-600': scale[600],
    'primary-700': scale[700],
    'primary-800': scale[800],
    'primary-900': scale[900],
    rust: rustScale.DEFAULT,
    'rust-hover': rustScale.hover,
    'rust-dark': rustScale.dark,
    'rust-light': rustScale.light,
    'fire-from': fire.from,
    'fire-via': fire.via,
    'fire-to': fire.to,
    'primary-btn-text': btnText,
  }
}

/**
 * Build a complete inline style object for a dashboard/report container.
 * Combines theme CSS variables with space-level density properties.
 *
 * This is the single source of truth for the theme → inline style computation
 * used by AppPage, AppPreview, and EmbedAppPage.
 *
 * @param {Object} theme - Document config theme (color, base, radius, space, font, viz.text)
 * @param {boolean} isDark - Dark mode flag
 * @param {Object} baseColors - BASE_COLORS lookup (import from themePresets)
 * @returns {Object} Inline style object suitable for :style binding
 */
function buildDashboardThemeStyle(theme, isDark, baseColors) {
  const vars = buildThemeCssVars(
    {
      color: theme.color || '#E8960A',
      base: theme.base || 'stone',
      radius: theme.radius ?? 0.5,
      isDark,
    },
    baseColors
  )

  const space = SPACE_LEVELS[resolveSpaceLevel(theme)]

  const style = {}
  for (const [k, v] of Object.entries(vars)) {
    style[`--${k}`] = v
  }
  style['--dot-card-radius'] = (theme.radius ?? 0.5) + 'rem'
  style['--dot-card-padding'] = space.cardPadding
  style['--dot-spacing'] = space.spacing

  // Chart type: the size of every role the native chart kit prints. Its
  // stylesheets read these custom properties and `chartTypography.js` builds
  // the canvas font strings `measureText` takes from the same table, so a
  // chart never reserves room for one size and draws another.
  Object.assign(style, chartTextCssVars(resolveTextLevel(theme)))

  const cardStyle = theme['card-style'] || theme.card_style || 'filled'
  if (cardStyle === 'transparent') {
    // No surface or border — the platform card chrome disappears so authored
    // layouts (e.g. reports that draw their own boxes) aren't double-framed.
    style['--dot-card-bg'] = 'transparent'
    // What a table's frozen header and row labels paint, so rows scrolling under them stay hidden.
    style['--dot-card-solid-bg'] = 'hsl(var(--background, 0 0% 98%))'
    style['--dot-card-border'] = '0px'
    style['--dot-card-shadow'] = 'none'
    style['--dot-filter-bg'] = 'transparent'
    style['--dot-filter-border'] = '0'
  } else if (cardStyle === 'filled') {
    // Use the base palette's muted at full opacity so the selected Base
    // (stone/neutral/zinc/slate/gray) actually reads on the card surface.
    // The earlier formula layered a 2.5% primary tint on muted-at-55%, which
    // softened the card almost to page-bg and dyed it with the primary hue.
    style['--dot-card-bg'] = 'hsl(var(--muted))'
    style['--dot-card-border'] = '0px'
    style['--dot-card-shadow'] = 'none'
    style['--dot-filter-bg'] = 'hsl(var(--muted))'
    style['--dot-filter-border'] = '0'
  } else {
    style['--dot-card-bg'] = 'hsl(var(--card))'
    style['--dot-card-border'] = '1px'
    style['--dot-card-shadow'] = 'none'
    // Filter controls match the cards: their default 1px border
    // (`--dot-filter-border` stays unset) and no fill, so a control placed on
    // an authored surface shows that surface.
    style['--dot-filter-bg'] = 'transparent'
  }

  const titleSize = theme['title-size'] || theme.title_size || 'sm'
  const titleSizes = {
    sm: { card: '0.8125rem', kpi: '0.75rem', kpiOpacity: 0.7 },
    md: { card: '0.9375rem', kpi: '0.8125rem', kpiOpacity: 0.8 },
    lg: { card: '1.125rem', kpi: '0.9375rem', kpiOpacity: 0.9 },
  }
  const ts = titleSizes[titleSize] || titleSizes.sm
  style['--dot-card-title-size'] = ts.card
  style['--dot-kpi-title-size'] = ts.kpi
  style['--dot-kpi-title-opacity'] = String(ts.kpiOpacity)
  style.fontFamily = fontFamilyCSS(theme.font || 'Inter')
  if (space.fontSize) style.fontSize = space.fontSize
  style.background = 'hsl(var(--background, 0 0% 98%))'
  style.color = 'hsl(var(--foreground, 0 0% 10%))'
  return style
}

// ── OKLCH conversions (Björn Ottosson's OKLab) ──────────────────────
// Palette derivation works in OKLCH because equal lightness/chroma there
// reads as equal visual weight — the core requirement for categorical
// series colors. sRGB-hex in, sRGB-hex out.

function hexToOklch(hex) {
  const { r, g, b } = hexToRgb(hex)
  const lin = v => {
    v /= 255
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)
  }
  const [lr, lg, lb] = [lin(r), lin(g), lin(b)]
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb)
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb)
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb)
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  const C = Math.sqrt(a * a + bb * bb)
  const H = ((Math.atan2(bb, a) * 180) / Math.PI + 360) % 360
  return { L, C, H }
}

function oklchToRgb(L, C, H) {
  const rad = (H * Math.PI) / 180
  const a = C * Math.cos(rad)
  const bb = C * Math.sin(rad)
  const l = (L + 0.3963377774 * a + 0.2158037573 * bb) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * bb) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * bb) ** 3
  const lr = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s
  const lg = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s
  const lb = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s
  const gam = v => (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055)
  return { r: gam(lr), g: gam(lg), b: gam(lb) }
}

/** OKLCH → hex, reducing chroma until the color fits the sRGB gamut. */
function oklchToHex(L, C, H) {
  let lo = 0
  let hi = C
  let rgb = oklchToRgb(L, hi, H)
  const inGamut = c => c.r >= -0.001 && c.r <= 1.001 && c.g >= -0.001 && c.g <= 1.001 && c.b >= -0.001 && c.b <= 1.001
  if (!inGamut(rgb)) {
    for (let i = 0; i < 12; i++) {
      const mid = (lo + hi) / 2
      if (inGamut(oklchToRgb(L, mid, H))) lo = mid
      else hi = mid
    }
    rgb = oklchToRgb(L, lo, H)
  }
  const to255 = v => Math.max(0, Math.min(255, Math.round(v * 255)))
  return '#' + toHexPair(to255(rgb.r)) + toHexPair(to255(rgb.g)) + toHexPair(to255(rgb.b))
}

function toHexPair(v) {
  return v.toString(16).padStart(2, '0')
}

// ── Neutrals that follow the primary color ──────────────────────────
// Den, Cream, the gray ramp and the semantic text, line and surface colors share Fire's warm
// hue. A white-label color takes them along: each keeps its OKLCH lightness, takes the
// primary's hue, and keeps its own chroma scaled by how colorful the primary is. A blue brand
// gets cool blue-grays, a green one green-grays, a black or gray one near-neutral grays.
//
// index.css's own values, in its own formats ("r g b", or "h s% l%" for the shadcn variables):
// `root` from :root, `dark` from .dark. Pure white stays white. neutralTint.spec.js holds this
// table to index.css.
const NEUTRALS = {
  root: {
    den: '45 35 25',
    cream: '255 247 236',
    'gray-50': '252 250 248',
    'gray-100': '247 243 240',
    'gray-200': '233 229 225',
    'gray-300': '216 210 204',
    'gray-400': '169 162 155',
    'gray-500': '120 113 108',
    'gray-600': '89 82 76',
    'gray-700': '69 64 58',
    'gray-800': '42 38 33',
    'gray-900': '28 25 21',
    'gray-950': '13 11 9',
    ink: '45 35 25',
    'ink-muted': '89 82 76',
    'ink-subtle': '114 106 99',
    line: '233 229 225',
    'line-strong': '216 210 204',
    'surface-alt': '247 243 240',
    foreground: '30 28.6% 13.7%',
    'card-foreground': '30 28.6% 13.7%',
    'popover-foreground': '30 28.6% 13.7%',
    secondary: '25.7 30.4% 95.5%',
    'secondary-foreground': '30 28.6% 13.7%',
    muted: '25.7 30.4% 95.5%',
    'muted-foreground': '24 5% 45%',
    accent: '30 15% 93%',
    'accent-foreground': '30 28.6% 13.7%',
    border: '30 15.4% 89.8%',
    input: '30 13.3% 82.4%',
  },
  dark: {
    ink: '243 239 234',
    'ink-muted': '207 201 196',
    'ink-subtle': '152 145 138',
    line: '42 38 33',
    'line-strong': '69 64 58',
    surface: '13 11 9',
    'surface-alt': '28 25 21',
    'surface-raised': '34 30 26',
    background: '30 18.2% 4.3%',
    foreground: '33.3 27.3% 93.5%',
    card: '30 18.2% 4.3%',
    'card-foreground': '33.3 27.3% 93.5%',
    popover: '30 18.2% 4.3%',
    'popover-foreground': '33.3 27.3% 93.5%',
    secondary: '34.3 14.3% 9.6%',
    'secondary-foreground': '33.3 27.3% 93.5%',
    muted: '34.3 14.3% 9.6%',
    'muted-foreground': '30 7.5% 63.5%',
    accent: '33.3 12% 14.7%',
    'accent-foreground': '33.3 27.3% 93.5%',
    border: '33.3 12% 14.7%',
    input: '32.7 8.7% 24.9%',
  },
}

// Fire, the color index.css's neutrals were drawn for: it leaves every value as it is.
const DEFAULT_PRIMARY = '#E8960A'
// The OKLCH chroma from which a primary tints the neutrals as much as Fire does. A paler or
// darker primary tints them less in proportion, so a gray brand gets near-neutral grays.
const VIVID_CHROMA = 0.1
const NEUTRALS_STYLE_ID = 'dot-neutrals'

/** The hue and chroma scale a primary gives the neutrals; null for Fire or no color. */
function neutralTintOf(primaryHex) {
  if (!primaryHex || primaryHex.toUpperCase() === DEFAULT_PRIMARY) return null
  const { C, H } = hexToOklch(primaryHex)
  return { hue: H, scale: Math.min(1, C / VIVID_CHROMA) }
}

/** A neutral hex at its own lightness, on the tint's hue, with its chroma scaled. */
function rehue(hex, { hue, scale }) {
  const { L, C } = hexToOklch(hex)
  return oklchToHex(L, C * scale, hue)
}

/** One index.css value ("r g b" or "h s% l%") re-hued, written back in the same format. */
function rehueValue(value, tint) {
  const [a, b, c] = value.split(' ').map(parseFloat)
  const hsl = value.includes('%')
  const rgb = hsl ? hslToRgb(a, b / 100, c / 100) : { r: a, g: b, b: c }
  const out = hexToRgb(rehue('#' + toHexPair(rgb.r) + toHexPair(rgb.g) + toHexPair(rgb.b), tint))
  if (!hsl) return `${out.r} ${out.g} ${out.b}`
  const { h, s, l } = rgbToHsl(out.r, out.g, out.b)
  const round = v => Math.round(v * 10) / 10
  return `${round(h)} ${round(s * 100)}% ${round(l * 100)}%`
}

/**
 * index.css's neutrals re-hued toward a primary color, as { root, dark } maps of CSS values
 * keyed by custom property name; null for Fire or no color, since index.css holds those.
 */
function deriveNeutrals(primaryHex) {
  const tint = neutralTintOf(primaryHex)
  if (!tint) return null
  const map = vars => Object.fromEntries(Object.entries(vars).map(([name, value]) => [name, rehueValue(value, tint)]))
  return { root: map(NEUTRALS.root), dark: map(NEUTRALS.dark) }
}

/**
 * Write the neutrals for a primary color, or remove them for Fire or null. A stylesheet rather
 * than inline properties on <html>: an inline value would also win over the .dark ones.
 */
function applyNeutrals(primaryHex) {
  const neutrals = deriveNeutrals(primaryHex)
  let style = document.getElementById(NEUTRALS_STYLE_ID)
  if (!neutrals) {
    style?.remove()
    return
  }
  if (!style) {
    style = document.createElement('style')
    style.id = NEUTRALS_STYLE_ID
    document.head.appendChild(style)
  }
  const block = vars =>
    Object.entries(vars)
      .map(([name, value]) => `--${name}: ${value};`)
      .join(' ')
  // The select chevron is an image, so it takes gray-500 as a color, not as a variable.
  const [r, g, b] = neutrals.root['gray-500'].split(' ').map(Number)
  const chevron = encodeURIComponent('#' + toHexPair(r) + toHexPair(g) + toHexPair(b))
  const selectChevron = `url("data:image/svg+xml,%3csvg xmlns='http://www.w3.org/2000/svg' fill='none' viewBox='0 0 10 6'%3e%3cpath stroke='${chevron}' stroke-linecap='round' stroke-linejoin='round' stroke-width='2' d='m1 1 4 4 4-4'/%3e%3c/svg%3e")`
  // :root twice outranks index.css's :root and .dark; the .dark rule outranks both.
  style.textContent =
    `:root:root { ${block(neutrals.root)} --select-chevron: ${selectChevron}; }\n` +
    `:root:root.dark { ${block(neutrals.dark)} }`
}

/**
 * A neutral hex re-hued like the CSS neutrals, for colors drawn outside CSS (Plotly, canvas).
 * Returned as given while no white-label color is set.
 */
function tintNeutral(hex) {
  const tint = neutralTintOf(activePrimaryColor.value)
  return tint ? rehue(hex, tint) : hex
}

/**
 * Derive a categorical chart palette from a single primary hex color.
 *
 * Slot 1 is the exact brand color. Slots 2-9 rotate the hue around the
 * OKLCH wheel in 40° steps (≥ the ~30° categorical minimum), reordered
 * so consecutive series differ by ≥80° of hue, at near-constant chroma
 * for equal visual weight, with alternating lightness so adjacent
 * series stay distinct under color-vision deficiency. Slot 10 is a
 * neutral for overflow series. Mirrors themeConfigStore.chartColorway
 * so global and per-app paths agree.
 */
function derivePaletteFromPrimary(primaryHex) {
  const anchor = primaryHex || '#E8960A'
  const { L, C, H } = hexToOklch(anchor)
  // Companions live in a tamed band so the brand color stays the hero.
  const L0 = Math.min(0.74, Math.max(0.64, L))
  const C0 = Math.min(0.15, Math.max(0.11, C))
  const slots = [
    [160, 0.04],
    [320, -0.04],
    [80, 0.04],
    [240, -0.04],
    [40, 0.06],
    [200, -0.06],
    [120, 0.04],
    [280, -0.04],
  ]
  const { r, g, b } = hexToRgb(anchor)
  return [
    '#' + toHexPair(r) + toHexPair(g) + toHexPair(b),
    ...slots.map(([dh, dl]) => {
      let hue = (H + dh) % 360
      let l = L0 + dl
      let c = C0
      // Hue-zone tuning — the 50-142° band turns olive/mustard at chart
      // chroma unless treated: yellows warp to a true light yellow
      // (≤100°), the lime band mutes to sage, golds and greens get tamed.
      if (hue >= 85 && hue < 120) {
        hue = Math.min(hue, 100)
        l = Math.max(l, 0.78)
        c = Math.min(c, 0.135)
      } else if (hue >= 120 && hue < 142) {
        l = Math.max(l, 0.8)
        c = Math.min(c, 0.085)
      } else if (hue >= 50 && hue < 85) {
        l = Math.max(l, 0.71)
      } else if (hue >= 142 && hue < 200) {
        c = Math.min(c, 0.125)
      }
      return oklchToHex(l, c, hue)
    }),
    oklchToHex(0.65, 0.02, H),
  ]
}

// Export utility functions for use by theme config store and dashboard components
export {
  generateColorScale,
  generateRustScale,
  hexToRgb,
  rgbToHsl,
  hslToRgb,
  contrastTextColor,
  buildThemeCssVars,
  buildDashboardThemeStyle,
  derivePaletteFromPrimary,
  NEUTRALS,
  deriveNeutrals,
  tintNeutral,
}

export function useTheme() {
  const orgStore = useOrgStore()
  const { org } = storeToRefs(orgStore)
  const branding = computed(() => orgStore.publicBranding ?? org.value)

  function initTheme() {
    // Check embed URL param first (highest priority)
    const embedHex = getValidEmbedColor()
    if (embedHex) {
      applyPrimaryColor(embedHex)
      return
    }

    // Fall back to org setting
    if (branding.value?.app_primary_color) {
      applyPrimaryColor(branding.value.app_primary_color)
    } else {
      resetToDefault()
    }
  }

  // Watch for org changes (e.g., after login when org data loads)
  watch(
    () => branding.value?.app_primary_color,
    () => {
      // Don't override a valid embed param
      if (getValidEmbedColor()) return

      if (branding.value?.app_primary_color) {
        applyPrimaryColor(branding.value.app_primary_color)
      } else {
        resetToDefault()
      }
    }
  )

  return {
    initTheme,
    applyPrimaryColor,
    resetToDefault,
    generateColorScale,
  }
}
