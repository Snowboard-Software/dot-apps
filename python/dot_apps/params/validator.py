"""Contract A grammar validator for compiled SQL templates.

Inspects a freshly-emitted template (post-LLM, pre-persist) and rejects
any form that violates the canonical grammar in `app.params.spec`. This
is the build-time enforcement point: if the LLM drifts from Contract A,
we fail loud and the repair loop hands the structured error back.

Covers two overlapping checks:

1. **Idiom compliance** (`validate_idiom`) — every `$marker` in the SQL
   must appear in the required form for its declared param type.
   Catches `$p = 'All'`, `$p = true/false`, bare `IN $p`, undeclared
   markers, and scalar comparisons without NULL-guard.

2. **Threading closure** (`validate_threading`) — every param declared
   in `data-dot-params="X,Y"` must appear as `$X` / `$Y` (or `$[X]`)
   somewhere in the compiled template. Otherwise the filter bar would
   render a control that does nothing.

See `~/.claude/plans/twinkling-watching-hartmanis.md` Phases 3-4.
"""

from __future__ import annotations

import re
from typing import Iterable, Optional

from dot_apps.parser.app_errors import CompileError
from dot_apps.params.model import CanonicalParam, ParamType
from dot_apps.params.spec import (
    idiom_for,
    scalar_types_with_null_guard,
)


# ── Regex tokens ──────────────────────────────────────────────────────
# Kept close to rewrite.py's patterns so a template that passes the
# validator always passes rewrite too. Intentionally NOT a full SQL
# parser — sqlglot AST walking is an option but regex catches the
# Contract A violations we care about with much less surface area.

# Any `$name` (not `$[name]`, not `$json(name)`)
_PARAM_RE = re.compile(r"(?<!\[)\$([a-zA-Z_][a-zA-Z0-9_]*)(?!\])")

# `$[name]` identifier
_IDENT_RE = re.compile(r"\$\[([a-zA-Z_][a-zA-Z0-9_]*)\]")

# `$json(name)` API-only
_JSON_RE = re.compile(r"\$json\(([a-zA-Z_][a-zA-Z0-9_]*)\)")

# `$p IS NULL` — the guard token that keeps `col OP $p` idioms legal
_NULL_GUARD_RE = re.compile(r"\$([a-zA-Z_][a-zA-Z0-9_]*)\s+IS\s+NULL", re.IGNORECASE)

# `$p = 'All'` / `$p = "all"` / `$p = 'ALL'`
_ALL_LITERAL_RE = re.compile(r"\$([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*['\"](all|All|ALL)['\"]")

# `$p = true` / `$p = false` (boolean literal comparison)
_BOOL_LITERAL_RE = re.compile(r"\$([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*(true|false|TRUE|FALSE)\b")

# `IN $p` or `IN ($p)` — bare IN clause
_IN_RE = re.compile(r"\bIN\s*\(?\s*\$([a-zA-Z_][a-zA-Z0-9_]*)\s*\)?", re.IGNORECASE)

# `col = $p` / `col != $p` / `col <> $p` where col is a bare identifier
# (no function wrap). Doesn't match when LHS has parens or function calls —
# those fall through to rewrite Phase 3 literal substitution.
_BARE_EQ_RE = re.compile(
    r"(?<![\w\.\"`])"  # not preceded by word/quote char
    r"(?P<lhs>\"[^\"]+\"|`[^`]+`|[\w\.]+)"  # quoted or bare ident
    r"\s*(?P<op>=|!=|<>)\s*"
    r"\$(?P<name>[a-zA-Z_][a-zA-Z0-9_]*)"
)


# ── Public API ────────────────────────────────────────────────────────


def validate_idiom(
    template: str,
    param_defs: dict[str, CanonicalParam],
    query_name: Optional[str] = None,
) -> list[CompileError]:
    """Check Contract A idiom compliance on a compiled SQL template.

    Returns a list of `CompileError` (empty = clean). The controller
    bundles them back to the LLM so the next compile attempt corrects.

    Args:
        template:    SQL template with `$markers` intact.
        param_defs:  Registry of declared params (name → CanonicalParam).
        query_name:  Name of the owning query, surfaced in error detail.
    """
    if not template or not template.strip():
        return []

    errors: list[CompileError] = []

    _check_all_literal(template, errors, query_name)
    _check_bool_literal(template, errors, query_name, param_defs)
    _check_bare_in(template, errors, query_name, param_defs)
    _check_bare_scalar_eq(template, errors, query_name, param_defs)
    _check_identifier_usage(template, errors, query_name, param_defs)
    _check_undeclared_markers(template, errors, query_name, param_defs)
    _check_json_in_sql(template, errors, query_name)

    return errors


