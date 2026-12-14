"""SQL-side parameter substitution: a compile/render engine over one IR.

`compile_template` classifies every `$param` / `$[identifier]` occurrence
ONCE — by lexical marker, by channel (Looker `explore(...)` filter spans),
or by its position in the sqlglot AST — into a `CompiledTemplate` of text
segments and typed holes. `render_compiled` then substitutes values with no
parsing at all: escaped literals only, since `run_query()` takes no bind
values. `rewrite_params` is the compatibility surface (compile + render
behind a cache). A multi-select in a scalar hole is a compile diagnostic
(the build can fail loud) and a render error (never a silent collapse to
its first value). `$json(name)` is rejected here; it belongs to the API
adapter.
"""

from __future__ import annotations

import contextlib
import json
import math
import re
import uuid
from bisect import bisect_right
from collections import OrderedDict
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any

import json5
import sqlglot
from loguru import logger
from sqlglot import exp as _exp
from sqlglot.errors import ErrorLevel
from sqlglot.tokens import Token, TokenType

try:
    from sqlglot.expressions import Expr as _SqlExpr
except ImportError:
    from sqlglot.expressions import Expression as _SqlExpr

from dot_apps.params.adapters._native import coerce_toggle
from dot_apps.params.looker_syntax import (
    check_parenthesis_balance,
    delimited_value_body,
    executable_sql_regions,
    explore_json5_comment_regions,
    find_explore_calls,
    is_looker_field_reference,
    parse_explore_arguments,
)
from dot_apps.params.model import (
    CanonicalParam,
    ParamResolutionError,
    ParamType,
    is_valid_identifier,
)

_PARAM_RE = re.compile(r"\$([a-zA-Z_][a-zA-Z0-9_]*)(?![a-zA-Z0-9_$])")

_MULTI_SELECT_TYPES = (ParamType.MULTI_SELECT.value, ParamType.SEARCHABLE_MULTI_SELECT.value)

_IDENTIFIER_RE = re.compile(r"\$\[([a-zA-Z_][a-zA-Z0-9_]*)\]")

# `$json(name)` — not supported in SQL; detected for explicit rejection.
_JSON_MARKER_RE = re.compile(r"\$json\(([a-zA-Z_][a-zA-Z0-9_]*)\)")


def referenced_param_names(text: str) -> set[str]:
    """Every param name `text` references via any marker form — `$name`,
    `$[name]`, `$json(name)`. This is a template's exact value-dependency
    set; the runtime memo keys query results on it."""
    return {
        *(m.group(1) for m in _PARAM_RE.finditer(text)),
        *(m.group(1) for m in _IDENTIFIER_RE.finditer(text)),
        *(m.group(1) for m in _JSON_MARKER_RE.finditer(text)),
    }


# Map connector_type → sqlglot dialect name
_DIALECT_MAP: dict[str, str] = {
    "postgres": "postgres",
    "snowflake": "snowflake",
    "bigquery": "bigquery",
    "mysql": "mysql",
    "mssql": "tsql",
    "databricks": "databricks",
    "clickhouse": "clickhouse",
    "redshift": "redshift",
    "oracle": "oracle",
    "duckdb": "duckdb",
    "athena": "presto",
    "supabase": "postgres",
    "neon": "postgres",
    "foxdb": "postgres",
    "saphana": "postgres",
    "firebolt": "postgres",
}


# Dialects where backslash is a string-literal escape character: doubling only
# single quotes is NOT enough there — a value like `\` would escape the closing
# quote and let the rest run as SQL (injection), so we double backslashes too.
# Standard-string dialects (postgres, duckdb, oracle, tsql, presto) treat
# backslash literally, where doubling would corrupt legitimate values.
# Derived from sqlglot's own tokenizer so the set can't silently drift from the
# dialects we emit (a manual list once missed Redshift, which IS backslash-escaping).
def _compute_backslash_escape_dialects() -> frozenset[str]:
    fallback = frozenset(
        {"mysql", "mariadb", "snowflake", "bigquery", "clickhouse", "databricks", "redshift", "spark", "hive"}
    )
    try:
        derived = {
            d
            for d in set(_DIALECT_MAP.values())
            if "\\" in (sqlglot.Dialect.get_or_raise(d).tokenizer_class.STRING_ESCAPES or [])
        }
        return frozenset(derived) if derived else fallback  # never empty (would disable the guard)
    except Exception:
        logger.warning("Could not derive backslash-escape dialects from sqlglot; using fallback set")
        return fallback


_BACKSLASH_ESCAPE_DIALECTS: frozenset[str] = _compute_backslash_escape_dialects()


# Dialects whose string grammar does NOT accept `''` quote-doubling (BigQuery,
# Databricks/Spark): the only valid quote escape there is `\'`. Emitting `''`
# to those warehouses is a syntax error — any filter value containing a quote
# failed the tile. Derived from sqlglot's tokenizer like the set above.
def _compute_quote_backslash_dialects() -> frozenset[str]:
    fallback = frozenset({"bigquery", "databricks", "spark", "hive"})
    try:
        return frozenset(
            d
            for d in set(_DIALECT_MAP.values())
            if "'" not in (sqlglot.Dialect.get_or_raise(d).tokenizer_class.STRING_ESCAPES or [])
        )
    except Exception:
        logger.warning("Could not derive quote-escape dialects from sqlglot; using fallback set")
        return fallback


_QUOTE_BACKSLASH_DIALECTS: frozenset[str] = _compute_quote_backslash_dialects()

# Map dialect → identifier (open_quote, close_quote). None means no quoting
# (raw identifier after validation). These rules come from each dialect's
# SQL reference — we add extra rejection via `is_valid_identifier` so the
# substituted value can never smuggle in quote/semicolon characters.
_IDENTIFIER_QUOTES: dict[str, tuple[str, str] | None] = {
    "postgres": ('"', '"'),
    "snowflake": ('"', '"'),
    "redshift": ('"', '"'),
    "oracle": ('"', '"'),
    "duckdb": ('"', '"'),
    "databricks": ("`", "`"),
    "mysql": ("`", "`"),
    "bigquery": ("`", "`"),
    "clickhouse": ("`", "`"),
    "tsql": ("[", "]"),
    "presto": ('"', '"'),
}

# Array-literal spelling per sqlglot dialect. Elements are always escaped by
# `_escape_literal`, never sqlglot's generator, whose string escaping differs.
# Dialects absent here (mysql, tsql, oracle) have no array literals.
_ARRAY_SPELLINGS: dict[str, tuple[str, str]] = (  # pyright: ignore[reportAssignmentType] — dict.fromkeys infers Literal keys; dict is invariant in its key type
    dict.fromkeys(("postgres", "presto"), ("ARRAY[", "]"))
    | dict.fromkeys(("bigquery", "snowflake", "duckdb", "clickhouse"), ("[", "]"))
    | dict.fromkeys(("databricks", "redshift"), ("ARRAY(", ")"))
)


class _RawSQL:
    """Marker for pre-built SQL expressions that should NOT be quoted."""

    def __init__(self, expr: str) -> None:
        self.expr = expr


def _current_date() -> _SqlExpr:
    return _exp.CurrentDate()


def _interval_days(days: int) -> _SqlExpr:
    return _exp.Interval(this=_exp.Literal.number(days), unit=_exp.Var(this="DAY"))


def _interval_months(months: int) -> _SqlExpr:
    return _exp.Interval(this=_exp.Literal.number(months), unit=_exp.Var(this="MONTH"))


def _interval_years(years: int) -> _SqlExpr:
    return _exp.Interval(this=_exp.Literal.number(years), unit=_exp.Var(this="YEAR"))


def _date_sub_days(days: int) -> _SqlExpr:
    return _exp.Sub(this=_current_date(), expression=_interval_days(days))


def _date_sub_months(months: int) -> _SqlExpr:
    return _exp.Sub(this=_current_date(), expression=_interval_months(months))


def _date_trunc(unit: str) -> _SqlExpr:
    return _exp.DateTrunc(this=_current_date(), unit=_exp.Literal.string(unit))


def _date_trunc_month_offset(months: int) -> _SqlExpr:
    """DATE_TRUNC('month', CURRENT_DATE - INTERVAL N MONTH).

    Uses MONTH intervals (not days) so "last_month" on March 31
    correctly goes to February, not back to March 1.
    """
    return _exp.DateTrunc(
        this=_exp.Sub(this=_current_date(), expression=_interval_months(months)),
        unit=_exp.Literal.string("month"),
    )


def _date_trunc_quarter_offset(months: int) -> _SqlExpr:
    """DATE_TRUNC('quarter', CURRENT_DATE - INTERVAL N MONTH)."""
    return _exp.DateTrunc(
        this=_exp.Sub(this=_current_date(), expression=_interval_months(months)),
        unit=_exp.Literal.string("quarter"),
    )


def _date_trunc_year_offset(years: int) -> _SqlExpr:
    """DATE_TRUNC('year', CURRENT_DATE - INTERVAL N YEAR)."""
    return _exp.DateTrunc(
        this=_exp.Sub(this=_current_date(), expression=_interval_years(years)),
        unit=_exp.Literal.string("year"),
    )


# Map preset → sqlglot expression builder
# Uses calendar-aware intervals (MONTH/YEAR) not fixed day counts
_RELATIVE_DATE_EXPRS: dict[str, _SqlExpr] = {
    "today": _current_date(),
    "yesterday": _date_sub_days(1),
    "last_7_days": _date_sub_days(7),
    "last_30_days": _date_sub_days(30),
    "last_90_days": _date_sub_days(90),
    "last_3_months": _date_sub_months(3),
    "last_6_months": _date_sub_months(6),
    "last_12_months": _date_sub_months(12),
    "this_month": _date_trunc("month"),
    "last_month": _date_trunc_month_offset(1),
    "month_to_date": _date_trunc("month"),
    "this_quarter": _date_trunc("quarter"),
    "last_quarter": _date_trunc_quarter_offset(3),
    "quarter_to_date": _date_trunc("quarter"),
    "this_year": _date_trunc("year"),
    "last_year": _date_trunc_year_offset(1),
    "year_to_date": _date_trunc("year"),
}

# Looker filter expressions, used inside an `explore(...)` filters dict.
# Looker filters speak their own DSL — SQL `INTERVAL` expressions would be
# rejected. See https://cloud.google.com/looker/docs/filter-expressions
_RELATIVE_DATE_LOOKER: dict[str, str] = {
    "today": "today",
    "yesterday": "yesterday",
    "last_7_days": "7 days",
    "last_30_days": "30 days",
    "last_90_days": "90 days",
    "last_3_months": "3 months",
    "last_6_months": "6 months",
    "last_12_months": "12 months",
    "this_month": "this month",
    "last_month": "last month",
    "month_to_date": "this month",
    "this_quarter": "this quarter",
    "last_quarter": "last quarter",
    "quarter_to_date": "this quarter",
    "this_year": "this year",
    "last_year": "last year",
    "year_to_date": "this year",
}

