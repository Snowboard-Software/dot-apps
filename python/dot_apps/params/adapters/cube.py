"""Cube adapter: binds app filter values into a Cube query JSON template.

Template shape (what `app.params.spec` asks the compile writer for):

    {
      "measures": ["$[measure]"],
      "dimensions": ["orders.status"],
      "timeDimensions": [{
        "dimension": "orders.createdAt",
        "dateRange": "$period",
        "granularity": "month"
      }],
      "filters": [
        {"member": "orders.status", "operator": "equals", "values": ["$status"]}
      ]
    }

Substitution rules:
- `measures`, `dimensions`, `segments`: `"$[name]"` identifier substitution.
- `timeDimensions[*].dateRange`: `"$period"`. A `date_range` value (or a
  `relative_date` custom range) expands to `[start, end]`, both included, an
  open side bounded by a date no data reaches. A `relative_date` preset maps
  to Cube's own phrase (e.g. `"last 30 days"`, `"this month"`). NULL drops the
  `dateRange` key from that time-dimension entry.
- `filters[*].values`: `["$name"]` (or the bare string `"$name"`) resolves to
  a Cube `values` list; a multi-select binds every picked value. NULL drops
  the entire filter object (Cube's "no filter" semantics), also inside an
  `and`/`or` group, which is dropped once nothing is left in it.
- A `$name` that names no declared param is a literal and stays as written.
- `$json(name)` is not meaningful for Cube and is rejected.
"""

from __future__ import annotations

import copy
import json
import re
from collections.abc import Callable, Mapping
from typing import Any

from dot_apps.params.model import (
    CanonicalParam,
    ParamResolutionError,
    ParamType,
    is_valid_identifier,
)
from dot_apps.params.rewrite import normalize_relative_date_preset, referenced_param_names

_IDENTIFIER_RE = re.compile(r"^\$\[([a-zA-Z_][a-zA-Z0-9_]*)\]$")
_BARE_PARAM_RE = re.compile(r"^\$([a-zA-Z_][a-zA-Z0-9_]*)$")
_JSON_MARKER_RE = re.compile(r"^\$json\(([a-zA-Z_][a-zA-Z0-9_]*)\)$")
_HELPER_MARKER_RE = re.compile(r"^\$([a-zA-Z_][a-zA-Z0-9_]*)\(([a-zA-Z_][a-zA-Z0-9_]*)\)$")
_ISO_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}([ T].*)?$")

# Cube's dateRange always takes two dates: an open side of a range gets one no data reaches.
_EARLIEST = "1900-01-01"
_EARLIEST_FALLBACK = "0001-01-01"
_LATEST = "9999-12-31"


