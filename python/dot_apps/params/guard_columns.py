"""Each app filter compares the column it is declared on.

An app filter is declared on one column (`<filter column=>`, or a query's
`uses="filter:col"` rebind), and every card it threads into has to filter that
column, or the cards disagree. The compile prompt names the column, but the SQL
is still the model's: on a deals table it once filtered the KPI headline on
`created_at` and the trend beside it on the pre-bucketed `created_month`, so
`created_month < '2025-02-02'` let the whole of February into the trend, which
ended at 84 deals under a headline of 45.

This reads a compiled template and says, for every filter it enforces, whether
each guard compares that column. One check serves the compile model's rewrite
loop, template validation, every reuse of a cached template or build, and the
serving path, so a template can only be made, reused or served by passing it.

A guard is the comparison a `$marker` takes part in (`col >= $p`, `col IN $p`),
also through a CASE branch, a scalar subquery, or a FROM generator such as
`generate_series($p, $p_end)` joined to the table's rows. Its column side is
traced through CTEs, derived tables, UNION branches, `SELECT *` (with REPLACE,
RENAME and EXCLUDE) and HAVING aliases to the base columns it reads. It passes
when it reads exactly one column, the declared one. On a date filter every
function between that column and the comparison must keep the day a row falls
on, and so must every function around the marker: every bound Dot binds is a
whole day, and for a day-aligned bound `d`, `floor_day(x) >= d` exactly when
`x >= d`, while a month bucket or a time-zone conversion moves rows across it.
MIN or MAX of the column is a cohort ("first order in the period") unless it is
taken per bucket of the column. A whole-period shift of both bounds (a year,
quarter, month or week back) is a prior-period leg. Other filters accept any
expression over the one column, which keeps `EXTRACT(YEAR FROM d) = $year`
behind `uses="year:d"` and `LOWER(region) IN $p`.

Two shapes compare a second column on purpose, and pass when the template also
compares the declared one: a guard ANDed beside a passing guard of the same
marker (partition pruning, an as-of window, a cap on the current week), and a
guard on a separate event column (pipeline by develop date beside bookings by
close date, or a period's end date in an interval containment). A bucket of the
declared column (`created_month`, `event_date` beside `event_timestamp`) is
never a separate event: that is the misfile this check exists for. A UNION
branch that reads only tables other than the lead table maps its own column
into the field, and is held to the bucket rule rather than to the name.

A comparison that only names a row passes beside a passing guard of the same marker:
the WHEN of a CASE in a SELECT list whose every result reads the declared column or the
filter's own marker (`CASE WHEN DATE_TRUNC('week', d) < $p THEN $p ELSE DATE_TRUNC('week',
d) END AS week` labels a partial first week with the period's start). It decides what a row
is called, never whether it counts; inside an aggregate, or with a constant or another
column as a result, it can decide that, and is judged as a guard.

A filter the template never compares fails as well: one only passed along as a
value (a VALUES row, a projection) and one left out altogether. So does a guard
whose rows are matched back to their own table through a bucket of the declared
column (`EXISTS (... x.created_month = d.created_month ...)`), and one ORed with
a guard on another column, which widens what the declared column admits.

A filter is enforced when it is declared on a column (an explicit `column=` or
`uses=`, or a filter named after a column the lead table has, which is when the
compile prompt names one) and a known catalog still has that column. Tree,
identifier and JSON filters have no column to compare. A template that does not
parse fails open: template validation already rejects a real syntax error.
"""

from __future__ import annotations

import hashlib
import re
import uuid
from collections import OrderedDict
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, replace
from threading import Lock
from typing import Any, NamedTuple

from loguru import logger
from sqlglot import exp
from sqlglot.optimizer.scope import Scope, traverse_scope

try:
    from sqlglot.expressions import Expr as _SqlExpr
except ImportError:
    from sqlglot.expressions import Expression as _SqlExpr

from dot_apps.params.model import ParamType
from dot_apps.parser.app_errors import CompileError

_TEMPORAL = frozenset({ParamType.DATE.value, ParamType.DATE_RANGE.value, ParamType.RELATIVE_DATE.value})
_RANGE = frozenset({ParamType.DATE_RANGE.value, ParamType.RELATIVE_DATE.value})
_CHECKED = frozenset(
    {
        ParamType.SELECT.value,
        ParamType.MULTI_SELECT.value,
        ParamType.SEARCHABLE_MULTI_SELECT.value,
        ParamType.TOGGLE.value,
        ParamType.NUMBER.value,
        ParamType.TEXT.value,
        *_TEMPORAL,
    }
)

_PREDICATES = (
    exp.EQ,
    exp.NEQ,
    exp.GT,
    exp.GTE,
    exp.LT,
    exp.LTE,
    exp.In,
    exp.Like,
    exp.ILike,
    exp.NullSafeEQ,
    exp.NullSafeNEQ,
    exp.RegexpLike,
    exp.SimilarTo,
    exp.Between,
    exp.Is,
)
# A date filter picks whole days: on these comparisons both sides must keep the day.
_DAY_PREDICATES = (
    exp.GT,
    exp.GTE,
    exp.LT,
    exp.LTE,
    exp.Between,
    exp.EQ,
    exp.NEQ,
    exp.In,
    exp.NullSafeEQ,
    exp.NullSafeNEQ,
)
# Climbing from a marker to its comparison stops at boolean or clause structure:
# a marker that reaches one of these first is a value, not one side of a guard.
_STRUCTURE = (
    exp.Connector,
    exp.Not,
    exp.Where,
    exp.Having,
    exp.Qualify,
    exp.Select,
    exp.SetOperation,
    exp.Subquery,
    exp.From,
    exp.Join,
    exp.Table,
    exp.Group,
    exp.Order,
    exp.Ordered,
    exp.Limit,
    exp.Offset,
    exp.Window,
    exp.Lambda,
    exp.CTE,
    exp.With,
    exp.Values,
    exp.Lateral,
)
_FROM_SOURCES = (exp.Table, exp.Unnest, exp.Lateral)
_DATE_TYPES = frozenset(
    {
        exp.DataType.Type.DATE,
        exp.DataType.Type.DATE32,
        exp.DataType.Type.DATETIME,
        exp.DataType.Type.DATETIME64,
        exp.DataType.Type.TIMESTAMP,
        exp.DataType.Type.TIMESTAMPTZ,
        exp.DataType.Type.TIMESTAMPLTZ,
        exp.DataType.Type.TIMESTAMPNTZ,
        exp.DataType.Type.TIMESTAMP_S,
        exp.DataType.Type.TIMESTAMP_MS,
        exp.DataType.Type.TIMESTAMP_NS,
    }
)
# Functions sqlglot leaves anonymous that keep the day: Redshift and Oracle TRUNC(ts),
# Snowflake TO_TIMESTAMP_NTZ / TO_DATETIME, Presto from_iso8601_*. One argument only.
_DAY_KEEPING_ANONYMOUS = frozenset(
    {"trunc", "to_timestamp_ntz", "to_datetime", "to_date", "from_iso8601_date", "from_iso8601_timestamp"}
)
# Picking one row's value of the column: a cohort, unless it is picked per bucket of it.
_ONE_ROWS_VALUE = (exp.Min, exp.Max, exp.FirstValue, exp.LastValue, exp.AnyValue)
_SHIFTS = (
    exp.DateAdd,
    exp.DateSub,
    exp.TimestampAdd,
    exp.TimestampSub,
    exp.DatetimeAdd,
    exp.DatetimeSub,
    exp.TsOrDsAdd,
)
_MONTHS_PER = {"year": 12, "years": 12, "yr": 12, "quarter": 3, "quarters": 3, "month": 1, "months": 1, "mon": 1}
_DAYS_PER = {"week": 7, "weeks": 7, "day": 1, "days": 1}
_SENTINEL_PREFIX = "__dot_param_"
# A tree's column is its levels joined with commas; an expression is not a declared column.
_NOT_A_COLUMN = re.compile(r"[,;()]")
# Name words that say how an event is stored, not which event it is (`created_at`,
# `created_date`), and words that say it is a bucket of one (`created_month`).
_REPRESENTATION_WORDS = frozenset(
    {"at", "on", "date", "dt", "day", "time", "timestamp", "ts", "datetime", "utc", "local", "tz"}
)
_BUCKET_WORDS = frozenset(
    {"week", "weekly", "wk", "month", "monthly", "mth", "mon", "quarter", "quarterly", "qtr", "year", "yearly", "yr"}
)


