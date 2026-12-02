"""Keep `<query>` bodies out of the HTML parser and serializer.

`html.parser` grants CDATA treatment to `<script>` and `<style>` only, so a
`<query>` body holding a bare `<` (`WHERE a <b`) parses as a start tag and
everything up to the next `>` is dropped; re-serializing the tree persists
that loss and escapes whatever survived. Masking each body to an opaque
token before BeautifulSoup sees the source, then restoring the authored
bytes afterwards, keeps both directions faithful.
"""

from __future__ import annotations

import html
import re
import textwrap
import warnings
from collections.abc import Iterator
from dataclasses import dataclass, field

from loguru import logger


_QUERY_OPEN = re.compile(r"<query\b(?:[^>\"']|\"[^\"]*\"|'[^']*')*>", re.IGNORECASE)
_QUERY_CLOSE = re.compile(r"</query\s*>", re.IGNORECASE)
_MD_OPEN = re.compile(r"<(md|markdown)\b(?:[^>\"']|\"[^\"]*\"|'[^']*')*>", re.IGNORECASE)
_MD_CLOSE_BY_TAG = {
    "md": re.compile(r"</md\s*>", re.IGNORECASE),
    "markdown": re.compile(r"</markdown\s*>", re.IGNORECASE),
}
# Regions the HTML parser reads as text, so a `<query>` written inside one is
# prose about queries, not a query. Scanning them would pair that mention with
# a later real closing tag and swallow the markup between.
_SKIP_REGION = re.compile(
    r"<!--.*?(?:-->|\Z)"
    r"|<script\b(?:[^>\"']|\"[^\"]*\"|'[^']*')*>.*?(?:</script\s*>|\Z)"
    r"|<style\b(?:[^>\"']|\"[^\"]*\"|'[^']*')*>.*?(?:</style\s*>|\Z)",
    re.IGNORECASE | re.DOTALL,
)
_MARKER = "@@dot-query-body-"
_MD_MARKER = "@@dot-md-body-"


@dataclass
class QueryBodyMask:
    """The authored `<query>` bodies a masked source stands in for."""

    marker: str
    bodies: list[str] = field(default_factory=list)

    def token_for(self, body: str) -> str:
        """Reserve a token for `body`, padded to keep the source's line count
        so `sourceline` and the derived query end lines stay accurate."""
        token = f"{self.marker}{len(self.bodies)}@@"
        self.bodies.append(body)
        return token + "\n" * body.count("\n")

    def authored(self, masked_body: str) -> str | None:
        """The body behind a token, or None if `masked_body` isn't one."""
        match = re.fullmatch(rf"{re.escape(self.marker)}(\d+)@@", masked_body.strip())
        return self.bodies[int(match.group(1))] if match else None

    def restore(self, text: str) -> str:
        """Swap every token back for the bytes it replaced."""
        return re.sub(
            rf"{re.escape(self.marker)}(\d+)@@\n*",
            lambda m: self.bodies[int(m.group(1))],
            text,
        )


def _find_outside(
    pattern: re.Pattern[str], source: str, pos: int, skipped: list[tuple[int, int]]
) -> re.Match[str] | None:
    """The first match at or after `pos` that isn't inside a skipped region."""
    while (match := pattern.search(source, pos)) is not None:
        region = next((r for r in skipped if r[0] <= match.start() < r[1]), None)
        if region is None:
            return match
        pos = region[1]
    return None


def query_body_spans(source: str) -> Iterator[tuple[int, int]]:
    """The `(start, end)` offsets of every `<query>…</query>` body, in document order."""
    skipped = [(m.start(), m.end()) for m in _SKIP_REGION.finditer(source)]
    pos = 0
    while (open_tag := _find_outside(_QUERY_OPEN, source, pos, skipped)) is not None:
        pos = open_tag.end()
        if open_tag.group().endswith("/>"):
            continue
        close_tag = _find_outside(_QUERY_CLOSE, source, pos, skipped)
        if close_tag is None:
            return
        yield pos, close_tag.start()
        pos = close_tag.start()


def find_unclosed_query_lines(source: str) -> list[tuple[int, str]]:
    """Return `(line_number, message)` for `<query>` tags missing their closing `</query>`."""
    skipped = [(m.start(), m.end()) for m in _SKIP_REGION.finditer(source)]
    issues: list[tuple[int, str]] = []
    pos = 0
    while (open_tag := _find_outside(_QUERY_OPEN, source, pos, skipped)) is not None:
        pos = open_tag.end()
        if open_tag.group().endswith("/>"):
            continue
        line_no = source.count("\n", 0, open_tag.start()) + 1
        close_tag = _find_outside(_QUERY_CLOSE, source, pos, skipped)
        if close_tag is None:
            issues.append((line_no, "Unclosed <query> tag — missing closing </query>."))
            break
        body = source[pos:close_tag.start()]
        if re.search(r"<query\b|</head\s*>|<body\b", body, re.IGNORECASE):
            issues.append(
                (
                    line_no,
                    "Unclosed <query> tag — encountered another <query>, </head>, or <body> before </query>.",
                )
            )
        pos = close_tag.end()
    return issues


