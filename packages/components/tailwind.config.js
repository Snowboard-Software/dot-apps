/** @type {import('tailwindcss').Config} */
const plugin = require('tailwindcss/plugin')

// Theme colors as RGB channels from index.css, so opacity modifiers (`bg-den/90`) keep working.
const token = name => `rgb(var(--${name}) / <alpha-value>)`

// The gray ramp: warm by default, re-hued with the other neutrals toward a white-label color
// (useTheme.js), so a class names a step, never a hex.
const gray = Object.fromEntries(
  [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950].map(step => [step, token(`gray-${step}`)])
)

// Steps 50-900 of these ramps, and white and black, as flowbite's palette set them; 950 stays
// Tailwind's. Saved apps are drawn with them (app-utilities.css), so a changed step changes them.
const palette = {
  white: '#ffffff',
  black: '#000000',
  red: {
    50: '#FDF2F2',
    100: '#FDE8E8',
    200: '#FBD5D5',
    300: '#F8B4B4',
    400: '#F98080',
    500: '#F05252',
    600: '#E02424',
    700: '#C81E1E',
    800: '#9B1C1C',
    900: '#771D1D',
  },
  yellow: {
    50: '#FDFDEA',
    100: '#FDF6B2',
    200: '#FCE96A',
    300: '#FACA15',
    400: '#E3A008',
    500: '#C27803',
    600: '#9F580A',
    700: '#8E4B10',
    800: '#723B13',
    900: '#633112',
  },
  green: {
    50: '#F3FAF7',
    100: '#DEF7EC',
    200: '#BCF0DA',
    300: '#84E1BC',
    400: '#31C48D',
    500: '#0E9F6E',
    600: '#057A55',
    700: '#046C4E',
    800: '#03543F',
    900: '#014737',
  },
  teal: {
    50: '#EDFAFA',
    100: '#D5F5F6',
    200: '#AFECEF',
    300: '#7EDCE2',
    400: '#16BDCA',
    500: '#0694A2',
    600: '#047481',
    700: '#036672',
    800: '#05505C',
    900: '#014451',
  },
  blue: {
    50: '#EBF5FF',
    100: '#E1EFFE',
    200: '#C3DDFD',
    300: '#A4CAFE',
    400: '#76A9FA',
    500: '#3F83F8',
    600: '#1C64F2',
    700: '#1A56DB',
    800: '#1E429F',
    900: '#233876',
  },
  indigo: {
    50: '#F0F5FF',
    100: '#E5EDFF',
    200: '#CDDBFE',
    300: '#B4C6FC',
    400: '#8DA2FB',
    500: '#6875F5',
    600: '#5850EC',
    700: '#5145CD',
    800: '#42389D',
    900: '#362F78',
  },
  purple: {
    50: '#F6F5FF',
    100: '#EDEBFE',
    200: '#DCD7FE',
    300: '#CABFFD',
    400: '#AC94FA',
    500: '#9061F9',
    600: '#7E3AF2',
    700: '#6C2BD9',
    800: '#5521B5',
    900: '#4A1D96',
  },
  pink: {
    50: '#FDF2F8',
    100: '#FCE8F3',
    200: '#FAD1E8',
    300: '#F8B4D9',
    400: '#F17EB8',
    500: '#E74694',
    600: '#D61F69',
    700: '#BF125D',
    800: '#99154B',
    900: '#751A3D',
  },
}