def _words(name: str) -> list[str]:
    spaced = re.sub(r"([a-z0-9])([A-Z])", r"\1_\2", _last_segment_raw(name))
    return [w for w in re.split(r"[^a-z0-9]+", spaced.lower()) if w]


def _is_bucket_of(column: str, declared: str) -> bool:
    """Whether `column` is a bucket or another representation of `declared`, by name.

    `created_month`, `deal_month` (any bucket word) and `created_date` or `event_date`
    beside `created_at` or `event_timestamp` (the same event, stored another way). A
    separate event (`close_date` beside `created_at`, `period_end_date` beside
    `period_start_date`) is not."""
    words = _words(column)
    if any(w in _BUCKET_WORDS for w in words):
        return True
    ignored = _REPRESENTATION_WORDS | _BUCKET_WORDS
    return [w for w in words if w not in ignored] == [w for w in _words(declared) if w not in ignored]


def _unit_name(node: _SqlExpr) -> str:
    unit = node.args.get("unit")
    text = unit.name if isinstance(unit, _SqlExpr) else str(unit or "")
    return text.strip("'\"").lower()


def _unit_is_day(node: _SqlExpr) -> bool:
    return _unit_name(node) == "day" and not node.args.get("zone")


def _format_text(node: _SqlExpr) -> str | None:
    fmt = node.args.get("format")
    if fmt is None:
        return None
    return (fmt.name if isinstance(fmt, _SqlExpr) else str(fmt)).strip("'\"")


def _full_day_format(node: _SqlExpr) -> bool:
    """No format, or one that reads year, month and day and no zone (sqlglot normalises
    every dialect's format to strftime: `TO_DATE(x, 'YYYYMMDD')` is `%Y%m%d`)."""
    text = _format_text(node)
    if text is None:
        return True
    has = set(re.findall(r"%([A-Za-z])", text))
    year = bool(has & {"Y", "y", "G"})
    day = (bool(has & {"d", "e"}) and bool(has & {"m", "b", "B"})) or "j" in has
    return year and day and not has & {"z", "Z"}


def _ordered_day_format(node: _SqlExpr) -> bool:
    """A format whose text sorts as its day does: year, month and day, zero-padded, in that order."""
    text = _format_text(node)
    return text is not None and re.match(r"^%Y[^%]*%m[^%]*%d(?:[^%]*%[HMSf])*[^%]*$", text) is not None


def _keeps_the_day(node: _SqlExpr) -> bool:
    """A wrapper on either side of a date comparison that keeps the day a value falls on."""
    if isinstance(node, exp.Paren):
        return True
    if isinstance(node, (exp.Cast, exp.TryCast)):
        to = node.args.get("to")
        return isinstance(to, exp.DataType) and to.this in _DATE_TYPES
    if isinstance(node, exp.Convert):
        to = node.this
        return isinstance(to, exp.DataType) and to.this in _DATE_TYPES
    if isinstance(node, (exp.Date, exp.Timestamp)):
        return not node.args.get("zone") and not node.expressions
    if isinstance(node, (exp.TsOrDsToDate, exp.TsOrDsToTimestamp, exp.TsOrDsToDatetime, exp.StrToDate, exp.StrToTime)):
        # Parsing text into a date keeps its day when the format reads a whole day.
        return _full_day_format(node) and not node.args.get("zone")
    if isinstance(node, (exp.TimeStrToTime, exp.TimeStrToDate)):
        return True
    if isinstance(node, (exp.DateTrunc, exp.TimestampTrunc, exp.DatetimeTrunc)):
        return _unit_is_day(node)
    if isinstance(node, exp.Extract):
        # BigQuery's EXTRACT(DATE FROM ts) is the day itself.
        return isinstance(node.this, exp.Var) and node.this.name.lower() == "date"
    if isinstance(node, exp.Anonymous):
        return node.name.lower() in _DAY_KEEPING_ANONYMOUS and len(node.expressions) == 1
    return False


def _value_side_keeps_the_day(node: _SqlExpr) -> bool:
    # COALESCE($p, <fallback>) and CASE WHEN $p IS NULL THEN <fallback> ELSE $p END still
    # compare the picked bound when one is picked; formatting the bound as YYYYMMDD text
    # compares a column that stores days that way.
    if isinstance(node, exp.TimeToStr):
        return _ordered_day_format(node)
    return _keeps_the_day(node) or isinstance(node, (exp.Coalesce, exp.Case, exp.If, exp.Unnest))


def _whole_period(months: int, days: int) -> bool:
    if months and not days:
        return True
    return not months and days != 0 and (days % 7 == 0 or abs(days) in (365, 366))


def _shift_of(node: _SqlExpr) -> tuple[int, int] | None:
    """(months, days) when `node` moves its `this` by a fixed amount of time, else None.
    The amount is a literal, so a value that reaches `node` is the one it moves."""

    def amount(value: _SqlExpr | None) -> int | None:
        sign = 1
        while isinstance(value, (exp.Neg, exp.Paren)):
            sign = -sign if isinstance(value, exp.Neg) else sign
            value = value.this
        if isinstance(value, exp.Literal) and re.fullmatch(r"-?\d+", value.name.strip()):
            return sign * int(value.name.strip())
        return None

    def as_shift(n: int | None, unit: str) -> tuple[int, int] | None:
        if n is None:
            return None
        if unit in _MONTHS_PER:
            return n * _MONTHS_PER[unit], 0
        if unit in _DAYS_PER:
            return 0, n * _DAYS_PER[unit]
        return None

    shift: tuple[int, int] | None = None
    if isinstance(node, _SHIFTS):
        shift = as_shift(amount(node.expression), _unit_name(node) or "day")
        negate = isinstance(node, (exp.DateSub, exp.TimestampSub, exp.DatetimeSub))
    elif isinstance(node, exp.AddMonths):
        n = amount(node.expression)
        shift, negate = ((n, 0) if n is not None else None), False
    elif isinstance(node, (exp.Add, exp.Sub)) and isinstance(node.expression, exp.Interval):
        interval = node.expression
        text = interval.this.name.strip() if isinstance(interval.this, exp.Literal) else ""
        unit = _unit_name(interval)
        if not unit:
            match = re.fullmatch(r"(-?\d+)\s*([a-z]+)", text.lower())
            text, unit = (match.group(1), match.group(2)) if match else ("", "")
        shift = as_shift(int(text) if re.fullmatch(r"-?\d+", text) else None, unit)
        negate = isinstance(node, exp.Sub)
    else:
        return None
    if shift is not None and negate:
        shift = (-shift[0], -shift[1])
    return shift


@dataclass(frozen=True)
class FilterVerdict:
    """What one enforced filter's guards in one template compare.

    `status` is "ok" (every guard compares the declared column), "fail", or
    "no_guard" (the filter is only a mode switch, or only bounds a calendar of its
    own, so there is no row to compare). A failure carries `reason`:
      other_column   the guard reads another column, or more than one
      transform      the declared column under a function that moves the day
      bound_moved    the marker under a function that moves the bound
      projected      the filter is only selected as a value (`SELECT $p AS x`)
      not_compared   the filter is only passed along as a value, never compared
      not_threaded   the template never uses the filter at all
    `compared` is what the failing guard compares, as written; `markers` the
    markers whose guards fail (`period`, `period_end`).
    """

    filter: str
    declared: str
    status: str
    reason: str = ""
    compared: str = ""
    markers: tuple[str, ...] = ()


