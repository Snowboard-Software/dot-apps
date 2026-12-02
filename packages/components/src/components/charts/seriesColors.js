/**
 * Which colour a series gets. One algorithm for Plotly cards and native
 * charts, so a metric is the same colour on every card of an app: names with
 * an app-wide shared slot claim it first, everything else takes the first
 * unclaimed palette slot in order, and a `colors=` override is positional.
 */
import { unref, inject, provide, computed, getCurrentInstance, onMounted, ref } from 'vue'
import { color as parseColor, hsl, rgb as d3rgb } from 'd3-color'
import { PALETTE_PRESETS } from '@/config/themePresets'
import { normSeriesName } from '@/utils/appSeriesColors'
import { resolveTop } from './cartesianLayout'

/** A single-series chart is the theme primary, via CSS, so it follows the app's theme with no palette. */
export function singleSeriesColor() {
  return 'hsl(var(--primary, 36 92% 47%))'
}

/**
 * The colour a collapsed tail takes: a **wash** of the theme's quiet grey,
 * never a palette slot. `Other (91)` is the leftovers rather than a category,
 * and a slot spent on it would be one colour fewer for telling the ranked
 * series apart. It is a wash rather than a solid because a solid grey is a
 * colour like any other, Dot's own palette ends in two warm greys, and the
 * tail sat next to one of them indistinguishably, which is the very thing the
 * ranking exists to prevent. A wash reads as a different *kind* of mark
 * whatever palette the theme brings.
 */
export function collapsedSeriesColor() {
  return 'hsl(var(--muted-foreground, 24 5% 45%) / 0.55)'
}

/** The injected `chartColorPalette`, a computed ref or an array, as an array, Dot's own when there is none. */
export function resolvePalette(injected) {
  const value = unref(injected)
  return Array.isArray(value) && value.length ? value : PALETTE_PRESETS.Dot
}

const SERIES_COLORS = Symbol('chart series colors')

/** Nested tooltip and drill charts retain the displayed category colors. */
export function useSeriesColorContext(readColors) {
  const inherited = inject(SERIES_COLORS, null)
  provide(
    SERIES_COLORS,
    computed(
      () =>
        new Map([
          ...(unref(inherited) || new Map()).entries(),
          ...readColors()
            .filter(([name, color]) => normSeriesName(name) && color)
            .map(([name, color]) => [normSeriesName(name), color]),
        ])
    )
  )
  return inherited
}

/**
 * How many named series this chart keeps, as a computed: the author's `top`,
 * or what the palette this chart will actually draw with can tell apart. That
 * palette is the `colors=` override where there is one and the injected one
 * otherwise, the same choice `seriesColorSlots` makes, so a chart given
 * three colours keeps three names rather than nine that then repeat. Both
 * arguments take a ref or a plain value. The palette is injected, so the
 * answer lives here with the other colour rules rather than three times over
 * in the wrappers.
 */
export function useTopSeries(top, override = null) {
  const palette = inject('chartColorPalette', null)
  return computed(() => {
    const colors = unref(override)
    const slots = colors?.length ? colors.length : resolvePalette(palette).length
    return resolveTop(unref(top), slots)
  })
}

