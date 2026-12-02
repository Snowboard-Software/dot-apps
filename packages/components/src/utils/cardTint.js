import { hexToRgb, rgbToHsl } from '@/composables/useTheme'

const NAMED_PRESETS = {
  amber: '#E8960A',
  blue: '#0EA5E9',
  green: '#22C55E',
  violet: '#8B5CF6',
  rose: '#F43F5E',
  orange: '#F97316',
  teal: '#14B8A6',
  rust: '#B85C0A',
}

const HEX_REGEX = /^#?[0-9a-f]{6}$/i

function resolveColorHex(input) {
  if (!input || typeof input !== 'string') return null
  const trimmed = input.trim()
  if (!trimmed) return null
  const preset = NAMED_PRESETS[trimmed.toLowerCase()]
  if (preset) return preset
  if (HEX_REGEX.test(trimmed)) {
    return trimmed.startsWith('#') ? trimmed : `#${trimmed}`
  }
  return null
}

/**
 * Emit shadcn CSS-var overrides so dashboard chrome paints a card
 * monochromatically from a single accent. `isDark` flips lightness so dark
 * cards don't look punched out of a dark canvas.
 *
 * Two non-obvious constraints baked into the values:
 * 1. CSS custom properties resolve `var()` at declaration site, so overriding
 *    `--muted` doesn't reach `--dot-card-bg` (its inner `var(--muted)` was
 *    already substituted on the dashboard root). The resolved card/filter
 *    backgrounds are restated explicitly.
 * 2. `--card` and `--muted` are kept identical: chrome paints with
 *    `--dot-card-bg = hsl(var(--muted))` while data-pane `tbody` rows use
 *    `hsl(var(--card))`. Even a 2pt L drift turns the table body into a
 *    visible band against the surrounding card.
 */
export function buildCardTintStyle(input, isDark = false) {
  const hex = resolveColorHex(input)
  if (!hex) return {}

  const { r, g, b } = hexToRgb(hex)
  const { h, s } = rgbToHsl(r, g, b)
  const hue = Math.round(h)
  const sat = Math.round(s * 100)

  // Cap saturation per shade so soft surfaces don't go neon and the foreground
  // doesn't read like a brand color overlay.
  const fgSat = Math.min(sat, 45)
  const mfgSat = Math.min(sat, 25)
  const borderSat = Math.min(sat, 35)
  const bgSat = Math.min(sat, isDark ? 40 : 55)
  const surface = `${hue} ${bgSat}% ${isDark ? 14 : 95}%`

  return {
    '--primary': `${hue} ${sat}% ${isDark ? 62 : 45}%`,
    '--primary-foreground': isDark ? `${hue} 30% 12%` : '0 0% 100%',
    '--foreground': `${hue} ${fgSat}% ${isDark ? 90 : 22}%`,
    '--muted-foreground': `${hue} ${mfgSat}% ${isDark ? 68 : 42}%`,
    '--muted': surface,
    '--card': surface,
    '--accent': `${hue} ${bgSat}% ${isDark ? 22 : 93}%`,
    '--border': `${hue} ${borderSat}% ${isDark ? 26 : 88}%`,
    '--dot-card-bg': `hsl(${surface})`,
    '--dot-filter-bg': `hsl(${surface})`,
  }
}

export function mergeCardStyle(rawStyle, tintStyle) {
  const merged = { ...tintStyle }
  if (typeof rawStyle === 'string' && rawStyle.trim()) {
    // Track parenthesis depth so semicolons inside url(data:image/svg;base64,…)
    // don't split a value mid-declaration.
    let depth = 0
    let start = 0
    const apply = decl => {
      const idx = decl.indexOf(':')
      if (idx < 0) return
      const key = decl.slice(0, idx).trim()
      const value = decl.slice(idx + 1).trim()
      if (key) merged[key] = value
    }
    for (let i = 0; i < rawStyle.length; i++) {
      const ch = rawStyle[i]
      if (ch === '(') depth++
      else if (ch === ')') depth = Math.max(0, depth - 1)
      else if (ch === ';' && depth === 0) {
        apply(rawStyle.slice(start, i))
        start = i + 1
      }
    }
    apply(rawStyle.slice(start))
  } else if (rawStyle && typeof rawStyle === 'object') {
    Object.assign(merged, rawStyle)
  }
  return merged
}
