/**
 * Base styles for form controls: field borders and focus rings, the select chevron, checkboxes
 * and radios, file and range inputs. Copied from the `forms` part of flowbite 1.8.1's Tailwind
 * plugin when Dot dropped flowbite, so the compiled CSS stayed the same; index.css builds on
 * these rules (its focus border and chevron). Flowbite's tooltip-arrow and `.toggle-bg` rules
 * are left out: nothing renders those elements.
 *
 * MIT License
 *
 * Copyright (c) 2023 Bergside Inc.
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
const plugin = require('tailwindcss/plugin')
const defaultTheme = require('tailwindcss/defaultTheme')

const [baseFontSize, { lineHeight: baseLineHeight }] = defaultTheme.fontSize.base
const { spacing, borderWidth, borderRadius } = defaultTheme

// Flowbite's icons, encoded as it encoded them. An image cannot read the gray-500 token the
// chevron is stroked with, so index.css draws the chevron that shows.
const svg = body => `url("data:image/svg+xml,${body}")`
const chevron = svg(
  "%3csvg aria-hidden='true' xmlns='http://www.w3.org/2000/svg' fill='none' viewBox='0 0 10 6'%3e %3cpath stroke='rgb(var(--gray-500) / 1)' stroke-linecap='round' stroke-linejoin='round' stroke-width='2' d='m1 1 4 4 4-4'/%3e %3c/svg%3e"
)
const check = svg(
  "%3csvg aria-hidden='true' xmlns='http://www.w3.org/2000/svg' fill='none' viewBox='0 0 16 12'%3e %3cpath stroke='white' stroke-linecap='round' stroke-linejoin='round' stroke-width='3' d='M1 5.917 5.724 10.5 15 1.5'/%3e %3c/svg%3e"
)
const radioDot = svg(
  "%3csvg viewBox='0 0 16 16' fill='white' xmlns='http://www.w3.org/2000/svg'%3e%3ccircle cx='8' cy='8' r='3'/%3e%3c/svg%3e"
)

const fields = [
  "[type='text']",
  "[type='email']",
  "[type='url']",
  "[type='password']",
  "[type='number']",
  "[type='date']",
  "[type='datetime-local']",
  "[type='month']",
  "[type='search']",
  "[type='tel']",
  "[type='time']",
  "[type='week']",
  '[multiple]',
  'textarea',
  'select',
]

const ring = width => ({
  '--tw-ring-offset-shadow': 'var(--tw-ring-inset) 0 0 0 var(--tw-ring-offset-width) var(--tw-ring-offset-color)',
  '--tw-ring-shadow': `var(--tw-ring-inset) 0 0 0 calc(${width} + var(--tw-ring-offset-width)) var(--tw-ring-color)`,
})

const rangeThumb = color => ({
  height: spacing[5],
  width: spacing[5],
  background: color,
  'border-radius': borderRadius.full,
  border: 0,
  appearance: 'none',
  '-moz-appearance': 'none',
  '-webkit-appearance': 'none',
  cursor: 'pointer',
})

module.exports = plugin(({ addBase, theme: themeValue }) => {
  // These rules write a color as a plain value, so a token's <alpha-value> is filled in first.
  const theme = path => themeValue(path).replace('<alpha-value>', '1')
  const blue = theme('colors.blue.600')

  addBase({
    [fields.join(',')]: {
      appearance: 'none',
      'background-color': '#fff',
      'border-color': theme('colors.gray.500'),
      'border-width': borderWidth.DEFAULT,
      'border-radius': borderRadius.none,
      'padding-top': spacing[2],
      'padding-right': spacing[3],
      'padding-bottom': spacing[2],
      'padding-left': spacing[3],
      'font-size': baseFontSize,
      'line-height': baseLineHeight,
      '--tw-shadow': '0 0 #0000',
      '&:focus': {
        outline: '2px solid transparent',
        'outline-offset': '2px',
        '--tw-ring-inset': 'var(--tw-empty,/*!*/ /*!*/)',
        '--tw-ring-offset-width': '0px',
        '--tw-ring-offset-color': '#fff',
        '--tw-ring-color': blue,
        ...ring('1px'),
        'box-shadow': 'var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)',
        'border-color': blue,
      },
    },
    'input::placeholder,textarea::placeholder': {
      color: theme('colors.gray.500'),
      opacity: '1',
    },
    '::-webkit-datetime-edit-fields-wrapper': {
      padding: '0',
    },
    '::-webkit-date-and-time-value': {
      'min-height': '1.5em',
    },
    'select:not([size])': {
      'background-image': chevron,
      'background-position': `right ${spacing[3]} center`,
      'background-repeat': 'no-repeat',
      'background-size': '0.75em 0.75em',
      'padding-right': spacing[10],
      'print-color-adjust': 'exact',
    },
    '[multiple]': {
      'background-image': 'initial',
      'background-position': 'initial',
      'background-repeat': 'unset',
      'background-size': 'initial',
      'padding-right': spacing[3],
      'print-color-adjust': 'unset',
    },
    "[type='checkbox'],[type='radio']": {
      appearance: 'none',
      padding: '0',
      'print-color-adjust': 'exact',
      display: 'inline-block',
      'vertical-align': 'middle',
      'background-origin': 'border-box',
      'user-select': 'none',
      'flex-shrink': '0',
      height: spacing[4],
      width: spacing[4],
      color: blue,
      'background-color': '#fff',
      'border-color': theme('colors.gray.500'),
      'border-width': borderWidth.DEFAULT,
      '--tw-shadow': '0 0 #0000',
    },
    "[type='checkbox']": {
      'border-radius': borderRadius.none,
    },
    "[type='radio']": {
      'border-radius': '100%',
    },
    "[type='checkbox']:focus,[type='radio']:focus": {
      outline: '2px solid transparent',
      'outline-offset': '2px',
      '--tw-ring-inset': 'var(--tw-empty,/*!*/ /*!*/)',
      '--tw-ring-offset-width': '2px',
      '--tw-ring-offset-color': '#fff',
      '--tw-ring-color': blue,
      ...ring('2px'),
      'box-shadow': 'var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)',
    },
    "[type='checkbox']:checked,[type='radio']:checked,.dark [type='checkbox']:checked,.dark [type='radio']:checked": {
      'border-color': 'transparent',
      'background-color': 'currentColor',
      'background-size': '0.55em 0.55em',
      'background-position': 'center',
      'background-repeat': 'no-repeat',
    },
    "[type='checkbox']:checked": {
      'background-image': check,
      'background-repeat': 'no-repeat',
      'background-size': '0.55em 0.55em',
      'print-color-adjust': 'exact',
    },
    "[type='radio']:checked": {
      'background-image': radioDot,
      'background-size': '1em 1em',
    },
    ".dark [type='radio']:checked": {
      'background-image': radioDot,
      'background-size': '1em 1em',
    },
    "[type='checkbox']:indeterminate": {
      'background-image': check,
      'background-color': 'currentColor',
      'border-color': 'transparent',
      'background-position': 'center',
      'background-repeat': 'no-repeat',
      'background-size': '0.55em 0.55em',
      'print-color-adjust': 'exact',
    },
    "[type='checkbox']:indeterminate:hover,[type='checkbox']:indeterminate:focus": {
      'border-color': 'transparent',
      'background-color': 'currentColor',
    },
    "[type='file']": {
      background: 'unset',
      'border-color': 'inherit',
      'border-width': '0',
      'border-radius': '0',
      padding: '0',
      'font-size': 'unset',
      'line-height': 'inherit',
    },
    "[type='file']:focus": {
      outline: '1px auto inherit',
    },
    'input[type=file]::file-selector-button': {
      color: 'white',
      background: theme('colors.gray.800'),
      border: 0,
      'font-weight': themeValue('fontWeight.medium'),
      'font-size': themeValue('fontSize.sm'),
      cursor: 'pointer',
      'padding-top': spacing[2.5],
      'padding-bottom': spacing[2.5],
      'padding-left': spacing[8],
      'padding-right': spacing[4],
      'margin-inline-start': '-1rem',
      'margin-inline-end': '1rem',
      '&:hover': {
        background: theme('colors.gray.700'),
      },
    },
    '.dark input[type=file]::file-selector-button': {
      color: 'white',
      background: theme('colors.gray.600'),
      '&:hover': {
        background: theme('colors.gray.500'),
      },
    },
    'input[type="range"]::-webkit-slider-thumb': rangeThumb(blue),
    'input[type="range"]:disabled::-webkit-slider-thumb': {
      background: theme('colors.gray.400'),
    },
    '.dark input[type="range"]:disabled::-webkit-slider-thumb': {
      background: theme('colors.gray.500'),
    },
    'input[type="range"]:focus::-webkit-slider-thumb': {
      outline: '2px solid transparent',
      'outline-offset': '2px',
      ...ring('4px'),
      'box-shadow': 'var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow, 0 0 #0000)',
      // Flowbite's bare 1, which Tailwind compiles to 1px.
      '--tw-ring-opacity': 1,
      '--tw-ring-color': 'rgb(164 202 254 / var(--tw-ring-opacity))',
    },
    'input[type="range"]::-moz-range-thumb': rangeThumb(blue),
    'input[type="range"]:disabled::-moz-range-thumb': {
      background: theme('colors.gray.400'),
    },
    '.dark input[type="range"]:disabled::-moz-range-thumb': {
      background: theme('colors.gray.500'),
    },
    'input[type="range"]::-moz-range-progress': {
      background: theme('colors.blue.500'),
    },
    'input[type="range"]::-ms-fill-lower': {
      background: theme('colors.blue.500'),
    },
  })
})