/* ── More series than the palette has slots ──────────────────────────
 *
 * `rankSeries` keeps a chart inside its palette where the series are the rows'
 * own, but it deliberately leaves alone a list the author wrote out
 * (`ranksSeries`): `y="m0,m1,…,m11"` is twelve columns named by hand, and
 * collapsing one of them into `Other` would answer a question nobody asked. So
 * twelve named columns met a ten-slot palette, the index wrapped, and series 1
 * and 11 were drawn in the same gold, the very thing the ranking exists to
 * prevent.
 *
 * Past its own slots the palette grows **from itself**. Each extra is a slot
 * re-lit, the same hue and chroma at another lightness, and, once lightness
 * has run out of room, the same slot softened to a little over half its
 * chroma. Both are the author's own colours; neither invents a hue the theme
 * does not have.
 *
 * Every candidate is measured in CIE Lab before it is kept:
 *
 * - at least `MIN_DISTANCE` from every colour already in play, the palette's
 *   own slots and each extra kept before it;
 * - never a grey (`MIN_CHROMA`). That is the palettes' own rule (grey belongs
 *   to what is *not* a series) and it is also what keeps an extra clear of the
 *   collapsed tail's wash: the wash is `--muted-foreground` over `--card`,
 *   which is a neutral in every theme, and a colour carrying this much chroma
 *   is that far from the whole neutral axis whatever lightness the theme
 *   composites it at. A rule about the colour beats a rule about one theme's
 *   two greys;
 * - inside `L_MIN`…`L_MAX`, so an extra is neither the paper nor the ink.
 *
 * The enumeration is fixed and acceptance only looks backwards, so the extras
 * for twelve series are the extras for forty with the tail cut off: adding a
 * series never recolours the ones already drawn.
 *
 * A palette can still run out, one colour yields six, two yield fourteen, and
 * a palette of greys yields nothing, since a grey has no colour to re-light.
 * There the slots wrap as they always did and the plan's `repeated` says how
 * many series that cost, which the chart prints rather than repeating a colour
 * in silence. A selected gradient can exhaust its derived colors; the plan reports
 * repetitions rather than silently claiming distinct colors.
 */
const MIN_DISTANCE = 12
const MIN_CHROMA = 14
const L_MIN = 20
const L_MAX = 88
const L_STEP = 16
const L_RINGS = 6
const CHROMA_STAGES = [1, 0.55]

const linearize = c => {
  const v = c / 255
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
}
const unlinearize = c => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055) * 255

/** `#abc` / `#aabbcc` as `[r, g, b]`; null for anything else (a `var()`, a name). */
function hexToRgb(hex) {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex).trim())
  if (!m) return null
  const h = m[1].length === 3 ? [...m[1]].map(c => c + c).join('') : m[1]
  return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16))
}

/** sRGB → CIE Lab (D65), the space small colour differences are measured in. */
function rgbToLab(rgb) {
  const [r, g, b] = rgb.map(linearize)
  const xyz = [
    (r * 0.4124564 + g * 0.3575761 + b * 0.1804375) / 0.95047,
    r * 0.2126729 + g * 0.7151522 + b * 0.072175,
    (r * 0.0193339 + g * 0.119192 + b * 0.9503041) / 1.08883,
  ]
  const f = t => (t > (6 / 29) ** 3 ? Math.cbrt(t) : t / (3 * (6 / 29) ** 2) + 4 / 29)
  const [fx, fy, fz] = xyz.map(f)
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)]
}

function labToRgb([L, a, b]) {
  const fy = (L + 16) / 116
  const g = t => (t > 6 / 29 ? t ** 3 : 3 * (6 / 29) ** 2 * (t - 4 / 29))
  const [X, Y, Z] = [g(fy + a / 500) * 0.95047, g(fy), g(fy - b / 200) * 1.08883]
  return [
    X * 3.2404542 + Y * -1.5371385 + Z * -0.4985314,
    X * -0.969266 + Y * 1.8760108 + Z * 0.041556,
    X * 0.0556434 + Y * -0.2040259 + Z * 1.0572252,
  ].map(unlinearize)
}

const inGamut = rgb => rgb.every(c => c >= -0.5 && c <= 255.5)
const toHex = rgb =>
  '#' +
  rgb
    .map(c =>
      Math.round(Math.min(255, Math.max(0, c)))
        .toString(16)
        .padStart(2, '0')
    )
    .join('')
const labDistance = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])
const labChroma = ([, a, b]) => Math.hypot(a, b)

/**
 * A colour in an opponent space (CIE Lab, OKLab: lightness and two axes) as a
 * hex sRGB one, holding its lightness and its hue and pulling the chroma in
 * until the display can carry it. Clipping the channels instead would move
 * the lightness, which is the one thing an extra is told apart by, and the
 * one thing a colour lifted for a dark card is lifted in.
 */
function fitGamut(toRgb, [L, a, b]) {
  if (inGamut(toRgb([L, a, b]))) return toHex(toRgb([L, a, b]))
  let lo = 0
  let hi = 1
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2
    if (inGamut(toRgb([L, a * mid, b * mid]))) lo = mid
    else hi = mid
  }
  return toHex(toRgb([L, a * lo, b * lo]))
}