@dataclass(frozen=True)
class _Filter:
    name: str
    type: str
    column: str


def table_column_names(table_doc: Mapping[str, Any] | None) -> list[str]:
    """The catalog column names of a table document, as the compile prompt reads them."""
    return [c["column_name"] for c in (table_doc or {}).get("columns") or [] if c.get("column_name")]


def _last_segment_raw(name: str) -> str:
    return name.strip().strip('`"[]').rsplit(".", 1)[-1].strip('`"[]')


def _last_segment(name: str) -> str:
    return _last_segment_raw(name).lower()


def _param_fields(param: Any, key: str | None) -> tuple[str, str, str]:
    if isinstance(param, Mapping):
        name, ptype, column = param.get("name"), param.get("type"), param.get("column")
    else:
        name, ptype, column = getattr(param, "name", None), getattr(param, "type", None), getattr(param, "column", None)
    return str(name or key or ""), str(ptype or ""), str(column or "")


def enforced_filters(
    params: Mapping[str, Any] | Iterable[Any] | None,
    table_columns: Iterable[str] | None,
) -> list[_Filter]:
    """The filters declared on a column the catalog still has.

    Declared means what `spec._sql_filter_column` reads as declared: an explicit
    `column=` or `uses=`, or a filter named after a column the lead table lists (a
    filter's own name threaded on an unknown catalog may be no column at all). A
    filter whose column a known catalog no longer has is not threaded by a fresh
    compile either, so a lock refactored after a warehouse rename is not held to the
    old name.
    """
    known = frozenset(table_columns) if table_columns is not None else None
    known_lower = frozenset(c.lower() for c in known) if known is not None else None
    out: list[_Filter] = []
    for f in _candidates(params):
        # `_sql_filter_column`'s rule: a filter's own name is a column only when the table lists it.
        # A declared name that is not a plain identifier (`Order Date`) is enforced all the same: the
        # prompt cannot spell it, but it is still the one column the filter is declared on.
        if f.column == f.name and f.column not in (known or ()):
            continue
        if known_lower is not None and f.column.lower() not in known_lower:
            continue
        out.append(f)
    return out


def may_enforce(params: Mapping[str, Any] | Iterable[Any] | None) -> bool:
    """Whether some catalog could make any of `params` enforced: a checked kind with a column."""
    return bool(_candidates(params))


def _candidates(params: Mapping[str, Any] | Iterable[Any] | None) -> list[_Filter]:
    if not params:
        return []
    items = params.items() if isinstance(params, Mapping) else ((None, p) for p in params)
    out: list[_Filter] = []
    seen: set[str] = set()
    for key, param in items:
        name, ptype, column = _param_fields(param, key)
        column = column.strip()
        if not name or name in seen or ptype not in _CHECKED or not column or _NOT_A_COLUMN.search(column):
            continue
        seen.add(name)
        out.append(_Filter(name=name, type=ptype, column=column))
    return out


def _markers_of(filters: list[_Filter]) -> dict[str, _Filter]:
    out: dict[str, _Filter] = {}
    for f in filters:
        out[f.name] = f
        if f.type in _RANGE:
            out.setdefault(f"{f.name}_end", f)
    return out


# ── SQL ───────────────────────────────────────────────────────────────


@dataclass
class _Occurrence:
    """One marker's use. `kind` is "guard" (one side of a comparison of a column),
    "null_check", "mode_switch" (compared to values only, or deciding a CASE branch),
    "spine" (bounds a calendar of its own that no row is joined to), "dynamic" (a
    Looker filter key the author chose), "projected" or "value"."""

    marker: str
    kind: str
    ok: bool = True
    reason: str = ""
    compared: str = ""
    reads: tuple[str, ...] = ()
    # The conjunction the guard sits in (its WHERE, ON or WHEN condition); None when
    # it is ORed with something other than its own null check.
    clause: int | None = None
    # A whole-period shift of the bound, as (months, days) on the bound's side.
    shift: tuple[int, int] | None = None
    # Another column that is a separate event, compared the way a declared one would be.
    separate_event: bool = False
    # The SELECT the comparison filters.
    select: int | None = None
    # Compares a calendar the marker bounds, not the marker itself.
    calendar: bool = False
    # Only decides which of the date's own values a row is labelled with (`_labelling_case`).
    label: bool = False


def _partner(sentinel: exp.Column) -> tuple[str, _SqlExpr | None, _SqlExpr | None, list[_SqlExpr]]:
    """(kind, comparison, the other side, the wrappers around the marker) for one marker.

    kind is "null_check", "projected", "mode_switch" (the marker decides a CASE branch),
    "spine" (inside a FROM generator), "value" (a marker that reaches no comparison:
    LIMIT $n, a VALUES row) or "compared". A CASE result, a scalar subquery and an
    IN subquery are wrappers on the way to the comparison, not the end of it.
    """
    chain: list[_SqlExpr] = []
    current: _SqlExpr = sentinel
    parent = current.parent
    while parent is not None and not isinstance(parent, _PREDICATES):
        if isinstance(parent, (exp.If, exp.Case)):
            if current is parent.this:
                return "mode_switch", None, None, chain  # `CASE WHEN $flag`, `CASE $view WHEN ...`
            chain.append(parent)
            current, parent = parent, parent.parent
            continue
        projection = parent if isinstance(parent, exp.Alias) else current
        select = projection.parent
        if isinstance(select, exp.Select) and any(e is projection for e in select.expressions):
            if _is_scalar_subquery(select) and select.parent is not None:
                # `col >= (SELECT $p)`, `col IN (SELECT ... $p ...)`: the comparison is outside.
                subquery: _SqlExpr = select.parent
                chain.extend(node for node in (parent, select, subquery) if all(node is not c for c in chain))
                current, parent = subquery, subquery.parent
                continue
            return ("projected" if isinstance(parent, exp.Alias) else "value"), None, None, chain
        if isinstance(parent, exp.Alias):
            return "value", None, None, chain
        if isinstance(parent, _STRUCTURE):
            return ("spine" if _generator_source(sentinel) is not None else "value"), None, None, chain
        chain.append(parent)
        current, parent = parent, parent.parent
    if parent is None:
        return "value", None, None, chain
    if isinstance(parent, exp.Is):
        other = parent.expression if current is parent.this else parent.this
        if isinstance(other, exp.Null):
            return "null_check", parent, None, chain
        # `$flag IS TRUE` / `IS FALSE` compares the marker to a value: a mode switch,
        # which the comparison path recognizes by the column-free other side.
        return "compared", parent, other, chain
    if isinstance(parent, (exp.In, exp.Between)):
        if current is parent.this:
            return "value", None, None, chain  # `$p IN (...)`, `$p BETWEEN a AND b`: a mode switch
        return "compared", parent, parent.this, chain
    other = parent.expression if current is parent.this else parent.this
    return "compared", parent, other, chain


def _labelling_case(predicate: _SqlExpr) -> _SqlExpr | None:
    """The CASE (or IF) whose WHEN condition `predicate` is part of, when that CASE is a value
    of a SELECT list; None when its value feeds an aggregate, a window, a comparison or a
    scalar subquery, where it would decide which rows count rather than what a row is called."""
    node = predicate
    while isinstance(node.parent, (exp.Paren, exp.Connector, exp.Not)):
        node = node.parent
    branch = node.parent
    if not isinstance(branch, exp.If) or branch.this is not node:
        return None
    case = branch.parent if isinstance(branch.parent, exp.Case) else branch
    node = case
    while node.parent is not None:
        parent = node.parent
        if isinstance(parent, exp.Select):
            listed = any(e is node for e in parent.expressions)
            return case if listed and not _is_scalar_subquery(parent) else None
        if isinstance(parent, (exp.AggFunc, exp.Not, *_PREDICATES, *_STRUCTURE)):
            return None
        node = parent
    return None


