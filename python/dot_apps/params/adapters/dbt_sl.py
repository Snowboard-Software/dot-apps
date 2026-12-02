"""dbt Semantic Layer adapter: param substitution for dbt SL GraphQL queries.

Template shape (parsed dict — lines up with the MetricFlow query JSON that
the dbt Cloud SL API expects):

    {
      "metrics": ["$[metric]"],
      "group_by": ["metric_time__month", "$[dim]"],
      "where": [
        "{{ Dimension('orders__status') }} = '$status'"
      ],
      "order_by": ["-metric_time__month"],
      "limit": 5000
    }

Substitution rules:
- `metrics`, `group_by`, `order_by` entries: allow bare `"$[name]"` as an
  identifier substitution. The value must be a valid metric / dimension name
  — we apply the shared identifier validator (dotted names permitted, no
  SQL metacharacters).
- `where` entries: each string may contain `$name` markers that are replaced
  with a SQL literal using the same escaping rules as the SQL adapter. The
  `{{ Dimension('...') }}` / `{{ TimeDimension('...') }}` Jinja syntax is
  preserved verbatim (it's untouched text around the `$name` markers).
- NULL value in a `where` entry: the entry is dropped from the list so dbt
  SL interprets the query as unfiltered on that dimension.
- `$[name]` requires identifier-typed params. `$json(...)` is not meaningful
  for dbt SL and is rejected.
"""

from __future__ import annotations

import copy
import re
from typing import Any

from dot_apps.params.model import (
    CanonicalParam,
    ParamResolutionError,
    ParamType,
    is_valid_identifier,
)

_IDENTIFIER_RE = re.compile(r"^\$\[([a-zA-Z_][a-zA-Z0-9_]*)\]$")
_ANY_IDENTIFIER_RE = re.compile(r"\$\[[a-zA-Z_][a-zA-Z0-9_]*\]")
_PARAM_IN_STRING_RE = re.compile(r"\$(?!\[|json\()([a-zA-Z_][a-zA-Z0-9_]*)")
_JSON_MARKER_RE = re.compile(r"\$json\(([a-zA-Z_][a-zA-Z0-9_]*)\)")


def _resolve_identifier(
    name: str,
    params: dict[str, CanonicalParam],
    values: dict[str, Any],
) -> str:
    pdef = params.get(name)
    if pdef is None:
        raise ParamResolutionError(f"$[{name}] references an unknown param in the dbt SL template.")
    if pdef.type != ParamType.IDENTIFIER.value:
        raise ParamResolutionError(f"$[{name}] requires type=identifier, but {name!r} has type={pdef.type!r}.")
    value = values.get(name, pdef.default)
    if value is None:
        raise ParamResolutionError(f"$[{name}] has no value and no default in dbt SL template.")
    sval = str(value)
    if not is_valid_identifier(sval):
        raise ParamResolutionError(f"$[{name}] value {sval!r} is not a valid dbt SL metric/dim name.")
    return sval


def _escape_dbt_literal(value: Any) -> str:
    """Escape a value as a dbt SL / SQL literal.

    Same rules as the SQL adapter: single-quote doubling for strings,
    TRUE/FALSE for booleans, NULL for None.
    """
    if value is None:
        return "NULL"
    if isinstance(value, bool):
        return "TRUE" if value else "FALSE"
    if isinstance(value, (int, float)):
        return str(value)
    safe = str(value).replace("'", "''")
    return f"'{safe}'"


def _substitute_where_entry(
    entry: str,
    params: dict[str, CanonicalParam],
    values: dict[str, Any],
) -> str | None:
    """Replace `$name` markers in a `where` entry. None → drop the entry."""
    if _JSON_MARKER_RE.search(entry):
        raise ParamResolutionError("$json(...) markers are not supported in dbt SL templates.")
    if _ANY_IDENTIFIER_RE.search(entry):
        raise ParamResolutionError(
            "$[name] identifier syntax is only valid in dbt SL metrics/dims "
            "/ order_by lists, not inside a `where` clause."
        )

    # Any param references in the entry that resolve to None → drop the entry.
    params_referenced = _PARAM_IN_STRING_RE.findall(entry)
    for name in params_referenced:
        if name not in params and name not in values:
            continue
        value = values.get(name, (params.get(name) or CanonicalParam()).default)
        if value is None:
            return None

    def _replace(match: re.Match[str]) -> str:
        name = match.group(1)
        pdef = params.get(name)
        value = values.get(name, pdef.default if pdef else None)
        # Lists don't round-trip into a scalar where clause — expand with IN.
        # dbt SL authors typically template the IN list explicitly so this is
        # rare; we just stringify.
        if isinstance(value, list):
            if not value:
                return "NULL"
            return ", ".join(_escape_dbt_literal(v) for v in value)
        return _escape_dbt_literal(value)

    return _PARAM_IN_STRING_RE.sub(_replace, entry)


def _substitute_field_ref(
    ref: str,
    params: dict[str, CanonicalParam],
    values: dict[str, Any],
) -> str:
    """A `metrics` / `group_by` / `order_by` entry.

    Strips an optional leading `-` (used by dbt SL for descending sort) and
    re-applies it after identifier substitution.
    """
    stripped = ref.strip()
    prefix = ""
    if stripped.startswith("-"):
        prefix = "-"
        stripped = stripped[1:].lstrip()
    m = _IDENTIFIER_RE.match(stripped)
    if m:
        return prefix + _resolve_identifier(m.group(1), params, values)
    return ref


def insert_params(
    template: dict[str, Any],
    params: dict[str, CanonicalParam],
    values: dict[str, Any],
    connection: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Render a dbt SL GraphQL-ready query dict with params substituted."""
    del connection
    result = copy.deepcopy(template)

    for key in ("metrics", "group_by", "order_by"):
        seq = result.get(key)
        if isinstance(seq, list):
            result[key] = [_substitute_field_ref(x, params, values) for x in seq]

    where = result.get("where")
    if isinstance(where, list):
        new_where: list[str] = []
        for entry in where:
            if not isinstance(entry, str):
                new_where.append(entry)
                continue
            rendered = _substitute_where_entry(entry, params, values)
            if rendered is None:
                continue  # drop NULL-valued where clauses
            new_where.append(rendered)
        result["where"] = new_where

    return result


__all__ = ["insert_params"]
