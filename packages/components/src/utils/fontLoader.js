/**
 * The self-hosted families a dashboard theme can draw in, via @fontsource.
 *
 * Each lists its stylesheets twice: `load` installs them on the page (Inter
 * is loaded upfront in main.js, the rest on first use), and `sheets` returns
 * the same files as text. A chart's PNG is an SVG drawn through an image,
 * which cannot see the page's fonts, so the download inlines the faces it
 * draws from these (exportFonts.js). A family missing from either list draws
 * in its fallback there.
 */
const FONTS = {
  Inter: {
    fallback: "'Inter Fallback', sans-serif",
    sheets: () =>
      Promise.all([
        import('@fontsource/inter/400.css?inline'),
        import('@fontsource/inter/500.css?inline'),
        import('@fontsource/inter/600.css?inline'),
        import('@fontsource/inter/700.css?inline'),
      ]),
  },
  'IBM Plex Serif': {
    fallback: 'serif',
    load: () =>
      Promise.all([
        import('@fontsource/ibm-plex-serif/400.css'),
        import('@fontsource/ibm-plex-serif/500.css'),
        import('@fontsource/ibm-plex-serif/600.css'),
        import('@fontsource/ibm-plex-serif/700.css'),
      ]),
    sheets: () =>
      Promise.all([
        import('@fontsource/ibm-plex-serif/400.css?inline'),
        import('@fontsource/ibm-plex-serif/500.css?inline'),
        import('@fontsource/ibm-plex-serif/600.css?inline'),
        import('@fontsource/ibm-plex-serif/700.css?inline'),
      ]),
  },
  'IBM Plex Mono': {
    fallback: 'monospace',
    load: () =>
      Promise.all([
        import('@fontsource/ibm-plex-mono/400.css'),
        import('@fontsource/ibm-plex-mono/500.css'),
        import('@fontsource/ibm-plex-mono/600.css'),
        import('@fontsource/ibm-plex-mono/700.css'),
      ]),
    sheets: () =>
      Promise.all([
        import('@fontsource/ibm-plex-mono/400.css?inline'),
        import('@fontsource/ibm-plex-mono/500.css?inline'),
        import('@fontsource/ibm-plex-mono/600.css?inline'),
        import('@fontsource/ibm-plex-mono/700.css?inline'),
      ]),
  },
  'IBM Plex Sans': {
    fallback: 'sans-serif',
    load: () =>
      Promise.all([
        import('@fontsource/ibm-plex-sans/400.css'),
        import('@fontsource/ibm-plex-sans/500.css'),
        import('@fontsource/ibm-plex-sans/600.css'),
      ]),
    sheets: () =>
      Promise.all([
        import('@fontsource/ibm-plex-sans/400.css?inline'),
        import('@fontsource/ibm-plex-sans/500.css?inline'),
        import('@fontsource/ibm-plex-sans/600.css?inline'),
      ]),
  },
  // Display serif for editorial reports/decks. 300-italic is the
  // signature weight (big italic counters, h1 em accents).
  Fraunces: {
    fallback: 'serif',
    load: () =>
      Promise.all([
        import('@fontsource/fraunces/300-italic.css'),
        import('@fontsource/fraunces/400.css'),
        import('@fontsource/fraunces/600.css'),
        import('@fontsource/fraunces/900.css'),
      ]),
    sheets: () =>
      Promise.all([
        import('@fontsource/fraunces/300-italic.css?inline'),
        import('@fontsource/fraunces/400.css?inline'),
        import('@fontsource/fraunces/600.css?inline'),
        import('@fontsource/fraunces/900.css?inline'),
      ]),
  },
  Newsreader: {
    fallback: 'serif',
    load: () =>
      Promise.all([
        import('@fontsource/newsreader/400.css'),
        import('@fontsource/newsreader/400-italic.css'),
        import('@fontsource/newsreader/500.css'),
        import('@fontsource/newsreader/600.css'),
      ]),
    sheets: () =>
      Promise.all([
        import('@fontsource/newsreader/400.css?inline'),
        import('@fontsource/newsreader/400-italic.css?inline'),
        import('@fontsource/newsreader/500.css?inline'),
        import('@fontsource/newsreader/600.css?inline'),
      ]),
  },
  'Source Serif 4': {
    fallback: 'serif',
    load: () =>
      Promise.all([
        import('@fontsource/source-serif-4/400.css'),
        import('@fontsource/source-serif-4/400-italic.css'),
        import('@fontsource/source-serif-4/600.css'),
        import('@fontsource/source-serif-4/700.css'),
      ]),
    sheets: () =>
      Promise.all([
        import('@fontsource/source-serif-4/400.css?inline'),
        import('@fontsource/source-serif-4/400-italic.css?inline'),
        import('@fontsource/source-serif-4/600.css?inline'),
        import('@fontsource/source-serif-4/700.css?inline'),
      ]),
  },
  Spectral: {
    fallback: 'serif',
    load: () =>
      Promise.all([
        import('@fontsource/spectral/400.css'),
        import('@fontsource/spectral/400-italic.css'),
        import('@fontsource/spectral/600.css'),
      ]),
    sheets: () =>
      Promise.all([
        import('@fontsource/spectral/400.css?inline'),
        import('@fontsource/spectral/400-italic.css?inline'),
        import('@fontsource/spectral/600.css?inline'),
      ]),
  },
  'Libre Franklin': {
    fallback: 'sans-serif',
    load: () =>
      Promise.all([
        import('@fontsource/libre-franklin/400.css'),
        import('@fontsource/libre-franklin/500.css'),
        import('@fontsource/libre-franklin/600.css'),
        import('@fontsource/libre-franklin/700.css'),
      ]),
    sheets: () =>
      Promise.all([
        import('@fontsource/libre-franklin/400.css?inline'),
        import('@fontsource/libre-franklin/500.css?inline'),
        import('@fontsource/libre-franklin/600.css?inline'),
        import('@fontsource/libre-franklin/700.css?inline'),
      ]),
  },
  'JetBrains Mono': {
    fallback: 'monospace',
    load: () =>
      Promise.all([
        import('@fontsource/jetbrains-mono/400.css'),
        import('@fontsource/jetbrains-mono/500.css'),
        import('@fontsource/jetbrains-mono/600.css'),
      ]),
    sheets: () =>
      Promise.all([
        import('@fontsource/jetbrains-mono/400.css?inline'),
        import('@fontsource/jetbrains-mono/500.css?inline'),
        import('@fontsource/jetbrains-mono/600.css?inline'),
      ]),
  },
}

/** Every family a theme can draw in. */
export const SELF_HOSTED_FONTS = Object.keys(FONTS)

const loaded = new Set(['Inter'])

export function ensureFontLoaded(family) {
  if (loaded.has(family)) return
  loaded.add(family)
  FONTS[family]?.load().catch(() => loaded.delete(family))
}

/** The family's @font-face rules as stylesheet texts, or null when it is not self-hosted. */
export function fontSheets(family) {
  const font = Object.hasOwn(FONTS, family) ? FONTS[family] : null
  return font ? font.sheets().then(modules => modules.map(module => module.default)) : null
}

export function fontFamilyCSS(family) {
  const fallback = FONTS[family]?.fallback || 'sans-serif'
  return `'${family}', ${fallback}`
}

/**
 * Lazy-load any known font family an app's authored CSS references
 * (e.g. `font-family:'Fraunces',serif`), so custom designs render with
 * their real fonts without a `<theme font=>` declaration.
 */
export function ensureAppFontsLoaded(cssText) {
  if (!cssText) return
  for (const family of SELF_HOSTED_FONTS) {
    if (cssText.includes(family)) ensureFontLoaded(family)
  }
}
