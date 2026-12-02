"""Looker adapter: param substitution for Looker Explore query templates.

Template shape (parsed dict — not a string):
    {
      "model": "thelook",
      "explore": "orders",
      "fields": ["orders.created_date", "orders.count"],
      "filters": {
        "orders.status": "$status",
        "orders.created_date": "$period"
      },
      "pivots": [],
      "sorts": ["orders.created_date desc"],
      "limit": 5000
    }

Substitution rules:
- `fields` / `pivots` / `sorts` lists: each string is a field reference. A
  bare `"$[name]"` is replaced by the identifier value (unquoted — Looker
  uses dotted `view.field` names directly).
- `filters` dict: each value may be `"$name"`. Multi-select lists are
  comma-joined (Looker's native "a,b,c" OR-filter syntax). A NULL value
  drops the filter key entirely (Looker's "no filter" semantics).
- `date_range` bounds are inclusive (canonical contract), but Looker's
  `A to B` / `before B` exclude the end — date-only ends render +1 day.
- `relative_date` values are mapped to Looker's native relative-date
  expressions (e.g. `last_30_days` → `"30 days"`, `last_month` →
  `"last month"`).
- `$json(name)` is not meaningful for Looker; ignored here.
"""

from __future__ import annotations

import copy
import re
from typing import Any

from dot_apps.params.adapters._native import exclusive_end, finite_number, parse_date, toggle
from dot_apps.params.model import CanonicalParam, ParamResolutionError, ParamType

_BARE_PARAM_RE = re.compile(r"^\$([a-zA-Z_][a-zA-Z0-9_]*)$")
_IDENTIFIER_RE = re.compile(r"^\$\[([a-zA-Z_][a-zA-Z0-9_]*)\]$")
_MULTI_TYPES = {ParamType.MULTI_SELECT.value, ParamType.SEARCHABLE_MULTI_SELECT.value}
_STRING_TYPES = {ParamType.SELECT.value, ParamType.TEXT.value}


def _looker_relative_date(preset: str, name: str) -> str:
    """Translate a Dot relative_date preset into Looker's native expression.

    Reuses the single preset→Looker map in `app.params.rewrite` (imported
    lazily to avoid a cycle) so the SQL-side resolver and this adapter can
    never drift. See https://cloud.google.com/looker/docs/filter-expressions.
    """
    from dot_apps.params.rewrite import _RELATIVE_DATE_LOOKER, normalize_relative_date_preset

    normalized = normalize_relative_date_preset(preset)
    rendered = _RELATIVE_DATE_LOOKER.get(normalized or "")
    if rendered is None:
        known = ", ".join(_RELATIVE_DATE_LOOKER)
        raise ParamResolutionError(
            f"${name}: {preset!r} is not a known Looker relative-date preset. Known presets: {known}."
        )
    return rendered


_LOOKER_UNSUPPORTED_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]")


def _escape_looker_expr_value(value: str, name: str) -> str:
    """Render one literal string inside Looker's advanced-filter grammar."""
    if _LOOKER_UNSUPPORTED_CONTROL_RE.search(value):
        raise ParamResolutionError(f"${name}: control characters are not supported in Looker advanced-filter literals.")
    # Looker (and older Dot connector code) can normalize edge whitespace
    # before interpreting advanced-filter operators. Refuse that ambiguous
    # transport rather than letting a selected literal become NULL / -NULL.
    if value != value.strip():
        raise ParamResolutionError(
            f"${name}: leading or trailing whitespace cannot be transported as an exact Looker filter literal."
        )
    if value == "to today":
        raise ParamResolutionError(
            f"${name}: the legacy Looker connector treats the exact value 'to today' as an empty date filter."
        )
    if value.upper() in {"NULL", "EMPTY"}:
        raise ParamResolutionError(
            f"Looker cannot safely distinguish the literal string {value!r} from its null/empty filter operator."
        )
    escaped = value.replace("^", "^^").replace('"', '^"').replace("%", "^%").replace("_", "^_").replace(",", "^,")
    return "^" + escaped if escaped.startswith("-") else escaped


def _format_scalar(value: Any, pdef: CanonicalParam, name: str) -> str:
    """Format one typed App value as a safe Looker filter expression."""
    if pdef.type in _STRING_TYPES or pdef.type in _MULTI_TYPES:
        return _escape_looker_expr_value(str(value), name)
    if pdef.type == ParamType.NUMBER.value:
        return finite_number(value, name, "Looker")[0]
    if pdef.type == ParamType.TOGGLE.value:
        return "Yes" if toggle(value, name) else "No"
    if pdef.type == ParamType.DATE.value:
        return parse_date(value, name, "Looker").isoformat()
    if pdef.type == ParamType.RELATIVE_DATE.value:
        text = str(value).strip()
        if re.fullmatch(r"\d{4}-\d{2}-\d{2}", text):
            return parse_date(text, name, "Looker").isoformat()
        return _looker_relative_date(text, name)
    if pdef.type in {ParamType.IDENTIFIER.value, ParamType.JSON.value, ParamType.DATE_RANGE.value}:
        raise ParamResolutionError(f"${name}: type={pdef.type!r} cannot be used as a scalar Looker filter value.")
    raise ParamResolutionError(f"${name}: type={pdef.type!r} is not supported in Looker filters.")