def _branch_values(case: _SqlExpr) -> list[_SqlExpr | None]:
    """What a CASE or IF can return, its missing ELSE as None."""
    if isinstance(case, exp.Case):
        return [branch.args.get("true") for branch in case.args.get("ifs") or []] + [case.args.get("default")]
    return [case.args.get("true"), case.args.get("false")]


def _is_scalar_subquery(select: exp.Select) -> bool:
    subquery = select.parent
    return isinstance(subquery, exp.Subquery) and not isinstance(
        subquery.parent, (exp.From, exp.Join, exp.CTE, exp.With, exp.Lateral, exp.Table, exp.SetOperation)
    )


def _generator_source(node: _SqlExpr) -> _SqlExpr | None:
    """The FROM or JOIN source a marker sits in when that source is a function (a calendar
    such as `generate_series($p, $p_end)`, `UNNEST(GENERATE_DATE_ARRAY(...))`), else None."""
    source = node.find_ancestor(*_FROM_SOURCES)
    while source is not None and not isinstance(source.parent, (exp.From, exp.Join)):
        source = source.find_ancestor(*_FROM_SOURCES)
    if source is None:
        return None
    if isinstance(source, exp.Table) and isinstance(source.this, exp.Identifier):
        return None
    return source


def _generator_names(source: _SqlExpr) -> tuple[str, set[str]]:
    """(the generator's alias, the names its value goes by) in lower case."""
    alias = source.args.get("alias")
    name = (alias.name if isinstance(alias, exp.TableAlias) else source.alias_or_name or "").lower()
    columns = {c.name.lower() for c in (alias.columns if isinstance(alias, exp.TableAlias) else [])}
    if not columns and name:
        columns = {name}  # `generate_series(...) AS day`, `UNNEST(...) AS m`: the alias is the value
    return name, columns


def _is_sentinel(column: exp.Column) -> bool:
    return column.name.lower().startswith(_SENTINEL_PREFIX)


def _read_columns(body: _SqlExpr) -> list[exp.Column]:
    """The columns an expression's value is read from: not a window's PARTITION BY or
    ORDER BY, and not a CASE condition, which only picks which branch is read."""
    found = [c for c in body.find_all(exp.Column) if not _is_sentinel(c) and not isinstance(c.this, exp.Star)]
    read: list[exp.Column] = []
    for column in found:
        node: _SqlExpr = column
        picked_only = False
        while node is not body and node.parent is not None:
            parent = node.parent
            if isinstance(parent, exp.Window) and node is not parent.this:
                picked_only = True
                break
            if isinstance(parent, exp.If) and node is parent.this:
                picked_only = True
                break
            node = parent
        if not picked_only:
            read.append(column)
    # A CASE that reads columns only in its conditions still compares them.
    return read or [c for c in found if not _within_window_spec(c, body)]


def _within_window_spec(column: exp.Column, body: _SqlExpr) -> bool:
    node: _SqlExpr = column
    while node is not body and node.parent is not None:
        if isinstance(node.parent, exp.Window) and node is not node.parent.this:
            return True
        node = node.parent
    return False


class _Read(NamedTuple):
    """A base column a guard reads: its name, the wrappers between it and the guard, and
    whether it comes from a UNION branch that reads only tables other than the lead table
    (that branch's own column for the field)."""

    name: str
    wrappers: list[_SqlExpr]
    foreign: bool = False


def _set_operation_scopes(scope: Scope) -> list[Scope]:
    branches = getattr(scope, "set_operation_scopes", None)
    if branches is None:
        branches = getattr(scope, "union_scopes", ())
    return list(branches)


class _Resolver:
    """Traces a column to the base columns it reads, through CTEs, derived tables and UNIONs."""

    def __init__(self, statements: list[_SqlExpr], lead_table: str) -> None:
        self.lead = _last_segment(lead_table) if lead_table else ""
        self.scope_of: dict[int, Scope] = {}
        for statement in statements:
            try:
                scopes = list(traverse_scope(statement))
            except Exception:
                continue
            for scope in scopes:
                for column in scope.columns:
                    self.scope_of.setdefault(id(column), scope)

    def resolve(self, column: exp.Column, depth: int = 0) -> list[_Read]:
        """The base columns `column` reads; an untraceable column is itself."""
        name = column.name
        if depth > 12:
            return [_Read(name, [])]
        alias = _having_alias(column)
        if alias is not None:
            return self.projection_reads(alias, depth)
        scope = self.scope_of.get(id(column))
        source = self.source(scope, column) if scope is not None else None
        if not isinstance(source, Scope):
            return [_Read(name, [])]
        return self._through(source, name, depth)

    def source(self, scope: Scope | None, column: exp.Column) -> _SqlExpr | Scope | None:
        """The FROM or JOIN source a column is read from, in its scope or an outer one."""
        qualifier = column.table
        while scope is not None:
            # Only what this scope's FROM and JOIN read: a WITH clause defines CTEs it may not select.
            sources = {key: pair[1] for key, pair in scope.selected_sources.items()}
            if qualifier:
                found = sources.get(qualifier)
                if found is None:
                    lowered = {key.lower(): value for key, value in sources.items()}
                    found = lowered.get(qualifier.lower())
                if found is not None:
                    return found
            elif len(sources) == 1:
                return next(iter(sources.values()))
            elif sources:
                # Unqualified in a join: a column the lead table is there to hold stays a name;
                # one that a single derived source projects comes from that source.
                lead = [s for s in sources.values() if isinstance(s, exp.Table) and s.name.lower() == self.lead]
                derived = [s for s in sources.values() if isinstance(s, Scope) and _projects(s, column.name)]
                if len(derived) == 1 and not lead:
                    return derived[0]
                return lead[0] if lead and not derived else None
            scope = scope.parent
        return None

    def projection_reads(self, projection: _SqlExpr, depth: int) -> list[_Read]:
        body = projection.this if isinstance(projection, exp.Alias) else projection
        out: list[_Read] = []
        for column in _read_columns(body):
            wrappers = _wrappers_between(column, body)
            out.extend(
                _Read(read.name, read.wrappers + wrappers, read.foreign) for read in self.resolve(column, depth + 1)
            )
        return out

    def _through(self, scope: Scope, name: str, depth: int) -> list[_Read]:
        expression = scope.expression
        if isinstance(expression, exp.SetOperation):
            out: list[_Read] = []
            for branch in _set_operation_scopes(scope):
                foreign = self._reads_other_tables_only(branch)
                out.extend(
                    _Read(read.name, read.wrappers, read.foreign or foreign)
                    for read in self._through(branch, name, depth + 1)
                )
            return out
        if not isinstance(expression, exp.Select):
            return [_Read(name, [])]
        wanted = name.lower()
        stars: list[_SqlExpr] = []
        for projection in expression.expressions:
            if isinstance(projection, exp.Star) or (
                isinstance(projection, exp.Column) and isinstance(projection.this, exp.Star)
            ):
                stars.append(projection)
            elif projection.alias_or_name.lower() == wanted:
                return self.projection_reads(projection, depth)
        out = []
        for projection in stars:
            out.extend(self._through_star(scope, projection, name, depth))
        return out or [_Read(name, [])]

    def _through_star(self, scope: Scope, projection: _SqlExpr, name: str, depth: int) -> list[_Read]:
        """What `name` reads through `*` / `t.*`, with REPLACE, RENAME and EXCLUDE applied."""
        star = projection if isinstance(projection, exp.Star) else projection.this
        wanted = name.lower()
        for replaced in star.args.get("replace") or []:
            if replaced.alias_or_name.lower() == wanted:
                return self.projection_reads(replaced, depth)
        lookup = name
        for renamed in star.args.get("rename") or []:
            old = renamed.this.name
            if renamed.alias_or_name.lower() == wanted:
                lookup = old
            elif old.lower() == wanted:
                return []  # renamed away: the star no longer has it
        if any(c.name.lower() == lookup.lower() for c in star.args.get("except") or []):
            return []
        qualifier = projection.table.lower() if isinstance(projection, exp.Column) else ""
        out: list[_Read] = []
        for key, (_node, source) in scope.selected_sources.items():
            if qualifier and key.lower() != qualifier:
                continue
            if isinstance(source, Scope):
                out.extend(self._through(source, lookup, depth + 1))
            else:
                out.append(_Read(lookup, []))
        return out

    def _reads_other_tables_only(self, scope: Scope) -> bool:
        """A UNION branch whose rows come only from tables other than the lead table: it maps
        its own column into the field, and the declared column is not one it has."""
        if not self.lead:
            return False
        tables = _base_tables(scope)
        return bool(tables) and self.lead not in tables


