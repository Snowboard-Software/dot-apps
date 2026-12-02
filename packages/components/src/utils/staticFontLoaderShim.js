/**
 * Lean font loader shim for the single-file offline static HTML bundle.
 * Avoids pulling 10+ @fontsource woff2 packages (~9MB) into the inline bundle;
 * falls back cleanly to local/system typography.
 */
const FALLBACKS = {
  Inter: 'sans-serif',
  'IBM Plex Serif': 'serif',
  'IBM Plex Mono': 'monospace',
  'IBM Plex Sans': 'sans-serif',
  Fraunces: 'serif',
  Newsreader: 'serif',
  'Source Serif 4': 'serif',
  Spectral: 'serif',
  'Libre Franklin': 'sans-serif',
  'JetBrains Mono': 'monospace',
}

export const SELF_HOSTED_FONTS = Object.keys(FALLBACKS)

export function ensureFontLoaded() {}

export function fontSheets() {
  return null
}

export function fontFamilyCSS(family) {
  const fallback = FALLBACKS[family] || 'sans-serif'
  return `'${family}', ${fallback}`
}

export function ensureAppFontsLoaded() {}
