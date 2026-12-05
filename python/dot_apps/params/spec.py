"""Contract A — canonical grammar for app-builder parameters.

Single source of truth shared by:
- the agent LLM (via skill.md)
- the compile LLM (via `agent_tools._build_param_marker_hint`)
- the grammar validator (via `app/params/validator.py`)

The grammar is deliberately small and strict: one NULL-guarded idiom per
scalar-ish type, one identifier form, and a short list of forbidden
patterns. Every violation is caught at build time — no runtime
auto-rewrite, no silent accommodation. If the LLM drifts, the build
fails loudly and the agent learns the correct pattern from the repair
feedback.

See `~/.claude/plans/twinkling-watching-hartmanis.md` for the full spec
and why each decision was made.
"""

from __future__ import annotations

from collections.abc import Iterable
from functools import cache

from dot_apps.params.model import CanonicalParam, ParamType, is_valid_identifier

# Idiom template per param type. Token replacements:
#   {p}   — the param name (without the leading $)
#   {col} — the column expression to filter
# Use `idiom_for(param)` to render; see below.
CONTRACT_A_IDIOMS: dict[str, str] = {
    ParamType.SELECT.value: "(${p} IS NULL OR {col} = ${p})",
    ParamType.MULTI_SELECT.value: "(${p} IS NULL OR {col} IN ${p})",
    ParamType.SEARCHABLE_MULTI_SELECT.value: "(${p} IS NULL OR {col} IN ${p})",
    ParamType.TOGGLE.value: "(${p} IS NULL OR {col} = ${p})",
    ParamType.NUMBER.value: "(${p} IS NULL OR {col} >= ${p})",
    ParamType.DATE.value: "(${p} IS NULL OR {col} >= ${p})",
    ParamType.DATE_RANGE.value: ("(${p} IS NULL OR {col} >= ${p}) AND (${p}_end IS NULL OR {col} < ${p}_end)"),
    # Same two-guard shape as date_range: a preset resolves into ${p} with
    # ${p}_end NULL (the end guard collapses), while the widget's "Custom
    # range" sub-option fills both bounds.
    ParamType.RELATIVE_DATE.value: ("(${p} IS NULL OR {col} >= ${p}) AND (${p}_end IS NULL OR {col} < ${p}_end)"),
    ParamType.TEXT.value: "(${p} IS NULL OR {col} ILIKE '%' || ${p} || '%')",
    ParamType.IDENTIFIER.value: "$[{p}]",
    ParamType.JSON.value: "$json({p})",
    # A tree renders its own whole predicate over its level columns (TRUE when
    # nothing is picked), so it stands alone with no column and no guard.
    ParamType.TREE.value: "${p}",
}


# Short per-type description for prompt/skill docs.
CONTRACT_A_DESCRIPTIONS: dict[str, str] = {
    ParamType.SELECT.value: "single-value dropdown",
    ParamType.MULTI_SELECT.value: "multi-value dropdown",
    ParamType.SEARCHABLE_MULTI_SELECT.value: "multi-value dropdown with search (use for large option lists)",
    ParamType.TOGGLE.value: "boolean on/off switch",
    ParamType.NUMBER.value: "number input",
    ParamType.DATE.value: "single date",
    ParamType.DATE_RANGE.value: "date range {start, end}",
    ParamType.RELATIVE_DATE.value: "relative date preset (last_30_days, mtd, ...) with a built-in custom-range sub-option",
    ParamType.TEXT.value: "free text",
    ParamType.IDENTIFIER.value: "column or metric name (goes in SELECT / GROUP BY)",
    ParamType.JSON.value: "JSON subtree injection (API queries only)",
    ParamType.TREE.value: "hierarchy selection (a whole predicate over its level columns)",
}


