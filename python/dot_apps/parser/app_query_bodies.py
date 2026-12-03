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
_QUERY_TYPE_ATTR = re.compile(
    r"""\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`/]+))""",
    re.IGNORECASE,
)
_QUERY_MODEL_ATTR = re.compile(
    r"""\bmodel\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`/]+)""",
    re.IGNORECASE,
)
_MALLOY_LITERAL_PREFIX_RE = re.compile(
    r"^\s*(?:run\s*:|query\s*:|source\s*:|import\b)",
    re.IGNORECASE,
)
_DOLLAR_QUOTE_RE = re.compile(r"\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$")
_SUSPICIOUS_MARKUP_RE = re.compile(r"<query\b|</head\s*>|<body\b", re.IGNORECASE)
_HEAD_CLOSE_RE = re.compile(r"</head\s*>", re.IGNORECASE)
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


@dataclass(frozen=True)
class _ScannedQueryBlock:
    open_start: int
    open_end: int
    close_start: int | None
    close_end: int | None
    open_line: int
    query_type: str
    has_suspicious_markup: bool


def _extract_query_type(open_tag_text: str) -> str:
    m = _QUERY_TYPE_ATTR.search(open_tag_text)
    if not m:
        return ""
    raw = next((g for g in m.groups() if g is not None), "")
    return raw.strip().lower()


