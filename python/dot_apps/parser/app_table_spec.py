"""The `<data-table>` markup contract, checked on the server.

The table itself is drawn by the browser (ui/src/components/table/): it groups,
pivots and aggregates the query's rows there. This module is the build-time
half of that contract, so a mistake reaches the agent as an error rather than a
viewer as a quietly wrong table:

- `table_markup_errors(node)` checks what the markup alone can settle: the
  attribute vocabulary, closed value sets, the children, and the formula, link
  and tones grammars.
- `table_column_problem(node, columns)` checks the markup against the columns
  the query returned, once they are known.
- `table_value_problem(node, types, rows)` checks what only the returned values
  settle: a date grain over a level that holds no dates, and tones whose keys
  do not fit their column.
- `table_query_columns(node)` names the query columns a table with <column>
  children reads, which app_parser.py makes its request query's output contract.

Advice is never an error. `table_query_advice`, `script_table_dom_query` and
`table_rows_advice` name what an app hand-builds that the table does itself;
app_precompile.py hands them to the agent alone.

The formula grammar mirrors ui/src/components/table/tableFormula.js; the link
and tones grammars and the way values are read mirror tableModel.js and
tableTime.js.
"""

from __future__ import annotations

import numbers
import re
from collections import Counter
from datetime import date
from difflib import get_close_matches
from itertools import islice
from typing import Any, NamedTuple

from dot_apps.parser.app_models import DotNode, DotQuery

# What the card around any `<chart>`, `<kpi>` or `<data-table>` reads
# (DashboardRenderer, CardWrapper, cardMixin), whatever draws inside it.
CARD_ATTRS = frozenset(
    {
        "source",
        "id",
        "title",
        "subtitle",
        "description",
        # One sentence saying what the card's metric is: shown on its title and above its query.
        "definition",
        "color",
        "style",
        "class",
        "height",
        "chart-height",
        # Columns of its `<grid>` the card covers (DashboardRenderer).
        "span",
        "panes",
        "default-pane",
        "show-tabs",
        "show-title",
        "filters",
        "title-class",
        "tab-class",
        "content-class",
        "request",
    }
)

TABLE_ATTRS = CARD_ATTRS | frozenset(
    {
        "table-class",
        "table-font",
        "table-border",
        "table-striped",
        "show-bars",
        "show-heatmap",
        "group-by",
        "group-label",
        "pivot",
        "sort",
        "expand",
        "pivot-expand",
        "pivot-subtotals",
        "totals",
        "visible-rows",
        "density",
        "view-columns",
        "click-filter",
    }
)

COLUMN_ATTRS = frozenset(
    {
        "col",
        "name",
        "formula",
        "label",
        "definition",
        "fmt",
        "currency",
        "decimals",
        "units",
        "agg",
        "color-by",
        "tones",
        "bar",
        "link",
        "width",
        "align",
    }
)

# Spellings an author reaches for that mean one of ours.
_TABLE_NEAR_MISSES = {
    "rows": "group-by",
    "group_by": "group-by",
    "groupby": "group-by",
    "group": "group-by",
    "hierarchy": "group-by",
    "pivot-by": "pivot",
    "pivot_by": "pivot",
    "pivot-on": "pivot",
    "values": "<column> children",
    "measures": "<column> children",
    "sort-by": "sort",
    "max-rows": "visible-rows",
    "page-size": "visible-rows",
    "total": "totals",
    "link": "link on a <column>",
    "tones": "tones on a <column>",
    # As on a <column>, a tooltip or help text is the card's `definition`.
    "tooltip": "definition",
    "help": "definition",
    # Live tables carry these (striped on 632) and no viewer has seen them draw anything,
    # so they are named for the agent and never read as the attribute they resemble.
    "striped": "table-striped",
    "border": 'table-border="full" or "none"',
}
# Attributes no one attribute replaces: what the table does instead, and the fix.
_COLUMN_LIST = (
    "<column> children choose and order its columns, and pivot spreads a dimension across them",
    "Use one of those, or remove it: the table ignores it.",
)
_TABLE_INSTEAD = {
    # Written as a list of the columns to show, or as the pivot axis.
    "columns": _COLUMN_LIST,
    "cols": _COLUMN_LIST,
    "transposed": ("a table cannot be transposed", "Remove it rather than rebuilding the table in a script."),
}
_RENAME_FIX = "Rename it to the attribute it meant, or remove it: the table ignores it."
_COLUMN_NEAR_MISSES = {
    "description": "definition",
    "tooltip": "definition",
    "help": "definition",
    "href": "link",
    "url": "link",
    "status": "tones",
    "tone": "tones",
    "badge": "tones",
    # Close enough to `formula` for difflib, but they mean the format.
    "format": "fmt",
    "type": "fmt",
    "title": "label",
    "header": "label",
    "aggregate": "agg",
    "aggregation": "agg",
}

GRAINS = ("year", "quarter", "month", "week", "day")
# `number` and `plain` stay modes inside the engine (plain draws an id's digits as written), not words for authors.
FMTS = ("integer", "decimal", "currency", "percent", "percent-ratio", "percent-unit", "text")
UNITS = ("k", "m", "b", "auto", "compact")
AGGS = ("sum", "avg", "min", "max", "count", "distinct", "none")
COLOR_BY = ("sign", "sign-inverse", "scale")
ALIGNS = ("left", "right", "center")
DENSITIES = ("compact", "normal", "comfortable")
# Written exactly so: NativeTable draws a class named after the value, and any other value draws the default rules.
BORDERS = ("full", "none")
FUNCTIONS = ("total", "parent", "abs", "rank")
TONES = ("positive", "negative", "warning", "neutral")

# Past this many, a pivot's columns are more than a reader can scan.
PIVOT_MAX_COLUMNS = 200

_NAME_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
_WHOLE_RE = re.compile(r"[0-9]+")
_NUMBER_RE = re.compile(r"(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?")


class FormulaError(ValueError):
    pass


