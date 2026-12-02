"""DAX / Power BI adapter: param substitution for DAX tabular query strings.

Template example:

    EVALUATE
    FILTER(
        'Orders',
        'Orders'[Status] = $status
        && 'Orders'[CreatedAt] >= $period
    )

Substitution rules:
- `$name` is replaced with a DAX literal. String values are wrapped in
  double quotes with embedded `"` escaped by doubling (DAX's rule). Numbers
  and booleans are emitted unquoted (`TRUE()` / `FALSE()`).
- `$[name]` is replaced with a DAX column reference of the form
  `'Table'[Column]`. The value must be either:
    * `Table.Column` (two segments) → `'Table'[Column]`
    * `[Column]` (one segment, bare) → `[Column]` (a DAX measure reference)
  Embedded `'` in the table name is escaped by doubling (`''`).
  Values that don't match either form are rejected.
- `$json(name)` is not meaningful for DAX and is rejected.
- NULL values in `$name`: emitted as `BLANK()`. Authors writing
  `'Orders'[x] = $p` with p=None get `'Orders'[x] = BLANK()`, which is
  semantically correct in DAX (BLANK() IS treated as NULL by `=`).

Safety:
- Column names with square brackets are NOT allowed; DAX has no way to
  escape them, so such identifiers are rejected.
- Table names with single quotes are accepted and escaped.
- String literals handle double-quote doubling.
"""

from __future__ import annotations

import re
from typing import Any

from dot_apps.params.model import CanonicalParam, ParamResolutionError, ParamType

_PARAM_RE = re.compile(r"\$([a-zA-Z_][a-zA-Z0-9_]*)")
_IDENTIFIER_RE = re.compile(r"\$\[([a-zA-Z_][a-zA-Z0-9_]*)\]")
_JSON_MARKER_RE = re.compile(r"\$json\(([a-zA-Z_][a-zA-Z0-9_]*)\)")

# Strict DAX identifier-component regex:
#   Table name:  letters/digits/underscore/space, must start with letter/_
#                (DAX allows spaces in table names when wrapped in single quotes).
#   Column name: letters/digits/underscore/space, no `[` `]`.
_DAX_TABLE_NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_ ]*$")
_DAX_COLUMN_NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_ ]*$")


def _escape_dax_string(value: Any) -> str:
    # DAX string literals use double quotes; embedded `"` escapes to `""`.
    return '"' + str(value).replace('"', '""') + '"'


def _escape_dax_literal(value: Any) -> str:
    if value is None:
        return "BLANK()"
    if isinstance(value, bool):
        return "TRUE()" if value else "FALSE()"
    if isinstance(value, (int, float)):
        return str(value)
    return _escape_dax_string(value)


def _quote_dax_identifier(raw: str) -> str:
    """Render a DAX column reference: `'Table'[Column]` or `[Measure]`.

    Accepts:
    - `Table.Column` (dotted, two parts) → `'Table'[Column]`
    - `Table with spaces.Column` → `'Table with spaces'[Column]`
    - `Column` bare → `[Column]` (measure reference)

    Rejects:
    - any form with `[` / `]` in Column (DAX can't escape those)
    - more than two segments
    - empty segments
    """
    # Reject square brackets anywhere — DAX has no way to escape them.
    if "[" in raw or "]" in raw:
        raise ParamResolutionError(
            f"DAX identifier {raw!r} contains square brackets, which are not allowed (DAX cannot escape them)."
        )
    # Reject anything with a semicolon, double-quote, or newline — those
    # would break out of the literal context.
    if any(ch in raw for ch in (";", '"', "\n", "\r", "\t")):
        raise ParamResolutionError(f"DAX identifier {raw!r} contains disallowed characters.")

    if "." not in raw:
        # Bare — treat as a measure reference
        if not _DAX_COLUMN_NAME.match(raw):
            raise ParamResolutionError(f"DAX identifier {raw!r} is not a valid column/measure name.")
        return f"[{raw}]"

    segments = raw.split(".")
    if len(segments) != 2 or not all(s.strip() for s in segments):
        raise ParamResolutionError(f"DAX identifier {raw!r} must be 'Table.Column' or bare column.")
    table, column = segments
    if not _DAX_TABLE_NAME.match(table):
        raise ParamResolutionError(f"DAX table name {table!r} is invalid.")
    if not _DAX_COLUMN_NAME.match(column):
        raise ParamResolutionError(f"DAX column name {column!r} is invalid.")
    # Escape single quotes in table names by doubling (DAX rule).
    safe_table = table.replace("'", "''")
    return f"'{safe_table}'[{column}]"


def insert_params(
    template: str,
    params: dict[str, CanonicalParam],
    values: dict[str, Any],
    connection: dict[str, Any] | None = None,
) -> str:
    del connection
    if not isinstance(template, str):
        raise ParamResolutionError(f"DAX adapter expects a string template, got {type(template).__name__}")

    # Reject $json(...) markers up-front.
    json_match = _JSON_MARKER_RE.search(template)
    if json_match:
        raise ParamResolutionError(f"$json({json_match.group(1)}) is not supported in DAX templates.")

    def _replace_identifier(match: re.Match[str]) -> str:
        name = match.group(1)
        pdef = params.get(name)
        if pdef is None:
            raise ParamResolutionError(f"$[{name}] references an unknown param in the DAX template.")
        if pdef.type != ParamType.IDENTIFIER.value:
            raise ParamResolutionError(f"$[{name}] requires type=identifier, but {name!r} has type={pdef.type!r}.")
        value = values.get(name, pdef.default)
        if value is None:
            raise ParamResolutionError(f"$[{name}] has no value and no default in DAX template.")
        return _quote_dax_identifier(str(value))

    # Identifier markers first (so their output containing `[` doesn't match
    # anything else).
    rendered = _IDENTIFIER_RE.sub(_replace_identifier, template)

    def _replace_literal(match: re.Match[str]) -> str:
        name = match.group(1)
        if name not in params and name not in values:
            return match.group(0)
        pdef = params.get(name)
        value = values.get(name, pdef.default if pdef else None)
        if isinstance(value, list):
            # DAX list literals use `{1, 2, 3}` syntax — emit accordingly.
            if not value:
                return "{}"
            return "{" + ", ".join(_escape_dax_literal(v) for v in value) + "}"
        return _escape_dax_literal(value)

    return _PARAM_RE.sub(_replace_literal, rendered)


__all__ = ["insert_params"]