# Where each type's default value sits in the filter-inactive contract.
# "None" means: no default → filter inactive → show all rows.
CONTRACT_A_DEFAULTS: dict[str, str] = {
    ParamType.SELECT.value: "None (filter inactive — shows all)",
    ParamType.MULTI_SELECT.value: "None (filter inactive — shows all)",
    ParamType.SEARCHABLE_MULTI_SELECT.value: "None (filter inactive — shows all)",
    ParamType.TOGGLE.value: "None (filter inactive — shows both states)",
    ParamType.NUMBER.value: "None (filter inactive)",
    ParamType.DATE.value: "None (filter inactive)",
    ParamType.DATE_RANGE.value: 'None (filter inactive — set `default="start..end"` if a bounded scan is wanted)',
    ParamType.RELATIVE_DATE.value: "Agent picks per context (e.g. `last_quarter`)",
    ParamType.TEXT.value: "None (filter inactive)",
    ParamType.IDENTIFIER.value: "REQUIRED (identifiers cannot be null)",
    ParamType.JSON.value: "Per-API convention",
    ParamType.TREE.value: "None (filter inactive, shows all)",
}


# Patterns the LLM must never emit in a compiled template. Each entry is
# `(pattern, why)` for surfacing to the agent via build errors.
FORBIDDEN_PATTERNS: list[tuple[str, str]] = [
    (
        "$p = 'All'",
        "'All' is not a DB value. Use NULL-guard idiom: ($p IS NULL OR col = $p). "
        "Empty filter → $p is NULL → predicate TRUE → all rows shown.",
    ),
    (
        "$p = true / $p = false",
        "Toggle values substitute as TRUE/FALSE literals; comparing to those "
        "creates tautologies. Use ($p IS NULL OR col = $p).",
    ),
    (
        "bare IN $p (no NULL guard)",
        "Empty multi-select becomes `IN (NULL)` which matches zero rows. Always wrap: ($p IS NULL OR col IN $p).",
    ),
    (
        "BETWEEN $a AND $b for date_range",
        "date_range expands to $name + $name_end. Use two guarded predicates: "
        "($p IS NULL OR col >= $p) AND ($p_end IS NULL OR col < $p_end).",
    ),
    (
        "database.schema.table in FROM",
        "Three-part names break connections that only accept schema.table. "
        "Use the schema-qualified form the catalog provides.",
    ),
]


def _render_template(template: str, pname: str, col: str = "col") -> str:
    """Render a Contract A idiom template, substituting param name and column.

    Uses literal `str.replace` (not `.format`) so the `$` chars in the
    SQL markers pass through cleanly and we don't have to double-escape
    curly braces in the template source.
    """
    return template.replace("{p}", pname).replace("{col}", col)


def idiom_for(param: CanonicalParam, col: str = "col") -> str:
    """Return the Contract A idiom for a given param.

    Example:
        idiom_for(CanonicalParam(name="status", type="select"))
        # → "($status IS NULL OR col = $status)"
    """
    template = CONTRACT_A_IDIOMS.get(param.type, "")
    pname = param.name or "p"
    return _render_template(template, pname, col)


def idiom_for_type(param_type: str, pname: str = "p", col: str = "col") -> str:
    """Render the idiom for a bare type string (no CanonicalParam needed)."""
    template = CONTRACT_A_IDIOMS.get(param_type, "")
    return _render_template(template, pname, col)


def format_as_markdown() -> str:
    """Render Contract A as a markdown block.

    Used by docs / skill.md (so the canonical grammar has exactly one
    source). Keep output width <= 100 chars so it reads cleanly in
    both raw markdown and rendered previews.
    """
    lines: list[str] = []
    lines.append("| Type | SQL idiom | Default policy |")
    lines.append("|------|-----------|----------------|")
    for ptype in CONTRACT_A_IDIOMS:
        idiom = _render_template(CONTRACT_A_IDIOMS[ptype], ptype, "col")
        default = CONTRACT_A_DEFAULTS.get(ptype, "—")
        # Escape pipe chars inside markdown cells.
        idiom_md = idiom.replace("|", "\\|")
        lines.append(f"| `{ptype}` | `{idiom_md}` | {default} |")
    lines.append("")
    lines.append("**Forbidden patterns (build will fail):**")
    lines.append("")
    for pattern, why in FORBIDDEN_PATTERNS:
        lines.append(f"- `{pattern}` — {why}")
    return "\n".join(lines)