def validate_threading(
    template: str,
    declared_params: Iterable[str],
    query_name: Optional[str] = None,
) -> list[CompileError]:
    """Check that every declared param is threaded into the SQL.

    A query's `data-dot-params="X,Y"` attribute promises that changing
    filter X or Y will refilter this card's data. If the compiled
    template doesn't reference `$X` (or `$[X]`), that promise is broken
    — the filter bar renders a control that silently does nothing.

    Args:
        template:         compiled SQL template with `$markers` intact.
        declared_params:  names from `data-dot-params` on the script tag.
        query_name:       owning query name.
    """
    if not template:
        return []

    # Union of every marker form present in the template.
    present: set[str] = set()
    present.update(_PARAM_RE.findall(template))
    present.update(_IDENT_RE.findall(template))
    present.update(_JSON_RE.findall(template))

    # date_range auto-expands to `$name` + `$name_end`; `$name` alone
    # satisfies the threading requirement.
    errors: list[CompileError] = []
    for pname in declared_params:
        pname = (pname or "").strip()
        if not pname:
            continue
        if pname in present or f"{pname}_end" in present:
            continue
        errors.append(
            CompileError(
                kind="param_not_threaded",
                query_name=query_name,
                detail=f"Filter '{pname}' threads into this query, but the compiled SQL never references it.",
                hint=(
                    f"Thread ${pname} into the WHERE clause using the "
                    f"Contract A idiom for its type. Without it, changing "
                    f"this filter does nothing to this query's data."
                ),
                context={"declared_param": pname},
            )
        )
    return errors


# ── Individual checks ─────────────────────────────────────────────────


def _check_all_literal(
    template: str,
    errors: list[CompileError],
    query_name: Optional[str],
) -> None:
    for m in _ALL_LITERAL_RE.finditer(template):
        pname = m.group(1)
        errors.append(
            CompileError(
                kind="idiom_violation",
                query_name=query_name,
                detail=f"`${pname} = 'All'` is not a valid filter pattern.",
                hint=(
                    f"Use the NULL-guard idiom: `(${pname} IS NULL OR "
                    f"col = ${pname})`. 'All' is not a real DB value — "
                    "nothing-selected maps to NULL, not the string 'All'."
                ),
                context={"param": pname, "pattern": "= 'All'"},
            )
        )


def _check_bool_literal(
    template: str,
    errors: list[CompileError],
    query_name: Optional[str],
    param_defs: dict[str, CanonicalParam],
) -> None:
    for m in _BOOL_LITERAL_RE.finditer(template):
        pname = m.group(1)
        pdef = param_defs.get(pname)
        example = idiom_for(pdef, col="col") if pdef else f"(${pname} IS NULL OR col = ${pname})"
        errors.append(
            CompileError(
                kind="idiom_violation",
                query_name=query_name,
                detail=f"`${pname} = {m.group(2)}` compares a param to a boolean literal.",
                hint=(
                    f"Toggle values substitute as TRUE/FALSE at rewrite, "
                    f"so comparing them against true/false creates tautologies. "
                    f"Use: `{example}`."
                ),
                context={"param": pname, "pattern": f"= {m.group(2)}"},
            )
        )


def _check_bare_in(
    template: str,
    errors: list[CompileError],
    query_name: Optional[str],
    param_defs: dict[str, CanonicalParam],  # noqa: ARG001 — kept for signature parity
) -> None:
    """Flag any `IN $p` that isn't paired with `$p IS NULL` somewhere."""
    guarded = set(_NULL_GUARD_RE.findall(template))
    seen: set[str] = set()
    for m in _IN_RE.finditer(template):
        pname = m.group(1)
        if pname in seen or pname in guarded:
            continue
        seen.add(pname)
        errors.append(
            CompileError(
                kind="idiom_violation",
                query_name=query_name,
                detail=f"`IN ${pname}` has no `${pname} IS NULL` guard.",
                hint=(
                    f"Empty multi-select becomes `IN (NULL)` which matches "
                    f"zero rows. Wrap: `(${pname} IS NULL OR col IN ${pname})`."
                ),
                context={"param": pname, "pattern": "bare IN"},
            )
        )


def _check_bare_scalar_eq(
    template: str,
    errors: list[CompileError],
    query_name: Optional[str],
    param_defs: dict[str, CanonicalParam],
) -> None:
    """Flag `col = $p` for scalar params that lack a `$p IS NULL` sibling.

    Intentionally conservative: only flags bare-identifier comparisons,
    not function-wrapped (`LOWER(col) = $p`) or expression-LHS forms. A
    scalar param without a guard anywhere in the template is the real
    failure mode; false negatives on exotic LHS forms are acceptable.
    """
    guarded = set(_NULL_GUARD_RE.findall(template))
    scalar_set = scalar_types_with_null_guard()
    reported: set[str] = set()

    for m in _BARE_EQ_RE.finditer(template):
        pname = m.group("name")
        if pname in guarded:
            continue
        # Skip marker-on-left forms like `$p = 'All'` — handled by
        # _check_all_literal. Our BARE_EQ regex already requires the
        # marker on the right; both sides would need explicit support.
        pdef = param_defs.get(pname)
        if pdef is None:
            # Undeclared marker — caught by _check_undeclared_markers.
            continue
        if pdef.type not in scalar_set:
            continue
        if pname in reported:
            continue
        reported.add(pname)
        errors.append(
            CompileError(
                kind="idiom_violation",
                query_name=query_name,
                detail=(f"`{m.group('lhs')} {m.group('op')} ${pname}` has no `${pname} IS NULL` guard."),
                hint=(
                    f"Use: `{idiom_for(pdef, col=m.group('lhs'))}`. "
                    "Without the guard, an unset filter matches NULL and "
                    "the query may return zero rows."
                ),
                context={"param": pname, "pattern": "bare scalar ="},
            )
        )


