/* Tailwind config for APP rendering — a scoped, full-utility stylesheet.
 *
 * Apps render inline in the host SPA, which ships a *purged* Tailwind bundle,
 * so agent-authored utilities would otherwise silently no-op. This config
 * emits a broad utility set scoped under `.dot-app-scope` via Tailwind's
 * selector-`important` strategy: every utility compiles as
 * `.dot-app-scope .util`, so it (a) only affects app content and (b) outranks
 * component defaults by specificity (one extra class), making author classes
 * win without an !important arms race.
 *
 * Built to `public/app-utilities.css` (see package.json `build:app-css`) and
 * loaded only on app routes (see composables/useAppUtilities.js). Arbitrary
 * values (`text-[27px]`) are NOT emitted — authors use inline `style=` for those.
 */
const base = require('./tailwind.config.js')

const COLOR =
  '(inherit|current|transparent|black|white|gold|rust|slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)'
const SHADE = '(50|100|200|300|400|500|600|700|800|900|950)'
const ALPHA = '(0|5|10|15|20|25|30|40|50|60|70|75|80|90|95|100)'
// shadcn-style theme colors (text-muted-foreground, bg-card, border-border, bg-primary/10 …).
// Every app surface sets these variables as bare HSL triplets from the app's <theme>, for
// light or dark (useTheme.js buildDashboardThemeStyle), so the utilities follow the theme
// and dark mode with no `dark:` variant, like the built-in cards and filters that read them.
const THEME_TOKENS = [
  'background',
  'foreground',
  'card',
  'card-foreground',
  'popover',
  'popover-foreground',
  'primary',
  'primary-foreground',
  'secondary',
  'secondary-foreground',
  'muted',
  'muted-foreground',
  'accent',
  'accent-foreground',
  'destructive',
  'destructive-foreground',
  'border',
  'input',
  'ring',
]
const TOKEN = `(${THEME_TOKENS.join('|')})`
// Surface tokens never color text: a Bootstrap-style `text-muted` stays inherited instead
// of painting text in the near-white muted surface color. Set in the theme rather than the
// safelist so builds that also scan saved apps (content, below) cannot emit them either.
const SURFACES = ['card', 'popover', 'secondary', 'muted', 'accent', 'border', 'input', 'ring']
const inkColors = ({ theme }) =>
  Object.fromEntries(Object.entries(theme('colors')).filter(([name]) => !SURFACES.includes(name)))
// Default spacing scale (+ px, fractions, auto/full handled separately).
const SP =
  '(0|px|0\\.5|1|1\\.5|2|2\\.5|3|3\\.5|4|5|6|7|8|9|10|11|12|14|16|20|24|28|32|36|40|44|48|52|56|60|64|72|80|96)'
const RESPONSIVE = ['sm', 'md', 'lg', 'xl', '2xl']