def _tokenize(source: str) -> list[tuple[str, Any]]:
    tokens: list[tuple[str, Any]] = []
    i = 0
    while i < len(source):
        ch = source[i]
        if ch.isspace():
            i += 1
            continue
        number = _NUMBER_RE.match(source, i)
        if number:
            tokens.append(("num", number.group(0)))
            i = number.end()
            continue
        name = _NAME_RE.match(source, i)
        if name:
            tokens.append(("name", name.group(0)))
            i = name.end()
            continue
        if ch == "[":
            end = source.find("]", i + 1)
            if end == -1:
                raise FormulaError("a [name] is missing its closing ]")
            quoted = source[i + 1 : end].strip()
            if not quoted:
                raise FormulaError("[] needs a column name inside")
            tokens.append(("quoted", quoted))
            i = end + 1
            continue
        if ch in "+-*/()":
            tokens.append((ch, ch))
            i += 1
            continue
        if ch == ",":
            raise FormulaError('unexpected ","; a function takes one argument and a number has no thousands separator')
        raise FormulaError(f'unexpected character "{ch}"')
    return tokens


def formula_names(source: str) -> list[str]:
    """The names a formula reads, in first-use order. Raises FormulaError."""
    tokens = _tokenize(str(source or ""))
    if not tokens:
        raise FormulaError("the formula is empty")
    position = 0
    names: list[str] = []

    def peek() -> str | None:
        return tokens[position][0] if position < len(tokens) else None

    def take() -> tuple[str, Any]:
        nonlocal position
        if position >= len(tokens):
            raise FormulaError("the formula ends too early")
        token = tokens[position]
        position += 1
        return token

    def expect(kind: str) -> None:
        if take()[0] != kind:
            raise FormulaError(f'expected "{kind}"')

    def primary() -> None:
        kind, value = take()
        if kind == "num":
            return
        if kind == "(":
            additive()
            expect(")")
            return
        if kind == "name" and peek() == "(":
            if value.lower() not in FUNCTIONS:
                raise FormulaError(f'unknown function "{value}" (use {", ".join(FUNCTIONS)})')
            take()
            additive()
            expect(")")
            return
        if kind in ("name", "quoted"):
            if value not in names:
                names.append(value)
            return
        raise FormulaError(f'unexpected "{value}"')

    def unary() -> None:
        if peek() in ("-", "+"):
            take()
            unary()
            return
        primary()

    def multiplicative() -> None:
        unary()
        while peek() in ("*", "/"):
            take()
            unary()

    def additive() -> None:
        multiplicative()
        while peek() in ("+", "-"):
            take()
            multiplicative()

    additive()
    if position < len(tokens):
        raise FormulaError("unexpected text after the formula")
    return names


_LINK_SCHEME_RE = re.compile(r"https?://", re.IGNORECASE)


def link_placeholders(template: str) -> tuple[list[str], bool]:
    """The query columns a `link` template reads, and whether the template is one
    placeholder holding a whole URL. Raises ValueError saying what is wrong.

    `{name}` takes the row's value of the query column `name`, URL-encoded. Any
    other template writes its scheme out, so no value can turn the link into a
    `javascript:` one; a whole-URL value is checked row by row in the browser.
    """
    text = template.strip()
    if not text:
        raise ValueError("is empty")
    names: list[str] = []
    start: int | None = None
    for i, ch in enumerate(text):
        if ch == "{":
            if start is not None:
                raise ValueError("opens { inside a placeholder; write {column}, one brace on each side")
            start = i
        elif ch == "}":
            if start is None:
                raise ValueError("closes } with no { before it")
            name = text[start + 1 : i].strip()
            if not name:
                raise ValueError("has an empty {}; put the query column it reads inside")
            names.append(name)
            start = None
    if start is not None:
        raise ValueError("opens { without closing it")
    whole = len(names) == 1 and text[0] == "{" and text[-1] == "}"
    if not whole and not _LINK_SCHEME_RE.match(text):
        raise ValueError(
            'must start with https:// or http://, or be one placeholder holding a whole URL (link="{ticket_url}")'
        )
    return names, whole


_COMPARISON_RE = re.compile(r"(<=|>=|<|>)\s*([-+]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][-+]?[0-9]+)?)\s*(%?)")
# Words an author reaches for that mean one of the tones.
_TONE_NEAR_MISSES = {
    "green": "positive",
    "good": "positive",
    "success": "positive",
    "ok": "positive",
    "red": "negative",
    "bad": "negative",
    "danger": "negative",
    "error": "negative",
    "critical": "negative",
    "amber": "warning",
    "yellow": "warning",
    "orange": "warning",
    "warn": "warning",
    "caution": "warning",
    "grey": "neutral",
    "gray": "neutral",
    "muted": "neutral",
    "info": "neutral",
}


class Tones(NamedTuple):
    """A text column's values (lowercased) mapped to tones, with each value as
    written; or a numeric column's bands (op, limit, compares in percent, tone),
    read left to right, first match wins."""

    values: dict[str, str]
    written: dict[str, str]
    bands: list[tuple[str, float, bool, str]]


def _tone_entries(text: str) -> list[str]:
    """`tones` split on the commas outside quotes. A quote opens only where a value starts."""
    entries: list[str] = []
    current = ""
    quote = ""
    for ch in text:
        if quote:
            current += ch
            if ch == quote:
                quote = ""
        elif ch in "\"'" and not current.strip():
            quote = ch
            current += ch
        elif ch == ",":
            entries.append(current)
            current = ""
        else:
            current += ch
    if quote:
        raise ValueError(f"opens a {quote} quote without closing it")
    entries.append(current)
    return entries


def parse_tones(text: str) -> Tones:
    """`tones="At risk: negative, Healthy: positive"` maps a text column's values;
    `tones="< 0.9: negative, >= 1: positive"` bands a numeric one (`< 90%` against the
    figure in percent). A value holding a comma or colon goes in quotes. Raises
    ValueError saying what is wrong."""
    if not text.strip():
        raise ValueError("is empty; give value: tone pairs")
    values: dict[str, str] = {}
    written: dict[str, str] = {}
    bands: list[tuple[str, float, bool, str]] = []
    for entry in _tone_entries(text):
        entry = entry.strip()
        if not entry:
            raise ValueError("has an empty entry; separate value: tone pairs with one comma")
        quoted = entry[0] in "\"'"
        if quoted:
            close = entry.index(entry[0], 1)
            key, rest = entry[1:close].strip(), entry[close + 1 :].strip()
            colon, word = rest[:1], rest[1:].strip()
        else:
            key, colon, word = entry.partition(":")
            key, word = key.strip(), word.strip()
        if colon != ":":
            if not quoted and _COMPARISON_RE.fullmatch(key):
                raise ValueError(f'reads "{entry}"; write a threshold without thousands separators (< 1000)')
            raise ValueError(f'reads "{entry}"; each entry is value: tone, a value holding a comma in quotes')
        if ":" in word:
            value, _, last = entry.rpartition(":")
            raise ValueError(f'reads "{entry}"; quote a value holding a colon: "{value.strip()}": {last.strip()}')
        tone = word.lower()
        if tone not in TONES:
            near = _TONE_NEAR_MISSES.get(tone)
            reads = f'; "{word}" reads as {near}' if near else ""
            raise ValueError(f'gives "{word}", which is not a tone: use {", ".join(TONES)}{reads}')
        comparison = None if quoted else _COMPARISON_RE.fullmatch(key)
        if comparison:
            op, limit, percent = comparison.groups()
            bands.append((op, float(limit), bool(percent), tone))
        elif not quoted and key.startswith(("<", ">")):
            raise ValueError(f'compares "{key}"; a comparison is <, <=, > or >= and a number, like < 0.9 or < 90%')
        elif not key:
            raise ValueError("maps an empty value")
        elif key.lower() in values:
            raise ValueError(f'maps "{key}" twice')
        else:
            values[key.lower()] = tone
            written[key.lower()] = key
    if values and bands:
        raise ValueError("mixes values and comparisons: a text column maps its values, a numeric one compares")
    return Tones(values, written, bands)