# Human-friendly aliases that agents / users commonly write instead of the
# canonical underscore form. Normalized to lower-case before lookup.
_RELATIVE_DATE_ALIASES: dict[str, str] = {
    "last 3 months": "last_3_months",
    "last 6 months": "last_6_months",
    "last 12 months": "last_12_months",
    "last 7 days": "last_7_days",
    "last 30 days": "last_30_days",
    "last 90 days": "last_90_days",
    "last month": "last_month",
    "last quarter": "last_quarter",
    "last year": "last_year",
    "this month": "this_month",
    "this quarter": "this_quarter",
    "this year": "this_year",
    "month to date": "month_to_date",
    "quarter to date": "quarter_to_date",
    "year to date": "year_to_date",
    "mtd": "month_to_date",
    "qtd": "quarter_to_date",
    "ytd": "year_to_date",
}


# Human-readable labels for each preset, shown in the filter-bar dropdown.
# Keys MUST stay in lockstep with `_RELATIVE_DATE_EXPRS` (enforced by a test)
# so the dropdown, the SQL resolver, the build validator, and the agent spec
# all read one list and can never drift apart.
_RELATIVE_DATE_LABELS: dict[str, str] = {
    "today": "Today",
    "yesterday": "Yesterday",
    "last_7_days": "Last 7 days",
    "last_30_days": "Last 30 days",
    "last_90_days": "Last 90 days",
    "last_3_months": "Last 3 months",
    "last_6_months": "Last 6 months",
    "last_12_months": "Last 12 months",
    "this_month": "This month",
    "last_month": "Last month",
    "month_to_date": "Month to date",
    "this_quarter": "This quarter",
    "last_quarter": "Last quarter",
    "quarter_to_date": "Quarter to date",
    "this_year": "This year",
    "last_year": "Last year",
    "year_to_date": "Year to date",
}


def relative_date_preset_values() -> list[str]:
    """Canonical ordered list of relative_date preset keys — the single source
    of truth for which presets exist (resolver, validator, agent spec, dropdown)."""
    return list(_RELATIVE_DATE_EXPRS.keys())


def relative_date_presets() -> list[dict[str, str]]:
    """Ordered `{value, label}` presets for the relative-date filter dropdown.

    Served to the frontend through the same param `options` channel select
    filters already use, so the dropdown can never drift from the backend.
    """
    return [{"value": v, "label": _RELATIVE_DATE_LABELS[v]} for v in _RELATIVE_DATE_EXPRS]


def normalize_relative_date_preset(value: object) -> str | None:
    """Return the canonical relative-date key for a key/label/known alias."""
    if not isinstance(value, str):
        return None
    normalized = value.strip().lower()
    normalized = _RELATIVE_DATE_ALIASES.get(normalized, normalized.replace(" ", "_"))
    return normalized if normalized in _RELATIVE_DATE_EXPRS else None


def is_known_relative_date_preset(value: object) -> bool:
    """True iff `value` is a canonical relative_date preset (or a known alias).

    Public helper shared by validators that need to mirror
    `_resolve_relative_date`'s "is this a real preset?" logic without
    actually resolving (no dialect, no SQL emission).
    """
    return normalize_relative_date_preset(value) is not None


def _resolve_relative_date(preset: str, connector_type: str) -> _RawSQL | None:
    """Convert a relative_date preset string to a connector-specific expression.

    Normalizes common human-friendly variants ("last 6 months", "Last 6 Months",
    "mtd", etc.) to the canonical preset key before lookup.

    Returns a `_RawSQL` wrapper so the escape pipeline emits the value unquoted
    — for SQL dialects this is a dialect-aware date expression; for Looker it's
    a bare token (e.g. ``30 days``) that lands inside `explore(...)` filters
    pre-quoted by surrounding JSON delimiters. Returns None when the preset is
    unrecognized (falls back to a quoted string literal).
    """
    normalized = normalize_relative_date_preset(preset)
    if normalized is None:
        logger.warning(f"Unknown relative_date preset: {preset!r}, falling back to string literal")
        return None

    if connector_type == "looker":
        looker = _RELATIVE_DATE_LOOKER.get(normalized)
        return _RawSQL(looker) if looker is not None else None

    expr = _RELATIVE_DATE_EXPRS.get(normalized)
    if expr is None:
        return None

    dialect = _DIALECT_MAP.get(connector_type, "postgres")
    try:
        sql = expr.sql(dialect=dialect)
        return _RawSQL(sql)
    except Exception as e:
        logger.warning(f"Failed to generate SQL for relative_date preset {preset!r} with dialect {dialect}: {e}")
        return None


_TREE_SCALARS = (str, int, float, bool)
# No tree lists more nodes than its options query returns (`_OPTIONS_LIMIT`
# in app_compiler) or nests deeper than a few levels, so a selection past these
# is not one a viewer made. It is dropped whole, never trimmed into a different
# selection, and reading it can never cost more than linear work.
_TREE_MAX_PATHS = 10_000
_TREE_MAX_DEPTH = 16


def _tree_scalar(value: Any) -> bool:
    if isinstance(value, float):
        return math.isfinite(value)
    return value is None or isinstance(value, _TREE_SCALARS)


def normalize_tree_value(value: Any) -> list[list[Any]] | None:
    """The canonical form of a tree selection, or None when nothing narrows.

    A selection is a list of paths, each the values from the outermost level
    down: `[["Food"], ["Beverages", "Water"]]` keeps all of Food and only the
    Water under Beverages. Paths are deduplicated, a path under a selected
    ancestor is dropped (it adds nothing), and the rest come in one order, so
    equal selections read the same. A path may arrive JSON-encoded, as a URL or
    a schedule carries it. Anything that is not a path is ignored rather than
    guessed at.
    """
    if value is None or value == "" or value == []:
        return None
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            return None
        # A link holding one path reads back as that path itself: ["Food"].
        if (
            isinstance(value, list)
            and value
            and all(_tree_scalar(v) for v in value)
            and not any(isinstance(v, str) and v.lstrip().startswith("[") for v in value)
        ):
            value = [value]
    if not isinstance(value, (list, tuple)) or len(value) > _TREE_MAX_PATHS:
        return None
    paths: set[tuple[Any, ...]] = set()
    for item in value:
        if isinstance(item, str):
            try:
                item = json.loads(item)
            except ValueError:
                continue
        if not isinstance(item, (list, tuple)) or not 0 < len(item) <= _TREE_MAX_DEPTH:
            continue
        if all(_tree_scalar(v) for v in item):
            paths.add(tuple(item))
    kept = [path for path in paths if not any(path[:depth] in paths for depth in range(1, len(path)))]
    kept.sort(key=lambda path: json.dumps(path, default=str))
    return [list(path) for path in kept] or None


def _is_enforced_param_def(pdef: Any) -> bool:
    """True if this parameter definition is server-enforced (viewer-bound / locked RLS)."""
    if pdef is None:
        return False
    if isinstance(pdef, dict):
        return bool(pdef.get("enforced")) or pdef.get("filterable") is False
    return bool(getattr(pdef, "enforced", False)) or getattr(pdef, "filterable", True) is False


def _normalize_param_values(
    param_values: dict[str, Any],
    param_defs: Mapping[str, CanonicalParam] | None = None,
    *,
    allow_unset_enforced: bool = False,
) -> dict[str, Any]:
    """Normalize empty / "All" param values to None.

    When a user selects "All" or clears a filter, the value should become
    NULL in SQL so the pattern ($param IS NULL OR col = $param) works.

    For server-enforced / viewer-bound RLS filters (`enforced=True` or
    `filterable=False`), literal `"All"` / `"all"` is NEVER treated as an
    unset wildcard sentinel; exact identity values are preserved verbatim, and
    an unset/empty enforced value fails closed unless `allow_unset_enforced`
    (explain-only validation) is requested.
    """
    defs = param_defs or {}
    normalized: dict[str, Any] = {}
    for key, value in param_values.items():
        enforced = _is_enforced_param_def(defs.get(key))
        if enforced:
            if isinstance(value, (list, tuple, set)):
                cleaned = [v for v in value if v is not None and v != ""]
                norm_val: Any = cleaned if cleaned else None
            elif value is None or value == "":
                norm_val = None
            else:
                norm_val = value
            if norm_val is None and not allow_unset_enforced:
                raise ParamResolutionError(
                    f"ERR-RLS-SCOPE: Enforced filter '${key}' resolved to an empty/unset value; "
                    "refusing to run unscoped query."
                )
            normalized[key] = norm_val
        elif isinstance(value, list):
            cleaned = [v for v in value if v is not None and v != "" and v != "All"]
            normalized[key] = cleaned if cleaned else None
        elif value is None or value == "" or value == "All":
            normalized[key] = None
        else:
            normalized[key] = value
    return normalized


# Literal dates hand-authored on a relative_date filter (e.g. a custom
# `options=` entry "2026-01-01") are valid SQL when quoted — only these may
# fall through to the string-literal path.
_ISO_DATE_LITERAL_RE = re.compile(r"^\d{4}-\d{2}-\d{2}([ T].*)?$")


def _resolve_relative_dates(
    param_values: dict[str, Any],
    param_defs: Mapping[str, CanonicalParam],
    connector_type: str,
) -> dict[str, Any]:
    """Replace relative_date string values with _RawSQL expressions.

    A string that is neither a known preset nor an ISO date must fail loud
    here: the quoted-literal fallback would ship `col >= 'last_14_dayz'` to
    the warehouse and fail with a cryptic cast error.
    """
    result = dict(param_values)
    for name, pdef in param_defs.items():
        if pdef.type == ParamType.RELATIVE_DATE.value and name in result and result[name] is not None:
            value = result[name]
            if isinstance(value, dict):
                # The custom-range sub-option. SQL channels bind it via the
                # `$name`/`$name_end` expansion; a Looker filter hole hands the
                # dict to `format_filter_value`, which renders `start to end`.
                continue
            if isinstance(value, str) and ".." in value:
                continue  # range shorthand — expanded into bounds downstream
            raw = _resolve_relative_date(str(value), connector_type)
            if raw is not None:
                result[name] = raw
            elif isinstance(value, str) and not _ISO_DATE_LITERAL_RE.match(value.strip()):
                known = ", ".join(_RELATIVE_DATE_EXPRS)
                raise ParamResolutionError(
                    f"${name}: {value!r} is not a known relative-date preset and not a literal "
                    f"date (YYYY-MM-DD). Fix the filter's options/default. Known presets: {known}."
                )
    return result


def _exclusive_end(end: Any) -> str:
    """Bump an inclusive `%Y-%m-%d` end to the exclusive `col < $name_end`
    boundary (+1 day); anything that doesn't parse as a plain date renders verbatim."""
    try:
        return (datetime.strptime(str(end), "%Y-%m-%d") + timedelta(days=1)).strftime("%Y-%m-%d")
    except ValueError:
        logger.warning(f"date_range end {end!r} is not %Y-%m-%d — rendered verbatim, end day stays exclusive")
        return str(end)