def _scan_query_blocks(source: str) -> list[_ScannedQueryBlock]:
    """Unified language-aware state-machine scanner for `<query ...>...</query>` blocks.

    Skips SQL/Python/Malloy/JSON string literals (single-quoted, double-quoted, SQL
    dollar-quoted `$$...$$` / `$tag$...$tag$`, Python/Malloy triple-quoted `'''...'''` /
    `\"\"\"...\"\"\"`, Malloy backtick identifiers) and comments (`--`, `//`, `#`, `/*...*/`)
    BEFORE locating the closing `</query>` tag or checking for stray HTML markup.
    """
    skipped = [(m.start(), m.end()) for m in _SKIP_REGION.finditer(source)]
    blocks: list[_ScannedQueryBlock] = []
    n = len(source)
    pos = 0

    while (open_tag := _find_outside(_QUERY_OPEN, source, pos, skipped)) is not None:
        pos = open_tag.end()
        if open_tag.group().endswith("/>"):
            continue
        open_line = source.count("\n", 0, open_tag.start()) + 1
        open_text = open_tag.group(0)
        qtype = _extract_query_type(open_text)
        is_python = qtype == "python"
        is_sql = qtype == "raw-sql"
        is_json = qtype == "data"
        is_malloy = qtype == "raw-malloy" or (
            qtype == "malloy"
            and (
                bool(_QUERY_MODEL_ATTR.search(open_text))
                or bool(_MALLOY_LITERAL_PREFIX_RE.match(source[pos : pos + 128]))
            )
        )
        # Natural-language request queries (`type="sql"`, `dbt-sl`, `looker`, `cube`,
        # bare `<query>`, or prose `type="malloy"` without `model=`/literal prefix)
        # contain English prose with apostrophes/dashes and must NOT run code quote/comment scans.
        is_prose = not (is_python or is_sql or is_json or is_malloy)

        i = pos
        close_start: int | None = None
        close_end: int | None = None
        has_suspicious = False
        first_comment_close: tuple[int, int] | None = None

        while i < n:
            ch = source[i]

            # 1. Closing </query> outside strings and comments
            if ch == "<":
                m_close = _QUERY_CLOSE.match(source, i)
                if m_close is not None:
                    close_start = i
                    close_end = m_close.end()
                    break
                if _SUSPICIOUS_MARKUP_RE.match(source, i) is not None:
                    has_suspicious = True

            if is_prose:
                i += 1
                continue

            # 2. Block comment /* ... */ (SQL, Malloy)
            if (is_sql or is_malloy) and ch == "/" and i + 1 < n and source[i + 1] == "*":
                end = source.find("*/", i + 2)
                if end != -1:
                    i = end + 2
                    continue

            # 3. Line comments: `--` (SQL/Malloy), `//` (Malloy), `#` (Python)
            if (
                ((is_sql or is_malloy) and ch == "-" and i + 1 < n and source[i + 1] == "-")
                or (is_malloy and ch == "/" and i + 1 < n and source[i + 1] == "/")
                or (is_python and ch == "#")
            ):
                nl = source.find("\n", i)
                line_end = n if nl == -1 else nl
                m_cc = _QUERY_CLOSE.search(source, i, line_end)
                if m_cc is not None:
                    rest_of_line = source[m_cc.end() : line_end]
                    if _QUERY_OPEN.search(rest_of_line) is not None or _HEAD_CLOSE_RE.search(rest_of_line) is not None:
                        close_start = m_cc.start()
                        close_end = m_cc.end()
                        break
                    if first_comment_close is None and not has_suspicious:
                        first_comment_close = (m_cc.start(), m_cc.end())
                i = n if nl == -1 else nl + 1
                continue

            # 4. SQL dollar-quoted strings: $$...$$ or $tag$...$tag$
            if (is_sql or is_malloy) and ch == "$":
                m_dq = _DOLLAR_QUOTE_RE.match(source, i)
                if m_dq is not None:
                    delim = m_dq.group(0)
                    end = source.find(delim, m_dq.end())
                    if end != -1:
                        i = end + len(delim)
                        continue

            # 5. Triple-quoted strings '''...''' or """...""" (Python / Malloy)
            if (is_python or is_malloy) and ch in ("'", '"') and source[i : i + 3] == ch * 3:
                delim = ch * 3
                j = i + 3
                found = -1
                while j < n:
                    if source[j] == "\\" and j + 1 < n:
                        j += 2
                        continue
                    if source[j : j + 3] == delim:
                        found = j + 3
                        break
                    j += 1
                if found != -1:
                    i = found
                    continue

            # 6. Malloy backtick-quoted identifiers `...`
            if is_malloy and ch == "`":
                nl = source.find("\n", i + 1)
                line_end = n if nl == -1 else nl
                j = i + 1
                closed = -1
                while j < line_end:
                    if source[j] == "\\" and j + 1 < line_end:
                        j += 2
                        continue
                    if source[j] == "`":
                        closed = j + 1
                        break
                    j += 1
                if closed != -1:
                    i = closed
                    continue

            # 7. Single- and double-quoted strings / identifiers
            if ch in ("'", '"'):
                if is_json and ch == "'":
                    i += 1
                    continue
                if is_sql:
                    # Standard SQL allows multi-line single-quoted strings and doubled quotes ('' / "")
                    is_escape_str = (
                        ch == "'"
                        and i > pos
                        and source[i - 1] in ("E", "e")
                        and (i - 1 == pos or not (source[i - 2].isalnum() or source[i - 2] == "_"))
                    )
                    j = i + 1
                    closed = -1
                    while j < n:
                        c = source[j]
                        if is_escape_str and c == "\\" and j + 1 < n:
                            j += 2
                            continue
                        if c == ch:
                            if j + 1 < n and source[j + 1] == ch:
                                j += 2
                                continue
                            closed = j + 1
                            break
                        j += 1
                    if closed != -1:
                        i = closed
                        continue
                else:
                    # Python, Malloy, JSON: match on the same line.
                    nl = source.find("\n", i + 1)
                    line_end = n if nl == -1 else nl
                    j = i + 1
                    closed = -1
                    while j < line_end:
                        c = source[j]
                        if c == "\\" and j + 1 < line_end:
                            j += 2
                            continue
                        if c == ch:
                            if not is_python and not is_json and j + 1 < line_end and source[j + 1] == ch:
                                j += 2
                                continue
                            closed = j + 1
                            break
                        j += 1
                    if closed != -1:
                        i = closed
                        continue

            i += 1

        # If a same-line trailing comment (e.g. `SELECT 1 -- reporting note</query>`) hid the
        # actual closing tag and no clean later `</query>` closed this block, close at that tag.
        if (close_start is None or has_suspicious) and first_comment_close is not None:
            close_start, close_end = first_comment_close
            has_suspicious = False

        blocks.append(
            _ScannedQueryBlock(
                open_start=open_tag.start(),
                open_end=open_tag.end(),
                close_start=close_start,
                close_end=close_end,
                open_line=open_line,
                query_type=qtype,
                has_suspicious_markup=has_suspicious,
            )
        )
        if close_end is None:
            break
        pos = close_end

    return blocks


def query_body_spans(source: str) -> Iterator[tuple[int, int]]:
    """The `(start, end)` offsets of every `<query>…</query>` body, in document order."""
    for block in _scan_query_blocks(source):
        if block.close_start is None:
            return
        yield block.open_end, block.close_start


def find_unclosed_query_lines(source: str) -> list[tuple[int, str]]:
    """Return `(line_number, message)` for `<query>` tags missing their closing `</query>`."""
    issues: list[tuple[int, str]] = []
    for block in _scan_query_blocks(source):
        if block.close_start is None:
            issues.append((block.open_line, "Unclosed <query> tag — missing closing </query>."))
            break
        if block.has_suspicious_markup:
            issues.append(
                (
                    block.open_line,
                    "Unclosed <query> tag — encountered another <query>, </head>, or <body> before </query>.",
                )
            )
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