def _values_on_numbers(where: str) -> str:
    return (
        f"{where} shows numbers, so its tones compare instead of naming values: "
        'tones="< 0.9: negative, < 1: warning, >= 1: positive" (or < 90% against the figure in percent)'
    )


def _bands_on_text(where: str) -> str:
    return f'{where} shows text, so its tones name values instead of comparing: tones="At risk: negative, Healthy: positive"'


def _levels(text: str | None) -> list[tuple[str, str | None]]:
    levels = []
    for part in (text or "").split(","):
        part = part.strip()
        if not part:
            continue
        name, _, grain = part.rpartition(":") if ":" in part else (part, "", "")
        levels.append((name.strip(), grain.strip().lower() or None))
    return levels


def _column_defs(node: DotNode) -> list[DotNode]:
    defs = []
    for child in node.children:
        if child.tag == "column":
            defs.append(child)
        elif child.tag == "column-group":
            defs.extend(grand for grand in child.children if grand.tag == "column")
    return defs


def _whole(value: str) -> bool:
    """ASCII digits only: str.isdigit() also passes "²", which int() then rejects."""
    return bool(_WHOLE_RE.fullmatch(value))


def _closed(value: str | None, allowed: tuple[str, ...], what: str) -> str | None:
    if value is None or value.strip().lower() in allowed:
        return None
    return f'{what} "{value}" is not one of {", ".join(allowed)}'


def _lowered(value: str | None) -> str:
    return (value or "").strip().lower()


def unread_attrs(
    attrs: dict[str, str], vocabulary: frozenset[str], near_misses: dict[str, str]
) -> list[tuple[str, str | None]]:
    """Each attribute outside the vocabulary, with the one it most likely means, or None."""
    return [
        (attr, near_misses.get(attr) or next(iter(get_close_matches(attr, sorted(vocabulary), n=1, cutoff=0.75)), None))
        for attr in attrs
        if attr not in vocabulary and not attr.startswith(("data-", "aria-"))
    ]


def table_attribute_warnings(node: DotNode) -> list[tuple[str, str]]:
    """Attributes a <data-table> does not read, each as what is wrong and the fix:
    the attribute it likely means, or what the table does instead; and a
    `table-border` value it does not draw.

    Advice, never a build error: the table draws the same without them, and live
    apps carry some (`striped` on 632 tables, `page-size`, `border`, `transposed`,
    a bare `table-border`).
    """
    advice = []
    for attr, meant in unread_attrs(node.attrs, TABLE_ATTRS, _TABLE_NEAR_MISSES):
        if attr in _TABLE_INSTEAD:
            instead, fix = _TABLE_INSTEAD[attr]
            advice.append((f"<data-table> has no `{attr}` attribute: {instead}.", fix))
        elif meant:
            advice.append((f"<data-table> has no `{attr}` attribute (did you mean {meant}?)", _RENAME_FIX))
    border = node.attrs.get("table-border")
    if border is not None and border not in BORDERS:
        advice.append(
            (
                f'<data-table> table-border="{border}" draws the default rules: it takes "full" (every cell ruled) '
                'or "none" (no rules).',
                "Write one of those, or remove it.",
            )
        )
    return advice


def table_markup_errors(node: DotNode) -> list[str]:
    """What is wrong with a <data-table>'s markup on its own, one sentence each.

    Only what the table vocabulary itself brought (levels, values, formulas), so
    an app written before it has nothing here and keeps building.
    """
    attrs = node.attrs
    problems: list[str] = []

    for attr in ("group-by", "pivot"):
        for name, grain in _levels(attrs.get(attr)):
            if not name:
                problems.append(f'{attr}="{attrs[attr]}" has an empty level')
            if grain and grain not in GRAINS:
                problems.append(f'{attr} grain "{grain}" on {name} is not one of {", ".join(GRAINS)}')
    density = _closed(attrs.get("density"), DENSITIES, "density")
    if density:
        problems.append(density)
    for attr in ("totals", "pivot-subtotals"):
        if attrs.get(attr) not in (None, "", "true", "false"):
            problems.append(f'{attr}="{attrs[attr]}" is true or false')
    for attr in ("expand", "pivot-expand"):
        value = attrs.get(attr)
        if value is not None and value != "all" and not _whole(value):
            problems.append(f'{attr}="{value}" is a number of levels or "all"')
    rows = attrs.get("visible-rows")
    if rows is not None and (not _whole(rows) or int(rows) < 1):
        problems.append(f'visible-rows="{rows}" is a whole number of rows, 1 or more')
    sort = (attrs.get("sort") or "").split()
    if attrs.get("sort") is not None and (not sort or (len(sort) > 1 and sort[-1].lower() not in ("asc", "desc"))):
        problems.append(f'sort="{attrs.get("sort")}" reads "<column> asc", "<column> desc" or "query"')

    names: set[str] = set()
    for child in node.children:
        if child.tag == "__text__" and not (child.text or "").strip():
            continue
        if child.tag not in ("column", "column-group"):
            problems.append(f"<data-table> holds <column> and <column-group> children only, not <{child.tag}>")
            continue
        if child.tag == "column-group":
            for grand in child.children:
                if grand.tag == "__text__" and not (grand.text or "").strip():
                    continue
                if grand.tag != "column":
                    problems.append(f"<column-group> holds <column> children only, not <{grand.tag}>")
    for column in _column_defs(node):
        a = column.attrs
        for attr, meant in unread_attrs(a, COLUMN_ATTRS, _COLUMN_NEAR_MISSES):
            if meant:
                problems.append(f"<column> has no `{attr}` attribute (did you mean {meant}?)")
            else:
                problems.append(f"<column> has no `{attr}` attribute; it takes {', '.join(sorted(COLUMN_ATTRS))}")
        if not a.get("col") and not a.get("formula"):
            problems.append("<column> needs col= (a query column) or formula= (arithmetic over columns)")
        name = a.get("name") or a.get("col")
        if name and name in names:
            problems.append(f'two <column>s are both named "{name}"; give one a name=')
        if name:
            names.add(name)
        where = f"<column {name}>" if name else "<column>"
        for attr, allowed in (
            ("fmt", FMTS),
            ("units", UNITS),
            ("agg", AGGS),
            ("color-by", COLOR_BY),
            ("align", ALIGNS),
        ):
            problem = _closed(a.get(attr), allowed, attr)
            if problem:
                problems.append(f"{where}: {problem}")
        for attr, low, high in (("decimals", 0, 6), ("width", 24, 1200)):
            value = a.get(attr)
            if value is not None and (not _whole(value) or not low <= int(value) <= high):
                problems.append(f'<column> {attr}="{value}" is a whole number from {low} to {high}')
        if a.get("formula"):
            try:
                formula_names(a["formula"])
            except FormulaError as error:
                problems.append(f'formula "{a["formula"]}": {error}')
        if "link" in a:
            try:
                link_placeholders(a["link"])
            except ValueError as error:
                problems.append(f'{where}: link "{a["link"]}" {error}')
        if "tones" in a:
            problems += _tones_problems(a, where)
    loop = _formula_loop(_column_defs(node))
    if loop:
        problems.append(
            f"formulas read each other in a loop ({' -> '.join(loop)}): a formula reads query columns and "
            "other <column>s, never itself; give it another name="
        )
    problems += _sort_problems(node)
    return problems


