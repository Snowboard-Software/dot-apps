# Iosevka for the Dot interface

Source: Iosevka 22.1.2, distributed by `@fontsource/iosevka@5.3.0` from
https://github.com/be5invis/Iosevka. See `OFL.txt` for the license.

The default Iosevka monospace family has a 0.5em advance. The files retain normal
and italic weights 400, 500, 600 and 700, with Latin, extended Latin, Greek,
Cyrillic, punctuation, currency, arrows, math and box-drawing characters.
Iosevka is retained for the typography comparison page. The comparison uses its
native sizing and can enlarge it 20% to match JetBrains Mono's character width.
The application's default monospace is JetBrains Mono at native sizing.

Subset the upstream `iosevka-latin-{weight}-{style}.woff2` with FontTools and
Brotli, preserving hinting and the default letterforms:

```sh
pyftsubset INPUT.woff2 --output-file=OUTPUT.woff2 --flavor=woff2 \
  --unicodes='U+0000-052F,U+1D00-1FFF,U+2000-206F,U+20A0-20CF,U+2100-214F,U+2190-22FF,U+2500-25FF' \
  --layout-features='ccmp,locl,kern,mark,mkmk'
```

Unused stylistic alternates and programming ligatures are omitted to keep the
font payload small. Use the shared `--font-mono` token from
`ui/src/styles/typography.css`; do not introduce separate per-component stacks.