def _base_tables(scope: Scope, depth: int = 0) -> set[str]:
    tables: set[str] = set()
    if depth > 12:
        return tables
    if isinstance(scope.expression, exp.SetOperation):
        for branch in _set_operation_scopes(scope):
            tables |= _base_tables(branch, depth + 1)
        return tables
    for _node, source in scope.selected_sources.values():
        if isinstance(source, Scope):
            tables |= _base_tables(source, depth + 1)
        elif isinstance(source, exp.Table) and isinstance(source.this, exp.Identifier):
            tables.add(source.name.lower())
    return tables


def _having_alias(column: exp.Column) -> exp.Alias | None:
    """The SELECT alias an unqualified HAVING or QUALIFY column names, when it is not the column
    itself: `SELECT DATE_TRUNC('month', created_at) AS created_at ... HAVING created_at >= $p`."""
    if column.table:
        return None
    clause = column.find_ancestor(exp.Having, exp.Qualify, exp.Select)
    if not isinstance(clause, (exp.Having, exp.Qualify)) or not isinstance(clause.parent, exp.Select):
        return None
    wanted = column.name.lower()
    for projection in clause.parent.expressions:
        if isinstance(projection, exp.Alias) and projection.alias.lower() == wanted:
            body = projection.this
            if isinstance(body, exp.Column) and body.name.lower() == wanted:
                return None
            return projection
    return None


def _projects(scope: Scope, name: str) -> bool:
    expression = scope.expression
    selects = [expression.left, expression.right] if isinstance(expression, exp.SetOperation) else [expression]
    wanted = name.lower()
    for select in selects:
        if isinstance(select, exp.Select) and any(
            isinstance(p, exp.Star) or p.alias_or_name.lower() == wanted for p in select.expressions
        ):
            return True
    return False


def _wrappers_between(node: _SqlExpr, top: _SqlExpr) -> list[_SqlExpr]:
    """The expressions from `node`'s parent up to and including `top`."""
    wrappers: list[_SqlExpr] = []
    current = node
    while current is not top and current.parent is not None:
        current = current.parent
        wrappers.append(current)
    return wrappers if current is top else []


def _clause_of(predicate: _SqlExpr, sentinels: set[str]) -> int | None:
    """The conjunction a comparison is part of: the WHERE, ON, HAVING or WHEN it is ANDed into.
    None when it is ORed with anything but its own filter's null check, or negated."""
    node = predicate
    while node.parent is not None:
        parent = node.parent
        if isinstance(parent, (exp.Paren, exp.And)):
            node = parent
            continue
        if isinstance(parent, exp.Or):
            other = parent.expression if node is parent.this else parent.this
            while isinstance(other, exp.Paren):
                other = other.this
            if (
                isinstance(other, exp.Is)
                and isinstance(other.this, exp.Column)
                and other.this.name.lower() in sentinels
                and isinstance(other.expression, exp.Null)
            ):
                node = parent
                continue
            return None
        if isinstance(parent, exp.Not):
            return None
        return id(parent)
    return id(node)


def _grouped_by_bucket(aggregate: _SqlExpr, declared: str) -> bool:
    """Whether MIN/MAX (or another one-row pick) of the declared column is taken per bucket
    of it: per `created_month` it is the month's first deal, not a cohort."""
    window = aggregate.parent if isinstance(aggregate.parent, exp.Window) else None
    select = aggregate.find_ancestor(exp.Select)
    if window is not None:
        keys = list(window.args.get("partition_by") or [])
    else:
        group = select.args.get("group") if select is not None else None
        keys = list(group.expressions) if group is not None else []
    for key in keys:
        if isinstance(key, exp.Literal) and key.is_int and select is not None:
            index = int(key.name) - 1
            if 0 <= index < len(select.expressions):
                key = select.expressions[index].unalias()
        for column in key.find_all(exp.Column):
            name = _last_segment(column.name)
            if name != declared and _is_bucket_of(name, declared):
                return True
            if name == declared and any(not _keeps_the_day(w) for w in _wrappers_between(column, key)):
                return True
    return False


def _moves_the_day(wrapper: _SqlExpr, declared: str) -> bool:
    """Whether a function between the declared column and a date comparison moves the day."""
    if _keeps_the_day(wrapper) or isinstance(wrapper, (exp.Window, exp.Case, exp.If, exp.Coalesce)):
        # A CASE or COALESCE returns the column unchanged, through one branch or argument;
        # a second column it reads is a second name, which the guard is judged on already.
        return False
    if isinstance(wrapper, _ONE_ROWS_VALUE):
        return _grouped_by_bucket(wrapper, declared)
    return True


def _sentinel_statements(template: str, connector_type: str) -> tuple[list[_SqlExpr], dict[str, str]] | None:
    """The template parsed with every marker replaced by a sentinel column, and each value
    marker's name by its sentinel; None when it does not parse."""
    from dot_apps.params.rewrite import _DIALECT_MAP, _parse_statements, _scan_markers

    markers = _scan_markers(template, connector_type)
    if not markers:
        return [], {}
    nonce = uuid.uuid4().hex[:8]
    pieces: list[str] = []
    names: dict[str, str] = {}
    cursor = 0
    for index, (match, kind) in enumerate(markers):
        sentinel = f"{_SENTINEL_PREFIX}{index}_{nonce}"
        pieces.append(template[cursor : match.start()])
        pieces.append(sentinel)
        if kind == "param":
            names[sentinel] = match.group(1)
        cursor = match.end()
    pieces.append(template[cursor:])
    parsed = _parse_statements("".join(pieces), _DIALECT_MAP.get(connector_type, "postgres"))
    if parsed is None:
        return None
    return parsed[0], names