def _tones_problems(attrs: dict[str, str], where: str) -> list[str]:
    """What the markup alone settles about a column's tones: the grammar, one colour
    source, and keys that cannot fit what the column shows (a formula or a count
    shows numbers; fmt="text" shows text)."""
    try:
        tones = parse_tones(attrs["tones"])
    except ValueError as error:
        return [f'{where}: tones "{attrs["tones"]}" {error}']
    problems = []
    if attrs.get("color-by"):
        problems.append(f"{where} takes color-by or tones, not both: each colours the same cells")
    if tones.values and (attrs.get("formula") or _lowered(attrs.get("agg")) in ("count", "distinct")):
        problems.append(_values_on_numbers(where))
    if tones.bands and _lowered(attrs.get("fmt")) == "text":
        problems.append(_bands_on_text(where))
    return problems


def _formula_loop(defs: list[DotNode]) -> list[str] | None:
    """The first loop among formulas reading each other by name, or None."""
    reads: dict[str, list[str]] = {}
    for column in defs:
        name = column.attrs.get("name") or column.attrs.get("col")
        if column.attrs.get("formula") and name:
            try:
                reads[name.lower()] = [n.lower() for n in formula_names(column.attrs["formula"])]
            except FormulaError:
                continue
    done: set[str] = set()

    def walk(name: str, trail: list[str]) -> list[str] | None:
        if name in trail:
            return [*trail[trail.index(name) :], name]
        if name in done or name not in reads:
            return None
        for read in reads[name]:
            loop = walk(read, [*trail, name])
            if loop:
                return loop
        done.add(name)
        return None

    for name in reads:
        loop = walk(name, [])
        if loop:
            return loop
    return None


def _sort_target(text: str | None) -> tuple[str, str | None]:
    """`sort` as (target, direction): "REVENUE desc" -> ("REVENUE", "desc")."""
    parts = (text or "").split()
    if len(parts) > 1 and parts[-1].lower() in ("asc", "desc"):
        return " ".join(parts[:-1]), parts[-1].lower()
    return " ".join(parts), None


def _sort_keyword_problem(sort: str) -> str:
    return (
        f'sort="{sort}" gives the query keyword a direction: sort="query" keeps the order the query '
        "returns its rows in, which its ORDER BY sets"
    )


def _sort_problems(node: DotNode) -> list[str]:
    """`sort` orders rows by a value, a group-by level, the label or the query's own order, as the browser does."""
    sort = node.attrs.get("sort") or ""
    target, direction = _sort_target(sort)
    if not target or (target.lower() == "query" and not direction):
        return []
    rows = {name.lower() for name, _ in _levels(node.attrs.get("group-by"))}
    columns = {name.lower() for name, _ in _levels(node.attrs.get("pivot"))} - rows
    if target.lower() in columns:
        return [f'sort="{sort}" names a pivot level, which orders the columns itself; sort by a value']
    defs = _column_defs(node)
    # A <column> by its name, or by the query column it reads, as the browser finds it; never a formula's col.
    values = {(c.attrs.get("name") or c.attrs.get("col") or "").lower() for c in defs}
    values |= {(c.attrs.get("col") or "").lower() for c in defs if not c.attrs.get("formula")}
    # "query" with a direction is a column literally named so; without <column>s only the result can tell.
    if defs and target.lower() == "query" and "query" not in values | rows:
        return [_sort_keyword_problem(sort)]
    if defs and target.lower() not in values | rows | {"label"}:
        return [f'sort="{sort}" names neither a <column> nor a group-by level']
    return []


