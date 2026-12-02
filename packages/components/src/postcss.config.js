module.exports = {
  // tailwindcss/nesting flattens nested rules (postcss-nested) before Tailwind
  // expands @apply, so a <style> block can nest without a Sass compiler.
  plugins: [require('tailwindcss/nesting'), require('tailwindcss'), require('autoprefixer')],
}