class _Judge:
    """Judges the guards of one template's filters."""

    def __init__(self, statements: list[_SqlExpr], names: dict[str, str], connector_type: str, lead: str) -> None:
        self.statements = statements
        self.dialect = _dialect_name(connector_type)
        self.shown = {sentinel: f"${name}" for sentinel, name in names.items()}
        self.lead = lead
        self._resolver: _Resolver | None = None

    @property
    def resolver(self) -> _Resolver:
        if self._resolver is None:
            self._resolver = _Resolver(self.statements, self.lead)
        return self._resolver

    def labels_the_date(self, predicate: _SqlExpr, f: _Filter, sentinels: set[str]) -> bool:
        """Whether `predicate` only decides which of the date's own values a row is labelled
        with: a WHEN of a CASE in a SELECT list whose every result reads the declared column
        or the filter's own marker, and nothing else. A constant result is a flag a later
        SUM can weigh rows by, another column a measure: both can decide whether a row counts."""
        case = _labelling_case(predicate)
        if case is None:
            return False
        declared = _last_segment(f.column)
        for value in _branch_values(case):
            columns = list(value.find_all(exp.Column)) if value is not None else []
            if not columns:
                return False
            for column in columns:
                if column.name.lower() in sentinels:
                    continue
                if {_last_segment(read.name) for read in self.resolver.resolve(column)} != {declared}:
                    return False
        return True

    def sql(self, node: _SqlExpr) -> str:
        """The expression as SQL, with its markers written back as `$name`."""
        try:
            text = node.sql(dialect=self.dialect)
        except Exception:
            text = node.sql()
        for sentinel, marker in self.shown.items():
            text = re.sub(rf'["`\[]?{sentinel}["`\]]?', lambda _m, marker=marker: marker, text, flags=re.IGNORECASE)
        return text

    def guard(
        self,
        marker: str,
        f: _Filter,
        predicate: _SqlExpr,
        other: _SqlExpr,
        chain: list[_SqlExpr],
        clause: int | None,
        *,
        calendar: bool = False,
    ) -> _Occurrence:
        """One comparison of a marker, or of a calendar the marker bounds, with `other`.
        `chain` holds the wrappers between the marker (or the calendar's value) and it."""
        declared = _last_segment(f.column)
        select = predicate.find_ancestor(exp.Select)
        select_id = id(select) if select is not None else None
        columns = _read_columns(other)
        if not columns:
            return _Occurrence(marker, "mode_switch")  # the other side reads no column, only values
        reads: list[_Read] = []
        for column in columns:
            local = [] if column is other else _wrappers_between(column, other)
            reads.extend(
                _Read(read.name, read.wrappers + local, read.foreign) for read in self.resolver.resolve(column)
            )
        # A UNION branch over another table maps its own column into the field: held to
        # keeping the day, and to not being a bucket of the declared column, but not to its name.
        foreign = [read for read in reads if read.foreign]
        if (
            foreign
            and len(foreign) < len(reads)
            and not any(_is_bucket_of(_last_segment(read.name), declared) for read in foreign)
        ):
            reads = [read for read in reads if not read.foreign] + [_Read(f.column, read.wrappers) for read in foreign]
        names = {_last_segment(read.name) for read in reads}
        if not names:
            return _Occurrence(marker, "mode_switch")
        read_names = tuple(sorted(names))
        day_check = f.type in _TEMPORAL and isinstance(predicate, _DAY_PREDICATES)

        moved_column: _SqlExpr | None = None
        moved_bound: _SqlExpr | None = None
        shifts: set[tuple[int, int]] = set()
        first_shift: _SqlExpr | None = None
        if day_check:
            for read in reads:
                # A column moved forward by a period is the bound moved back by it.
                months = days = 0
                for wrapper in read.wrappers:
                    step = None if calendar else _shift_of(wrapper)
                    if step is not None:
                        months, days = months - step[0], days - step[1]
                        first_shift = first_shift or wrapper
                    elif _moves_the_day(wrapper, declared):
                        moved_column = moved_column or wrapper
                        break
                shifts.add((months, days))
            months = days = 0
            for wrapper in chain:
                step = None if calendar else _shift_of(wrapper)
                if step is not None:
                    months, days = months + step[0], days + step[1]
                    first_shift = first_shift or wrapper
                elif not (_keeps_the_day(wrapper) if calendar else _value_side_keeps_the_day(wrapper)):
                    moved_bound = wrapper
                    break
            shifts = {(m + months, d + days) for m, d in shifts} or {(months, days)}

        if names != {declared}:
            others = sorted(names - {declared})
            compared = " and ".join(others) if isinstance(other, exp.Column) else self.sql(other)
            separate = (
                declared not in names
                and not any(_is_bucket_of(o, declared) for o in others)
                and moved_column is None
                and moved_bound is None
                and shifts <= {(0, 0)}
            )
            return _Occurrence(
                marker,
                "guard",
                ok=False,
                reason="other_column",
                compared=compared,
                reads=read_names,
                separate_event=separate,
                clause=clause,
                select=select_id,
            )
        if moved_column is not None:
            compared = self.sql(moved_column)
            return _Occurrence(
                marker,
                "guard",
                ok=False,
                reason="transform",
                compared=compared,
                reads=read_names,
                clause=clause,
                select=select_id,
            )
        if moved_bound is not None:
            compared = self.sql(moved_bound)
            return _Occurrence(
                marker,
                "guard",
                ok=False,
                reason="bound_moved",
                compared=compared,
                reads=read_names,
                clause=clause,
                select=select_id,
            )
        shift = next(iter(shifts)) if len(shifts) == 1 else None
        if shifts <= {(0, 0)} or first_shift is None:
            return _Occurrence(marker, "guard", reads=read_names, clause=clause, select=select_id)
        compared = self.sql(first_shift)
        if shift is None or not _whole_period(*shift):
            return _Occurrence(
                marker,
                "guard",
                ok=False,
                reason="bound_moved",
                compared=compared,
                reads=read_names,
                clause=clause,
                select=select_id,
            )
        return _Occurrence(
            marker, "guard", reads=read_names, shift=shift, compared=compared, clause=clause, select=select_id
        )


def _sql_occurrences(
    template: str, filters: list[_Filter], connector_type: str, lead_table: str
) -> dict[str, list[_Occurrence]] | None:
    parsed = _sentinel_statements(template, connector_type)
    if parsed is None:
        return None
    statements, names = parsed
    by_marker = _markers_of(filters)
    judge = _Judge(statements, names, connector_type, lead_table)
    sentinels_of: dict[str, set[str]] = {}
    for sentinel, marker in names.items():
        f = by_marker.get(marker)
        if f is not None:
            sentinels_of.setdefault(f.name, set()).add(sentinel.lower())
    found: dict[str, list[_Occurrence]] = {f.name: [] for f in filters}
    calendars: dict[int, tuple[_SqlExpr, list[tuple[str, _Filter]]]] = {}
    for statement in statements:
        for node in statement.walk():
            if not isinstance(node, exp.Column):
                continue
            marker = names.get(node.name.lower()) or names.get(node.name)
            f = by_marker.get(marker or "")
            if f is None or marker is None:
                continue
            kind, predicate, other, chain = _partner(node)
            source = _generator_source(node) if kind == "spine" else None
            if source is not None:
                calendars.setdefault(id(source), (source, []))[1].append((marker, f))
                continue
            if kind != "compared" or other is None or predicate is None:
                found[f.name].append(_Occurrence(marker, kind))
                continue
            sentinels = sentinels_of.get(f.name, set())
            occurrence = judge.guard(marker, f, predicate, other, chain, _clause_of(predicate, sentinels))
            if (
                not occurrence.ok
                and f.type in _TEMPORAL
                and occurrence.reads == (_last_segment(f.column),)
                and judge.labels_the_date(predicate, f, sentinels)
            ):
                occurrence = replace(occurrence, label=True)
            found[f.name].append(occurrence)
    for source, uses in calendars.values():
        joined = _calendar_joins(source)
        for marker, f in uses:
            if not joined:
                found[f.name].append(_Occurrence(marker, "spine"))
            for predicate, other, chain in joined:
                clause = _clause_of(predicate, sentinels_of.get(f.name, set()))
                occurrence = judge.guard(marker, f, predicate, other, chain, clause, calendar=True)
                found[f.name].append(replace(occurrence, calendar=True))
    for f in filters:
        _bucket_self_joins(found[f.name], f, judge)
    return found