def format_for_compile_prompt(
    params: Iterable[CanonicalParam],
    connector_type: str | None = None,
    table_columns: Iterable[str] | None = None,
) -> str:
    """Return the connector-aware marker block injected into the compile prompt.

    SQL connectors use Contract A. Semantic-layer connectors need their native
    filter channel instead: Looker markers belong in ``explore(filters=...)``
    and Malloy markers belong in a ``where:`` expression. ``table_columns`` are
    the lead table's catalog columns, which confirm a filter's default column.
    """
    plist = [p for p in params if p is not None]
    if not plist:
        return ""

    normalized_connector = (connector_type or "").lower()
    if normalized_connector == "looker":
        return _format_looker_compile_prompt(plist)
    if normalized_connector == "malloy":
        return _format_malloy_compile_prompt(plist)
    if normalized_connector == "cubejs":
        return _format_cube_compile_prompt(plist, frozenset(table_columns or ()))

    lines = [
        "IMPORTANT: Every param below MUST be referenced in your SQL using the",
        "exact idiom shown. No other forms are accepted — the build step fails",
        "on any violation and the error comes back to this prompt.",
        "",
        "RULES:",
        "  • Every declared param must appear in the WHERE clause (or SELECT / GROUP BY for identifiers).",
        "  • Scalar filters always use the NULL-guard paren form so nothing",
        "    selected ⇒ filter is inactive ⇒ all rows shown.",
        "  • Parentheses MUST balance. Every `($p IS NULL OR col OP $p)`",
        "    idiom needs its trailing `)`. Chaining 5 filters with AND means",
        "    5 opening `(` and 5 closing `)` — count them before emitting.",
        "  • Never emit `$p = 'All'`, `$p = true`, `$p = false`, or bare",
        "    `IN $p` without the NULL guard. These are build errors.",
        "  • date_range expands to `$name` (start) + `$name_end` (end).",
        "  • identifier params use `$[name]` inside SELECT / GROUP BY only.",
    ]
    known_columns = frozenset(table_columns or ())
    columns = [_sql_filter_column(p, normalized_connector, known_columns) for p in plist]
    if any(col and "{col}" in CONTRACT_A_IDIOMS.get(p.type, "") for p, col in zip(plist, columns, strict=True)):
        lines.append(
            "  • Each filter applies to the column its idiom below names, on the table's own rows before any"
            " GROUP BY. Never swap in another column, such as a pre-bucketed month column, even when you"
            " group by it. Qualify the column with its table's alias when you join."
        )
    if any(p.type == ParamType.TREE.value for p in plist):
        lines.append(
            "  • tree params are a whole predicate: write `AND $name` on its own where the"
            " listed level columns are in scope unqualified (e.g. the CTE over the dimension table)."
        )

    where_examples = [
        idiom_for(p, col=col or "col")
        for p, col in zip(plist, columns, strict=True)
        if p.type not in {ParamType.IDENTIFIER.value, ParamType.JSON.value}
    ]
    if where_examples:
        lines.extend(
            [
                "",
                "Example WHERE clause using ONLY the declared params below:",
            ]
        )
        for idx, example in enumerate(where_examples):
            prefix = "  WHERE" if idx == 0 else "    AND"
            lines.append(f"{prefix} {example}")

    identifier_examples = [idiom_for(p) for p in plist if p.type == ParamType.IDENTIFIER.value]
    if identifier_examples:
        lines.extend(
            [
                "",
                "Identifier example using ONLY declared identifier params:",
                f"  SELECT {identifier_examples[0]} AS bucket",
                f"  GROUP BY {identifier_examples[0]}",
            ]
        )

    lines.extend(["", "Declared params for this query:"])
    for idx, p in enumerate(plist):
        name = p.name or f"param_{idx + 1}"
        descr = p.description or p.label or CONTRACT_A_DESCRIPTIONS.get(p.type, p.type)
        example = idiom_for(p, col=columns[idx] or "col")
        lines.append(f"  • ${name} — {descr}")
        lines.append(f"      idiom: {example}")
        if p.type == ParamType.TREE.value and p.levels:
            lines.append(f"      levels: {', '.join(p.levels)}")
    return "\n".join(lines)


