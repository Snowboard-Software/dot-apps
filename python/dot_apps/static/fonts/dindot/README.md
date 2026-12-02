# DINDOT for the Dot interface

Source: DINDOT release 0.22.0 (internal font version 0.922), built in
Snowboard-Software/dot-marketing under `docs/dindot/`. DINDOT is GetDot's rounded
DIN, derived from DINish under the SIL Open Font License; see `OFL.txt`.

Four weights (400, 500, 600, 700), each with its italic. The italics are declared
in `ui/src/index.css` but no screen sets italic DINDOT yet, so browsers never
fetch them today. Use the `font-dindot` class for headings and big numbers.

These are getdot.ai's files, cut from the release's TTFs by dot-marketing's
`scripts/dindot-site-fonts.py`. Copy its 24 files and the `DINDOT` rules it writes
into `src/app/globals.css`, so the app and the site stay the same. Each face is
three files:

- `DINDOT-<Style>.woff2` (19 to 27 KB): Latin-1, quotes, dashes, €, ™, − and the
  four arrows. Every page loads it.
- `DINDOT-<Style>-latin-ext.woff2` (18 to 23 KB): the rest of Latin (Central
  European, Turkish, Romanian and more), currency, letterlike symbols and Roman
  numerals.
- `DINDOT-<Style>-ext.woff2` (30 to 36 KB): Greek, Cyrillic and Vietnamese.

The `unicode-range` of each rule in `ui/src/index.css` means a browser fetches the
last two only for a page that has one of their characters. The data symbols are
left out; a character in none of the files falls back to Inter.

The files carry no hinting (the app's Inter carries none either), only the
OpenType features a browser applies by default plus `tnum`, `pnum` and `lnum`, and
they are drawn on 2048 units to the em where the release uses 8192. The zero is
dotted; the plain zero (`ss04`) and the other stylistic sets, fractions and
superscripts are only in the release fonts.

`/fonts/` is cached for a week under fixed names, so the URLs in
`ui/src/index.css` carry `?v=<key>`, the site's cache key. Move it with the files.