# Types whose values expand into `$name` + `$name_end` bounds. relative_date
# joined date_range when custom ranges became its sub-option: a preset fills
# only `$name` (the end guard collapses), a {start, end} fills both.
_RANGE_EXPANDING_TYPES = (ParamType.DATE_RANGE.value, ParamType.RELATIVE_DATE.value)


def _expand_date_range_defs(param_defs: Mapping[str, CanonicalParam]) -> dict[str, CanonicalParam]:
    """Add the `$name_end` DATE definition for every range-expanding param.

    Value-independent — this is the compile-side half of the expansion, so the
    `$name_end` marker classifies like any declared date param.
    """
    expanded = dict(param_defs)
    for name, pdef in param_defs.items():
        if pdef.type in _RANGE_EXPANDING_TYPES:
            expanded[f"{name}_end"] = CanonicalParam(type=ParamType.DATE.value)
    return expanded


def _expand_date_range_values(
    param_values: dict[str, Any],
    param_defs: Mapping[str, CanonicalParam],
) -> dict[str, Any]:
    """Expand date_range values into separate start/end tokens.

    A date_range param named "period" with value {start, end} becomes:
      $period     → start date string
      $period_end → end date + 1 day (exclusive upper bound)

    This lets SQL authors write:
      WHERE col >= $period AND col < $period_end

    Picker bounds are inclusive (canonical contract), but `< $period_end` is
    end-exclusive — date-only ends bump one day so the last selected day stays
    in range. If only $period is used (no $period_end), it's a "since" filter.
    """
    expanded_values = dict(param_values)

    for name, pdef in param_defs.items():
        if pdef.type not in _RANGE_EXPANDING_TYPES:
            continue

        value = param_values.get(name)
        if value is None:
            expanded_values[f"{name}_end"] = None
            continue

        if isinstance(value, dict):
            start = value.get("start")
            end = value.get("end")
            expanded_values[name] = str(start) if start else None
            expanded_values[f"{name}_end"] = _exclusive_end(end) if end else None
        elif isinstance(value, _RawSQL):
            # An already-resolved relative_date preset: a lower bound only.
            expanded_values[f"{name}_end"] = None
        else:
            # The parser also accepts the "start..end" shorthand — a value that
            # bypassed parse-time coercion self-heals instead of inlining raw.
            text = str(value)
            if ".." in text:
                start, _, end = text.partition("..")
                expanded_values[name] = start.strip() or None
                expanded_values[f"{name}_end"] = _exclusive_end(end.strip()) if end.strip() else None
            else:
                expanded_values[name] = text
                expanded_values[f"{name}_end"] = None

    return expanded_values


def _quote_identifier(raw_identifier: str, dialect: str) -> str:
    """Return a dialect-quoted form of `raw_identifier`.

    The caller is responsible for verifying `is_valid_identifier(raw_identifier)`
    — this function only applies quotes; it does not sanitize.
    """
    quotes = _IDENTIFIER_QUOTES.get(dialect, ('"', '"'))
    if quotes is None:
        return raw_identifier
    open_q, close_q = quotes
    # Dotted identifiers: quote each component separately. `orders.status`
    # becomes `"orders"."status"` in Postgres, `` `orders`.`status` `` in MySQL.
    parts = raw_identifier.split(".")
    return ".".join(f"{open_q}{p}{close_q}" for p in parts)


def _guard_literal_value(name: str, value: Any, pdef: CanonicalParam | None) -> None:
    """Reject values that must never be inlined as a single scalar SQL literal."""
    if isinstance(value, dict):
        ptype = pdef.type if pdef else "unknown"
        raise ParamResolutionError(
            f"${name}: received a dict value on a {ptype!r} filter. "
            "A date-range value belongs on a type=date_range filter; this position needs a single value."
        )
    if isinstance(value, list):
        ptype = pdef.type if pdef else "unknown"
        if pdef is not None and pdef.type in _MULTI_SELECT_TYPES:
            raise ParamResolutionError(
                f"${name}: a {ptype} filter reached a single-value position, where only "
                f"its first value would survive. Bind it as `col IN ${name}` so every "
                "selected value is used."
            )
        raise ParamResolutionError(
            f"${name}: received a list value on a {ptype!r} filter. "
            f"A multi-value belongs on a multi_select filter using `IN ${name}`; "
            "this position needs a single value."
        )
    if (
        isinstance(value, str)
        and pdef is not None
        and pdef.type in (ParamType.DATE.value, ParamType.DATE_RANGE.value)
        and is_known_relative_date_preset(value)
    ):
        raise ParamResolutionError(
            f"${name}: {value!r} is a relative-date preset, but the filter is "
            f"type={pdef.type.replace('_', '-')}. Declare it type=relative-date so the "
            "preset resolves to a SQL date expression instead of being inlined as text."
        )


# ── IR ────────────────────────────────────────────────────────────────
# The compiled form of a template: literal text segments interleaved with
# typed holes. Compilation is a pure function of (sql, param_defs types,
# connector_type) — values never influence classification, so a template
# compiles once and renders any number of value sets deterministically.


@dataclass
class _Hole:
    name: str
    kind: str
    meta: dict[str, Any] | None = None
    source: str = ""  # the original template text this hole replaced


@dataclass
class TemplateDiagnostic:
    """A compile-time defect that render tolerates for unset values but that
    will fail the moment a real value arrives — builds should surface these."""

    name: str
    kind: str
    param_type: str
    message: str