def table_column_problem(node: DotNode, columns: list[str]) -> str | None:
    """A reference the query does not return, named with what it does return."""
    if not columns:
        return None
    by_fold: dict[str, list[str]] = {}
    for column in columns:
        by_fold.setdefault(column.lower(), []).append(column)

    def resolves(name: str) -> bool:
        return name in columns or len(by_fold.get(name.lower(), [])) == 1

    missing: list[str] = []
    for attr in ("group-by", "pivot"):
        missing += [f"{attr} {name}" for name, _ in _levels(node.attrs.get(attr)) if name and not resolves(name)]
    defs = _column_defs(node)
    value_names = {(c.attrs.get("name") or c.attrs.get("col") or "").lower() for c in defs}
    for column in defs:
        col = column.attrs.get("col")
        # A formula's col too: the browser drops a column whose col the query lacks.
        if col and not resolves(col):
            missing.append(f'<column col="{col}">')
        if column.attrs.get("formula"):
            try:
                names = formula_names(column.attrs["formula"])
            except FormulaError:
                names = []
            missing += [
                f'formula "{column.attrs["formula"]}" reading {n}'
                for n in names
                if n.lower() not in value_names and not resolves(n)
            ]
        if "link" in column.attrs:
            # A placeholder reads the row's own query column, never another <column>'s value.
            try:
                placeholders, _ = link_placeholders(column.attrs["link"])
            except ValueError:
                placeholders = []
            missing += [f"link placeholder {{{name}}}" for name in placeholders if not resolves(name)]
    problems: list[str] = []
    sort = node.attrs.get("sort") or ""
    target, direction = _sort_target(sort)
    if target and not defs and not (target.lower() == "query" and not direction):
        # With <column>s the markup check already placed the target; without them any column is a value.
        levels = {name.lower() for name, _ in _levels(node.attrs.get("group-by"))}
        if target.lower() == "query" and not resolves(target):
            problems.append(f"{_sort_keyword_problem(sort)}.")
        elif target.lower() != "label" and target.lower() not in levels and not resolves(target):
            missing.append(f"sort {target}")
    if missing:
        shown = ", ".join(columns[:24]) + (f", +{len(columns) - 24} more" if len(columns) > 24 else "")
        problems.insert(
            0, f"The table reads {', '.join(missing)}, which the query does not return. It returns: {shown}."
        )
    return " ".join(problems) or None


def table_query_columns(node: DotNode) -> list[str] | None:
    """The query columns a <data-table> with <column> children reads, in markup
    order, one spelling per column in any case: its group-by and pivot levels, each
    <column col>, the names a formula reads that are not other <column>s, and each
    link placeholder. A sort target adds none, since the markup check holds it to a
    level, a <column> (by its name or col) or the label. None for an auto table,
    which shows whatever the query returns. A formula or link the markup check
    rejects reads nothing here."""
    defs = _column_defs(node)
    if not defs:
        return None
    values = {(c.attrs.get("name") or c.attrs.get("col") or "").lower() for c in defs}
    reads = [name for attr in ("group-by", "pivot") for name, _ in _levels(node.attrs.get(attr))]
    for column in defs:
        a = column.attrs
        try:
            names = formula_names(a["formula"]) if a.get("formula") else []
        except FormulaError:
            names = []
        try:
            placeholders = link_placeholders(a["link"])[0] if "link" in a else []
        except ValueError:
            placeholders = []
        # A formula's own col is read too: the browser drops the column when the query lacks it.
        reads += [(a.get("col") or "").strip(), *(n for n in names if n.lower() not in values), *placeholders]
    unique: dict[str, str] = {}
    for name in reads:
        if name:
            unique.setdefault(name.lower(), name)
    return list(unique.values())


# ── What the returned values settle ────────────────────────────────────────
#
# Read the way the browser reads them, so a build fails exactly where the table
# would draw something wrong: dates as tableTime.js parses them, numbers as
# tableModel.js columnIsNumeric decides a column is numeric.

_ISO_DAY_RE = re.compile(r"([0-9]{4})-([0-9]{2})-([0-9]{2})")
_ISO_MONTH_RE = re.compile(r"([0-9]{4})-([0-9]{2})")
_NUMBER_TEXT_RE = re.compile(r"[-+]?(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)?(?:\.[0-9]+)?(?:[eE][-+]?[0-9]+)?")
# Codes stay text: a leading zero ("01067"), a leading + (a phone number; a database
# number never has one), or more digits than a double keeps exact (an ICCID).
_CODE_TEXT_RE = re.compile(r"\+|-?0[0-9]|-?[0-9]{16,}$")
# An ISO 8601 duration as an interval serializes (PT6H7M, -P1DT2H): the table sets those right (tableFormat.js).
_ISO_DURATION_RE = re.compile(
    r"[-+]?P(?:\d+(?:[.,]\d+)?W)?(?:\d+(?:[.,]\d+)?D)?"
    r"(?:T(?:\d+(?:[.,]\d+)?H)?(?:\d+(?:[.,]\d+)?M)?(?:\d+(?:[.,]\d+)?S)?)?",
    re.IGNORECASE,
)
_SAMPLED_VALUES = 200


def _resolve(name: str, names: list[str]) -> str | None:
    """A written column name in the dataset's own spelling: exact, else the one match in any case."""
    wanted = name.strip()
    if wanted in names:
        return wanted
    folded = [column for column in names if column.lower() == wanted.lower()]
    return folded[0] if len(folded) == 1 else None


def _filled(rows: list[dict[str, Any]], field: str) -> list[Any]:
    """Up to 200 of a column's values that are not blank, as the browser samples them."""
    return list(
        islice((value for row in rows if (value := row.get(field)) is not None and value != ""), _SAMPLED_VALUES)
    )


def _date_parts(value: Any) -> tuple[int, int, int] | None:
    """(year, month, day) of a value tableTime.js reads as a date: a date, or text
    that starts with an ISO day ("2026-05-04", a time may follow) or is an ISO
    month ("2026-05", its first day). Numbers are never dates."""
    if isinstance(value, date):
        return value.year, value.month, value.day
    if not isinstance(value, str):
        return None
    text = value.strip()
    match = _ISO_DAY_RE.match(text) or _ISO_MONTH_RE.fullmatch(text)
    if not match:
        return None
    year, month = int(match[1]), int(match[2])
    day = int(match[3]) if match.lastindex == 3 else 1
    return (year, month, day) if 1 <= month <= 12 and 1 <= day <= 31 else None


def _reads_as_number(value: Any) -> bool:
    if isinstance(value, bool):
        return False
    if isinstance(value, numbers.Number):
        return True
    if not isinstance(value, str):
        return False
    text = value.strip()
    if _CODE_TEXT_RE.match(text):
        return False
    return bool(_NUMBER_TEXT_RE.fullmatch(text)) and any("0" <= ch <= "9" for ch in text)


def _reads_numeric(field: str, declared: str | None, rows: list[dict[str, Any]]) -> bool | None:
    """Whether the browser reads a column as numbers: by its declared type, else by
    every one of up to 200 filled values. None when nothing decides it."""
    if declared in ("integer", "number"):
        return True
    if declared == "boolean":
        return False
    filled = _filled(rows, field)
    return all(_reads_as_number(value) for value in filled) if filled else None


