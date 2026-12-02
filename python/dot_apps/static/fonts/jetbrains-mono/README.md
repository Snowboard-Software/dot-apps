# JetBrains Mono for the Dot interface

Source: `@fontsource/jetbrains-mono@5.2.8`, https://github.com/JetBrains/JetBrainsMono.
See `OFL.txt` for the license.

Normal and italic weights 400, 500, 600 and 700 are served at native sizing.
The WOFF2 subsets and Unicode ranges come from the package's corresponding
weight CSS files. Browsers load only the subsets needed by the displayed text.
Absolute font URLs keep the shared faces usable in the independently compiled
app-utilities stylesheet as well as the main application.

To update, copy the WOFF2 files referenced by `400.css`, `400-italic.css`,
`500.css`, `500-italic.css`, `600.css`, `600-italic.css`, `700.css` and
`700-italic.css` into this folder. Copy those face declarations into
`ui/src/styles/typography.css`, retain their Unicode ranges, and rewrite their
URLs to `/fonts/jetbrains-mono/`.