def mask_query_bodies(source: str) -> tuple[str, QueryBodyMask]:
    """Replace every `<query>…</query>` body with a token."""
    marker = _MARKER
    while marker in source:
        marker = "@" + marker
    mask = QueryBodyMask(marker=marker)
    parts: list[str] = []
    pos = 0
    for start, end in query_body_spans(source):
        parts += [source[pos:start], mask.token_for(source[start:end])]
        pos = end
    parts.append(source[pos:])
    return "".join(parts), mask


def markdown_body_spans(source: str) -> Iterator[tuple[int, int]]:
    """The `(start, end)` offsets of every `<md>…</md>` and `<markdown>…</markdown>` body."""
    skipped = [(m.start(), m.end()) for m in _SKIP_REGION.finditer(source)]
    pos = 0
    while (open_tag := _find_outside(_MD_OPEN, source, pos, skipped)) is not None:
        pos = open_tag.end()
        if open_tag.group().endswith("/>"):
            continue
        tag_name = open_tag.group(1).lower()
        close_tag = _find_outside(_MD_CLOSE_BY_TAG[tag_name], source, pos, skipped)
        if close_tag is None:
            return
        yield pos, close_tag.start()
        pos = close_tag.end()


def mask_markdown_bodies(source: str) -> tuple[str, QueryBodyMask]:
    """Replace every `<md>…</md>` / `<markdown>…</markdown>` body with a line-preserving token."""
    marker = _MD_MARKER
    while marker in source:
        marker = "@" + marker
    mask = QueryBodyMask(marker=marker)
    parts: list[str] = []
    pos = 0
    for start, end in markdown_body_spans(source):
        parts += [source[pos:start], mask.token_for(source[start:end])]
        pos = end
    parts.append(source[pos:])
    return "".join(parts), mask


def query_bodies(source: str) -> list[str]:
    """The raw body bytes of every `<query>` in a source, in document order."""
    return mask_query_bodies(source)[1].bodies


def restore_query_bodies(mask: QueryBodyMask, rewritten: str, mutator: str) -> str:
    """Put the authored `<query>` bodies back into a re-serialized source."""
    restored = mask.restore(rewritten)
    # Sorted because the v1 migrator appends bodies as it converts, so
    # creation order and document order only agree for an all-v2 source.
    if sorted(query_bodies(restored)) != sorted(mask.bodies):
        logger.error(f"{mutator} rewrote <query> bodies in a .app source; they must survive byte-identical")
    return restored


def authored_text(body: str) -> str:
    """A query body as the author typed it.

    Sources written before bodies were masked hold `&lt;` where the author
    typed `<`, so entity references still resolve.
    """
    return html.unescape(body).strip()


def authored_python(body: str) -> str:
    """A Python query body as the author typed it, without its markup's margin.

    Stripping takes the margin off the first line only, so a body indented
    with its `<query>` tag fails with "unexpected indent" at line 2. Only a
    body Python refuses for its indentation comes back dedented. Any other
    body keeps its stripped bytes: memo keys depend on them, saved apps absorb
    the margin under a leading `if True:`, and a typo reports itself as is.
    """
    stripped = authored_text(body)
    dedented = textwrap.dedent(html.unescape(body)).strip()
    if dedented == stripped or not _misindented(stripped):
        return stripped
    return dedented


# The check compiles under this name so its SyntaxWarnings (an invalid escape in a regex)
# stay off the worker's stderr. A filter for this one name is added once; `catch_warnings`
# would swap the process-wide filter list, which races other threads doing the same.
_CHECK_FILENAME = "<app query body>"
warnings.filterwarnings("ignore", category=SyntaxWarning, module=re.escape(_CHECK_FILENAME))


def _misindented(code: str) -> bool:
    """Whether Python refuses `code` for its indentation.

    A warning this process's filters turn into an error is a plain SyntaxError,
    so it cannot flip the verdict. `dont_inherit` keeps this module's
    `__future__` import out of it.
    """
    try:
        compile(code, _CHECK_FILENAME, "exec", dont_inherit=True)
    except IndentationError:
        return True
    except (SyntaxError, ValueError, RecursionError, MemoryError):
        return False
    return False