def _calendar_joins(source: _SqlExpr) -> list[tuple[_SqlExpr, _SqlExpr, list[_SqlExpr]]]:
    """The comparisons that join a FROM generator's values to other rows, as
    (comparison, the other rows' side, the wrappers on the calendar's side). A calendar
    of months joined to `created_month` filters that column, not the declared one."""
    select = source.find_ancestor(exp.Select)
    if select is None:
        return []
    alias, values = _generator_names(source)

    def is_calendar(column: exp.Column) -> bool:
        return column.table.lower() == alias if column.table else column.name.lower() in values

    clauses = [select.args.get("where")] + [join.args.get("on") for join in select.args.get("joins") or []]
    out: list[tuple[_SqlExpr, _SqlExpr, list[_SqlExpr]]] = []
    for clause in clauses:
        if clause is None:
            continue
        for predicate in clause.walk(prune=lambda n: isinstance(n, (exp.Select, exp.Subquery))):
            if isinstance(predicate, exp.Between):
                sides = [predicate.this, predicate.args.get("low"), predicate.args.get("high")]
            elif isinstance(predicate, (exp.EQ, exp.GT, exp.GTE, exp.LT, exp.LTE)):
                sides = [predicate.this, predicate.expression]
            else:
                continue
            for index, side in enumerate(sides):
                columns = list(side.find_all(exp.Column)) if side is not None else []
                own = [c for c in columns if is_calendar(c)]
                if len(own) != 1 or len(columns) != 1:
                    continue
                for other in (s for i, s in enumerate(sides) if i != index and s is not None):
                    other_columns = list(other.find_all(exp.Column))
                    if other_columns and not any(is_calendar(c) for c in other_columns):
                        out.append((predicate, other, _wrappers_between(own[0], side)))
    return out


def _bucket_self_joins(occurrences: list[_Occurrence], f: _Filter, judge: _Judge) -> None:
    """Fail a passing guard whose rows are matched back to their own table through a bucket of
    the declared column (`EXISTS (... x.created_month = d.created_month AND x.created_at >= $p)`):
    every row of a month that has one row in the period is then counted."""
    selects = {o.select for o in occurrences if o.kind == "guard" and o.ok and o.select is not None}
    if not selects:
        return
    declared = _last_segment(f.column)
    for statement in judge.statements:
        for predicate in statement.find_all(exp.EQ):
            select = predicate.find_ancestor(exp.Select)
            if select is None or id(select) not in selects:
                continue
            sides = (predicate.this, predicate.expression)
            left, right = _single_column(sides[0]), _single_column(sides[1])
            if left is None or right is None or left.table.lower() == right.table.lower():
                continue
            columns = (left, right)
            tables = []
            for column in columns:
                scope = judge.resolver.scope_of.get(id(column))
                source = judge.resolver.source(scope, column) if scope is not None else None
                tables.append(_last_segment(source.name) if isinstance(source, exp.Table) else None)
            if tables[0] is None or tables[0] != tables[1]:
                continue
            bucket = None
            for column, side in zip(columns, sides, strict=True):
                name = _last_segment(column.name)
                if name != declared and _is_bucket_of(name, declared):
                    bucket = column.name
                elif name == declared and any(not _keeps_the_day(w) for w in _wrappers_between(column, side)):
                    bucket = judge.sql(side)
            if bucket is None:
                continue
            for index, occurrence in enumerate(occurrences):
                if occurrence.kind == "guard" and occurrence.ok and occurrence.select == id(select):
                    occurrences[index] = replace(occurrence, ok=False, reason="other_column", compared=bucket)


def _single_column(side: _SqlExpr) -> exp.Column | None:
    columns = [c for c in side.find_all(exp.Column) if not _is_sentinel(c)]
    return columns[0] if len(columns) == 1 and columns[0].table else None


def _dialect_name(connector_type: str) -> str:
    from dot_apps.params.rewrite import _DIALECT_MAP

    return _DIALECT_MAP.get(connector_type, "postgres")


def _sql_markers_present(template: str, connector_type: str) -> set[str]:
    from dot_apps.params.rewrite import _scan_markers

    return {match.group(1) for match, kind in _scan_markers(template, connector_type) if kind == "param"}


# ── Looker and Malloy ─────────────────────────────────────────────────


def _same_field(field: str, declared: str) -> bool:
    a = field.strip().replace("`", "").lower()
    b = declared.strip().replace("`", "").lower()
    if "." in a and "." in b:
        return a == b
    return a.rsplit(".", 1)[-1] == b.rsplit(".", 1)[-1]


def _looker_occurrences(template: str, filters: list[_Filter]) -> dict[str, list[_Occurrence]] | None:
    from dot_apps.params.looker_syntax import is_looker_field_reference
    from dot_apps.params.rewrite import _looker_filter_regions, _parse_looker_dict

    by_marker = _markers_of(filters)
    found: dict[str, list[_Occurrence]] = {f.name: [] for f in filters}
    try:
        regions = _looker_filter_regions(template)
    except Exception:
        return None
    for start, end in regions:
        for entry in _parse_looker_dict(template[start:end]) or []:
            key_parts = entry.get("key_parts") or []
            value_parts = entry.get("value_parts") or []
            if len(value_parts) != 1 or "marker" not in value_parts[0]:
                continue
            marker = value_parts[0]["marker"]
            f = by_marker.get(marker)
            if f is None:
                continue
            if not (len(key_parts) == 1 and "text" in key_parts[0] and is_looker_field_reference(key_parts[0]["text"])):
                found[f.name].append(_Occurrence(marker, "dynamic"))  # a dynamic `$[x]` key is the author's choice
                continue
            key = key_parts[0]["text"]
            ok = _same_field(key, f.column)
            found[f.name].append(_Occurrence(marker, "guard", ok=ok, reason="" if ok else "other_column", compared=key))
    return found


_MALLOY_FIELD = r"(?:`[^`\r\n]+`|[A-Za-z_][A-Za-z0-9_]*)(?:\.(?:`[^`\r\n]+`|[A-Za-z_][A-Za-z0-9_]*))*"


def _malloy_occurrences(template: str, filters: list[_Filter]) -> dict[str, list[_Occurrence]] | None:
    from dot_apps.params.adapters.malloy import executable_text

    try:
        code = executable_text(template)
    except Exception:
        return None
    found: dict[str, list[_Occurrence]] = {f.name: [] for f in filters}
    for marker, f in _markers_of(filters).items():
        guard = re.compile(
            rf"\(\s*\${re.escape(marker)}\s+is\s+null\s+or\s+(?P<field>{_MALLOY_FIELD})\s*"
            rf"(?:!=|<=|>=|!~|=|<|>|\?|~)\s*\${re.escape(marker)}(?![A-Za-z0-9_])\s*\)",
            re.IGNORECASE,
        )
        for match in guard.finditer(code):
            field = match.group("field").replace("`", "")
            ok = _same_field(field, f.column)
            found[f.name].append(
                _Occurrence(marker, "guard", ok=ok, reason="" if ok else "other_column", compared=field)
            )
    return found


def _dsl_markers_present(template: str, filters: list[_Filter]) -> set[str]:
    return {marker for marker in _markers_of(filters) if re.search(rf"\${re.escape(marker)}(?![A-Za-z0-9_])", template)}


# ── Verdicts ──────────────────────────────────────────────────────────


_MEMO: OrderedDict[tuple, tuple[FilterVerdict, ...] | None] = OrderedDict()
_MEMO_MAX = 2048
_MEMO_LOCK = Lock()


def check_guards(
    template: str,
    params: Mapping[str, Any] | Iterable[Any] | None,
    connector_type: str | None,
    table_columns: Iterable[str] | None,
    *,
    lead_table: str = "",
) -> tuple[FilterVerdict, ...] | None:
    """One verdict per enforced filter, or None when the template does not parse.

    `params` are the threaded filters (`{name, type, column}` dicts, CanonicalParams,
    or a name→param mapping), `table_columns` the lead table's catalog columns (None
    when unknown). Pure in its inputs, so verdicts are memoized.
    """
    connector = (connector_type or "").lower()
    filters = enforced_filters(params, table_columns)
    if not filters or not template:
        return ()
    key = (
        hashlib.sha256(template.encode("utf-8", errors="replace")).hexdigest(),
        connector,
        tuple((f.name, f.type, f.column) for f in filters),
        _last_segment(lead_table) if lead_table else "",
    )
    with _MEMO_LOCK:
        if key in _MEMO:
            _MEMO.move_to_end(key)
            return _MEMO[key]
    verdicts = _check(template, filters, connector, lead_table)
    with _MEMO_LOCK:
        _MEMO[key] = verdicts
        while len(_MEMO) > _MEMO_MAX:
            _MEMO.popitem(last=False)
    return verdicts