def _format_looker_compile_prompt(params: list[CanonicalParam]) -> str:
    lines = [
        "IMPORTANT: Emit Looker Explore syntax, not warehouse SQL filter predicates.",
        "Every declared value param MUST be threaded into the explore call's filters dict.",
        'Use a fully-qualified Looker field and a quoted marker: filters={"qualified.field":"$param"}.',
        "Keep one filters={...} dict on explore(...) and put every value filter in that dict.",
        "Do not put app params in an outer SQL WHERE clause; Looker must apply them before aggregation.",
        "Keep result limits bounded (normally <= 5000, and <= 500 for high-cardinality detail tables).",
        "Prefer an existing canonical Looker measure over rebuilding the same business metric from dimensions.",
        "Do not reconstruct a named metric with COUNT DISTINCT, SUM, AVG, or other outer SQL when the model exposes it.",
        "Measures are already aggregated at the Explore grain. For an all-measure KPI request, select only those measures",
        "and project the returned row directly; do not add a dimension merely to aggregate the measures again.",
        "Percentages, rates, ratios, averages, and distinct-count measures are non-additive. Never SUM or AVG them",
        "in outer SQL unless the user explicitly asks for a mathematically valid second-stage statistic.",
        "Treat source descriptions, field labels, and formats as authoritative for units. Choose a currency-specific measure",
        "such as *_eur when required and preserve that currency in the output alias; never invent or silently convert currency.",
        "When the request includes an OUTPUT COLUMNS contract, never return a bare explore(...). Wrap it in a CTE and",
        "project each field through an explicit short App-owned alias matching that contract. Do not use view.field or",
        "view_field as the output alias: Looker remaps native field keys to display labels at runtime.",
        "Unset values are removed from the filters dict by Dot at render time.",
        "Multi-select and date-range values still use one quoted marker; Dot formats Looker filter expressions.",
        "Identifier params use $[name] only where a Looker field identifier is accepted.",
        "",
        "Example shape using the declared params below:",
    ]
    value_params = [p for p in params if p.type not in {ParamType.IDENTIFIER.value, ParamType.JSON.value}]
    if value_params:
        entries = ", ".join(
            f'{_semantic_field(p, idx)}: "${p.name or f"param_{idx + 1}"}"' for idx, p in enumerate(value_params)
        )
        lines.append(f'  explore(name="model.explore", fields=["view.measure"], filters={{{entries}}})')
    else:
        lines.append('  explore(name="model.explore", fields=["view.measure"])')

    lines.extend(["", "Declared params for this query:"])
    for idx, param in enumerate(params):
        name = param.name or f"param_{idx + 1}"
        description = param.description or param.label or CONTRACT_A_DESCRIPTIONS.get(param.type, param.type)
        if param.type == ParamType.IDENTIFIER.value:
            placement = f"field identifier $[{name}]"
        elif param.type == ParamType.JSON.value:
            placement = "unsupported in Looker Explore templates"
        else:
            placement = f'filters={{{_semantic_field(param, idx)}: "${name}"}}'
        lines.append(f"  • ${name} — {description}")
        lines.append(f"      placement: {placement}")
    return "\n".join(lines)


def _format_malloy_compile_prompt(params: list[CanonicalParam]) -> str:
    lines = [
        "IMPORTANT: Emit native Malloy, beginning with `run:`. Do not emit SQL.",
        "Every declared param MUST appear in the Malloy query so the app filter is not inert.",
        "Put row filters inside the query block with lowercase `where:`; never write SQL `WHERE`.",
        "Use Malloy operators (`=`, `?`, `~`, `and`) and never SQL `IN`, `ILIKE`, or `BETWEEN`.",
        "Guard every optional value filter with `($param is null or ...)` so an unset control shows all rows.",
        "A date-range marker represents the whole native range: write exactly `($period is null or field ? $period)`. "
        "Dot expands it to `@start to @end`; never use `$period.start`, `$period.end`, or reuse `$period` for two bounds. "
        "If you choose explicit bounds, guard `$period` and `$period_end` separately.",
        "Use model-qualified field names when the model context requires qualification.",
        "Keep result limits bounded (normally <= 5000, and <= 500 for high-cardinality detail tables).",
        "Do not quote a $marker yourself; Dot safely renders the Malloy literal.",
        "",
        "Native Malloy placement for each declared param:",
    ]
    first_example_placement: str | None = None
    for idx, param in enumerate(params):
        name = param.name or f"param_{idx + 1}"
        field = _malloy_semantic_field(param, idx)
        if param.type == ParamType.IDENTIFIER.value:
            placement = f"group_by: $[{name}]"
        elif param.type == ParamType.JSON.value:
            placement = "unsupported in Malloy query templates"
        else:
            operator = {
                ParamType.MULTI_SELECT.value: "?",
                ParamType.SEARCHABLE_MULTI_SELECT.value: "?",
                ParamType.DATE_RANGE.value: "?",
                ParamType.DATE.value: "?",
                ParamType.RELATIVE_DATE.value: "~",
                ParamType.NUMBER.value: ">=",
            }.get(param.type, "=")
            placement = f"where: (${name} is null or {field} {operator} ${name})"
        description = param.description or param.label or CONTRACT_A_DESCRIPTIONS.get(param.type, param.type)
        lines.append(f"  • ${name} — {description}")
        lines.append(f"      placement: {placement}")
        if idx == 0 and param.type != ParamType.JSON.value:
            first_example_placement = placement

    lines.extend(["", "Example query shape:", "  run: source_name -> {"])
    if first_example_placement is not None:
        lines.append(f"    {first_example_placement}")
    if not (first_example_placement or "").startswith("group_by:"):
        lines.append("    group_by: dimension_name")
    lines.extend(["    aggregate: measure_name", "  }"])
    return "\n".join(lines)