/**
 * The palette, grown from itself until it holds `need` colours a reader can
 * tell apart, see the note above. Returns the palette unchanged when it
 * already has enough, and as far as the walk could go when it cannot.
 * `paint` is what the card does to a colour (`darkSeriesColor` on a dark
 * one): each candidate is measured as it will be drawn, so an extra the dark
 * lift would land on a colour already in play is never kept.
 */
export function extendPalette(palette, need, paint = null) {
  const pal = Array.isArray(palette) ? palette : []
  if (!(need > pal.length)) return pal
  const bases = pal.map(hexToRgb).filter(Boolean).map(rgbToLab)
  if (!bases.length) return pal
  const taken = [...bases]
  const out = [...pal]
  for (const chroma of CHROMA_STAGES) {
    for (let ring = 1; ring <= L_RINGS; ring++) {
      for (const up of [true, false]) {
        for (const [L, a, b] of bases) {
          if (out.length >= need) return out
          const want = up ? L + ring * L_STEP : L - ring * L_STEP
          // A candidate that would be clamped by more than one step is the
          // same colour as the last ring's, not a new one.
          if (want > L_MAX + L_STEP || want < L_MIN - L_STEP) continue
          const fitted = fitGamut(labToRgb, [Math.min(L_MAX, Math.max(L_MIN, want)), a * chroma, b * chroma])
          const hex = paint ? paint(fitted) : fitted
          // Measured on what will actually be drawn: the gamut pull above may
          // have taken chroma out of the candidate we asked for, and the card
          // may have lifted it.
          const lab = rgbToLab(hexToRgb(hex))
          if (labChroma(lab) < MIN_CHROMA) continue
          if (taken.some(t => labDistance(t, lab) < MIN_DISTANCE)) continue
          taken.push(lab)
          out.push(hex)
        }
      }
    }
  }
  return out
}

/* ── On a dark card ──────────────────────────────────────────────────
 *
 * A palette is picked on a white card, and its darker slots all but vanish on
 * a dark one: Dot's brown and purple read at 1.9:1 on the lightest dark card
 * a theme paints, short of the 3:1 a graphical object needs (WCAG 1.4.11).
 * So on a dark card every literal series colour is painted through
 * `darkSeriesColor`, by its value: a palette slot, a workspace or app
 * palette, a `colors=` override and a saved figure's own trace colours alike.
 * One colour always becomes the same colour, so a legend swatch, its marks, a
 * tooltip and an export agree, and a metric keeps one colour across an app's
 * cards in dark mode as it does in light.
 *
 * The lift is a remap of lightness rather than a clamp. Raising only what
 * falls short, to exactly 3:1, lands Dot's purple on its light purple (21.5
 * apart in CIE Lab on the light card, 9.8 on the dark, under the 12 at which
 * two fills read as one colour). So lightness below `DARK_FLOOR_BELOW` rises
 * to the floor, lightness between it and `DARK_KEEP_FROM` rises in
 * proportion, and nothing lighter moves. Every colour clears 3:1, the order of
 * lightness holds (only the darkest meet, at the floor), and a pair of one hue
 * stays a pair. The two bounds are measured: across every preset they keep
 * each pair that is told apart on the light card told apart on the dark one,
 * where a clamp merges two (Dot's purples and Power BI's greys).
 *
 * It is a remap, so it is applied once, to a colour as written: a colour the
 * kit has already painted (a drill's inherited colour, a grid's shared one)
 * is passed on as it is and never painted again.
 *
 * Lightness here is CIE L*, which is luminance and so contrast. The colour
 * that carries the new lightness holds its OKLCH hue and chroma, its chroma
 * pulled in only where the display cannot carry it, so a blue lifted stays
 * blue rather than drifting toward purple as it would in Lab.
 *
 * Light mode is untouched. A token (`hsl(var(--primary))`, the tail's wash)
 * is the theme's own and already follows it, and so is never lifted. A colour
 * scale's paint is the scale's encoding and is left to the scale.
 */