_RELATIVE_DATE_TO_CUBE: dict[str, str] = {
    "today": "today",
    "yesterday": "yesterday",
    "last_7_days": "last 7 days",
    "last_30_days": "last 30 days",
    "last_90_days": "last 90 days",
    "last_3_months": "last 3 months",
    "last_6_months": "last 6 months",
    "last_12_months": "last 12 months",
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


def _resolve_identifier(
    name: str,
    params: Mapping[str, CanonicalParam],
    values: dict[str, Any],
) -> str:
    pdef = params.get(name)
    if pdef is None:
        raise ParamResolutionError(f"$[{name}] references an unknown param in the Cube template.")
    if pdef.type != ParamType.IDENTIFIER.value:
        raise ParamResolutionError(f"$[{name}] requires type=identifier, but {name!r} has type={pdef.type!r}.")
    value = values.get(name, pdef.default)
    if value is None:
        raise ParamResolutionError(f"$[{name}] has no value and no default in Cube template.")
    sval = str(value)
    if not is_valid_identifier(sval):
        raise ParamResolutionError(f"$[{name}] value {sval!r} is not a valid Cube member name.")
    return sval


def _substitute_identifier_entry(
    ref: Any,
    params: Mapping[str, CanonicalParam],
    values: dict[str, Any],
) -> Any:
    if not isinstance(ref, str):
        return ref
    m = _IDENTIFIER_RE.match(ref.strip())
    if m:
        return _resolve_identifier(m.group(1), params, values)
    return ref


def _reject_unsupported_marker(item: Any, params: Mapping[str, CanonicalParam]) -> None:
    if not isinstance(item, str):
        return
    stripped = item.strip()
    if _JSON_MARKER_RE.match(stripped):
        raise ParamResolutionError("$json(...) markers are not supported in Cube templates.")
    helper_match = _HELPER_MARKER_RE.match(stripped)
    if helper_match and helper_match.group(2) in params:
        raise ParamResolutionError(f"${helper_match.group(1)}(...) markers are not supported in Cube templates.")


def _marker_param(marker: Any, params: Mapping[str, CanonicalParam]) -> str | None:
    """The declared param a `"$name"` (or `["$name"]`) value stands for, or None for a literal."""
    if isinstance(marker, list):
        for item in marker:
            _reject_unsupported_marker(item, params)
    else:
        _reject_unsupported_marker(marker, params)
    name = _marker_name(marker)
    return name if name in params else None


def _range_dates(value: Any) -> list[str] | None:
    """`[start, end]` for a picked range ({start, end}, "start..end" or a start date), or None."""
    if isinstance(value, dict):
        start, end = value.get("start"), value.get("end")
    elif isinstance(value, (list, tuple)) and len(value) == 2:
        start, end = value
    elif isinstance(value, str) and ".." in value:
        start, _, end = (part.strip() for part in value.partition(".."))
    else:
        start, end = value, None
    if not start and not end:
        return None
    end_str = str(end) if end else _LATEST
    if start:
        start_str = str(start)
    else:
        start_str = _EARLIEST_FALLBACK if end_str < _EARLIEST else _EARLIEST
        if start_str > end_str:
            start_str = end_str
    return [start_str, end_str]


def _render_date_range(name: str, pdef: CanonicalParam, value: Any) -> Any:
    """The Cube dateRange for a bound value; None drops the key."""
    if value is None:
        return None
    if pdef.type == ParamType.RELATIVE_DATE.value and isinstance(value, str) and ".." not in value:
        preset = normalize_relative_date_preset(value)
        if preset is not None:
            return _RELATIVE_DATE_TO_CUBE[preset]
        if not _ISO_DATE_RE.match(value.strip()):
            raise ParamResolutionError(f"${name}: {value!r} is not a relative-date preset or a date (YYYY-MM-DD).")
    return _range_dates(value)


def _render_filter_values(value: Any) -> Any:
    """The Cube `values` list for a bound value; None drops the filter."""
    if value is None:
        return None
    if isinstance(value, (list, tuple, set)):
        cleaned = [v for v in value if v is not None and v != ""]
        return cleaned or None
    # Cube always wants a list for `values`.
    return [value]


def _bind_filters(
    filters: list[Any],
    params: Mapping[str, CanonicalParam],
    values: dict[str, Any],
    bound: list[Any],
) -> list[Any]:
    """`filters` with every marker bound; a filter whose value is unset is left out (Cube's "no
    filter"), and so is an `and`/`or` group left with nothing in it."""
    result = []
    for filt in filters:
        if not isinstance(filt, dict):
            result.append(filt)
            continue
        new_filt = dict(filt)
        group = next((key for key in ("and", "or") if isinstance(new_filt.get(key), list)), None)
        if group is not None:
            new_filt[group] = _bind_filters(new_filt[group], params, values, bound)
            if new_filt[group]:
                result.append(new_filt)
            continue
        if "member" in new_filt:
            new_filt["member"] = _substitute_identifier_entry(new_filt["member"], params, values)
        name = _marker_param(new_filt.get("values"), params)
        if name is not None:
            rendered = _render_filter_values(values.get(name, params[name].default))
            if rendered is None:
                continue  # drop the entire filter
            bound.append(rendered)
            new_filt["values"] = rendered
        result.append(new_filt)
    return result


def _bind(
    template: dict[str, Any],
    params: Mapping[str, CanonicalParam],
    values: dict[str, Any],
) -> tuple[dict[str, Any], list[Any]]:
    result = copy.deepcopy(template)
    bound: list[Any] = []

    # Identifier-substituted top-level lists
    for key in ("measures", "dimensions", "segments"):
        seq = result.get(key)
        if isinstance(seq, list):
            result[key] = [_substitute_identifier_entry(x, params, values) for x in seq]

    # Time dimensions: render dateRange (or snake_case date_range) markers
    time_dims = result.get("timeDimensions")
    if isinstance(time_dims, list):
        new_time_dims = []
        for td in time_dims:
            if not isinstance(td, dict):
                new_time_dims.append(td)
                continue
            new_td = dict(td)
            if "dimension" in new_td:
                new_td["dimension"] = _substitute_identifier_entry(new_td["dimension"], params, values)
            if "dateRange" not in new_td and "date_range" in new_td:
                new_td["dateRange"] = new_td.pop("date_range")
            name = _marker_param(new_td.get("dateRange"), params)
            if name is not None:
                rendered = _render_date_range(name, params[name], values.get(name, params[name].default))
                if rendered is None:
                    new_td.pop("dateRange", None)
                else:
                    bound.append(rendered)
                    new_td["dateRange"] = rendered
            new_time_dims.append(new_td)
        result["timeDimensions"] = new_time_dims

    # Filters: render values markers; drop NULL filter objects
    filters = result.get("filters")
    if isinstance(filters, list):
        result["filters"] = _bind_filters(filters, params, values, bound)

    return result, bound


_query_normalizer: Callable[[str], dict[str, Any]] | None = None
_body_normalizer: Callable[[dict[str, Any]], dict[str, Any]] | None = None


def set_query_normalizer(
    normalizer: Callable[[str], dict[str, Any]] | None,
    *,
    body_normalizer: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
) -> None:
    """Register optional host-provided Cube query parser/normalizer hooks.

    - ``normalizer(text)`` parses raw query text (e.g. ``cube_query(...)`` or
      JSON5) into a Cube query dict before ``$[identifier]`` substitution.
    - ``body_normalizer(body)`` normalizes the dict after ``$[identifier]``
      substitution and before ``$param`` value binding.
    """
    global _query_normalizer, _body_normalizer
    _query_normalizer = normalizer
    _body_normalizer = body_normalizer


def render(
    text: str,
    params: Mapping[str, CanonicalParam],
    values: dict[str, Any],
    *,
    query_normalizer: Callable[[str], dict[str, Any]] | None = None,
    body_normalizer: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
) -> tuple[str, list[Any]]:
    """Bind a Cube app template as stored (the writer's JSON text) into the query to run, with the
    values it bound.

    Unwraps an outer `{"query": {...}}` envelope if present. Text without a declared param marker
    (a legacy `cube_query(...)` query, an options query) is returned as written.

    Host integrations (e.g. Dot Cloud) may supply ``query_normalizer`` / ``body_normalizer``
    either per-call or via ``set_query_normalizer`` to plug in legacy ``cube_query(...)``
    parsing and Cube query normalization.
    """
    if not referenced_param_names(text) & set(params):
        return text, []
    q_norm = query_normalizer if query_normalizer is not None else _query_normalizer
    b_norm = body_normalizer if body_normalizer is not None else _body_normalizer
    if q_norm is not None:
        parsed = q_norm(text)
    else:
        try:
            parsed = json.loads(text)
        except (json.JSONDecodeError, TypeError) as error:
            raise ParamResolutionError(f"A Cube app query with filters must be Cube query JSON: {error}") from None
    if not isinstance(parsed, dict):
        raise ParamResolutionError("A Cube app query with filters must be a JSON object.")
    if set(parsed.keys()) == {"query"}:
        inner = parsed["query"]
        if not isinstance(inner, dict):
            raise ParamResolutionError("A Cube app query with filters must be a JSON object.")
        body: dict[str, Any] = inner
    else:
        body = parsed
    named = {key: value for key, value in values.items() if key in params}
    bound_body = _bind_identifiers(body, params, named)
    if b_norm is not None:
        bound_body = b_norm(bound_body)
        if not isinstance(bound_body, dict):
            raise ParamResolutionError("A Cube app query with filters must be a JSON object.")
    result, bound = _bind(bound_body, params, named)
    return json.dumps(result), bound


def marker_places(body: dict[str, Any]) -> list[tuple[str, str, Any]]:
    """Each value marker a template body binds, as (param name, "values" or "dateRange", the member
    it stands on), filters inside `and`/`or` groups included."""
    places: list[tuple[str, str, Any]] = []

    def visit_filters(filters: Any) -> None:
        for filt in filters if isinstance(filters, list) else []:
            if not isinstance(filt, dict):
                continue
            visit_filters(filt.get("and"))
            visit_filters(filt.get("or"))
            name = _marker_name(filt.get("values"))
            if name is not None:
                places.append((name, "values", filt.get("member")))

    for td in body.get("timeDimensions") or []:
        if not isinstance(td, dict):
            continue
        raw_range = td["dateRange"] if "dateRange" in td else td.get("date_range")
        name = _marker_name(raw_range)
        if name is not None:
            places.append((name, "dateRange", td.get("dimension")))
    visit_filters(body.get("filters"))
    return places


def _marker_name(value: Any) -> str | None:
    if isinstance(value, list) and len(value) == 1:
        value = value[0]
    m = _BARE_PARAM_RE.match(value.strip()) if isinstance(value, str) else None
    return m.group(1) if m else None


def _bind_identifiers(node: Any, params: Mapping[str, CanonicalParam], values: dict[str, Any]) -> Any:
    if isinstance(node, dict):
        return {key: _bind_identifiers(value, params, values) for key, value in node.items()}
    if isinstance(node, list):
        return [_bind_identifiers(item, params, values) for item in node]
    return _substitute_identifier_entry(node, params, values)


__all__ = ["marker_places", "render", "set_query_normalizer"]
