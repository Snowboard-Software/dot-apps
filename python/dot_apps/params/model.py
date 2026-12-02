"""Canonical parameter model shared across all backends.

This replaces the ad-hoc `DotParam` typing with a single schema that SQL,
API, Looker, dbt Semantic Layer, and Cube adapters all consume the same way.
Backend differences live in the adapters (`app/params/adapters/`), not here.

See docs/dot-app-builder-architecture.md and plan
`~/.claude/plans/twinkling-watching-hartmanis.md` for the full design.
"""

from __future__ import annotations

import re
from enum import Enum
from typing import Any, Optional

from pydantic import BaseModel, ConfigDict, field_validator, model_validator


class ParamType(str, Enum):
    """The 12 canonical param types.

    Value-bearing: select, multi_select, searchable_multi_select, text,
    number, date, date_range, relative_date, toggle, and tree (a selection
    of paths through a hierarchy, written in SQL as one predicate `$p`).

    Reference-bearing (new): identifier (for column/metric/dim names via
    `$[name]` syntax) and json (for raw JSON subtree injection via
    `$json(name)` syntax in API queries).
    """

    SELECT = "select"
    MULTI_SELECT = "multi_select"
    SEARCHABLE_MULTI_SELECT = "searchable_multi_select"
    TEXT = "text"
    NUMBER = "number"
    DATE = "date"
    DATE_RANGE = "date_range"
    RELATIVE_DATE = "relative_date"
    TOGGLE = "toggle"
    IDENTIFIER = "identifier"
    JSON = "json"
    TREE = "tree"
    FILE = "file"


_VALID_TYPES: frozenset[str] = frozenset(p.value for p in ParamType)

# Legacy aliases: on-disk apps may still declare the old `month` type from
# before the enum was canonicalized. Normalize to `date_range` on load so
# those apps keep rendering instead of failing type validation. Add more
# entries here (never remove) when older type names resurface.
_LEGACY_TYPE_ALIASES: dict[str, str] = {
    "month": ParamType.DATE_RANGE.value,
}


# Identifiers must be schema-safe: letters, digits, underscores, and
# dots (for qualified names like `orders.created_at`). Rejects spaces,
# quotes, semicolons, brackets — anything that could smuggle SQL syntax
# into a `$[name]` substitution.
_IDENTIFIER_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$")


class ParamResolutionError(ValueError):
    """Raised when a param's value cannot be safely resolved at runtime.

    Examples: unknown identifier, required param with no value and no default,
    type-mismatched value for an identifier substitution.
    """


def is_valid_identifier(value: str) -> bool:
    """True iff value is a safe schema-qualified identifier.

    Allows dotted names like `schema.table.column`; rejects anything with
    whitespace, quotes, or SQL metacharacters.
    """
    return bool(_IDENTIFIER_RE.match(value))


class CanonicalParam(BaseModel):
    """Canonical parameter definition.

    Backward-compatible superset of the old `DotParam`:
    - New fields (`required`, `filterable`, `label`, `description`) default
      to values that preserve existing behavior.
    - Kept `placeholder` from `DotParam` for UI compatibility.
    - `type` is validated against `ParamType`; unknown types raise.

    Validation rules:
    - `options` and `options_from` are mutually exclusive.
    - `required=True && default is None` → error.
    - `filterable=False && required=False` → error (nonsensical).
    - `type=identifier && default` → default must match `_IDENTIFIER_RE`.
    """

    model_config = ConfigDict(extra="allow")

    # Optional — when params are passed as a flat list (e.g. to
    # `request_dataframe`), callers may include the name here. When params
    # are the values of a `dict[str, CanonicalParam]` (e.g. in `DotConfig`),
    # the name is the outer key and this field is usually None.
    name: Optional[str] = None
    type: str = "text"
    default: Any = None
    label: Optional[str] = None
    description: Optional[str] = None
    required: bool = False
    filterable: bool = True

    # Option sources (mutually exclusive). `options` is list of raw option
    # values (typically str). Future: richer `{value, label}` objects — we
    # keep the list element type permissive (`Any`) so that's additive.
    options: Optional[list[Any]] = None
    options_from: Optional[str] = None  # query name that provides options

    # Number-specific
    min: Optional[float] = None
    max: Optional[float] = None
    step: Optional[float] = None

    # UI-only (kept from legacy `DotParam`)
    placeholder: Optional[str] = None

    # Forward-looking; parser preserves but runtime doesn't act on it yet
    cascade_from: Optional[str] = None

    # Tree-only: the hierarchy's columns, outermost first. A selected path
    # ["Food", "Chips"] reads `LEVEL1 = 'Food' AND LEVEL2 = 'Chips'`.
    levels: Optional[list[str]] = None

    @field_validator("type", mode="before")
    @classmethod
    def _validate_type(cls, v: str) -> str:
        # Normalize legacy type names before the membership check — apps on
        # disk that pre-date the canonical enum must keep loading.
        v = _LEGACY_TYPE_ALIASES.get(v, v)
        if v not in _VALID_TYPES:
            raise ValueError(f"Unknown param type {v!r}. Must be one of {sorted(_VALID_TYPES)}.")
        return v

    @model_validator(mode="after")
    def _validate_consistency(self) -> "CanonicalParam":
        if self.options is not None and self.options_from is not None:
            raise ValueError("options and options_from are mutually exclusive on a param.")
        if self.required and self.default is None:
            raise ValueError("required=True requires a default value (or a non-None runtime value).")
        if not self.filterable and not self.required:
            raise ValueError(
                "filterable=False without required=True is nonsensical: "
                "mark the param required or keep filterable=True."
            )
        if self.type == ParamType.TREE.value:
            levels = self.levels or []
            if not levels:
                raise ValueError("a tree param needs `levels`: the hierarchy's columns, outermost first.")
            if len(levels) > 16:
                raise ValueError("a tree param supports at most 16 levels.")
            unsafe = [level for level in levels if not is_valid_identifier(level)]
            if unsafe:
                raise ValueError(f"tree levels must be plain column names; {unsafe!r} are not.")
        if self.type == ParamType.IDENTIFIER.value and self.default is not None:
            default_str = str(self.default)
            if not is_valid_identifier(default_str):
                raise ValueError(f"identifier param default {default_str!r} is not a safe schema-qualified identifier.")
        return self


# Convenience: what the loader uses for dot-config JSON → model
def coerce_param_dict(raw: dict[str, Any]) -> CanonicalParam:
    """Build a CanonicalParam from a dot-config param dict.

    Accepts both snake_case and camelCase for `options_from` / `optionsFrom`
    to match the existing parser's lenient behavior.
    """
    merged = dict(raw)
    if "optionsFrom" in merged and "options_from" not in merged:
        merged["options_from"] = merged.pop("optionsFrom")
    return CanonicalParam.model_validate(merged)


__all__ = [
    "CanonicalParam",
    "ParamType",
    "ParamResolutionError",
    "coerce_param_dict",
    "is_valid_identifier",
]