def _first_word(values: list[Any]) -> str | None:
    """The first word in a column of words (names, emails, statuses), or None when the
    column may hold what a reader wants set right: a value that is not text, a number, a
    date or an ISO duration, or fewer than half its distinct values words.

    A word has a letter and no digit, so figures and dates written with a unit, a currency
    code, a scale letter, a month or quarter name or AM/PM ("1,200 USD", "1.2M",
    "Q1 2026", "2:30 PM") are not words: the browser sets them left, so align="right" is
    what puts them right. Distinct values, because a placeholder ("n/a") repeats: a
    sparse column of such figures is mostly placeholder rows but mostly figure values."""
    words: list[str] = []
    seen: set[str] = set()
    for value in values:
        if not isinstance(value, str) or _reads_as_number(value) or _date_parts(value):
            return None
        text = value.strip()
        has_digit = any("0" <= ch <= "9" for ch in text)
        if has_digit and _ISO_DURATION_RE.fullmatch(text):
            return None
        if text in seen:
            continue
        seen.add(text)
        if not has_digit and any(ch.isalpha() for ch in text):
            words.append(value)
    return words[0] if words and 2 * len(words) >= len(seen) else None


def _sample(value: Any, width: int = 24) -> str:
    text = " ".join(str(value).split())
    return text if len(text) <= width else text[: width - 1] + "…"


def table_value_problem(node: DotNode, types: dict[str, str], rows: list[dict[str, Any]]) -> str | None:
    """What the returned values prove wrong, or None: a date grain over a level
    that holds no dates, and tones whose keys do not fit what their column shows
    (values on numbers, comparisons on text). `types` is the dataset's declared
    column types; a reference the query does not return is table_column_problem's."""
    names = list(types) or (list(rows[0]) if rows else [])
    problems: list[str] = []
    for attr in ("group-by", "pivot"):
        for name, grain in _levels(node.attrs.get(attr)):
            field = _resolve(name, names)
            if grain not in GRAINS or field is None:
                continue
            filled = _filled(rows, field)
            if filled and not any(_date_parts(value) for value in filled):
                problems.append(
                    f'{attr} {name}:{grain} finds no dates in {field}, which holds values like "{_sample(filled[0])}": '
                    f'a grain buckets a date column, so drop ":{grain}" or name a column of dates'
                )
    for column in _column_defs(node):
        a = column.attrs
        field = None if a.get("formula") else _resolve(a.get("col") or "", names)
        if field is None or "tones" not in a or _lowered(a.get("fmt")) == "text":
            continue
        if _lowered(a.get("agg")) in ("count", "distinct"):
            continue  # the markup settled it: a count shows numbers
        try:
            tones = parse_tones(a["tones"])
        except ValueError:
            continue  # a markup error, reported when the app parsed
        numeric = _reads_numeric(field, types.get(field), rows)
        where = f"<column {a.get('name') or a.get('col')}>"
        if tones.values and numeric is True:
            problems.append(_values_on_numbers(where))
        elif tones.bands and numeric is False:
            problems.append(_bands_on_text(where))
    return ". ".join(problems) + "." if problems else None


# ── Advice: what an app hand-builds that the table does itself ─────────────
#
# Agent-only and never an error: cheap regexes over a query body or a script,
# where a false positive costs one sentence of advice and never a build.

_SQL_COMMENT_RE = re.compile(r"--[^\n]*|/\*.*?\*/", re.DOTALL)
_SQL_STRING_RE = re.compile(r"'(?:[^']|'')*'")
# Where a conditional aggregate's condition starts: SUM(CASE WHEN x = 1, COUNT(CASE x WHEN 1,
# SUM(IIF(x = 1, y, 0)), SUM(y) FILTER (WHERE x = 1), COUNTIF(x = 1).
_CONDITION_RE = re.compile(
    r"\b(?:SUM|COUNT|AVG|MIN|MAX)\s*\(\s*(?:DISTINCT\s+)?(?:CASE\s+(?:WHEN\s+)?|IIF\s*\(\s*)"
    r"|\bFILTER\s*\(\s*WHERE\s+|\bCOUNTIF\s*\(\s*",
    re.IGNORECASE,
)
# Where the tested expression ends: its comparison, or the keyword after it.
_CONDITION_STOP_RE = re.compile(r"[=<>!,]|\s+(?:IN|NOT|IS|BETWEEN|LIKE|ILIKE|THEN|WHEN|AND|OR)\b", re.IGNORECASE)
_TEXT_FORMAT_RE = re.compile(
    r"\b(?:TO_CHAR|TO_VARCHAR)\s*\((?:[^()']|'[^']*'|\([^()]*\))*?,\s*'"  # with a format string
    r"|\b(?:FORMAT|FORMAT_DATE|FORMAT_DATETIME|FORMAT_TIMESTAMP|FORMAT_NUMBER|DATE_FORMAT|STRFTIME|PRINTF)\s*\("
    r"|\bCONCAT\s*\((?:[^()']|'[^']*'|\([^()]*\))*?'\s*[$€£%]\s*'"
    r"|\|\|\s*'\s*[%$€£]\s*'|'\s*[$€£]\s*'\s*\|\|",
    re.IGNORECASE,
)
# `name ILIKE '%' || $q || '%'` builds a search pattern, not a figure.
_PATTERN_CONTEXT_RE = re.compile(r"\b(?:I?LIKE|SIMILAR\s+TO)\b[^,;]*$", re.IGNORECASE)
# A mask that writes only a day or month name ('Dy', 'FMMonth', '%a', 'dddd') makes a label
# no fmt can make ("Mon", "January"): a level to group or pivot by, not a figure.
_NAME_MASK_RE = re.compile(r"(?:fm|tm)*(?:dy|day|mon|month|ddd|dddd|mmm|mmmm)|%[ab]", re.IGNORECASE)
_OWN_TOTALS_RE = re.compile(
    r"\bUNION(?:\s+ALL)?\s*\(?\s*SELECT\b(?:(?!\bFROM\b)[^;]){0,400}?"
    r"'\s*(?:grand\s+total|totals?|overall|gesamt(?:summe)?|summe)\s*'"
    r"|\bGROUP\s+BY\s+(?:ROLLUP|CUBE)\b|\bGROUPING\s+SETS\b",
    re.IGNORECASE,
)
_ORDER_BY_RE = re.compile(r"[()]|\bORDER\s+BY\b", re.IGNORECASE)
_DOM_QUERY_RE = re.compile(r"""\b(?:querySelector(?:All)?|getElementsByTagName)\s*\(\s*(['"`])([^'"`]{1,200})\1""")
_TABLE_SELECTOR_RE = re.compile(
    r"(?<![\w.#-])(?:table|thead|tbody|tfoot|tr|th|td|data-table)(?![\w-])|\.dot-n?table\b", re.IGNORECASE
)