const SERIES_CONTRAST = 3
// The lightest surface a theme's card takes in dark mode: slate's `--muted`,
// which a filled app card paints. A colour that clears it clears every base
// palette's card and muted and the chat card. A card its author tints is the
// one exception: a warm tint is a little lighter (an olive one at most, where
// a colour lifted to the floor reads at 2.7:1).
export const DARK_CARD = hsl(217.2, 0.326, 0.175).formatHex()
const DARK_FLOOR_BELOW = 35
const DARK_KEEP_FROM = 68
// Each lifted colour is a cache hit after the first: a scatter paints the
// same few colours ten thousand times. The bound only keeps a page that
// meets endless distinct colours from holding them all.
const DARK_CACHE_LIMIT = 4096

const relativeLuminance = rgb => {
  const [r, g, b] = rgb.map(linearize)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const lightnessOf = y => 116 * (y > (6 / 29) ** 3 ? Math.cbrt(y) : y / (3 * (6 / 29) ** 2) + 4 / 29) - 16
const luminanceAt = L => {
  const f = (L + 16) / 116
  return f > 6 / 29 ? f ** 3 : 3 * (6 / 29) ** 2 * (f - 4 / 29)
}
/**
 * The luminance a colour needs to read at `contrast` on the dark card, aimed
 * a hair over so that rounding to whole channels never takes it back under.
 */
export const darkCardLuminance = contrast => contrast * 1.01 * (relativeLuminance(hexToRgb(DARK_CARD)) + 0.05) - 0.05
const DARK_FLOOR = lightnessOf(darkCardLuminance(SERIES_CONTRAST))

/** sRGB → OKLab, Björn Ottosson's space, where lightness moves without moving hue. */
function rgbToOklab(rgb) {
  const [r, g, b] = rgb.map(linearize)
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}

function oklabToRgb([L, a, b]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map(unlinearize)
}

/**
 * `rgb` moved to the luminance `target` as a hex colour, with the colour's
 * own hue and as much of its chroma as the display carries there: raised to
 * the least OKLCH lightness that reaches it, or, when it is brighter than
 * the target, lowered to the lightest one at or under it. Searched on the
 * rounded colour, the one that is drawn.
 */
export function atLuminance(rgb, target) {
  const [L, a, b] = rgbToOklab(rgb)
  const at = l => fitGamut(oklabToRgb, [l, a, b])
  const down = relativeLuminance(rgb) > target
  // `lo` always misses the target and `hi` always meets it.
  let lo = L
  let hi = down ? 0 : 1
  const meets = l => {
    const y = relativeLuminance(hexToRgb(at(l)))
    return down ? y <= target : y >= target
  }
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2
    if (meets(mid)) hi = mid
    else lo = mid
  }
  return at(hi)
}

// Where the remap above takes a lightness.
function darkLightness(L) {
  if (L <= DARK_FLOOR_BELOW) return DARK_FLOOR
  return DARK_FLOOR + ((L - DARK_FLOOR_BELOW) * (DARK_KEEP_FROM - DARK_FLOOR)) / (DARK_KEEP_FROM - DARK_FLOOR_BELOW)
}

function liftForDark(color) {
  const parsed = parseColor(color)
  if (!(parsed?.opacity > 0)) return color
  const { r, g, b, opacity } = parsed.rgb()
  const L = lightnessOf(relativeLuminance([r, g, b]))
  if (L >= DARK_KEEP_FROM) return color
  const hex = atLuminance([r, g, b], luminanceAt(darkLightness(L)))
  // A translucent fill keeps its alpha; what the card does to it is the
  // author's choice and lands on the lifted colour.
  return opacity < 1 ? d3rgb(hex).copy({ opacity }).formatRgb() : hex
}

const darkCache = new Map()

/**
 * A literal series colour as a dark card paints it, see the note above: the
 * same string when it already reads, or is a token, a gradient or no colour
 * at all, and otherwise its lifted hex (an `rgba()` where it was translucent).
 */
export function darkSeriesColor(color) {
  if (typeof color !== 'string') return color
  let out = darkCache.get(color)
  if (out === undefined) {
    out = liftForDark(color)
    if (darkCache.size >= DARK_CACHE_LIMIT) darkCache.clear()
    darkCache.set(color, out)
  }
  return out
}