module.exports = {
  ...base,
  theme: {
    ...base.theme,
    textColor: inkColors,
    placeholderColor: inkColors,
    caretColor: inkColors,
    textDecorationColor: inkColors,
    extend: {
      ...base.theme.extend,
      // Apps keep Tailwind's own curves and durations: the host's motion tokens are UI
      // vocabulary, and remapping `ease-out` would quietly change every saved app.
      transitionTimingFunction: { drawer: 'var(--ease-drawer)' },
      transitionDuration: {},
      // Replaces the host's `primary` (--primary-500): app surfaces set both from the same
      // <theme> color, and --primary is the one primary-foreground is paired with.
      colors: {
        ...base.theme.extend.colors,
        ...Object.fromEntries(THEME_TOKENS.map(t => [t, `hsl(var(--${t}) / <alpha-value>)`])),
      },
    },
  },
  // Scan saved app/report files too (dev-mode JIT picks up exact classes);
  // the safelist below is what guarantees coverage for runtime-authored apps.
  // Context-agent sandboxes leave session dirs under data/ owned by another uid, and the
  // glob walker aborts the whole build on the first unreadable one — skip them. They only
  // ever hold throwaway worktree copies; the org's real apps live outside sessions/.
  content: ['../data/**/*.app', '../data/**/*.report', '!../data/**/sessions/**'],
  important: '.dot-app-scope',
  safelist: [
    // ── display / position / visibility ──
    {
      pattern: /^(block|inline-block|inline|flex|inline-flex|grid|inline-grid|table|contents|flow-root|hidden)$/,
      variants: RESPONSIVE,
    },
    { pattern: /^(static|fixed|absolute|relative|sticky)$/, variants: RESPONSIVE },
    { pattern: /^(visible|invisible)$/ },
    { pattern: /^z-(0|10|20|30|40|50|auto)$/ },
    { pattern: new RegExp(`^-?(inset|inset-x|inset-y|top|right|bottom|left)-${SP}$`) },
    { pattern: /^(inset|inset-x|inset-y|top|right|bottom|left)-(auto|full|px|1\/2|1\/3|2\/3|1\/4|3\/4)$/ },
    { pattern: /^aspect-(auto|square|video)$/ },
    // ── flexbox & grid ──
    {
      pattern: /^(flex-row|flex-row-reverse|flex-col|flex-col-reverse|flex-wrap|flex-nowrap|flex-wrap-reverse)$/,
      variants: RESPONSIVE,
    },
    { pattern: /^(grow|grow-0|shrink|shrink-0|flex-1|flex-auto|flex-initial|flex-none)$/ },
    { pattern: /^grid-cols-(1|2|3|4|5|6|7|8|9|10|11|12|none)$/, variants: RESPONSIVE },
    { pattern: /^grid-rows-(1|2|3|4|5|6|none)$/ },
    { pattern: /^col-span-(1|2|3|4|5|6|7|8|9|10|11|12|full|auto)$/, variants: RESPONSIVE },
    { pattern: /^row-span-(1|2|3|4|5|6|full|auto)$/ },
    { pattern: /^(items|self)-(start|end|center|baseline|stretch|auto)$/, variants: RESPONSIVE },
    {
      pattern:
        /^(justify|content|place-content|place-items)-(start|end|center|between|around|evenly|stretch|baseline)$/,
      variants: RESPONSIVE,
    },
    { pattern: new RegExp(`^(gap|gap-x|gap-y)-${SP}$`), variants: RESPONSIVE },
    { pattern: /^order-(1|2|3|4|5|6|7|8|9|10|11|12|first|last|none)$/ },
    // ── spacing ──
    { pattern: new RegExp(`^-?(m|mt|mr|mb|ml|mx|my)-${SP}$`), variants: RESPONSIVE },
    { pattern: /^-?(m|mt|mr|mb|ml|mx|my)-auto$/ },
    { pattern: new RegExp(`^(p|pt|pr|pb|pl|px|py)-${SP}$`), variants: RESPONSIVE },
    { pattern: new RegExp(`^-?space-(x|y)-${SP}$`) },
    { pattern: /^space-(x|y)-reverse$/ },
    // ── sizing ──
    { pattern: new RegExp(`^(w|min-w|max-w)-${SP}$`) },
    {
      pattern: /^w-(auto|full|screen|svw|min|max|fit|1\/2|1\/3|2\/3|1\/4|2\/4|3\/4|1\/5|2\/5|3\/5|4\/5|1\/6|5\/6)$/,
      variants: RESPONSIVE,
    },
    {
      pattern:
        /^max-w-(none|xs|sm|md|lg|xl|2xl|3xl|4xl|5xl|6xl|7xl|full|min|max|fit|prose|screen-sm|screen-md|screen-lg|screen-xl|screen-2xl)$/,
    },
    { pattern: /^min-w-(0|full|min|max|fit)$/ },
    { pattern: new RegExp(`^(h|min-h|max-h)-${SP}$`) },
    { pattern: /^(h|min-h|max-h)-(auto|full|screen|svh|min|max|fit)$/, variants: RESPONSIVE },
    { pattern: /^h-(1\/2|1\/3|2\/3|1\/4|3\/4)$/ },
    // ── typography ──
    { pattern: /^text-(xs|sm|base|lg|xl|2xl|3xl|4xl|5xl|6xl|7xl|8xl|9xl)$/, variants: RESPONSIVE },
    { pattern: /^font-(thin|extralight|light|normal|medium|semibold|bold|extrabold|black)$/ },
    { pattern: /^font-(sans|serif|mono)$/ },
    {
      pattern:
        /^(italic|not-italic|uppercase|lowercase|capitalize|normal-case|underline|line-through|no-underline|truncate|antialiased|tabular-nums)$/,
    },
    { pattern: /^text-(left|center|right|justify|start|end)$/, variants: RESPONSIVE },
    { pattern: /^leading-(none|tight|snug|normal|relaxed|loose|3|4|5|6|7|8|9|10)$/ },
    { pattern: /^tracking-(tighter|tight|normal|wide|wider|widest)$/ },
    { pattern: /^(whitespace-(normal|nowrap|pre|pre-line|pre-wrap)|break-(normal|words|all|keep))$/ },
    { pattern: /^line-clamp-(1|2|3|4|5|6|none)$/ },
    { pattern: /^align-(baseline|top|middle|bottom|text-top|text-bottom)$/ },
    // ── colors: text/bg/border/ring/divide/from/to/via/fill/stroke/etc. ──
    {
      pattern: new RegExp(
        `^(text|bg|border|ring|divide|from|to|via|fill|stroke|placeholder|decoration|outline|accent|caret|ring-offset)-${COLOR}(-${SHADE})?$`
      ),
    },
    // interactive/dark variants kept to the common surface prefixes to bound size
    {
      pattern: new RegExp(`^(text|bg|border)-${COLOR}-${SHADE}$`),
      variants: ['hover', 'focus', 'dark', 'group-hover'],
    },
    // opacity-modified colors (e.g. bg-emerald-500/10)
    { pattern: new RegExp(`^(text|bg|border|ring|from|to|via)-${COLOR}-${SHADE}\\/${ALPHA}$`) },
    // unshaded opacity colors (e.g. bg-white/10, bg-black/50, text-current/80)
    { pattern: new RegExp(`^(text|bg|border|ring|from|to|via)-(inherit|current|transparent|black|white)\\/${ALPHA}$`) },
    // theme tokens (e.g. text-muted-foreground, bg-card, border-border), their interactive
    // variants, and opacity forms (e.g. bg-primary/10, hover:bg-primary/90). Opacity stops at
    // text/bg/border: gradient and ring forms would double what this adds to a sheet every
    // app view downloads uncached, and no app uses them.
    {
      pattern: new RegExp(
        `^(text|bg|border|ring|divide|from|to|via|fill|stroke|placeholder|decoration|outline|accent|caret|ring-offset)-${TOKEN}$`
      ),
    },
    { pattern: new RegExp(`^(text|bg|border)-${TOKEN}$`), variants: ['hover', 'focus', 'group-hover'] },
    { pattern: new RegExp(`^(text|bg|border)-${TOKEN}\\/${ALPHA}$`) },
    { pattern: new RegExp(`^bg-${TOKEN}\\/${ALPHA}$`), variants: ['hover'] },
    { pattern: /^bg-(gradient-to-(t|tr|r|br|b|bl|l|tl)|none)$/ },
    // ── borders & radius ──
    { pattern: /^rounded(-none|-sm|-md|-lg|-xl|-2xl|-3xl|-full)?$/ },
    { pattern: /^rounded-(t|r|b|l|tl|tr|br|bl|ss|se|es|ee)(-none|-sm|-md|-lg|-xl|-2xl|-3xl|-full)?$/ },
    { pattern: /^border(-0|-2|-4|-8)?$/ },
    { pattern: /^border-(t|r|b|l|x|y)(-0|-2|-4|-8)?$/ },
    { pattern: /^border-(solid|dashed|dotted|double|none)$/ },
    { pattern: new RegExp(`^divide-(x|y)(-0|-2|-4|-8|-reverse)?$`) },
    { pattern: /^ring(-0|-1|-2|-4|-8|-inset)?$/ },
    { pattern: /^ring-offset-(0|1|2|4|8)$/ },
    { pattern: /^outline(-none|-0|-1|-2|-4|-8|-dashed|-dotted)?$/ },
    // ── effects ──
    { pattern: /^shadow(-none|-sm|-md|-lg|-xl|-2xl|-inner)?$/ },
    { pattern: /^opacity-(0|5|10|20|25|30|40|50|60|70|75|80|90|95|100)$/, variants: ['hover', 'group-hover'] },
    { pattern: /^(blur|backdrop-blur)(-none|-sm|-md|-lg|-xl|-2xl|-3xl)?$/ },
    { pattern: /^mix-blend-(normal|multiply|screen|overlay|darken|lighten|difference)$/ },
    { pattern: /^(brightness|contrast|saturate)-(0|50|75|90|95|100|105|110|125|150|200)$/ },
    // ── overflow / object / interactivity ──
    { pattern: /^overflow(-x|-y)?-(auto|hidden|visible|scroll|clip)$/ },
    { pattern: /^object-(contain|cover|fill|none|scale-down|center|top|bottom|left|right)$/ },
    {
      pattern:
        /^(cursor-(pointer|default|not-allowed|wait|text|move|grab|grabbing)|select-(none|text|all|auto)|pointer-events-(none|auto)|resize(-none|-x|-y)?)$/,
    },
    { pattern: /^(list-(none|disc|decimal)|list-(inside|outside))$/ },
    { pattern: /^(sr-only|not-sr-only|isolate)$/ },
    // ── transitions / transforms / animation ──
    { pattern: /^transition(-none|-all|-colors|-opacity|-shadow|-transform)?$/ },
    { pattern: /^duration-(0|75|100|150|200|300|500|700|1000)$/ },
    { pattern: /^ease-(linear|in|out|in-out)$/ },
    { pattern: /^delay-(0|75|100|150|200|300|500|700|1000)$/ },
    { pattern: /^animate-(none|spin|ping|pulse|bounce)$/ },
    { pattern: /^(transform|transform-none|transform-gpu)$/ },
    { pattern: /^scale-(0|50|75|90|95|100|105|110|125|150)$/, variants: ['hover', 'group-hover'] },
    { pattern: /^-?rotate-(0|1|2|3|6|12|45|90|180)$/ },
    { pattern: new RegExp(`^-?translate-(x|y)-(${SP}|full|1\\/2|1\\/3|2\\/3|1\\/4|3\\/4)$`) },
    { pattern: /^origin-(center|top|top-right|right|bottom-right|bottom|bottom-left|left|top-left)$/ },
  ],
}