_CUBE_RANGE_TYPES = frozenset({ParamType.DATE_RANGE.value, ParamType.RELATIVE_DATE.value})
_CUBE_OPERATORS = {
    ParamType.NUMBER.value: "gte",
    ParamType.DATE.value: "afterOrOnDate",
    ParamType.TEXT.value: "contains",
}


def _format_cube_compile_prompt(params: list[CanonicalParam], table_columns: frozenset[str]) -> str:
    lines = [
        "IMPORTANT: Emit Cube query JSON, not SQL. Every declared param MUST appear in the query so the app",
        "filter is not inert, on the member its placement below names.",
        'A value filter goes in "filters" with the marker as its only value: "values": ["$name"]. Dot binds',
        "the picked value (every picked value of a multi-select) and removes the whole filter when nothing is picked.",
        'A date range goes on its time member in "timeDimensions" as "dateRange": "$name", in the same entry as',
        "the member's granularity when the card groups by period. Dot binds the picked range (both days included)",
        "or Cube's phrase for a preset, and removes the dateRange when nothing is picked. Never write the range's",
        'dates yourself, never also filter that member in "filters", and never use a $name_end marker.',
        'An identifier param is "$[name]" as a whole entry of "measures" or "dimensions".',
        "",
        "Placement for each declared param:",
    ]
    for idx, param in enumerate(params):
        name = param.name or f"param_{idx + 1}"
        member = _cube_member(param, idx, table_columns)
        if param.type == ParamType.IDENTIFIER.value:
            placement = f'"measures" or "dimensions": ["$[{name}]"]'
        elif param.type in {ParamType.JSON.value, ParamType.TREE.value}:
            placement = "unsupported in Cube query templates"
        elif param.type in _CUBE_RANGE_TYPES:
            placement = f'"timeDimensions": [{{"dimension": "{member}", "dateRange": "${name}"}}]'
        else:
            operator = _CUBE_OPERATORS.get(param.type, "equals")
            placement = f'"filters": [{{"member": "{member}", "operator": "{operator}", "values": ["${name}"]}}]'
        description = param.description or param.label or CONTRACT_A_DESCRIPTIONS.get(param.type, param.type)
        lines.append(f"  • ${name}: {description}")
        lines.append(f"      placement: {placement}")
    return "\n".join(lines)


def _cube_member(param: CanonicalParam, index: int, table_columns: frozenset[str]) -> str:
    """The Cube member a filter is threaded onto, spelled as the lead cube lists it: an app may
    name `region` where the catalog lists `orders.region`."""
    column = _declared_column(param)
    if not column:
        return f"cube.member_{index + 1}"
    if column in table_columns:
        return column
    qualified = [name for name in table_columns if name.endswith(f".{column}")]
    return qualified[0] if len(qualified) == 1 else column


def _declared_column(param: CanonicalParam) -> str | None:
    """The column the App compiler threaded this param onto, when it is a plain identifier."""
    candidate = str(getattr(param, "column", "") or "").strip()
    return candidate if is_valid_identifier(candidate) else None