def _check(template: str, filters: list[_Filter], connector: str, lead_table: str) -> tuple[FilterVerdict, ...] | None:
    try:
        if connector == "looker":
            found = _looker_occurrences(template, filters)
            present = _dsl_markers_present(template, filters)
        elif connector == "malloy":
            found = _malloy_occurrences(template, filters)
            present = _dsl_markers_present(template, filters)
        else:
            found = _sql_occurrences(template, filters, connector, lead_table)
            present = _sql_markers_present(template, connector)
    except Exception as exc:  # a checker bug must never fail a build or a card
        logger.warning(f"[APP_GUARD] event=check_error lead_table={lead_table} error={type(exc).__name__}: {exc}")
        return None
    if found is None:
        logger.info(f"[APP_GUARD] event=unparsed connector={connector or 'unknown'} lead_table={lead_table}")
        return None
    markers = _markers_of(filters)
    return tuple(_verdict(f, found.get(f.name) or [], {m for m in present if markers.get(m) is f}) for f in filters)


def _verdict(f: _Filter, occurrences: list[_Occurrence], present: set[str]) -> FilterVerdict:
    guards = [o for o in occurrences if o.kind == "guard"]
    passing = [o for o in guards if o.ok]
    failing = [o for o in guards if not o.ok]
    # A whole-period shift is a prior-period leg when it moves both bounds the template
    # compares the same way; moving one bound only widens or narrows the period.
    guarded = {o.marker for o in guards}
    for shifted in [o for o in passing if o.shift]:
        legs = {o.marker for o in passing if o.shift == shifted.shift}
        if f.type in _RANGE and legs != guarded:
            passing.remove(shifted)
            failing.append(replace(shifted, ok=False, reason="bound_moved", shift=None))
    remaining = [o for o in failing if not _excused(o, passing)]
    if remaining:
        first = remaining[0]
        markers = tuple(dict.fromkeys(o.marker for o in remaining))
        return FilterVerdict(f.name, f.column, "fail", first.reason, first.compared, markers)
    if guards:
        return FilterVerdict(f.name, f.column, "ok")
    if any(o.kind == "projected" for o in occurrences):
        projected = tuple(dict.fromkeys(o.marker for o in occurrences if o.kind == "projected"))
        return FilterVerdict(f.name, f.column, "fail", "projected", "", projected)
    if any(o.kind in ("mode_switch", "spine", "dynamic") for o in occurrences):
        return FilterVerdict(f.name, f.column, "no_guard")
    if not present and not occurrences:
        return FilterVerdict(f.name, f.column, "fail", "not_threaded", "", (f.name,))
    values = tuple(dict.fromkeys(o.marker for o in occurrences)) or tuple(sorted(present))
    return FilterVerdict(f.name, f.column, "fail", "not_compared", "", values)


def _excused(guard: _Occurrence, passing: list[_Occurrence]) -> bool:
    """A failing guard the template means: ANDed beside a passing guard of the same marker
    (it can only narrow what the declared column admits), or a separate event column in a
    template that compares the declared column too. Never one ORed into a wider set. A
    label decides no row, so it stands beside any passing guard of its marker."""
    if guard.label:
        return any(p.marker == guard.marker and not p.calendar for p in passing)
    if guard.clause is None or guard.calendar:
        return False  # a calendar joined to rows is the bound itself, so nothing beside it narrows it
    if any(p.clause == guard.clause and p.marker == guard.marker and not p.calendar for p in passing):
        return True
    return guard.separate_event and bool(passing)


def failing_filters(
    template: str,
    params: Mapping[str, Any] | Iterable[Any] | None,
    connector_type: str | None,
    table_columns: Iterable[str] | None,
    *,
    lead_table: str = "",
) -> list[FilterVerdict]:
    """The enforced filters whose guards in `template` compare another column."""
    verdicts = check_guards(template, params, connector_type, table_columns, lead_table=lead_table) or ()
    return [v for v in verdicts if v.status == "fail"]


def compared_columns(
    template: str, filters: Mapping[str, str], connector_type: str | None, *, lead_table: str = ""
) -> dict[str, set[str]] | None:
    """The base columns (lower case) each named filter's guards compare in a SQL template,
    for SQL an author wrote, where no column is declared to check against; None when it does
    not parse. `filters` maps each filter name to its type, so a range's `$name_end` counts."""
    candidates = [_Filter(name=name, type=ptype, column="") for name, ptype in filters.items()]
    if not candidates or not template:
        return {}
    try:
        found = _sql_occurrences(template, candidates, (connector_type or "").lower(), lead_table)
    except Exception as exc:
        logger.warning(f"[APP_GUARD] event=check_error lead_table={lead_table} error={type(exc).__name__}: {exc}")
        return None
    if found is None:
        return None
    return {
        name: {column for o in occurrences if o.kind == "guard" for column in o.reads}
        for name, occurrences in found.items()
    }


def guard_column_errors(
    template: str,
    params: Mapping[str, Any] | Iterable[Any] | None,
    connector_type: str | None,
    table_columns: Iterable[str] | None,
    *,
    query_name: str | None,
    lead_table: str = "",
) -> list[CompileError]:
    """A `filter_column` CompileError per enforced filter whose guards compare another column."""
    errors: list[CompileError] = []
    for verdict in failing_filters(template, params, connector_type, table_columns, lead_table=lead_table):
        errors.append(_compile_error(verdict, query_name, lead_table))
    return errors


def _compile_error(verdict: FilterVerdict, query_name: str | None, lead_table: str) -> CompileError:
    name, declared = verdict.filter, verdict.declared
    query = f"Query '{query_name}'" if query_name else "This query"
    compared = verdict.compared
    if verdict.reason == "projected":
        detail = (
            f"{query} only selects the {name} filter as a value (SELECT ${name} AS ...), so it never filters "
            f"{declared} and this card disagrees with every card that does."
        )
    elif verdict.reason == "not_compared":
        detail = (
            f"{query} only passes the {name} filter along as a value and never compares {declared} to it, so "
            "this card disagrees with every card that does."
        )
    elif verdict.reason == "not_threaded":
        detail = (
            f"{query} never applies the {name} filter, so this card ignores it while every card that filters "
            f"{declared} applies it."
        )
    elif verdict.reason == "bound_moved":
        detail = (
            f"{query} compares {declared} to {compared} instead of the {name} filter's own bound, so this "
            f"card disagrees with every card that filters {declared}."
        )
    else:
        detail = (
            f"{query} compares the {name} filter to {compared}, but the filter is declared on {declared}, so this "
            f"card disagrees with every card that filters {declared}."
        )
    rebind = (
        f'If this query should filter another column, declare it with uses="{name}:<column>": a real column of '
        "its lead table, with the same rebind on a KPI and its trend. Never point uses= at a coarser bucket of "
        "the declared column."
    )
    if verdict.reason in ("projected", "not_compared", "not_threaded"):
        hint = (
            f"Rebuild the app so this query compares {declared} to the {name} filter where its rows are read; "
            f'if it should not follow the filter at all, add skips="{name}" to the query. {rebind}'
        )
    else:
        shown = compared if verdict.reason == "other_column" and "(" not in compared else declared
        hint = (
            f"Describe what the query shows without naming {shown} as its filter column "
            f'(say "per month of {declared}"); the rebuild then compiles the filter on {declared}. {rebind}'
        )
    return CompileError(
        kind="filter_column",
        query_name=query_name,
        detail=detail,
        hint=hint,
        context={
            "filter": name,
            "declared": declared,
            "compared": compared,
            "reason": verdict.reason,
            "markers": list(verdict.markers),
            "lead_table": lead_table,
        },
    )


__all__ = [
    "FilterVerdict",
    "check_guards",
    "compared_columns",
    "enforced_filters",
    "failing_filters",
    "guard_column_errors",
    "may_enforce",
    "table_column_names",
]