/**
 * A saved figure deals its traces colours from its colorway grown past its own
 * slots on a light card (`extendPalette`, in the adapter), so the extras reach
 * the kit as literals. Lifted one by one they would merge: an extra re-lit a
 * ring below its slot rises to the floor with the slot (Dot's brown and the
 * brown under it, 15.3 apart on a light card, 1.9 on the dark). So on a dark
 * card the extras are grown again, from the lifted colorway and measured as
 * drawn, as `seriesColorPlan` grows a palette for a chart the kit colours
 * itself, and a figure's n-th extra is the dark card's n-th, the colour a
 * markup chart with as many series draws. An extra the dark walk cannot
 * reach keeps its own lift.
 *
 * `grown` is the figure's `saved-palette`, the colorway and how far it was
 * grown; `around` paints every other colour. A translucent fill dealt from an
 * extra (an area at half strength) keeps its alpha.
 */
function grownPaint({ colors, count }, around) {
  const light = extendPalette(colors, count)
  const dark = extendPalette(colors.map(around), count, around)
  const extras = new Map()
  for (let i = colors.length; i < Math.min(light.length, dark.length); i++) extras.set(light[i], dark[i])
  if (!extras.size) return around
  const painted = new Map()
  return color => {
    if (typeof color !== 'string') return around(color)
    let out = painted.get(color)
    if (out === undefined) {
      const parsed = parseColor(color)
      const extra = parsed?.opacity > 0 && extras.get(parsed.formatHex())
      if (!extra) out = around(color)
      else out = parsed.opacity < 1 ? d3rgb(extra).copy({ opacity: parsed.opacity }).formatRgb() : extra
      painted.set(color, out)
    }
    return out
  }
}

// The document's theme: Dot puts `.dark` on `<html>`. One observer, shared
// by every chart on the page, made the first time a chart asks.
const documentDark = ref(false)
let observingDocument = false
function observeDocumentTheme() {
  if (observingDocument || typeof document === 'undefined') return
  observingDocument = true
  const root = document.documentElement
  const read = () => (documentDark.value = root.classList.contains('dark'))
  read()
  new MutationObserver(read).observe(root, { attributes: true, attributeFilter: ['class'] })
}

/**
 * Whether the calling component is drawn under a `.dark` ancestor, the class
 * every dark stylesheet in the kit reads, as a computed. Before it mounts, the
 * document's own theme stands in, so the first paint is already the right one.
 * A non-null `useCardPaint` is no such signal: a saved figure paints its grown
 * colours on a light card too.
 */
export function useDrawnOnDark() {
  observeDocumentTheme()
  const instance = getCurrentInstance()
  const mounted = ref(false)
  onMounted(() => (mounted.value = true))
  return computed(() => {
    // Read first, so a theme switch on `<html>` always recomputes this.
    const documentIsDark = documentDark.value
    // The element is read on every recompute, never kept from mount: a chart
    // whose family is edited in place renders a new root, and the old one,
    // detached, has no `.dark` ancestor to find.
    const el = mounted.value ? instance?.proxy?.$el : null
    const node = el?.nodeType === 1 ? el : el?.parentElement
    return node ? !!node.closest('.dark') : documentIsDark
  })
}

const CARD_PAINT = Symbol('how this card paints a series colour')

/**
 * How this chart paints a literal series colour, as a computed: null on a
 * light card, where every colour is drawn as written, and on a dark one the
 * function that lifts it, `darkSeriesColor`. The outermost chart component
 * works it out and its nested charts, panels and previews share it, so they
 * cannot disagree; a theme switch re-reads it.
 *
 * A saved figure passes its `saved-palette` (`grown`, a getter), and it and
 * every chart inside it paint the colours the figure grew as `grownPaint`
 * says, on top of how the chart around it paints.
 */
export function useCardPaint(grown = null) {
  const outer = inject(CARD_PAINT, null)
  if (outer && !grown) return outer
  const dark = outer ? null : useDrawnOnDark()
  const paint = computed(() => {
    const around = outer ? outer.value : dark.value ? darkSeriesColor : null
    const own = grown?.()
    return around && own ? grownPaint(own, around) : around
  })
  provide(CARD_PAINT, paint)
  return paint
}