def _table_name(node: DotNode) -> str:
    return node.attrs.get("title") or node.attrs.get("source") or "data-table"


def _formatting_span(sql: str, start: int, end: int) -> tuple[int, int]:
    """Where the SQL a match points at starts and ends: the whole call (`TO_CHAR(SUM(revenue), 'FM999')`),
    or an operator with the word it joins (`share || '%'`, `'$' || amount`)."""
    if sql[start] == "|":
        words = sql[:start].split()
        start = sql.rfind(words[-1], 0, start) if words else start
    elif sql[end - 1] == "|":
        after = sql[end:].split()
        end = sql.find(after[0], end) + len(after[0]) if after else end
    elif "(" in sql[start:end]:
        depth = 0
        quoted = False
        for i in range(sql.index("(", start), min(len(sql), start + 400)):
            if sql[i] == "'":
                quoted = not quoted
            elif not quoted and sql[i] in "()":
                depth += 1 if sql[i] == "(" else -1
                if not depth:
                    end = i + 1
                    break
    return start, end


def _tested_expression(sql: str, start: int) -> str:
    """The expression a condition tests, from `start` to its comparison: `month`, `EXTRACT(MONTH FROM d)`."""
    depth = 0
    end = start
    while end < min(len(sql), start + 200):
        ch = sql[end]
        if ch == "(":
            depth += 1
        elif ch == ")":
            if not depth:
                break
            depth -= 1
        elif not depth and _CONDITION_STOP_RE.match(sql, end):
            break
        end += 1
    return " ".join(sql[start:end].split())


def _spread_by_condition(sql: str) -> tuple[str, int] | None:
    """The expression the most conditional aggregates test, and how many, when three or
    more test the same one: a dimension spread across columns by hand. Three different
    flags summed are three measures, not a pivot."""
    tested: Counter[str] = Counter()
    written: dict[str, str] = {}
    for match in _CONDITION_RE.finditer(sql):
        expression = _tested_expression(sql, match.end())
        if not expression:
            continue
        # s.month and month are one dimension, and so are DATE_TRUNC('month', d) and DATE_TRUNC('month',d).
        key = re.sub(r"[\s\"`\[\]]", "", expression.lower())
        key = re.sub(r"^\w+\.(?=\w+$)", "", key)
        tested[key] += 1
        written.setdefault(key, expression)
    if not tested:
        return None
    key, count = tested.most_common(1)[0]
    return (written[key], count) if count >= 3 else None


def _text_formatting(sql: str) -> str | None:
    """The first place the SQL turns a figure into text, as written, on one line. A
    weekday or month name is a label, so a call whose every string is a name mask
    (`TO_CHAR(order_date, 'Dy')`) is left alone."""
    for match in _TEXT_FORMAT_RE.finditer(sql):
        if _PATTERN_CONTEXT_RE.search(sql, max(0, match.start() - 80), match.start()):
            continue
        start, end = _formatting_span(sql, match.start(), match.end())
        strings = [literal[1:-1].strip() for literal in _SQL_STRING_RE.findall(sql, start, end)]
        if strings and all(_NAME_MASK_RE.fullmatch(text) for text in strings):
            continue
        return _sample(sql[start:end], 60)
    return None


def _orders_rows(sql: str) -> bool:
    """True when the outermost statement has an ORDER BY (not one inside OVER or a subquery)."""
    depth = 0
    for match in _ORDER_BY_RE.finditer(_SQL_STRING_RE.sub("''", sql)):
        token = match.group(0)
        if token == "(":
            depth += 1
        elif token == ")":
            depth = max(depth - 1, 0)
        elif not depth:
            return True
    return False


def table_query_advice(node: DotNode, query: DotQuery | None) -> list[str]:
    """Advice on the raw SQL behind a table, one sentence each: a pivot built from
    conditional aggregates, figures formatted as text, the query's own total rows,
    and an authored order (sort="query") the query never sets. Request-form queries
    are prose and are left alone."""
    if query is None or query.kind != "sql" or not (query.body or "").strip():
        return []
    sql = _SQL_COMMENT_RE.sub(" ", query.body)
    feeds = f"Query '{query.name}' feeds a <data-table> and"
    advice: list[str] = []
    spread = _spread_by_condition(sql)
    if spread:
        expression, count = spread
        shown = _sample(expression, 40)
        advice.append(
            f"{feeds} spreads {shown} over {count} columns with conditional aggregates: return one row per "
            f"{shown} instead and name that column in pivot=, so the table totals, sorts and drills them"
        )
    formatted = _text_formatting(sql)
    if formatted:
        advice.append(
            f"{feeds} formats figures as text ({formatted}), which sorts as text and never totals: return the "
            "numbers and dates themselves and let fmt, currency and units format them"
        )
    totals = _OWN_TOTALS_RE.search(sql)
    if totals:
        advice.append(
            f"{feeds} adds its own total rows ({_sample(totals.group(0), 60)}), which the table totals again "
            'or sorts in among the rows: drop them and let the table total (totals="true" on a flat table)'
        )
    if _lowered(node.attrs.get("sort")) == "query" and not _orders_rows(sql):
        advice.append(
            f"Table '{_table_name(node)}' keeps the query's order (sort=\"query\"), but query '{query.name}' has "
            "no ORDER BY, so its rows may arrive in any order: end the query with ORDER BY"
        )
    return advice


def script_table_dom_query(text: str) -> str | None:
    """The first DOM query in a script that reaches into table cells, as written, or None."""
    for match in _DOM_QUERY_RE.finditer(text or ""):
        if _TABLE_SELECTOR_RE.search(match.group(2)):
            return f"{match.group(0)})"
    return None


def _initial_depth(value: str | None, levels: int) -> int:
    """Levels open on load below the first (tableModel.js initialDepth)."""
    value = (value or "").strip()
    if levels <= 1:
        return 0
    if value == "all":
        return levels - 1
    return min(int(value), levels - 1) if _whole(value) and int(value) > 0 else 0