module.exports = {
  content: [
    './index.html',
    './support.html',
    './public/index.html',
    './src/**/*.{html,vue,js,ts,jsx,tsx}',
    '../data/**/*.report',
    '../data/**/*.app', // App files can use Tailwind classes (dev mode JIT)
    // Context-agent sandboxes leave session dirs under data/ owned by another uid, and the
    // glob walker aborts the whole build on the first unreadable one. Same skip as
    // tailwind.app.config.js — sessions/ holds throwaway worktree copies, never real apps.
    '!../data/**/sessions/**',
  ],
  // App and report files use dynamic Tailwind classes that can't be detected
  // at build time (production). Safelist the utilities the agent may use.
  safelist: [
    // Grid layout
    'grid',
    { pattern: /^grid-cols-(1|2|3|4|6|12)$/ },
    { pattern: /^col-span-(1|2|3|4|5|6|7|8|9|10|11|12)$/ },
    { pattern: /^gap-(2|3|4|6|8)$/ },
    // Flexbox
    { pattern: /^(flex|inline-flex|block|inline-block|hidden)$/ },
    { pattern: /^(items|justify|self)-(start|end|center|between|around|stretch)$/ },
    { pattern: /^(flex-col|flex-row|flex-wrap)$/ },
    // Spacing (margin + padding, 0-24 scale)
    { pattern: /^[mp][trblxy]?-(0|1|2|3|4|5|6|8|10|12|16|20|24)$/ },
    // Typography
    { pattern: /^text-(xs|sm|base|lg|xl|2xl|3xl|4xl|5xl)$/ },
    { pattern: /^font-(normal|medium|semibold|bold)$/ },
    { pattern: /^text-(left|center|right)$/ },
    // Colors (bg, text, border — full palette)
    { pattern: /^(bg|text|border)-(transparent|white|black|current)$/ },
    {
      pattern:
        /^(bg|text|border)-(gray|blue|red|green|yellow|amber|orange|purple|pink|indigo|teal|cyan|emerald|sky|violet|rose|slate|zinc|stone|neutral)-(50|100|200|300|400|500|600|700|800|900|950)$/,
    },
    // Gradients
    { pattern: /^bg-gradient-to-(t|tr|r|br|b|bl|l|tl)$/ },
    {
      pattern:
        /^(from|to|via)-(gray|blue|red|green|yellow|amber|sky|indigo|purple|pink|white|transparent)-(50|100|200|300|400|500)$/,
    },
    // Borders & radius
    { pattern: /^rounded(-none|-sm|-md|-lg|-xl|-2xl|-3xl|-full)?$/ },
    { pattern: /^border(-0|-2|-4|-8)?$/ },
    // Shadows
    { pattern: /^shadow(-none|-sm|-md|-lg|-xl|-2xl)?$/ },
    // Sizing
    { pattern: /^(w|h|min-w|min-h|max-w|max-h)-(full|screen|auto|fit|min|max)$/ },
    { pattern: /^(w|h)-(0|1|2|3|4|5|6|8|10|12|16|20|24|32|48|64|80|96)$/ },
    // Opacity & overflow
    { pattern: /^opacity-(0|5|10|20|25|30|40|50|60|70|75|80|90|95|100)$/ },
    { pattern: /^overflow-(auto|hidden|visible|scroll)$/ },
  ],
  theme: {
    extend: {
      colors: {
        ...palette,

        // PRIMARY: Gold replaces blue, driven by CSS custom properties for white-label support
        primary: 'rgb(var(--primary-500) / <alpha-value>)',

        // Brand color scale (for variations)
        brand: {
          gold: 'rgb(var(--primary-500) / <alpha-value>)',
          'gold-light': 'rgb(var(--primary-400) / <alpha-value>)',
          'gold-hover': 'rgb(var(--primary-600) / <alpha-value>)',
          'gold-dark': 'rgb(var(--primary-700) / <alpha-value>)',
          brown: '#6B4D35',
          'brown-dark': 'var(--primary-btn-text)',
          rust: 'rgb(var(--rust) / <alpha-value>)',
        },

        // Gold scale (for Tailwind utilities: bg-gold-500, focus:ring-gold-300, etc.)
        gold: {
          50: 'rgb(var(--primary-50) / <alpha-value>)',
          100: 'rgb(var(--primary-100) / <alpha-value>)',
          200: 'rgb(var(--primary-200) / <alpha-value>)',
          300: 'rgb(var(--primary-300) / <alpha-value>)',
          400: 'rgb(var(--primary-400) / <alpha-value>)',
          500: 'rgb(var(--primary-500) / <alpha-value>)',
          600: 'rgb(var(--primary-600) / <alpha-value>)',
          700: 'rgb(var(--primary-700) / <alpha-value>)',
          800: 'rgb(var(--primary-800) / <alpha-value>)',
          900: 'rgb(var(--primary-900) / <alpha-value>)',
        },

        // Den and Cream, the fox's dark brown and its soft fill: text, links, toggles.
        den: token('den'),
        cream: token('cream'),

        // Text, hairlines and surfaces that follow the theme: Den ink on white, warm light ink on
        // near-black. `line` separates rows; `line-strong` outlines a control so it stays visible.
        ink: {
          DEFAULT: token('ink'),
          muted: token('ink-muted'),
          subtle: token('ink-subtle'),
        },
        line: {
          DEFAULT: token('line'),
          strong: token('line-strong'),
        },
        surface: {
          DEFAULT: token('surface'),
          alt: token('surface-alt'),
          raised: token('surface-raised'),
        },

        // Rust: the app palette and SQL highlighting only. Product links use `.link`.
        rust: {
          DEFAULT: 'rgb(var(--rust) / <alpha-value>)',
          hover: 'rgb(var(--rust-hover) / <alpha-value>)',
          dark: 'rgb(var(--rust-dark) / <alpha-value>)',
          light: 'rgb(var(--rust-light) / <alpha-value>)',
        },

        // Keep existing orange for code highlighting
        orange: '#b45309',
        orangedark: '#78350f',
        'dark-text': token('ink'),

        gray,
        'gray-ds': {
          100: gray[100],
          200: gray[700],
          300: gray[400],
          400: gray[900],
        },
        accuracy: {
          passed: '#69B79C',
          failed: '#D1908E',
        },
        danger: '#E03A3E',
        'header-text-light': gray[800],
        'icon-gray-light': gray[500],
      },
      fontFamily: {
        mono: ['var(--font-mono)'],
      },
      // Motion tokens (values in src/styles/motion.css). `ease-out` / `ease-in-out` are the
      // strong curves, not Tailwind's weak defaults; `ease-in` is never used for UI.
      transitionTimingFunction: {
        out: 'var(--ease-out)',
        'in-out': 'var(--ease-in-out)',
        drawer: 'var(--ease-drawer)',
      },
      transitionDuration: {
        press: 'var(--duration-press)',
        fast: 'var(--duration-fast)',
        base: 'var(--duration-base)',
        modal: 'var(--duration-modal)',
        collapse: 'var(--duration-collapse)',
        drawer: 'var(--duration-drawer)',
      },
    },
    container: {
      center: true,
      screens: {
        sm: '100%',
        md: '100%',
        lg: '1024px',
        xl: '1280px',
        '2xl': '1600px',
      },
    },
    screens: {
      sm: '640px',
      md: '768px',
      lg: '1024px',
      xl: '1280px',
      '2xl': '1536px',
      '3xl': '1600px',
      '4xl': '1800px',
      '5xl': '2000px',
    },
  },
  plugins: [
    require('./tailwind.forms.js'),
    // `hover-fine:` / `group-hover-fine:`: a hover that MOVES something (scale, translate)
    // only on a real pointer. Touch fires hover on tap, which would leave it stuck.
    // Colour and reveal hovers keep plain `hover:`.
    plugin(({ addVariant }) => {
      addVariant('hover-fine', '@media (hover: hover) and (pointer: fine) { &:hover }')
      addVariant('group-hover-fine', '@media (hover: hover) and (pointer: fine) { :merge(.group):hover & }')
    }),
  ],
  darkMode: 'class',
}