/**
 * One colour per name, positionally (`colors[i]` is `names[i]`'s), the
 * algorithm `DotChartCard` colours its traces with:
 *
 * - a drill inherits its parent's displayed colors, then shared names (the
 *   app-wide `appSharedSeriesSlots` Map, name → slot) claim their slots;
 * - every other name takes the first unclaimed slot, so a unique series never
 *   lands on a colour a shared one owns in this chart; a name seen twice
 *   keeps its colour; a blank name takes a fresh slot each time;
 * - past the palette's own slots the colours are derived from it rather than
 *   wrapped (`extendPalette`); `repeated` counts the names that had to take a
 *   colour another one already has, where even that ran out. The chart prints
 *   that count, because an invariant given up in silence is worse than one the
 *   reader can see coming;
 * - `override` (a `colors=` attr) replaces the palette and ignores inherited
 *   colors and shared slots; explicit semantic colors remain authoritative;
 * - `paint` (`useCardPaint`) paints every slot for the card before any of
 *   this, so the derived colours and an inherited colour are measured and
 *   matched against what is drawn.
 */
export function seriesColorPlan(names, { palette, shared, override, inherited, single = false, paint = null } = {}) {
  const supplied = override?.length ? override : resolvePalette(palette)
  const base = paint ? supplied.map(paint) : supplied
  const sharedSlots = override?.length ? null : shared
  const inheritedColors = override?.length ? null : unref(inherited)
  const sharedSize = sharedSlots?.size ? Math.max(...sharedSlots.values()) + 1 : 0
  const pal = extendPalette(base, Math.max(names.length, sharedSize), paint)
  if (
    single &&
    names.length === 1 &&
    !override?.length &&
    !sharedSlots?.has(normSeriesName(names[0])) &&
    !inheritedColors?.has(normSeriesName(names[0]))
  )
    return { colors: [singleSeriesColor()], repeated: 0 }
  const sharedInCard = new Map()
  const claimed = new Set()
  const colorKey = value => parseColor(value)?.formatRgb() || value
  const paletteKeys = pal.map(colorKey)
  for (const name of names) {
    const color = inheritedColors?.get(normSeriesName(name))
    const slot = paletteKeys.indexOf(colorKey(color))
    if (slot >= 0) claimed.add(slot)
  }
  if (sharedSlots) {
    for (const name of names) {
      const key = normSeriesName(name)
      if (!key || inheritedColors?.has(key) || !sharedSlots.has(key) || sharedInCard.has(key)) continue
      // Extend against all shared slots, including categories absent from this
      // subset, so a filtered or drilled chart keeps the same assignments.
      const slot = sharedSlots.get(key) % pal.length
      if (claimed.has(slot)) continue
      sharedInCard.set(key, slot)
      claimed.add(slot)
    }
  }
  const byName = new Map()
  let cursor = 0
  let repeated = 0
  const colors = names.map(name => {
    const key = normSeriesName(name)
    if (inheritedColors?.has(key)) return inheritedColors.get(key)
    let slot = sharedInCard.get(key) ?? byName.get(key)
    if (slot === undefined) {
      let hops = 0
      while (hops < pal.length && claimed.has(cursor % pal.length)) {
        cursor++
        hops++
      }
      // Every slot is spoken for and this name still needs one: it takes a
      // colour another series already has, and the chart says so.
      if (hops >= pal.length) repeated += 1
      slot = cursor % pal.length
      cursor++
      claimed.add(slot)
    }
    if (key) byName.set(key, slot)
    return pal[slot]
  })
  return { colors, repeated }
}

/** One colour per name, positionally, `seriesColorPlan`'s colours alone. */
export function seriesColorSlots(names, opts = {}) {
  return seriesColorPlan(names, opts).colors
}

// Ink on a palette colour, which is itself a literal: crisp white on dark
// and saturated mid-tone fills (e.g. #0284C7 sky blue, #059669 emerald),
// dark ink on light fills (e.g. gold/yellow/pastel).
const LIGHT_INK = '#ffffff'
const DARK_INK = '#2d2319'
const INK_LUMINANCE = 0.28