def _member(value: Any, grain: str | None) -> Any:
    """The member a value falls in at a level, as tableModel.js buckets it."""
    if grain:
        parts = _date_parts(value)
        if parts is None:
            return None
        year, month, day = parts
        if grain == "year":
            return year
        if grain == "quarter":
            return year, (month + 2) // 3
        if grain == "month":
            return year, month
        if grain == "week":
            try:
                return tuple(date(year, month, day).isocalendar())[:2]
            except ValueError:
                return parts
        return parts
    # NULL is (blank) and '' is (empty), two members; a flag is keyed by its text, as the browser keys it.
    if value is None or isinstance(value, str):
        return value
    if isinstance(value, bool):
        return str(value).lower()
    return value if isinstance(value, (int, float)) else str(value)


def _shown_forms(value: Any) -> set[str]:
    """The lowercased texts a value can read as, which tones match against."""
    if value is None or value == "":
        return set()
    if isinstance(value, bool):
        return {"true", "yes"} if value else {"false", "no"}
    return {(value.isoformat() if isinstance(value, date) else str(value)).strip().lower()}


def cut_at_cap(rows: list[dict[str, Any]], row_count: int, row_cap: int, truncated: bool | None) -> bool:
    """A query cut at the row cap: the connector stopped at the cap, or a script's frame was sliced
    to it (inline data never is). Never a result its executor read to the end (`truncated` False),
    even one of exactly `row_cap` rows."""
    return truncated is not False and (len(rows) == row_cap or row_count > len(rows))


def table_rows_advice(
    node: DotNode,
    types: dict[str, str],
    rows: list[dict[str, Any]],
    row_count: int,
    row_cap: int,
    truncated: bool | None = None,
) -> list[str]:
    """Advice the returned rows show, one sentence each: a query cut at the row cap (a
    hierarchy or pivot totals it, a list leaves the rest out of its search and
    download), a pivot with more columns than a reader can scan, tones naming
    values no row holds, and align="right" on columns of words (a name, an email),
    which the table sets left by itself.

    Words come from the rows: a column the browser does not read as numbers (by its
    declared type, else by up to 200 filled values, as tableModel.js does) whose
    filled values are all text, none a number, a date or an ISO duration, and at
    least half of their distinct values words (a letter and no digit). So a column
    the build saw blank, digits kept as text (a postcode, a phone number), dates,
    times, flags, figures beside a placeholder ("n/a") and figures or dates written
    with a unit, a code or a month name ("1,200 USD", "Q1 2026", "2:30 PM") are never
    named, whatever their align. Words that mostly carry digits ("iPhone 15",
    "12 Main St") are missed."""
    names = list(types) or (list(rows[0]) if rows else [])
    table = _table_name(node)
    advice: list[str] = []
    row_levels = _levels(node.attrs.get("group-by"))
    col_levels = _levels(node.attrs.get("pivot"))
    cut = cut_at_cap(rows, row_count, row_cap, truncated)
    if (row_levels or col_levels) and cut:
        grain = ", ".join(f"{name} {grain}" if grain else name for name, grain in row_levels + col_levels)
        advice.append(
            f"Table '{table}' totals a query cut at {row_cap:,} rows, so every total leaves out the rest: "
            f"aggregate the query to one row per {grain}"
        )
    elif cut:
        advice.append(
            f"Table '{table}' lists a query cut at {row_cap:,} rows, so its search and download leave out the rest: "
            "aggregate the query, or limit it to the rows a reader needs"
        )
    pivot = [(_resolve(name, names), name, grain) for name, grain in col_levels]
    if pivot and rows and all(field for field, _, _ in pivot):
        shown = pivot[: _initial_depth(node.attrs.get("pivot-expand"), len(pivot)) + 1]
        members = len({tuple(_member(row.get(field), grain) for field, _, grain in shown) for row in rows})
        level_fields = {_resolve(name, names) for name, _ in row_levels} | {field for field, _, _ in pivot}
        defs = _column_defs(node)
        values = max(
            len(defs)
            or sum(1 for name in names if name not in level_fields and _reads_numeric(name, types.get(name), rows)),
            1,
        )
        if members * values > PIVOT_MAX_COLUMNS:
            field, name, grain = shown[-1]
            coarser = {"day": "month", "week": "month", "month": "quarter", "quarter": "year"}.get(grain or "")
            if not grain and any(_date_parts(value) for value in _filled(rows, str(field))):
                coarser = "month"
            hint = f' (pivot="{name}:{coarser}")' if coarser else ""
            advice.append(
                f"Table '{table}' pivots into {members * values:,} columns ({members:,} {name} members \u00d7 {values} "
                f"value{'s' if values > 1 else ''}), more than a reader can scan: pivot by a coarser grain{hint} "
                f"or move {name} to group-by"
            )
    for column in _column_defs(node):
        a = column.attrs
        field = None if a.get("formula") else _resolve(a.get("col") or "", names)
        if field is None or "tones" not in a or not rows:
            continue
        try:
            tones = parse_tones(a["tones"])
        except ValueError:
            continue
        if not tones.values or (_lowered(a.get("fmt")) != "text" and _reads_numeric(field, types.get(field), rows)):
            continue  # numbers take comparisons, and the build already says so
        held: set[str] = set()
        seen: dict[str, None] = {}
        for row in rows:
            held |= _shown_forms(row.get(field))
            if len(seen) < 5 and row.get(field) not in (None, ""):
                seen[_sample(row.get(field))] = None
        unused = [tones.written[key] for key in tones.values if key not in held]
        if unused and held:  # a column the build saw blank shows nothing about spelling
            advice.append(
                f"Table '{table}': tones on {a.get('name') or a.get('col')} names "
                f"{', '.join(f'{value!r}' for value in unused)}, which no row holds (it holds "
                f"{', '.join(seen)}): match the values as the query returns them"
            )
    right_text = []
    for column in _column_defs(node):
        a = column.attrs
        field = None if a.get("formula") else _resolve(a.get("col") or "", names)
        if field is None or _lowered(a.get("align")) != "right" or _lowered(a.get("agg")) in ("count", "distinct"):
            continue
        if _reads_numeric(field, types.get(field), rows) is not False:
            continue  # figures, which the table sets right itself, or a column the build saw blank
        word = _first_word(_filled(rows, field))
        if word is not None:
            right_text.append(f'{a.get("name") or a.get("col")} ("{_sample(word)}")')
    if right_text:
        named = f"{', '.join(right_text[:-1])} and {right_text[-1]}" if len(right_text) > 1 else right_text[0]
        advice.append(
            f"Table '{table}' sets text right with align=\"right\" on {named}: the table sets text left and "
            'figures right by itself, so remove align="right"'
        )
    return advice