def _sql_filter_column(param: CanonicalParam, connector_type: str, known_columns: frozenset[str]) -> str | None:
    """The column the SQL compile prompt names for this filter, or None to keep `col`.

    Named when the author chose it (`column=` or `uses=`, so it differs from the filter's
    name) or the lead table has it. The App compiler falls back to the filter's own name
    and threads it unchecked when its catalog lookup missed, so that name may be no column.
    The model copies the idiom verbatim, so the name is spelled as this dialect reads it.
    A name the lead table's catalog lists is its exact case, quoted where an unquoted name
    would fold to another (a Postgres `createdAt`). Any other name is the author's spelling
    of an unknown case, so it stays unquoted for the database to fold: quoting a Snowflake
    `created_at` would ask for a lowercase column the table does not have. A keyword
    (`user`, `order`) is always quoted, an unlisted one in the case the database folds it to.
    """
    column = _declared_column(param)
    listed = column in known_columns
    if not column or (column == param.name and not listed):
        return None
    from dot_apps.params.rewrite import _DIALECT_MAP

    dialect = _DIALECT_MAP.get(connector_type, "")
    if not dialect:
        return column
    try:
        import sqlglot
        from sqlglot import exp

        sql_dialect = sqlglot.Dialect.get_or_raise(dialect)
        reserved = _reserved_words()
        parts = []
        for part in column.split("."):
            ident = exp.to_identifier(part, quoted=listed and sql_dialect.case_sensitive(part))
            if part.lower() in reserved:
                if not listed:
                    ident = sql_dialect.normalize_identifier(ident)
                ident.set("quoted", True)
            parts.append(ident.sql(dialect=sql_dialect))
        return ".".join(parts)
    except Exception:
        return column


@cache
def _reserved_words() -> frozenset[str]:
    """Every word one of the connectors' dialects reserves, by sqlglot's lists.

    sqlglot lists none for Postgres or Snowflake, so the union stands in for each dialect:
    quoting a name in the case the database reads it, where the word is not reserved,
    changes nothing.
    """
    import sqlglot

    from dot_apps.params.rewrite import _DIALECT_MAP

    words: set[str] = set()
    for dialect in set(_DIALECT_MAP.values()):
        words |= set(sqlglot.Dialect.get_or_raise(dialect).generator_class.RESERVED_KEYWORDS)
    return frozenset(words)


def _semantic_field(param: CanonicalParam, index: int, *, quote: bool = True) -> str:
    """Use the catalog field threaded by the App compiler in prompt examples."""
    field = _declared_column(param) or f"qualified_field_{index + 1}"
    return f'"{field}"' if quote else field


def _malloy_semantic_field(param: CanonicalParam, index: int) -> str:
    """Quote every Malloy field-path segment used in compiler examples.

    Malloy has a broad, version-dependent keyword set (`month`, `year`, and
    `quarter` are common catalog fields that are also grammar keywords). The
    connector therefore quotes identifiers defensively. Prompt examples must
    follow the same rule or the query compiler learns an invalid range idiom.
    Dotted paths are segment-wise references, not one dotted identifier.
    """
    field = _semantic_field(param, index, quote=False)
    return ".".join(f"`{segment}`" for segment in field.split("."))


def scalar_types_with_null_guard() -> frozenset[str]:
    """Types whose idiom is `($p IS NULL OR col OP $p)` — i.e., all scalar
    filter types the validator must check for NULL-guard compliance.

    `relative_date` is included because its preset resolves at rewrite
    time, but the NULL-guard still applies when the user hasn't selected
    a preset.
    """
    return frozenset(
        {
            ParamType.SELECT.value,
            ParamType.TOGGLE.value,
            ParamType.NUMBER.value,
            ParamType.DATE.value,
            ParamType.DATE_RANGE.value,
            ParamType.RELATIVE_DATE.value,
            ParamType.TEXT.value,
        }
    )


def multi_select_types() -> frozenset[str]:
    """Types that must appear inside `IN $p` with a NULL-guard."""
    return frozenset(
        {
            ParamType.MULTI_SELECT.value,
            ParamType.SEARCHABLE_MULTI_SELECT.value,
        }
    )


__all__ = [
    "CONTRACT_A_DEFAULTS",
    "CONTRACT_A_DESCRIPTIONS",
    "CONTRACT_A_IDIOMS",
    "FORBIDDEN_PATTERNS",
    "format_as_markdown",
    "format_for_compile_prompt",
    "idiom_for",
    "idiom_for_type",
    "multi_select_types",
    "scalar_types_with_null_guard",
]