// Literal CSS colours share the same contrast rule as the palette's hex colours.
function luminance(color) {
  const rgb = parseColor(color)?.rgb()
  if (!rgb || rgb.opacity !== 1) return null
  return relativeLuminance([rgb.r, rgb.g, rgb.b])
}

const FOREGROUND_INK = 'hsl(var(--foreground, 24 10% 10%))'
// Text reads at 4.5:1 (WCAG 1.4.3), aimed a hair over so that rounding to
// whole channels never takes it back under.
const TEXT_CONTRAST = 4.5
const WHITE_TEXT_LUMINANCE = 1.05 / (TEXT_CONTRAST * 1.01) - 0.05
const inkCache = new Map()

/**
 * The fill a reading takes in its series' colour, a line's last value: the
 * colour itself where it reads as text, at 4.5:1 on a white card or on the
 * lightest dark card (`DARK_CARD`), and otherwise the same hue moved just far
 * enough to read, darker on light and lighter on dark. A palette's slots are
 * picked to be seen as marks, at 3:1, and its bright ones, set as text, read
 * at 2:1 to 2.5:1. A token or a translucent colour has no fixed contrast to
 * measure, a single series' primary or the collapsed tail's wash, so the
 * reading takes the page's own ink.
 */
export function valueInk(color, dark) {
  const key = `${dark ? 'd' : 'l'}${color}`
  let out = inkCache.get(key)
  if (out === undefined) {
    if (typeof color !== 'string' || luminance(color) == null) out = FOREGROUND_INK
    else if (contrastRatio(color, dark ? DARK_CARD : '#ffffff') >= TEXT_CONTRAST) out = color
    else {
      const { r, g, b } = parseColor(color).rgb()
      out = atLuminance([r, g, b], dark ? darkCardLuminance(TEXT_CONTRAST) : WHITE_TEXT_LUMINANCE)
    }
    if (inkCache.size >= DARK_CACHE_LIMIT) inkCache.clear()
    inkCache.set(key, out)
  }
  return out
}

/** WCAG contrast of two literal colours; null when either is translucent or not a colour. */
export function contrastRatio(one, other) {
  const [a, b] = [luminance(one), luminance(other)]
  return a == null || b == null ? null : (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

/** A transparent fill has no fixed contrast independently of its backdrop. */
export function translucentFill(color) {
  return (parseColor(color)?.opacity ?? 1) < 1
}

/**
 * The colour a reader sees where a literal fill lies on the card at
 * `opacity` (times its own alpha): over white, or over the lightest dark card
 * (`DARK_CARD`), the ground a reading inside it is inked against. Null for a
 * token, which has no channels to composite.
 */
export function fillOnCard(color, opacity, dark) {
  const fill = parseColor(color)?.rgb()
  if (!fill) return null
  const alpha = fill.opacity * opacity
  const ground = parseColor(dark ? DARK_CARD : '#ffffff').rgb()
  return d3rgb(...['r', 'g', 'b'].map(k => fill[k] * alpha + ground[k] * (1 - alpha))).formatHex()
}

/**
 * The ink a reading takes on top of a fill, a value inside a bar, a share
 * inside a slice: the token's own foreground partner where the fill is a
 * token, and the literal that contrasts with it where the fill is a palette
 * literal. One rule, so a label reads the same on every chart.
 */
export function inkOn(color) {
  const c = typeof color === 'string' ? color : ''
  if (c.includes('--destructive')) return 'hsl(var(--destructive-foreground, 0 0% 98%))'
  // The card shows through the collapsed band's wash, so a reading on it
  // takes the page's own ink, light on dark and dark on light, both ways.
  if (c.includes('--muted-foreground')) return 'hsl(var(--foreground, 24 10% 10%))'
  if (c.includes('--primary')) return 'hsl(var(--primary-foreground, 0 0% 100%))'
  const lum = luminance(c)
  return lum != null && lum < INK_LUMINANCE ? LIGHT_INK : DARK_INK
}

/** name → colour for the series of one chart; see `seriesColorSlots` for the rule. */
export function assignSeriesColors(names, opts = {}) {
  const colors = seriesColorSlots(names, opts)
  const out = new Map()
  names.forEach((name, i) => {
    if (!out.has(name)) out.set(name, colors[i])
  })
  return out
}