@dataclass
class CompiledTemplate:
    segments: list[Any] = field(default_factory=list)  # str | _Hole
    param_defs: dict[str, CanonicalParam] = field(default_factory=dict)
    dialect: str = "postgres"
    connector_type: str = "postgres"
    diagnostics: list[TemplateDiagnostic] = field(default_factory=list)

    def holes(self) -> list[_Hole]:
        return [segment for segment in self.segments if isinstance(segment, _Hole)]

    def to_dict(self) -> dict[str, Any]:
        return {
            "segments": [
                segment
                if isinstance(segment, str)
                else {"name": segment.name, "kind": segment.kind, "meta": segment.meta, "source": segment.source}
                for segment in self.segments
            ],
            "param_defs": {name: pdef.model_dump() for name, pdef in self.param_defs.items()},
            "dialect": self.dialect,
            "connector_type": self.connector_type,
            "diagnostics": [
                {"name": d.name, "kind": d.kind, "param_type": d.param_type, "message": d.message}
                for d in self.diagnostics
            ],
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> CompiledTemplate:
        return cls(
            segments=[
                segment
                if isinstance(segment, str)
                else _Hole(
                    name=segment["name"],
                    kind=segment["kind"],
                    meta=segment.get("meta"),
                    source=segment.get("source", ""),
                )
                for segment in data["segments"]
            ],
            param_defs={name: CanonicalParam.model_validate(d) for name, d in data["param_defs"].items()},
            dialect=data["dialect"],
            connector_type=data["connector_type"],
            diagnostics=[TemplateDiagnostic(**d) for d in data.get("diagnostics", [])],
        )


class _Renderer:
    """Renders replacement SQL for each hole kind and records bind values."""

    def __init__(
        self,
        param_values: dict[str, Any],
        param_defs: dict[str, CanonicalParam],
        dialect: str,
        looker_values: dict[str, Any] | None = None,
    ) -> None:
        # SQL holes read `param_values` (date_range split into $p / $p_end);
        # Looker filter holes read `looker_values`, where a date_range keeps its
        # {start, end} dict so it can render as one `start to end` filter.
        self.param_values = param_values
        self.looker_values = looker_values if looker_values is not None else param_values
        self.param_defs = param_defs
        self.dialect = dialect
        self.bind_values: list[Any] = []

    def is_multi_select(self, name: str) -> bool:
        pdef = self.param_defs.get(name)
        return pdef is not None and pdef.type in _MULTI_SELECT_TYPES

    def is_unset(self, name: str) -> bool:
        values = self.param_values.get(name)
        return values is None or (isinstance(values, list) and len(values) == 0)

    def _literals(self, name: str) -> list[str]:
        values = self.param_values.get(name)
        if not isinstance(values, list):
            values = [values]
        pdef = self.param_defs.get(name)
        literals = []
        for value in values:
            coerced = _coerce_value(value, pdef)
            self.bind_values.append(coerced)
            literals.append(_escape_literal(coerced, self.dialect))
        return literals

    def in_list(self, name: str) -> str:
        if self.is_unset(name):
            return "IN (NULL)"
        return "IN (" + ", ".join(self._literals(name)) + ")"

    def array_items(self, name: str) -> str:
        # A lone NULL element when unset: matches nothing in predicates (like
        # `IN (NULL)`) and keeps the array's element type inferable.
        return "NULL" if self.is_unset(name) else ", ".join(self._literals(name))

    def array_pred(self, name: str) -> str:
        open_, close = _ARRAY_SPELLINGS[self.dialect]
        return open_ + self.array_items(name) + close

    def array_rows(self, name: str) -> str:
        # Empty array when unset: a table-function UNNEST must yield 0 rows,
        # never `UNNEST(NULL)` (a BigQuery error) or a phantom NULL row.
        open_, close = _ARRAY_SPELLINGS.get(self.dialect, ("[", "]"))
        return open_ + ("" if self.is_unset(name) else ", ".join(self._literals(name))) + close

    def null_check(self, name: str) -> str:
        return "TRUE" if self.is_unset(name) else "FALSE"

    def not_null_check(self, name: str) -> str:
        return "FALSE" if self.is_unset(name) else "TRUE"

    def scalar(self, name: str) -> str:
        value = self.param_values.get(name)
        pdef = self.param_defs.get(name)
        _guard_literal_value(name, value, pdef)
        coerced = _coerce_value(value, pdef)
        self.bind_values.append(coerced)
        return _escape_literal(coerced, self.dialect)

    def comparison_rhs(self, name: str, meta: dict[str, Any]) -> str:
        """`col OP $p`: a set value keeps the author's operator text verbatim; an unset equality
        becomes `IS [NOT] NULL`, an unset ordering bound a null operand the dialect accepts."""
        unset = self.param_values.get(name) is None
        if unset and meta["op"] in _UNSET_EQUALITY_RHS:
            return _UNSET_EQUALITY_RHS[meta["op"]]
        if unset and self.dialect in _UNTYPED_NULL_OPERAND_REJECTED:
            return " IN (NULL)"
        return meta["prefix"] + self.scalar(name)  # `NULL` when unset: UNKNOWN for every row

    def tree_predicate(self, name: str) -> str:
        """`WHERE $tree` → one OR branch per selected node, its ancestors pinned.

        Paths under one parent share a branch (`"CATEGORY" = 'Food' AND
        "SUBCATEGORY" IN ('Chips', 'Nuts')`), so a long pick stays a short query.
        A blank level matches `IS NULL`. Levels are quoted as written, the way the
        tree's options query reads them.

        Nothing selected keeps every row but still names every level: a build
        runs its queries unset, and a tree placed where its levels are out of
        scope must fail there, not on a viewer's first pick.
        """
        pdef = self.param_defs.get(name)
        raw_levels = list(getattr(pdef, "levels", None) or [])
        if not raw_levels:
            return "(1=1)"
        unsafe = [level for level in raw_levels if not is_valid_identifier(level)]
        if unsafe:
            raise ParamResolutionError(f"${name} levels must be plain column names; {unsafe!r} are not.")
        levels = [_quote_identifier(level, self.dialect) for level in raw_levels]
        supplied = self.param_values.get(name)
        paths = normalize_tree_value(supplied)
        if supplied not in (None, "", []) and not paths:
            raise ParamResolutionError(f"${name} has no valid tree paths; choose from its current levels.")
        if paths and any(len(path) > len(levels) for path in paths):
            raise ParamResolutionError(f"${name} has a path deeper than its {len(levels)} current levels.")
        if not paths:
            return "(1=1 OR " + " OR ".join(f"{level} IS NULL" for level in levels) + ")"
        self.bind_values.append(paths)

        def match(column: str, value: Any) -> str:
            return f"{column} IS NULL" if value is None else f"{column} = {_escape_literal(value, self.dialect)}"

        branches: dict[tuple[Any, ...], list[Any]] = {}
        for path in paths:
            branches.setdefault(tuple(path[:-1]), []).append(path[-1])
        clauses = []
        for prefix, leaves in branches.items():
            column = levels[len(prefix)]
            present = [v for v in leaves if v is not None]
            options = []
            if len(present) == 1:
                options.append(match(column, present[0]))
            elif present:
                options.append(f"{column} IN ({', '.join(_escape_literal(v, self.dialect) for v in present)})")
            if len(present) < len(leaves):
                options.append(f"{column} IS NULL")
            last = options[0] if len(options) == 1 else "(" + " OR ".join(options) + ")"
            clauses.append("(" + " AND ".join([*(match(levels[i], v) for i, v in enumerate(prefix)), last]) + ")")
        return "(" + " OR ".join(clauses) + ")"

    def identifier(self, name: str) -> str:
        pdef = self.param_defs.get(name)
        if pdef is None:
            raise ParamResolutionError(
                f"$[{name}] references an unknown param. Declare it in dot-config with type=identifier."
            )
        if pdef.type != ParamType.IDENTIFIER.value:
            raise ParamResolutionError(f"$[{name}] requires type=identifier, but {name!r} has type={pdef.type!r}.")
        value = self.param_values.get(name, pdef.default)
        if value is None:
            raise ParamResolutionError(f"$[{name}] has no value and no default.")
        value_str = str(value)
        if pdef.options is not None:
            allowed = [opt.get("value") if isinstance(opt, dict) else opt for opt in pdef.options]
            if value_str not in allowed:
                raise ParamResolutionError(f"$[{name}] value {value_str!r} is not a declared identifier option.")
        if not is_valid_identifier(value_str):
            raise ParamResolutionError(f"$[{name}] value {value_str!r} is not a safe schema-qualified identifier.")
        return _quote_identifier(value_str, self.dialect)

    def _looker_value(self, name: str) -> str | None:
        """Comma-joined (with `^,` escaping) Looker filter expression, or None
        when the filter is unset. Delegates to the Looker adapter so the dict
        and raw-sql channels can never drift apart."""
        from dot_apps.params.adapters.looker import format_filter_value

        value = self.looker_values.get(name)
        pdef = self.param_defs.get(name)
        if isinstance(value, _RawSQL):
            return value.expr
        rendered = format_filter_value(value, pdef, name)
        if rendered is not None:
            self.bind_values.append(value)
        return rendered

    def _looker_identifier(self, name: str) -> str:
        """A `$[field]` reference in Looker native syntax resolves to a bare,
        validated `view.field` name (Looker identifiers are unquoted)."""
        pdef = self.param_defs.get(name)
        if pdef is None or pdef.type != ParamType.IDENTIFIER.value:
            raise ParamResolutionError(f"$[{name}] must be a declared type=identifier param.")
        value = self.param_values.get(name, pdef.default)
        if value is None:
            raise ParamResolutionError(f"$[{name}] has no value and no default.")
        value_str = str(value)
        if not is_looker_field_reference(value_str):
            raise ParamResolutionError(f"$[{name}] value {value_str!r} is not a valid Looker field reference.")
        return value_str

    def _render_looker_parts(self, parts: list[dict[str, str]]) -> str:
        pieces: list[str] = []
        for part in parts:
            if "text" in part:
                pieces.append(part["text"])
            elif "identifier" in part:
                pieces.append(self._looker_identifier(part["identifier"]))
            else:
                resolved = self._looker_value(part["marker"])
                pieces.append(resolved if resolved is not None else "")
        return "".join(pieces)

    def looker_filters_dict(self, meta: dict[str, Any]) -> str:
        """Rebuild an explore filters dict as valid JSON: unset exact-`"$p"`
        entries drop out (Looker's "no filter"), composite keys and values
        render markers inline. The connector re-parses this span with
        json5.loads, so keys and values MUST be JSON-encoded — a raw `"` in a
        filter value would otherwise close the string and inject a sibling
        filter."""
        rendered: dict[str, str] = {}
        for entry in meta["entries"]:
            if entry.get("exact"):
                value = self._looker_value(entry["value_parts"][0]["marker"])
                if value is None:
                    continue
            else:
                value = self._render_looker_parts(entry["value_parts"])
            key = self._render_looker_parts(entry["key_parts"])
            if key in rendered:
                raise ParamResolutionError(
                    "Looker filters resolve multiple entries to the same field. "
                    "Choose dynamic filter fields that do not overlap static or other dynamic keys."
                )
            rendered[key] = value
        # json.dumps guarantees a valid, injection-proof dict by construction.
        return json.dumps(rendered, ensure_ascii=False, separators=(", ", ": "))

    def render(self, hole: _Hole) -> str:
        kind = hole.kind
        if kind == "comparison_rhs":
            return self.comparison_rhs(hole.name, hole.meta or {})
        if kind == "identifier":
            return self.identifier(hole.name)
        if kind == "looker_identifier":
            return self._looker_identifier(hole.name)
        if kind == "looker_filters_dict":
            return self.looker_filters_dict(hole.meta or {})
        simple = {
            "scalar": self.scalar,
            "in_list": self.in_list,
            "array_items": self.array_items,
            "array_pred": self.array_pred,
            "array_rows": self.array_rows,
            "null_check": self.null_check,
            "not_null_check": self.not_null_check,
            "tree_predicate": self.tree_predicate,
        }.get(kind)
        if simple is None:
            # An unknown kind means a corrupt or forward-incompatible IR — never
            # silently inline it as a literal.
            raise ParamResolutionError(f"Unknown hole kind {kind!r} for ${hole.name}.")
        return simple(hole.name)


# ── Compilation ───────────────────────────────────────────────────────
# Each marker becomes a unique sentinel identifier; the sentinel's AST position
# decides the hole kind, then segments are cut from the ORIGINAL text by token
# offset — AST regeneration is lossy (keywords normalize, idioms like
# `IN UNNEST` transpile), and sentinels sidestep tokenizers that reject raw `$`.


@dataclass
class _Splice:
    start: int
    end: int  # exclusive
    kind: str
    name: str
    meta: dict[str, Any] | None = None


_STRING_TOKEN_TYPES = frozenset(t for t in TokenType if t.name.endswith("STRING"))


def _in_string_or_comment(tokens: list[Token], pos: int) -> bool:
    """True when `pos` falls inside a string-literal token or a token gap
    (comment text is never emitted as a token, only attached as metadata)."""
    for token in tokens:
        if token.start <= pos <= token.end:
            return token.token_type in _STRING_TOKEN_TYPES
    return True


# Leading whitespace / line / block comments before the first keyword.
_LEADING_TRIVIA_RE = re.compile(r"(?:\s|--[^\n]*\n|/\*.*?\*/)*", re.DOTALL)


def _parse_statements(sql: str, dialect: str) -> tuple[list[_SqlExpr], str, str] | None:
    prefixes = [""]
    trivia_match = _LEADING_TRIVIA_RE.match(sql)
    after_trivia = sql[trivia_match.end() :] if trivia_match is not None else sql
    if re.match(r"WHERE\b", after_trivia, re.IGNORECASE):
        prefixes.append("SELECT 1 ")  # bare WHERE-clause templates (comment-led too)
    # Dialect-mismatched SQL (backticks declared as postgres) usually parses as
    # bigquery; a tolerant declared-dialect pass absorbs the rest. Safe because
    # classification is structural and splices land on the original text.
    attempts = [(dialect, ErrorLevel.RAISE), ("bigquery", ErrorLevel.RAISE), (dialect, ErrorLevel.IGNORE)]
    for read, error_level in attempts:
        for prefix in prefixes:
            try:
                # sqlglot.parse_one silently drops statements after a `;` — parse()
                # keeps them all so params in later statements are still classified.
                parsed = sqlglot.parse(prefix + sql, read=read, error_level=error_level)
            except Exception:
                continue
            statements = [statement for statement in parsed if statement is not None]
            if statements:
                return statements, prefix, read
    return None


def _matching_paren_end(tokens: list[Token], open_index: int) -> int | None:
    depth = 0
    for i in range(open_index, len(tokens)):
        token_type = tokens[i].token_type
        if token_type == TokenType.L_PAREN:
            depth += 1
        elif token_type == TokenType.R_PAREN:
            depth -= 1
            if depth == 0:
                return tokens[i].end + 1
    return None


_MEMBERSHIP_SCAN_CAP = 512


def _membership_splice(tokens: list[Token], ti: int, name: str, op: TokenType) -> _Splice | None:
    """Span from the membership operator through its closing paren.

    Called only when the AST proved an `In` (or `= ANY`) ancestor exists, so a
    depth-aware backward walk always terminates at the right operator: balanced
    paren groups on the way are skipped, unmatched openers are levels of the
    membership expression itself. A cap bounds pathological token streams.
    """
    op_index = None
    depth = 0
    for i in range(ti - 1, max(ti - _MEMBERSHIP_SCAN_CAP, -1), -1):
        token_type = tokens[i].token_type
        if token_type == TokenType.R_PAREN:
            depth += 1
        elif token_type == TokenType.L_PAREN:
            depth = max(depth - 1, 0)
        elif token_type == op and depth == 0:
            op_index = i
            break
        elif token_type == TokenType.SEMICOLON:
            break
    if op_index is None:
        return None
    if op_index == ti - 1:  # bare `IN $p`
        return _Splice(tokens[op_index].start, tokens[ti].end + 1, "in_list", name)
    for i in range(op_index + 1, ti):
        if tokens[i].token_type == TokenType.L_PAREN:
            end = _matching_paren_end(tokens, i)
            return _Splice(tokens[op_index].start, end, "in_list", name) if end is not None else None
    return None


def _is_identifier_like(lhs: _SqlExpr, tokens: list[Token], ti: int, body: str) -> bool:
    if isinstance(lhs, _exp.Column):
        return True
    # In backtick dialects a double-quoted LHS parses as a string literal, but
    # authors mean an identifier — an unset filter must still become IS NULL.
    return (
        isinstance(lhs, _exp.Literal)
        and bool(lhs.args.get("is_string"))
        and ti >= 2
        and body[tokens[ti - 2].start] == '"'
    )


# A multi-select occupies a list position iff every ancestor up from its node
# is an array-transparent wrapper and the walk terminates at a list consumer.


def _is_transparent(parent: _SqlExpr, current: _SqlExpr, node: _exp.Column, multi: bool) -> bool:
    if isinstance(parent, _exp.Paren):
        return current is parent.this
    if isinstance(parent, _exp.Array):
        return current is node and parent.expressions == [current]
    if isinstance(parent, _exp.Unnest):
        return parent.expressions == [current] and not isinstance(current, _exp.Paren)
    if isinstance(parent, (_exp.Split, _exp.RegexpSplit)):
        # A text param inside SPLIT stays scalar on purpose — the user typed a
        # CSV string; only a multi-select needs the list expansion.
        return multi and current is node and current is parent.this
    if isinstance(parent, _exp.Explode):
        return multi and current is parent.this
    if isinstance(parent, _exp.Select):
        # `IN (SELECT UNNEST($p))` — select-position UNNEST parses as Explode.
        # Any extra clause (LIMIT, WHERE, ...) must block transparency: the
        # enclosing IN splice would silently delete it from the query.
        return (
            multi
            and isinstance(current, (_exp.Explode, _exp.Unnest))
            and parent.expressions == [current]
            and not any(
                parent.args.get(k) for k in ("from", "where", "group", "having", "order", "limit", "offset", "qualify")
            )
        )
    if isinstance(parent, _exp.Subquery):
        outer = parent.parent
        return current is parent.this and isinstance(outer, _exp.In) and parent is outer.args.get("query")
    return False


def _walk_wrappers(node: _exp.Column, multi: bool) -> tuple[_SqlExpr | None, _SqlExpr, list[_SqlExpr]]:
    current: _SqlExpr = node
    wrappers: list[_SqlExpr] = []
    while current.parent is not None and _is_transparent(current.parent, current, node, multi):
        wrappers.append(current.parent)
        current = current.parent
    return current.parent, current, wrappers


# Array-typed argument slots that some dialects parse untyped (postgres emits
# `exp.Anonymous` for ARRAY_POSITION / ARRAY_CONTAINS; every dialect emits it
# for `ALL(...)`, whose exp.All node never appears in practice).
_ANONYMOUS_ARRAY_FUNCS = frozenset({"array_position", "array_contains"})
_ANONYMOUS_QUANTIFIERS = frozenset({"any", "all"})


def _consumer_kind(
    parent: _SqlExpr | None,
    current: _SqlExpr,
    wrappers: list[_SqlExpr],
    multi: bool,
) -> str | None:
    if parent is None:
        return None
    if isinstance(parent, _exp.In) and current is not parent.this:
        slots = (parent.args.get("field"), parent.args.get("query"), parent.args.get("unnest"))
        return "in_list" if any(current is slot for slot in slots) or parent.expressions == [current] else None
    if isinstance(current, _exp.Unnest):
        return "array_rows"  # table-function UNNEST consumes an array for any param type
    if not multi:
        return None
    if isinstance(parent, (_exp.Any, _exp.All)) and current is parent.this:
        outer = parent.parent
        if not (isinstance(outer, _exp.Binary) and parent is outer.args.get("expression")):
            return None
        paren_only = all(isinstance(w, _exp.Paren) for w in wrappers)
        if isinstance(parent, _exp.Any) and isinstance(outer, _exp.EQ) and paren_only:
            return "eq_any"  # equality membership — normalize to the proven IN (...) form
        return "array_pred"
    if isinstance(parent, _exp.Anonymous) and parent.name.lower() in _ANONYMOUS_QUANTIFIERS:
        # `<> ALL($p)` parses as an anonymous function on every dialect.
        outer = parent.parent
        if parent.expressions and current is parent.expressions[0] and isinstance(outer, _exp.Binary):
            return "array_pred"
        return None
    if isinstance(parent, _exp.ArrayContains) and current is parent.this:
        return "array_pred"
    if isinstance(parent, _exp.Anonymous) and parent.name.lower() in _ANONYMOUS_ARRAY_FUNCS:
        return "array_pred" if parent.expressions and current is parent.expressions[0] else None
    if isinstance(current, _exp.Explode) and isinstance(parent, (_exp.Table, _exp.From, _exp.Join, _exp.Lateral)):
        return "array_rows"
    return None


def _list_splice(
    name: str, node: _exp.Column, tokens: list[Token], ti: int, start: int, end: int, multi: bool, dialect: str
) -> _Splice | None:
    parent, current, wrappers = _walk_wrappers(node, multi)
    kind = _consumer_kind(parent, current, wrappers, multi)
    if kind == "in_list":
        return _membership_splice(tokens, ti, name, TokenType.IN)
    if kind == "eq_any":
        return _membership_splice(tokens, ti, name, TokenType.EQ)
    if kind is None:
        return None
    if wrappers and isinstance(wrappers[0], _exp.Array):
        return _Splice(start, end, "array_items", name)  # keep the author's ARRAY[...] constructor
    if dialect in _ARRAY_SPELLINGS or isinstance(current, _exp.Unnest):
        return _Splice(start, end, kind, name)
    return None  # dialect has no array literal — the scalar guard raises for a multi-select


# Unset equality renders `IS NULL`, which changes meaning, so it stays limited to an identifier-like
# LHS; an unset ordering bound stays UNKNOWN for every row on any LHS, so ordering takes any LHS.
_ORDERING_NODES = (_exp.LT, _exp.LTE, _exp.GT, _exp.GTE)
_COMPARISON_NODES = (_exp.EQ, _exp.NEQ, *_ORDERING_NODES)
_COMPARISON_TOKENS = frozenset({TokenType.EQ, TokenType.NEQ, TokenType.LT, TokenType.LTE, TokenType.GT, TokenType.GTE})
_UNSET_EQUALITY_RHS = {"eq": " IS NULL", "neq": " IS NOT NULL"}
# BigQuery's analyzer refuses an untyped NULL comparison operand, so there an unset ordering bound renders
# `IN (NULL)`; every other dialect keeps the literal, which ClickHouse's `IN (NULL)` (0, not NULL) would not match.
_UNTYPED_NULL_OPERAND_REJECTED = frozenset({"bigquery"})


def _null_splice(
    name: str, node: _exp.Column, tokens: list[Token], ti: int, start: int, end: int, body: str, declared: bool
) -> _Splice | None:
    parent = node.parent
    if isinstance(parent, _exp.Is) and node is parent.this and isinstance(parent.args.get("expression"), _exp.Null):
        if ti + 2 < len(tokens) and tokens[ti + 1].text.upper() == "IS" and tokens[ti + 2].text.upper() == "NULL":
            return _Splice(start, tokens[ti + 2].end + 1, "null_check", name)
        # `$p IS NOT NULL` still parses as Is (inside a Not), but tokenizes IS/NOT/NULL.
        if (
            ti + 3 < len(tokens)
            and tokens[ti + 1].text.upper() == "IS"
            and tokens[ti + 2].text.upper() == "NOT"
            and tokens[ti + 3].text.upper() == "NULL"
        ):
            return _Splice(start, tokens[ti + 3].end + 1, "not_null_check", name)
        return None
    if (
        isinstance(parent, _COMPARISON_NODES)
        and node is parent.args.get("expression")
        and declared
        and ti >= 2
        and tokens[ti - 1].token_type in _COMPARISON_TOKENS
        and (isinstance(parent, _ORDERING_NODES) or _is_identifier_like(parent.this, tokens, ti, body))
    ):
        lhs_end = tokens[ti - 2].end + 1
        return _Splice(lhs_end, end, "comparison_rhs", name, meta={"prefix": body[lhs_end:start], "op": parent.key})
    return None


def _looker_filter_regions(sql: str) -> list[tuple[int, int]]:
    """[start, end) spans of the `{...}` body of every explore filters dict."""
    regions: list[tuple[int, int]] = []
    for call in find_explore_calls(sql):
        argument = parse_explore_arguments(sql, call).get("filters")
        if argument is None:
            continue
        body = delimited_value_body(sql, argument, "{", "}")
        if body is not None:
            regions.append(body)
    return regions


def _looker_identifier_array_regions(sql: str) -> list[tuple[int, int]]:
    """[start, end) spans for Looker's native fields/sorts array contents.

    Identifier parameters in these arrays sit inside JSON-style strings. They
    therefore need Looker's bare ``view.field`` rendering, not SQL identifier
    quoting, which would create invalid adjacent quotes in the Explore syntax.
    """
    regions: list[tuple[int, int]] = []
    for call in find_explore_calls(sql):
        arguments = parse_explore_arguments(sql, call)
        for name in ("fields", "sorts", "pivots"):
            argument = arguments.get(name)
            if argument is None:
                continue
            body = delimited_value_body(sql, argument, "[", "]")
            if body is not None:
                regions.append(body)
    return regions


# A `$[identifier]` or `$name` marker inside a Looker filter string.
_LOOKER_PART_RE = re.compile(r"\$\[([a-zA-Z_][a-zA-Z0-9_]*)\]|\$([a-zA-Z_][a-zA-Z0-9_]*)")


def _looker_parts(text: str) -> list[dict[str, str]]:
    """Split a Looker key/value string into literal text and marker parts.
    A `$[name]` part is an identifier; a `$name` part is a value param."""
    parts: list[dict[str, str]] = []
    cursor = 0
    for pm in _LOOKER_PART_RE.finditer(text):
        if pm.start() > cursor:
            parts.append({"text": text[cursor : pm.start()]})
        parts.append({"identifier": pm.group(1)} if pm.group(1) else {"marker": pm.group(2)})
        cursor = pm.end()
    if cursor < len(text):
        parts.append({"text": text[cursor:]})
    return parts


def _parse_looker_dict(body: str) -> list[dict[str, Any]] | None:
    """Decode one JSON5 filter dict and classify markers in decoded strings."""
    try:
        parsed = json5.loads("{" + body + "}", allow_duplicate_keys=False)
    except Exception:
        return None
    if not isinstance(parsed, dict):
        return None

    entries: list[dict[str, Any]] = []
    for key, value in parsed.items():
        if not isinstance(key, str) or not isinstance(value, str):
            return None
        value_parts = _looker_parts(value)
        entries.append(
            {
                "key_parts": _looker_parts(key),
                "value_parts": value_parts,
                "exact": len(value_parts) == 1 and "marker" in value_parts[0],
            }
        )
    return entries


def _position_in_regions(position: int, regions: list[tuple[int, int]], region_starts: list[int]) -> bool:
    region_index = bisect_right(region_starts, position) - 1
    return region_index >= 0 and position < regions[region_index][1]


def _scan_markers(sql: str, connector_type: str) -> list[tuple[re.Match[str], str]]:
    """All `$name` and `$[name]` occurrences, in document order."""
    markers = [(m, "param") for m in _PARAM_RE.finditer(sql)]
    markers += [(m, "identifier") for m in _IDENTIFIER_RE.finditer(sql)]
    markers.sort(key=lambda pair: pair[0].start())
    if connector_type == "looker":
        regions = executable_sql_regions(sql, include_explore_calls=True)
        comment_regions = explore_json5_comment_regions(sql)
        comment_region_starts = [start for start, _end in comment_regions]
        filtered: list[tuple[re.Match[str], str]] = []
        region_index = 0
        for marker in markers:
            position = marker[0].start()
            while region_index < len(regions) and regions[region_index][1] <= position:
                region_index += 1
            if (
                region_index < len(regions)
                and regions[region_index][0] <= position < regions[region_index][1]
                and not _position_in_regions(position, comment_regions, comment_region_starts)
            ):
                filtered.append(marker)
        markers = filtered
    return markers


def _validate_looker_marker_containers(sql: str) -> None:
    """Refuse marker-bearing native arguments that are not one exact container."""
    try:
        calls = find_explore_calls(sql)
        parsed_calls = [(call, parse_explore_arguments(sql, call)) for call in calls]
    except SyntaxError as error:
        raise ParamResolutionError(f"Invalid Looker explore() syntax: {error}") from None

    comment_regions = explore_json5_comment_regions(sql)
    comment_region_starts = [start for start, _end in comment_regions]

    def has_marker(argument: Any, pattern: re.Pattern[str]) -> bool:
        return any(
            not _position_in_regions(argument.value_start + match.start(), comment_regions, comment_region_starts)
            for match in pattern.finditer(argument.value(sql))
        )

    for _call, arguments in parsed_calls:
        for name, argument in arguments.items():
            has_value_marker = has_marker(argument, _PARAM_RE)
            has_identifier_marker = has_marker(argument, _IDENTIFIER_RE)
            if name == "name" and (has_value_marker or has_identifier_marker):
                raise ParamResolutionError("The Looker explore name cannot contain a dynamic marker.")
            if name == "filters" and (has_value_marker or has_identifier_marker):
                if delimited_value_body(sql, argument, "{", "}") is None:
                    raise ParamResolutionError(
                        "A marker-bearing Looker filters argument must be exactly one {...} dict."
                    )
            elif name in {"fields", "sorts", "pivots"} and (has_value_marker or has_identifier_marker):
                if delimited_value_body(sql, argument, "[", "]") is None:
                    raise ParamResolutionError(
                        f"A marker-bearing Looker {name} argument must be exactly one [...] array."
                    )
                if has_value_marker:
                    raise ParamResolutionError(
                        f"Looker {name} accepts dynamic fields only as $[identifier] markers, not $value markers."
                    )
            elif name == "limit" and (has_value_marker or has_identifier_marker):
                raise ParamResolutionError("The Looker explore limit must be a static positive integer.")


def _tree_splice(splice: _Splice, name: str, connector_type: str) -> _Splice:
    """A tree filter is a whole predicate: it stands alone (`WHERE $p`), or in
    its own `$p IS NULL` guard. Any other position has no meaning to give it."""
    if connector_type in {"looker", "malloy"}:
        raise ParamResolutionError(
            f"${name} is a tree filter, which threads into SQL queries only. "
            "Filter a Looker or Malloy query with one multi-select per level."
        )
    if splice.kind in ("null_check", "not_null_check"):
        return splice
    if splice.kind == "scalar":
        return _Splice(splice.start, splice.end, "tree_predicate", name)
    raise ParamResolutionError(
        f"${name} is a tree filter: write it as a predicate on its own, `WHERE ${name}`, "
        "where its level columns are in scope (for example in the CTE over the dimension table). "
        "It renders the whole match itself, so it never goes after `=` or `IN`."
    )


def _compile_ast(
    sql: str, param_defs: dict[str, CanonicalParam], connector_type: str, dialect: str
) -> CompiledTemplate:
    compiled = CompiledTemplate(param_defs=param_defs, dialect=dialect, connector_type=connector_type)
    markers = _scan_markers(sql, connector_type)
    if not markers:
        compiled.segments = [sql]
        return compiled

    if connector_type == "looker":
        _validate_looker_marker_containers(sql)

    looker_identifier_regions = _looker_identifier_array_regions(sql) if connector_type == "looker" else []
    looker_filter_regions = _looker_filter_regions(sql) if connector_type == "looker" else []

    def identifier_kind(marker: re.Match[str]) -> str:
        if any(start <= marker.start() < end for start, end in looker_identifier_regions):
            return "looker_identifier"
        return "identifier"

    # Identifier holes are declared by their `$[name]` syntax — no AST needed.
    # A template with ONLY identifier markers may be a bare fragment
    # (`ORDER BY $[col]`) that no dialect can parse; classify it lexically.
    if all(mtype == "identifier" for _m, mtype in markers) and not any(
        start <= marker.start() < end for marker, _mtype in markers for start, end in looker_filter_regions
    ):
        segments: list[Any] = []
        cursor = 0
        for m, _mtype in markers:
            if m.start() > cursor:
                segments.append(sql[cursor : m.start()])
            segments.append(_Hole(name=m.group(1), kind=identifier_kind(m), source=m.group(0)))
            cursor = m.end()
        if cursor < len(sql):
            segments.append(sql[cursor:])
        compiled.segments = segments
        return compiled

    # Looker channel: a filters dict containing markers compiles into ONE hole
    # holding its parsed entries — render rebuilds the dict with correct
    # punctuation by construction (dropped entries can't orphan a comma).
    covered: set[int] = set()
    dict_holes: list[tuple[int, int, dict[str, Any]]] = []
    if connector_type == "looker":
        for rs, re_ in looker_filter_regions:
            inner = [i for i, (m, _t) in enumerate(markers) if rs <= m.start() < re_]
            if not inner:
                continue
            entries = _parse_looker_dict(sql[rs:re_])
            if entries is None:
                # A filters dict we cannot parse into entries cannot be rebuilt
                # safely: substituting a value in place would drop it into a
                # quoted string whose delimiter/context we don't control, where
                # a `'` or `"` could inject a sibling filter. Fail closed.
                raise ParamResolutionError(
                    "A Looker explore filters dict with $params must use the standard "
                    '`{"view.field": "$param"}` shape (single- or double-quoted keys and '
                    "values). Rewrite the filters dict so every entry is a quoted key "
                    "mapped to a quoted value."
                )
            missing = sorted(
                {markers[index][0].group(1) for index in inner if markers[index][0].group(1) not in param_defs}
            )
            if missing:
                raise ParamResolutionError(f"Looker filters reference undeclared parameter(s): {missing}.")
            dict_holes.append((rs - 1, re_ + 1, {"entries": entries}))
            covered.update(inner)

    nonce = uuid.uuid4().hex[:8]
    sentinels = [f"__dot_param_{i}_{nonce}" for i in range(len(markers))]

    pieces: list[str] = []
    spans: list[tuple[int, int]] = []
    length = 0
    cursor = 0
    for (m, _mtype), sentinel in zip(markers, sentinels, strict=True):
        lead = sql[cursor : m.start()]
        pieces.append(lead)
        length += len(lead)
        spans.append((length, length + len(sentinel)))
        pieces.append(sentinel)
        length += len(sentinel)
        cursor = m.end()
    pieces.append(sql[cursor:])
    sentinel_sql = "".join(pieces)

    parsed = _parse_statements(sentinel_sql, dialect)
    if parsed is None:
        raise ParamResolutionError(
            "Could not parse the SQL template to place filter values. "
            "Check the statement for syntax errors and rewrite it as plain SQL."
        )
    statements, prefix, read = parsed
    body = prefix + sentinel_sql
    tokens = sqlglot.tokenize(body, read=read)

    token_index_by_start = {token.start: i for i, token in enumerate(tokens)}
    sentinel_index = {sentinel: i for i, sentinel in enumerate(sentinels)}
    nodes: dict[int, _exp.Column] = {}
    for statement in statements:
        for node in statement.walk():
            if isinstance(node, _exp.Column):
                index = sentinel_index.get(node.name.lower())
                if index is not None:
                    nodes[index] = node

    offset = len(prefix)
    undeclared: list[str] = []
    splices: list[_Splice] = []
    for i, (m, mtype) in enumerate(markers):
        name = m.group(1)
        start, end = spans[i][0] + offset, spans[i][1] + offset

        if i in covered:
            continue  # rendered by its enclosing filters-dict hole

        if mtype == "identifier":
            splices.append(_Splice(start, end, identifier_kind(m), name))
            continue

        ti = token_index_by_start.get(start)
        if ti is not None and tokens[ti].text.lower() != sentinels[i]:
            ti = None
        # A sentinel with no token at its offset sits inside a string literal
        # or comment — restored verbatim, never substituted (or raised) there.
        if ti is None and _in_string_or_comment(tokens, start):
            splices.append(_Splice(start, end, "keep", name))
            continue
        node = nodes.get(i)
        declared = name in param_defs
        splice = None
        if node is not None and ti is not None:
            pdef = param_defs.get(name)
            multi = pdef is not None and pdef.type in _MULTI_SELECT_TYPES
            splice = _list_splice(name, node, tokens, ti, start, end, multi, dialect) or _null_splice(
                name, node, tokens, ti, start, end, body, declared
            )
        if splice is None:
            if not declared:
                undeclared.append(name)
                splices.append(_Splice(start, end, "keep", name))
                continue
            splice = _Splice(start, end, "scalar", name)
        pdef = param_defs.get(name)
        if pdef is not None and pdef.type == ParamType.TREE.value:
            splice = _tree_splice(splice, name, connector_type)
        splices.append(splice)

    # Translate each filters-dict hole to body space, anchored on its first and
    # last markers of ANY type. The text from the region start to the first
    # marker (and from the last marker to the region end) contains no markers by
    # construction, so it has the same length in original and sentinel space.
    for orig_start, orig_end, meta in dict_holes:
        inner = [i for i, (m, _t) in enumerate(markers) if orig_start <= m.start() < orig_end]
        m_first, m_last = markers[inner[0]][0], markers[inner[-1]][0]
        body_start = (spans[inner[0]][0] + offset) - (m_first.start() - orig_start)
        body_end = (spans[inner[-1]][1] + offset) + (orig_end - m_last.end())
        splices.append(_Splice(body_start, body_end, "looker_filters_dict", m_first.group(1), meta=meta))

    if undeclared:
        raise ParamResolutionError(
            "Rewrite left residual $marker(s) in the SQL: "
            f"{sorted(set(undeclared))}. The template uses a pattern the "
            "rewrite grammar does not support — review Contract A idioms."
        )

    # Cut segments from the body text; sentinel spans never leak because every
    # marker is covered by a splice (or folded back to its original `$name`).
    splices.sort(key=lambda splice: splice.start)
    segments: list[Any] = []
    text_cursor = 0

    def _emit_text(piece: str) -> None:
        if piece:
            if segments and isinstance(segments[-1], str):
                segments[-1] += piece
            else:
                segments.append(piece)

    def _restore(text: str) -> str:
        for sentinel, original in restore_map.items():
            if sentinel in text:
                text = text.replace(sentinel, original)
        return text

    restore_map = {sentinels[i]: markers[i][0].group(0) for i in range(len(markers))}
    for splice in splices:
        if splice.start < text_cursor:  # swallowed by an enclosing replacement
            continue
        _emit_text(body[text_cursor : splice.start])
        source = _restore(body[splice.start : splice.end])
        if splice.kind == "keep":
            _emit_text(source)
        else:
            meta = splice.meta
            # `comparison_rhs` carries the operator text between the LHS and the marker,
            # captured from the sentinel-substituted body — restore any sentinel
            # a comment there may hold before it can leak to the warehouse.
            if meta and "prefix" in meta:
                meta = {**meta, "prefix": _restore(meta["prefix"])}
            segments.append(_Hole(name=splice.name, kind=splice.kind, meta=meta, source=source))
        text_cursor = splice.end
    _emit_text(body[text_cursor:])

    if prefix:
        # The `SELECT 1 ` parse prefix must be the head of the first text
        # segment; anything else means an offset slipped and the output would
        # be silently corrupt.
        head = segments[0] if segments and isinstance(segments[0], str) else None
        if head is None or not head.startswith(prefix):
            raise ParamResolutionError(
                "Could not place filter values in this template. Rewrite it as a complete statement."
            )
        segments[0] = head[len(prefix) :]
        if not segments[0]:
            segments.pop(0)

    compiled.segments = segments
    for hole in compiled.holes():
        pdef = param_defs.get(hole.name)
        if pdef is not None and pdef.type in _MULTI_SELECT_TYPES and hole.kind in ("scalar", "comparison_rhs"):
            compiled.diagnostics.append(
                TemplateDiagnostic(
                    name=hole.name,
                    kind=hole.kind,
                    param_type=pdef.type,
                    message=(
                        f"${hole.name}: a {pdef.type} filter is bound in a single-value position "
                        f"(`{hole.source.strip()}`) and will fail when values are selected. "
                        f"Bind it as `col IN ${hole.name}`."
                    ),
                )
            )
    return compiled


# ── Public engine API ─────────────────────────────────────────────────

_COMPILE_CACHE: OrderedDict[tuple[Any, ...], CompiledTemplate] = OrderedDict()
_COMPILE_CACHE_MAX = 512


def _defs_fingerprint(param_defs: Mapping[str, CanonicalParam]) -> tuple[tuple[str, str, str, tuple[str, ...]], ...]:
    # A tree renders its predicate from `levels`, so they are part of what a compile means.
    return tuple(
        sorted((name, pdef.type, repr(pdef.default), tuple(pdef.levels or ())) for name, pdef in param_defs.items())
    )


def compile_template(
    sql: str,
    param_defs: Mapping[str, CanonicalParam],
    connector_type: str = "postgres",
) -> CompiledTemplate:
    """Compile a template into its IR: classification, spans, diagnostics.

    Pure in (sql, param types/defaults, connector_type) — values never affect
    compilation, so results are cached and render stays deterministic.
    """
    key = (sql, connector_type, _defs_fingerprint(param_defs))
    cached = _COMPILE_CACHE.get(key)
    if cached is not None:
        with contextlib.suppress(KeyError):  # evicted by another thread between get and touch
            _COMPILE_CACHE.move_to_end(key)
        return cached

    json_match = _JSON_MARKER_RE.search(sql)
    if json_match:
        raise ParamResolutionError(
            f"$json({json_match.group(1)}) is not supported in SQL templates. Use it only in API queries."
        )

    try:
        balanced, reason = _check_paren_balance(sql, connector_type)
    except SyntaxError as error:
        raise ParamResolutionError(f"Invalid Looker explore() syntax: {error}") from None
    if not balanced:
        raise ParamResolutionError(
            f"Rewritten SQL has {reason}. Likely cause: the compile LLM "
            "emitted a template with unbalanced parentheses. Every "
            "`($p IS NULL OR col OP $p)` idiom needs a trailing `)` — "
            "count every `(` has a matching `)` in the WHERE / SELECT."
        )

    expanded_defs = _expand_date_range_defs(param_defs)
    dialect = _DIALECT_MAP.get(connector_type, "postgres")
    compiled = _compile_ast(sql, expanded_defs, connector_type, dialect)

    _COMPILE_CACHE[key] = compiled
    while len(_COMPILE_CACHE) > _COMPILE_CACHE_MAX:
        try:
            _COMPILE_CACHE.popitem(last=False)
        except KeyError:  # drained by another thread
            break
    return compiled


def render_compiled(
    compiled: CompiledTemplate,
    param_values: dict[str, Any],
    *,
    allow_unset_enforced: bool = False,
) -> tuple[str, list[Any]]:
    """Render values into a compiled template. No parsing happens here."""
    defs = compiled.param_defs
    values = _normalize_param_values(param_values, defs, allow_unset_enforced=allow_unset_enforced)
    if not allow_unset_enforced:
        for seg in compiled.segments:
            if not isinstance(seg, str):
                pdef = defs.get(seg.name)
                if _is_enforced_param_def(pdef):
                    v = values.get(seg.name)
                    if v is None or v == "" or (isinstance(v, (list, tuple, set)) and len(v) == 0):
                        raise ParamResolutionError(
                            f"ERR-RLS-SCOPE: Enforced filter '${seg.name}' has an unset/empty value; "
                            "refusing to run unscoped query."
                        )
    if compiled.connector_type == "looker":
        # A Looker template can hold both explore(...) filter holes and ordinary
        # outer SQL, which need DIFFERENT representations of the same date value:
        # the filter hole wants Looker's DSL (`30 days`, `start to end`), the SQL
        # hole a real date expression. Resolve each channel independently.
        looker_values = _resolve_relative_dates(values, defs, "looker")
        sql_values = _expand_date_range_values(_resolve_relative_dates(values, defs, "postgres"), defs)
    else:
        sql_values = _expand_date_range_values(_resolve_relative_dates(values, defs, compiled.connector_type), defs)
        looker_values = None

    renderer = _Renderer(sql_values, defs, compiled.dialect, looker_values=looker_values)
    out: list[str] = []
    for segment in compiled.segments:
        if isinstance(segment, str):
            out.append(segment)
        else:
            out.append(renderer.render(segment))
    return "".join(out), renderer.bind_values


def rewrite_params(
    sql: str,
    param_values: dict[str, Any],
    param_defs: Mapping[str, CanonicalParam],
    connector_type: str = "postgres",
    *,
    allow_unset_enforced: bool = False,
) -> tuple[str, list[Any]]:
    """Substitute $param placeholders with escaped literal values.

    Returns (rewritten_sql, bind_values); bind_values holds the
    substituted values for logging/debugging.
    """
    if connector_type == "malloy":
        # Malloy's apply/alternation, temporal literal, and f-string grammar
        # is not SQL. Keep its binder isolated from sqlglot's SQL-only IR.
        from dot_apps.params.adapters.malloy import insert_params

        return insert_params(sql, param_defs, param_values, allow_unset_enforced=allow_unset_enforced)
    if connector_type == "cubejs":
        # A Cube template is query JSON: an unset filter leaves the query, it is not a NULL guard.
        from dot_apps.params.adapters.cube import render

        return render(
            sql,
            param_defs,
            _normalize_param_values(param_values, param_defs, allow_unset_enforced=allow_unset_enforced),
        )
    compiled = compile_template(sql, param_defs, connector_type)
    return render_compiled(compiled, param_values, allow_unset_enforced=allow_unset_enforced)


_CANONICAL_IN_RE = re.compile(r"(?is)^(?:NOT\s+)?IN\s*\(?\s*\$[a-zA-Z_][a-zA-Z0-9_]*\s*\)?$")


def migrate_template_bindings(
    sql: str,
    param_defs: Mapping[str, CanonicalParam],
    connector_type: str = "postgres",
) -> str | None:
    """Rewrite exotic membership bindings to the canonical `IN $p` form.

    `col IN UNNEST(SPLIT($p, ', '))` / `= ANY($p)` / `IN UNNEST($p)` all
    become `IN $p` (`NOT IN` is preserved). Returns the migrated template, or
    None when the template is already canonical. The result is re-compiled as
    a self-check — a migration that fails to compile is never returned.
    """
    try:
        compiled = compile_template(sql, param_defs, connector_type)
    except ParamResolutionError:
        return None

    changed = False
    out: list[str] = []
    for segment in compiled.segments:
        if isinstance(segment, str):
            out.append(segment)
            continue
        if segment.kind == "in_list" and not _CANONICAL_IN_RE.match(segment.source.strip()):
            negated = re.match(r"(?is)^\s*NOT\s+IN\b", segment.source.strip()) is not None
            out.append(("NOT IN" if negated else "IN") + f" ${segment.name}")
            changed = True
        else:
            out.append(segment.source if segment.source else "")
    if not changed:
        return None
    migrated = "".join(out)
    try:
        compile_template(migrated, param_defs, connector_type)
    except ParamResolutionError as e:
        logger.warning(f"Binding migration produced a non-compiling template; keeping original: {e}")
        return None
    return migrated


def _check_paren_balance(sql: str, connector_type: str = "postgres") -> tuple[bool, str]:
    return check_parenthesis_balance(sql, semantic_explore=connector_type == "looker")


def _escape_literal(value: Any, dialect: str = "postgres") -> str:
    """Escape a value as a SQL literal string.

    Doubles embedded single quotes for every dialect; on backslash-escape
    dialects (see `_BACKSLASH_ESCAPE_DIALECTS`) it ALSO doubles backslashes,
    because there a lone `\\` would escape the closing quote and let the rest
    of a user-supplied value run as SQL (injection). run_query() takes no bind
    values, so this escaped literal is the executed SQL — it must be exact.
    """
    if isinstance(value, _RawSQL):
        return value.expr
    if value is None:
        return "NULL"
    if isinstance(value, bool):
        return "TRUE" if value else "FALSE"
    if isinstance(value, (int, float)):
        if isinstance(value, float) and not math.isfinite(value):
            raise ParamResolutionError(f"Non-finite float value {value!r} cannot be rendered as a SQL literal.")
        return str(value)
    safe = str(value)
    if dialect in _BACKSLASH_ESCAPE_DIALECTS:
        safe = safe.replace("\\", "\\\\")
    safe = safe.replace("'", "\\'") if dialect in _QUOTE_BACKSLASH_DIALECTS else safe.replace("'", "''")
    return f"'{safe}'"


def _coerce_value(value: Any, pdef: CanonicalParam | None) -> Any:
    """Coerce a param value to the appropriate Python type."""
    if value is None:
        return None
    if isinstance(value, _RawSQL):
        return value
    if pdef is None:
        return value

    if pdef.type == ParamType.NUMBER.value:
        if isinstance(value, bool):
            return value
        if isinstance(value, float) and not math.isfinite(value):
            raise ParamResolutionError(f"Non-finite number value {value!r} is not allowed.")
        try:
            text = str(value).strip()
            if "." in text or "e" in text.lower():
                parsed_float = float(text)
                if not math.isfinite(parsed_float):
                    raise ParamResolutionError(f"Non-finite number value {value!r} is not allowed.")
                return parsed_float
            return int(text)
        except ParamResolutionError:
            raise
        except (ValueError, TypeError):
            return value
    if pdef.type in (ParamType.DATE.value, ParamType.DATE_RANGE.value):
        return str(value)

    return value


def get_default_param_values(param_defs: Mapping[str, CanonicalParam]) -> dict[str, Any]:
    """Build initial param values from defaults."""
    defaults: dict[str, Any] = {}
    for name, pdef in param_defs.items():
        if pdef.default is not None:
            defaults[name] = pdef.default
    return defaults


def value_binds_to_type(value: Any, pdef: CanonicalParam) -> bool:
    """True iff `value` can bind to a param of this declared type.

    The exact inverse of the render-time rejections in `_guard_literal_value`
    and `_resolve_relative_dates`, so anything it rejects would otherwise raise.
    """
    if value is None or isinstance(value, _RawSQL):
        return True

    ptype = pdef.type
    if ptype == ParamType.JSON.value:
        return True

    if ptype == ParamType.TREE.value:
        return value == [] or normalize_tree_value(value) is not None

    if isinstance(value, dict):
        # relative_date accepts {start, end} too: its custom-range sub-option.
        return ptype in _RANGE_EXPANDING_TYPES and bool({"start", "end"} & set(value))
    if isinstance(value, (list, tuple, set)):
        return ptype in _MULTI_SELECT_TYPES

    if ptype == ParamType.TOGGLE.value:
        return coerce_toggle(value) is not None
    if ptype == ParamType.RELATIVE_DATE.value:
        return (
            is_known_relative_date_preset(value)
            or ".." in str(value)
            or bool(_ISO_DATE_LITERAL_RE.match(str(value).strip()))
        )
    if ptype in (ParamType.DATE.value, ParamType.DATE_RANGE.value):
        # A preset belongs on a relative_date filter; here it would inline as text.
        return not is_known_relative_date_preset(value)
    return True


def _toggle_off_value(pdef: CanonicalParam) -> bool | None:
    """What a toggle binds when switched off; mirrors `toggleOffValue` in the UI.

    Its chip shows two states, so off is the unset NULL that the Contract A guard `($p IS NULL OR col = $p)`
    reads as every row; FALSE there keeps only the false rows under an off chip. A hand-written switch that
    declares its default and has no `column=` (read as `COALESCE($p, TRUE)`) turns off to FALSE, as does a
    view control, which never reaches SQL, and a `required` toggle, which must always bind a value.
    """
    if getattr(pdef, "scope", "data") == "view" or pdef.required:
        return False
    return False if pdef.default is not None and not getattr(pdef, "column", None) else None


def _param_field(pdef: Any, field_name: str) -> Any:
    """A definition's field, whether it is a model or its JSON (a build's shell holds JSON)."""
    return pdef.get(field_name) if isinstance(pdef, dict) else getattr(pdef, field_name, None)


def _value_shape(pdef: Any) -> str:
    """The kind of value a filter takes, by its type: both multi-selects take the same list."""
    ptype = str(_param_field(pdef, "type") or "").replace("-", "_")
    return ParamType.MULTI_SELECT.value if ptype in _MULTI_SELECT_TYPES else ptype


# Query keys the app page uses for itself, never a filter's value. `verify_scripts` and
# `structure_only` are the flags a host's own renders add to the embed URL; `app` picks the app in
# the standalone viewer. The page's link reader keeps the same set (RESERVED_KEYS in
# packages/components/src/utils/appParamUrl.js).
PAGE_LINK_KEYS = frozenset(
    {
        "app",
        "theme",
        "refresh",
        "auth_checked",
        "version",
        "env",
        "active_groups",
        "__dot_view",
        "verify_scripts",
        "structure_only",
    }
)


def link_keys(name: str) -> tuple[str, str, str]:
    """The keys a link carries a filter's value under: a range rides `_start`/`_end`."""
    return name, f"{name}_start", f"{name}_end"


def section_filter_names(param_defs: Mapping[str, Any]) -> dict[str, list[str]]:
    """Each name a caller may give section filters, with the declared keys it sets.

    A filter inside `<section scope="filters">` is declared under `"{section}.{name}"`, while its
    markup, its SQL (`$name`), a link and an API caller all call it `name`. That name sets every
    section filter that declares it, unless a key a link would carry it under is already taken: by
    a file-level filter of that name, by another filter's link key (`date` must not read the value
    of a filter named `date_start`; between two section filters, neither name is taken) or by the
    page itself (`version`). Nor when the filters of that name take different kinds of value (a
    list in one section, a single value in another), since one value cannot bind both. The API,
    links and the app page all take names by this one rule (`linkNames` in
    packages/components/src/utils/appParamUrl.js).
    """
    taken = PAGE_LINK_KEYS.union(*(link_keys(key) for key in param_defs))
    names: dict[str, list[str]] = {}
    for key, pdef in param_defs.items():
        name = _param_field(pdef, "name")
        if _param_field(pdef, "section") and name and taken.isdisjoint(link_keys(name)):
            names.setdefault(name, []).append(key)
    names = {name: keys for name, keys in names.items() if len({_value_shape(param_defs[key]) for key in keys}) == 1}
    # Two names that share a link key (a range `date` and a `date_start`) would both read it.
    return {
        name: keys
        for name, keys in names.items()
        if all(other == name or set(link_keys(name)).isdisjoint(link_keys(other)) for other in names)
    }


def to_declared_keys(param_defs: Mapping[str, Any], values: dict[str, Any] | None) -> dict[str, Any]:
    """`values` under the keys the app declares: a section filter's own name moves to its key.

    Left where it came, `{"currency": "EUR"}` sat beside the declared `financials.currency`,
    whose default every query in that section bound instead, without a word. The declared key
    wins over the shared name when a caller sends both; any other name is kept as it came.
    """
    keyed = dict(values or {})
    for name, keys in section_filter_names(param_defs).items():
        if name in keyed:
            value = keyed.pop(name)
            for key in keys:
                keyed.setdefault(key, value)
    return keyed


UNBOUND_NOTES_SHOWN = 20


def unbound_value_notes(param_defs: Mapping[str, Any], values: dict[str, Any] | None) -> list[str]:
    """What a caller's names did not set, in words: a name that sets no filter, and a name a
    file-level filter holds while a section's filter of that name was not sent by its own key.

    Neither is an error (a link carries other keys too, and a filter removed since leaves its
    value behind), but a caller who sees the defaults can tell why. At most
    UNBOUND_NOTES_SHOWN of them: the caller decides how many names it sends.
    """
    supplied = values or {}
    shared = section_filter_names(param_defs)
    notes: list[str] = []
    for name in supplied:
        if name in shared:
            continue
        declared = [
            key
            for key, pdef in param_defs.items()
            if _param_field(pdef, "section") and _param_field(pdef, "name") == name
        ]
        unsent = ", ".join(repr(key) for key in declared if key not in supplied)
        if name in param_defs:
            if unsent:
                notes.append(f"{name!r} set the file-level filter only. Send {unsent} for the section's own.")
        elif unsent and len({_value_shape(param_defs[key]) for key in declared}) > 1:
            notes.append(f"{name!r} set nothing: its filters take different kinds of value. Send {unsent}.")
        elif unsent:
            notes.append(f"{name!r} set nothing: the app page or another filter uses that name. Send {unsent}.")
        else:
            notes.append(f"{name!r} is not a filter of this app, so it set nothing.")
    return notes[:UNBOUND_NOTES_SHOWN]


def resolve_param_values(
    param_defs: Mapping[str, CanonicalParam],
    param_values: dict[str, Any] | None,
) -> dict[str, Any]:
    """Merge client-supplied values over defaults, dropping stale-shaped ones.

    A filter value is client state that outlives the definition it keys into: a
    `period` retyped date_range → relative_date still arrives from the browser as
    the old `{start, end}`, which failed every query in the app. A section
    filter's own name is read as its declared key first (`to_declared_keys`).
    """
    supplied = to_declared_keys(param_defs, param_values)
    resolved = {**get_default_param_values(param_defs), **supplied}

    for name, pdef in param_defs.items():
        if name not in supplied:
            continue
        value = supplied[name]
        if value == "":
            # A cleared filter, not a bad value: don't hand it back its default.
            resolved[name] = None
            continue
        if pdef.type == ParamType.TREE.value and value not in (None, []):
            paths = normalize_tree_value(value)
            if not paths or any(len(path) > len(pdef.levels or []) for path in paths):
                raise ParamResolutionError(f"${name} has paths outside its current tree levels.")
        if value_binds_to_type(value, pdef):
            if pdef.type == ParamType.TOGGLE.value and value is not None:
                # A FALSE from an older link, schedule or client means that toggle's off.
                resolved[name] = coerce_toggle(value) or _toggle_off_value(pdef)
            if pdef.type == ParamType.TREE.value:
                # One spelling of a selection, so equal picks share a memo entry.
                resolved[name] = normalize_tree_value(value)
            continue
        logger.warning(
            f"Dropping stale value for ${name}: {value!r} cannot bind to a {pdef.type!r} filter, using its default"
        )
        resolved[name] = pdef.default if value_binds_to_type(pdef.default, pdef) else None

    return resolved


__all__ = [
    "PAGE_LINK_KEYS",
    "_DIALECT_MAP",
    "CompiledTemplate",
    "ParamResolutionError",
    "TemplateDiagnostic",
    "compile_template",
    "get_default_param_values",
    "link_keys",
    "migrate_template_bindings",
    "normalize_tree_value",
    "referenced_param_names",
    "render_compiled",
    "resolve_param_values",
    "rewrite_params",
    "section_filter_names",
    "to_declared_keys",
    "unbound_value_notes",
    "value_binds_to_type",
]