def format_filter_value(
    value: Any,
    pdef: CanonicalParam | None,
    name: str = "param",
) -> str | None:
    """Format a param value as a Looker filter expression. None ⇒ drop filter.

    Shared by the dict-template adapter below and the raw-SQL `explore(...)`
    channel in `app.params.rewrite`, so the two can never drift apart.
    Multi-selects comma-join into Looker's OR syntax with values escaped.
    """
    if value is None:
        return None
    if pdef is None:
        raise ParamResolutionError(f"${name} references an unknown param in the Looker template.")
    if isinstance(value, list):
        if pdef.type not in _MULTI_TYPES:
            raise ParamResolutionError(f"${name}: list values require a multi-select Looker param.")
        cleaned = [v for v in value if v is not None and v != ""]
        if not cleaned:
            return None
        return ",".join(_format_scalar(v, pdef, name) for v in cleaned)
    if isinstance(value, dict):
        if pdef.type not in {ParamType.DATE_RANGE.value, ParamType.RELATIVE_DATE.value}:
            raise ParamResolutionError(f"${name}: object values require a date-range Looker param.")
        # date_range: {start, end} → Looker's "to" syntax. Bounds are inclusive,
        # but Looker's "to" / "before" exclude the end — bump it one day.
        start, end = value.get("start"), value.get("end")
        start_text = parse_date(start, name, "Looker").isoformat() if start else None
        end_text = exclusive_end(end, name, "Looker") if end else None
        if start_text and end_text:
            return f"{start_text} to {end_text}"
        if start_text:
            return f"after {start_text}"
        if end_text:
            return f"before {end_text}"
        return None
    if (
        pdef.type in {ParamType.DATE_RANGE.value, ParamType.RELATIVE_DATE.value}
        and isinstance(value, str)
        and ".." in value
    ):
        start, _, end = value.partition("..")
        return format_filter_value(
            {"start": start.strip() or None, "end": end.strip() or None},
            pdef,
            name,
        )
    return _format_scalar(value, pdef, name)


def _resolve_identifier(
    name: str,
    params: dict[str, CanonicalParam],
    values: dict[str, Any],
) -> str:
    """Resolve a `$[name]` reference into a Looker field name.

    Validation mirrors the SQL adapter: the param must be identifier-typed,
    and the value must be a safe identifier-form string.
    """
    pdef = params.get(name)
    if pdef is None:
        raise ParamResolutionError(f"$[{name}] references an unknown param in the Looker template.")
    if pdef.type != ParamType.IDENTIFIER.value:
        raise ParamResolutionError(f"$[{name}] requires type=identifier, but {name!r} has type={pdef.type!r}.")
    value = values.get(name, pdef.default)
    if value is None:
        raise ParamResolutionError(f"$[{name}] has no value and no default.")
    from dot_apps.params.looker_syntax import is_looker_field_reference

    sval = str(value)
    if not is_looker_field_reference(sval):
        raise ParamResolutionError(f"$[{name}] value {sval!r} is not a valid Looker field reference.")
    return sval


def _substitute_field_ref(
    ref: str,
    params: dict[str, CanonicalParam],
    values: dict[str, Any],
) -> str:
    """A field / sort / pivot entry — allow bare string or `$[name]`."""
    m = _IDENTIFIER_RE.match(ref.strip())
    if m:
        return _resolve_identifier(m.group(1), params, values)
    return ref


def insert_params(
    template: dict[str, Any],
    params: dict[str, CanonicalParam],
    values: dict[str, Any],
    connection: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Render a Looker Explore query dict with params substituted.

    Non-destructive: the input template is deep-copied before mutation so
    callers can reuse the same template across multiple renders.
    """
    del connection  # not used for Looker — the connector owns auth / endpoint
    result = copy.deepcopy(template)

    # Fields / pivots / sorts: resolve bare $[name] identifiers.
    for key in ("fields", "pivots", "sorts", "group_by"):
        seq = result.get(key)
        if isinstance(seq, list):
            result[key] = [_substitute_field_ref(x, params, values) for x in seq]

    # Filters: $name → value, None drops the key, lists comma-join.
    filters = result.get("filters")
    if isinstance(filters, dict):
        new_filters: dict[str, Any] = {}
        for fkey, fval in filters.items():
            if isinstance(fval, str):
                m = _BARE_PARAM_RE.match(fval)
                if m:
                    pname = m.group(1)
                    pdef = params.get(pname)
                    formatted = format_filter_value(
                        values.get(pname, pdef.default if pdef else None),
                        pdef,
                        pname,
                    )
                    if formatted is None:
                        continue  # drop key
                    fval = formatted
            rendered_key = _substitute_field_ref(fkey, params, values)
            if rendered_key in new_filters:
                raise ParamResolutionError(
                    "Looker filters resolve multiple entries to the same field. "
                    "Choose dynamic filter fields that do not overlap static or other dynamic keys."
                )
            new_filters[rendered_key] = fval
        result["filters"] = new_filters

    return result


__all__ = ["insert_params"]
