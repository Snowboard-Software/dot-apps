"""Malloy-native parameter binding for App query templates.

Malloy is a DSL, not a SQL dialect.  In particular, membership uses the
apply/alternation operators, dates use ``@`` literals, and relative periods
are typed filter strings.  Sending Malloy through the SQL binder can produce
text which looks plausible but does not compile.

Canonical filter idioms (the first marker is a binder-owned null check)::

    where: ($status is null or status ? $status)
    where: ($statuses is null or status ? $statuses)
    where: ($day is null or created_at ? $day)
    where: ($period is null or created_at ? $period)
    where: ($relative is null or created_at ~ $relative)

The binder rewrites ``$p is null`` / ``$p is not null`` to a boolean literal.
This is what gives an unset filter no-filter semantics without trying to
delete arbitrary syntax from a query.  An unset, unguarded marker fails loud:
silently rendering ``field ? null`` would select NULL rows instead of all
rows.  Multi-select values render as Malloy alternation, ranges use Malloy's
exclusive upper bound, and relative presets render as temporal f-strings.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Mapping
from dataclasses import dataclass
from decimal import Decimal
from typing import Any

from dot_apps.params.adapters._native import exclusive_end, finite_number, parse_date, toggle
from dot_apps.params.model import CanonicalParam, ParamResolutionError, ParamType, is_valid_identifier
from dot_apps.params.rewrite import normalize_relative_date_preset, relative_date_preset_values

_NAME_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
_NULL_CHECK_RE = re.compile(r"\s+is\s+(?:(not)\s+)?null\b", re.IGNORECASE)
_FIELD_PATTERN = r"(?:`[^`\r\n]+`|[A-Za-z_][A-Za-z0-9_]*)(?:\.(?:`[^`\r\n]+`|[A-Za-z_][A-Za-z0-9_]*))*"
_NO_FILTER_GUARD_RE = re.compile(
    rf"\(\s*\$(?P<name>{_NAME_RE.pattern})\s+is\s+null\s+or\s+{_FIELD_PATTERN}\s*"
    rf"(?:!=|<=|>=|!~|=|<|>|\?|~)\s*(?P<value>\$(?P=name))\s*\)",
    re.IGNORECASE,
)
_MULTI_TYPES = {ParamType.MULTI_SELECT.value, ParamType.SEARCHABLE_MULTI_SELECT.value}
_RANGE_TYPES = {ParamType.DATE_RANGE.value, ParamType.RELATIVE_DATE.value}

_TO_DATE_FILTERS = {
    "month_to_date": "this month",
    "quarter_to_date": "this quarter",
    "year_to_date": "this year",
}


@dataclass(frozen=True)
class _Marker:
    start: int
    end: int
    name: str
    identifier: bool = False


@dataclass(frozen=True)
class _Resolved:
    name: str
    pdef: CanonicalParam
    value: Any


def _scan(template: str) -> tuple[list[_Marker], str]:
    """Return bindable markers and offset-preserving executable text."""
    found: list[_Marker] = []
    masked = list(template)

    def blank(start: int, end: int) -> None:
        for index in range(start, min(end, len(masked))):
            if masked[index] not in {"\r", "\n"}:
                masked[index] = " "

    def quoted_end(start: int, delimiter: str) -> int:
        index = start + len(delimiter)
        while index < len(template):
            if template.startswith(delimiter, index):
                return index + len(delimiter)
            index += 2 if template[index] == "\\" else 1
        return index

    i = 0
    while i < len(template):
        if template.startswith("//", i) or template.startswith("--", i):
            newline = template.find("\n", i + 2)
            end = len(template) if newline < 0 else newline
            blank(i, end)
            i = end
            continue
        if template.startswith("/*", i):
            close = template.find("*/", i + 2)
            end = len(template) if close < 0 else close + 2
            blank(i, end)
            i = end
            continue

        char = template[i]
        if char in "'\"`":
            delimiter = char * 3 if char != "`" and template.startswith(char * 3, i) else char
            end = quoted_end(i, delimiter)
            if char != "`":
                blank(i, end)
            i = end
            continue

        if char != "$":
            i += 1
            continue
        if i + 1 < len(template) and template[i + 1] == "[":
            match = _NAME_RE.match(template, i + 2)
            if match is not None and match.end() < len(template) and template[match.end()] == "]":
                found.append(_Marker(i, match.end() + 1, match.group(0), identifier=True))
                i = match.end() + 1
                continue
        match = _NAME_RE.match(template, i + 1)
        if match is not None:
            found.append(_Marker(i, match.end(), match.group(0)))
            i = match.end()
            continue
        i += 1
    return found, "".join(masked)


def marker_names(template: str) -> set[str]:
    """Names of bindable markers in Malloy code (never strings/comments)."""
    return {marker.name for marker in _scan(template)[0]}


def executable_text(template: str) -> str:
    """Return Malloy code with strings/comments blanked, preserving offsets.

    Post-compile structural checks need to reason about parentheses and clause
    boundaries without treating examples in comments or string contents as
    executable syntax.  Newlines are retained so line-oriented Malloy clauses
    remain detectable, and every other skipped character becomes a space so
    marker spans still line up with the original template.
    """
    return _scan(template)[1]


def _no_filter_value_starts(code: str) -> set[int]:
    return {match.start("value") for match in _NO_FILTER_GUARD_RE.finditer(code)}


def _is_enforced_param(pdef: CanonicalParam | None) -> bool:
    if pdef is None:
        return False
    return bool(getattr(pdef, "enforced", False)) or getattr(pdef, "filterable", True) is False


def _normalize(value: Any, *, enforced: bool = False) -> Any:
    if enforced:
        if isinstance(value, (list, tuple, set)):
            cleaned = [item for item in value if item is not None and item != ""]
            return cleaned or None
        if isinstance(value, dict):
            return value if value.get("start") or value.get("end") else None
        return None if value is None or value == "" else value
    if isinstance(value, list):
        cleaned = [item for item in value if item is not None and item != "" and item != "All"]
        return cleaned or None
    if isinstance(value, dict):
        return value if value.get("start") or value.get("end") else None
    return None if value is None or value == "" or value == "All" else value


def _is_unset(value: Any) -> bool:
    return value is None or (isinstance(value, list) and not value)


def _resolve(
    name: str,
    param_defs: Mapping[str, CanonicalParam],
    values: dict[str, Any],
    *,
    allow_unset_enforced: bool = False,
) -> _Resolved:
    pdef = param_defs.get(name)
    if pdef is not None:
        raw = values.get(name, pdef.default)
        enforced = _is_enforced_param(pdef)
        norm = _normalize(raw, enforced=enforced)
        if enforced and _is_unset(norm) and not allow_unset_enforced:
            raise ParamResolutionError(
                f"ERR-RLS-SCOPE: Enforced filter '${name}' resolved to an empty/unset value; "
                "refusing to run unscoped Malloy query."
            )
        return _Resolved(name, pdef, norm)

    # Preserve the established `$period` / `$period_end` range contract for
    # templates which spell the two comparisons explicitly.
    if name.endswith("_end"):
        base = name[: -len("_end")]
        base_def = param_defs.get(base)
        if base_def is not None and base_def.type in _RANGE_TYPES:
            raw = values.get(base, base_def.default)
            normalized = _normalize(raw, enforced=_is_enforced_param(base_def))
            if isinstance(normalized, dict):
                end = normalized.get("end")
            elif isinstance(normalized, str) and ".." in normalized:
                _, _, end = normalized.partition("..")
                end = end.strip() or None
            else:
                end = None
            return _Resolved(
                name,
                CanonicalParam(type=ParamType.DATE.value),
                exclusive_end(end, base, "Malloy") if end else None,
            )

    raise ParamResolutionError(f"${name} references an unknown param in the Malloy template.")


def _malloy_string(value: Any, name: str) -> str:
    text = str(value)
    escaped: list[str] = []
    controls = {"\b": "\\b", "\f": "\\f", "\n": "\\n", "\r": "\\r", "\t": "\\t"}
    for char in text:
        if char == "\\":
            escaped.append("\\\\")
        elif char == "'":
            escaped.append("\\'")
        elif char in controls:
            escaped.append(controls[char])
        elif unicodedata.category(char) in {"Cc", "Zl", "Zp"}:
            raise ParamResolutionError(f"${name}: value contains a control character Malloy cannot quote safely.")
        else:
            escaped.append(char)
    return "'" + "".join(escaped) + "'"


def _number(value: Any, name: str) -> tuple[str, int | float | Decimal]:
    rendered, decimal = finite_number(value, name, "Malloy")
    if isinstance(value, (int, float)):
        return rendered, value
    return rendered, decimal


def _scalar(value: Any, pdef: CanonicalParam, name: str) -> tuple[str, Any]:
    if pdef.type == ParamType.NUMBER.value:
        return _number(value, name)
    if pdef.type == ParamType.TOGGLE.value:
        boolean = toggle(value, name)
        return ("true" if boolean else "false"), boolean
    if pdef.type == ParamType.DATE.value:
        parsed = parse_date(value, name, "Malloy").isoformat()
        return f"@{parsed}", parsed
    if pdef.type == ParamType.TEXT.value:
        return _malloy_string(value, name), str(value)
    if pdef.type == ParamType.SELECT.value:
        if isinstance(value, bool):
            return ("true" if value else "false"), value
        if isinstance(value, (int, float, Decimal)) and not isinstance(value, bool):
            return _number(value, name)
        return _malloy_string(value, name), str(value)
    if pdef.type in _MULTI_TYPES:
        raise ParamResolutionError(f"${name}: multi-select values must use Malloy's apply operator: `field ? ${name}`.")
    if pdef.type in _RANGE_TYPES:
        raise ParamResolutionError(f"${name}: ranges must use Malloy's apply or filter operator (`?` or `~`).")
    if pdef.type == ParamType.IDENTIFIER.value:
        raise ParamResolutionError(f"${name}: identifier params must use `$[{name}]` in Malloy templates.")
    raise ParamResolutionError(f"${name}: type={pdef.type!r} is not supported in Malloy query text.")


def _range_parts(value: Any, name: str) -> tuple[str | None, str | None]:
    if isinstance(value, dict):
        start, end = value.get("start"), value.get("end")
    elif isinstance(value, str) and ".." in value:
        start, _, end = value.partition("..")
        start, end = start.strip() or None, end.strip() or None
    else:
        start, end = value, None
    start_text = parse_date(start, name, "Malloy").isoformat() if start else None
    end_text = exclusive_end(end, name, "Malloy") if end else None
    return start_text, end_text


def _native_range(value: Any, name: str) -> tuple[str, list[str]]:
    start, end = _range_parts(value, name)
    if start and end:
        return f"@{start} to @{end}", [start, end]
    if start:
        return f">= @{start}", [start]
    if end:
        return f"< @{end}", [end]
    return "null", []


def _relative_phrase(value: Any, name: str) -> tuple[str, list[Any]]:
    if isinstance(value, dict) or (isinstance(value, str) and ".." in value):
        start, end = _range_parts(value, name)
        if start and end:
            return f"{start} to {end}", [start, end]
        if start:
            return f"starting {start}", [start]
        if end:
            return f"before {end}", [end]
        return "null or not null", []

    text = str(value).strip()
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", text):
        parsed = parse_date(text, name, "Malloy").isoformat()
        return parsed, [parsed]
    normalized = normalize_relative_date_preset(text)
    if normalized is None:
        known = ", ".join(relative_date_preset_values())
        raise ParamResolutionError(f"${name}: {value!r} is not a known relative-date preset. Known presets: {known}.")
    phrase = _TO_DATE_FILTERS.get(normalized, normalized.replace("_", " "))
    return phrase, [value]


def _operator_before(template: str, start: int) -> str | None:
    prefix = template[:start].rstrip()
    for operator in ("!~", "~", "?"):
        if prefix.endswith(operator):
            return operator
    return None


def _render_value(resolved: _Resolved, operator: str | None) -> tuple[str, list[Any]]:
    name, pdef, value = resolved.name, resolved.pdef, resolved.value
    if _is_unset(value):
        if pdef.type == ParamType.RELATIVE_DATE.value and operator in {"~", "!~"}:
            return "f'null or not null'", []
        return "null", []

    if pdef.type in _MULTI_TYPES:
        if operator != "?":
            raise ParamResolutionError(
                f"${name}: multi-select values require Malloy apply syntax `field ? ${name}`, not SQL `IN`."
            )
        # Before the App schema arrives, one multi-select value from a URL is
        # necessarily held as a scalar. Scalar defaults are also an established
        # compatibility shape. Match the SQL binder by treating either as one
        # selected value instead of turning user state into an AssertionError.
        items = value if isinstance(value, list) else [value]
        rendered: list[str] = []
        binds: list[Any] = []
        scalar_def = CanonicalParam(type=ParamType.SELECT.value)
        for item in items:
            literal, bind = _scalar(item, scalar_def, name)
            rendered.append(literal)
            binds.append(bind)
        return "(" + " | ".join(rendered) + ")", binds

    if pdef.type == ParamType.DATE_RANGE.value:
        if operator == "?":
            return _native_range(value, name)
        if operator in {"~", "!~"}:
            phrase, binds = _relative_phrase(value, name)
            return "f'" + phrase + "'", binds
        start, _end = _range_parts(value, name)
        if start is None:
            return "null", []
        return f"@{start}", [start]

    if pdef.type == ParamType.RELATIVE_DATE.value:
        if operator in {"~", "!~"}:
            phrase, binds = _relative_phrase(value, name)
            return "f'" + phrase + "'", binds
        if isinstance(value, dict) or (isinstance(value, str) and ".." in value):
            if operator == "?":
                return _native_range(value, name)
            start, _end = _range_parts(value, name)
            if start is None:
                return "null", []
            return f"@{start}", [start]
        if operator == "?" and isinstance(value, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", value.strip()):
            parsed = parse_date(value, name, "Malloy").isoformat()
            return f"@{parsed}", [parsed]
        raise ParamResolutionError(f"${name}: relative-date presets require Malloy filter syntax `field ~ ${name}`.")

    literal, bind = _scalar(value, pdef, name)
    return literal, [bind]


def insert_params(
    template: str,
    params: Mapping[str, CanonicalParam],
    values: dict[str, Any],
    connection: dict[str, Any] | None = None,
    *,
    allow_unset_enforced: bool = False,
) -> tuple[str, list[Any]]:
    """Bind App params into Malloy query text and return text plus log binds."""
    del connection
    markers, code = _scan(template)
    if not markers:
        return template, []

    guards: dict[int, tuple[int, bool]] = {}
    for marker in markers:
        match = _NULL_CHECK_RE.match(template, marker.end)
        if match is not None:
            negated = match.group(1) is not None
            guards[marker.start] = (match.end(), negated)
    no_filter_value_starts = _no_filter_value_starts(code)

    output: list[str] = []
    binds: list[Any] = []
    cursor = 0
    for marker in markers:
        if marker.start < cursor:
            continue
        output.append(template[cursor : marker.start])
        resolved = _resolve(marker.name, params, values, allow_unset_enforced=allow_unset_enforced)
        guard = guards.get(marker.start)
        if guard is not None:
            end, negated = guard
            is_set = not _is_unset(resolved.value)
            result = is_set if negated else not is_set
            output.append("true" if result else "false")
            cursor = end
            continue

        if marker.identifier:
            if resolved.pdef.type != ParamType.IDENTIFIER.value:
                raise ParamResolutionError(
                    f"$[{marker.name}] requires type=identifier, but {marker.name!r} has type={resolved.pdef.type!r}."
                )
            value = resolved.value
            if value is None:
                raise ParamResolutionError(f"$[{marker.name}] has no value and no default.")
            identifier = str(value)
            if resolved.pdef.options is not None:
                options = [
                    option.get("value") if isinstance(option, dict) else option for option in resolved.pdef.options
                ]
                if identifier not in options:
                    raise ParamResolutionError(
                        f"$[{marker.name}] value {identifier!r} is not a declared identifier option."
                    )
            if not is_valid_identifier(identifier):
                raise ParamResolutionError(
                    f"$[{marker.name}] value {identifier!r} is not a safe Malloy field reference."
                )
            # Safe names can still be Malloy keywords (for example Month).
            # Quote each path component using native Malloy identifier syntax.
            output.append(".".join(f"`{part}`" for part in identifier.split(".")))
            cursor = marker.end
            continue

        if resolved.pdef.type == ParamType.IDENTIFIER.value:
            raise ParamResolutionError(f"${marker.name}: identifier params must use `$[{marker.name}]`.")
        if _is_unset(resolved.value) and marker.start not in no_filter_value_starts:
            raise ParamResolutionError(
                f"${marker.name} is unset in an unguarded Malloy filter. Use "
                f"`(${marker.name} is null or field ? ${marker.name})` (or `field ~ ${marker.name}` for relative dates)."
            )
        rendered, rendered_binds = _render_value(resolved, _operator_before(template, marker.start))
        output.append(rendered)
        binds.extend(rendered_binds)
        cursor = marker.end

    output.append(template[cursor:])
    return "".join(output), binds


__all__ = ["executable_text", "insert_params", "marker_names"]