def _check_identifier_usage(
    template: str,
    errors: list[CompileError],
    query_name: Optional[str],
    param_defs: dict[str, CanonicalParam],
) -> None:
    """`$[p]` is only legal when `params[p].type == identifier`.

    Also: identifier-type params must use `$[p]` — plain `$p` won't get
    dialect-quoted and breaks on reserved words.
    """
    # `$[p]` without identifier type
    for m in _IDENT_RE.finditer(template):
        pname = m.group(1)
        pdef = param_defs.get(pname)
        if pdef is None:
            continue  # caught as undeclared elsewhere
        if pdef.type != ParamType.IDENTIFIER.value:
            errors.append(
                CompileError(
                    kind="idiom_violation",
                    query_name=query_name,
                    detail=(f"`$[{pname}]` is an identifier marker, but '{pname}' has type '{pdef.type}'."),
                    hint=(f"Use `${pname}` for literal values. `$[name]` only works for params of type 'identifier'."),
                    context={"param": pname, "pattern": "$[p] on non-identifier"},
                )
            )

    # Identifier-type param not wrapped in `$[p]`
    ident_params = {name for name, pdef in param_defs.items() if pdef.type == ParamType.IDENTIFIER.value}
    bracket_names = set(_IDENT_RE.findall(template))
    for m in _PARAM_RE.finditer(template):
        pname = m.group(1)
        if pname in ident_params and pname not in bracket_names:
            errors.append(
                CompileError(
                    kind="idiom_violation",
                    query_name=query_name,
                    detail=(
                        f"Identifier param '{pname}' used as `${pname}` instead of `$[{pname}]` (missing brackets)."
                    ),
                    hint=(
                        f"Identifier params must use `$[{pname}]` so they "
                        f"get dialect-quoted. Plain `${pname}` emits a "
                        "string literal instead of a column/metric name."
                    ),
                    context={"param": pname, "pattern": "identifier without brackets"},
                )
            )


def _check_undeclared_markers(
    template: str,
    errors: list[CompileError],
    query_name: Optional[str],
    param_defs: dict[str, CanonicalParam],
) -> None:
    """Every `$marker` referenced in the SQL must be declared."""
    declared = set(param_defs.keys())
    # date_range and relative_date auto-expand to `$name` + `$name_end`;
    # both markers are legal if the base name is such a param.
    _range_types = (ParamType.DATE_RANGE.value, ParamType.RELATIVE_DATE.value)
    date_range_bases = {name for name, pdef in param_defs.items() if pdef.type in _range_types}
    reported: set[str] = set()

    for pname in _PARAM_RE.findall(template):
        if pname in reported or pname in declared:
            continue
        if pname.endswith("_end") and pname[:-4] in date_range_bases:
            continue
        reported.add(pname)
        errors.append(
            CompileError(
                kind="param_mismatch",
                query_name=query_name,
                detail=f'`${pname}` is referenced in the SQL, but no `<filter name="{pname}">` declares it.',
                hint=f'Either declare it with `<filter name="{pname}">`, or remove `${pname}` from the SQL.',
                context={"param": pname, "pattern": "undeclared"},
            )
        )

    for pname in _IDENT_RE.findall(template):
        if pname in reported or pname in declared:
            continue
        reported.add(pname)
        errors.append(
            CompileError(
                kind="param_mismatch",
                query_name=query_name,
                detail=f'`$[{pname}]` is referenced, but no `<filter name="{pname}">` declares it.',
                hint=f'Declare it with `<filter name="{pname}" type="identifier" default="...">`.',
                context={"param": pname, "pattern": "undeclared identifier"},
            )
        )


def _check_json_in_sql(
    template: str,
    errors: list[CompileError],
    query_name: Optional[str],
) -> None:
    """`$json(name)` is API-only. Rejected in SQL templates."""
    for m in _JSON_RE.finditer(template):
        pname = m.group(1)
        errors.append(
            CompileError(
                kind="idiom_violation",
                query_name=query_name,
                detail=f"`$json({pname})` is not supported in SQL templates.",
                hint=(
                    f"Use `${pname}` for literal values or `$[{pname}]` "
                    "for identifiers. `$json(...)` is for API queries only."
                ),
                context={"param": pname, "pattern": "$json in SQL"},
            )
        )


__all__ = [
    "validate_idiom",
    "validate_threading",
]
