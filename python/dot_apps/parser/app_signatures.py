"""Named signature functions for query + card artifacts.

Two primitives, same underlying SHA-256 truncation (`quick_hash`):
- `card_signature` — used by chart/html/table cards to invalidate the cached
  Plotly/SVG when the request, chart type, or first-rows shape changes.
- `query_signature` — used by the request-form query compiler to detect when
  a compiled SQL template must be regenerated (request text, connection,
  lead table, or params schema changes).

Signature values are stable across processes and machines (pure SHA-256),
16 hex chars long. They are NOT cryptographic auth — only for cache keying.
"""

from __future__ import annotations

import hashlib
import json
from typing import Any


def quick_hash(content: str) -> str:
    """Stable 16-hex-char hash of a string. Matches the pre-refactor primitive."""
    return hashlib.sha256(content.encode()).hexdigest()[:16]


# How `app.viz.prep_df` prepares the values chart code draws. Bump it when that changes, so a
# figure persisted from the old values is drawn again from its cached chart code instead of
# served. 2: numbers are no longer rounded to 3 decimals.
CHART_DATA_PREP_VERSION = 2


def card_signature(
    card_id: str,
    request: str,
    chart_type: str,
    row_count: int,
    columns_preview: str = "",
    data_hash: str = "",
    org_id: str = "",
) -> str:
    """Signature for a chart/html card.

    `org_id` prefixes the content so signatures never collide across
    orgs even when two charts have identical (card_id, request,
    chart_type, row_count, columns, data_hash). `CHART_DATA_PREP_VERSION`
    ends it, so a persisted figure drawn from differently prepared
    values never matches.
    """
    prefix = f"{org_id}|" if org_id else ""
    content = (
        f"{prefix}{card_id}|{request}|{chart_type}|{row_count}|{columns_preview}|{data_hash}"
        f"|prep{CHART_DATA_PREP_VERSION}"
    )
    return quick_hash(content)


def chart_spec_signature(
    card_id: str,
    request: str,
    chart_type: str,
    columns_preview: str = "",
    org_id: str = "",
    variant: str = "",
) -> str:
    """Signature for a chart's *shape* — stable across filter and palette changes.

    A chart is a function `(data, palette) → figure`. The LLM produces
    the function (Plotly code); filter changes produce new data; theme
    changes inject a new `color_palette` into the executor's namespace.
    This signature changes only when the chart's structural identity
    does (request text edit, chart-type change, column rename), never on
    data- or palette-only differences.

    Paired with `card_signature` in a two-tier cache:
    - Tier 1 (disk, keyed on this sig): persisted Plotly code + viz_type,
      survives worker restarts and palette changes.
    - Tier 2 (memory LRU, keyed on `card_signature`): short-circuits
      identical-data repeat renders.

    The viz appender (`viz.py`) writes
    `fig.update_layout(colorway=color_palette)` — a reference to the
    runtime-injected variable, not a literal — so a tier-1 hit re-renders
    with whatever palette the executor was called with. Palette-bearing
    LLM literals inside the body of the LLM-generated code remain
    palette-specific (no way to know without re-compiling), but those
    are rare; the common case (colorway) is handled.

    `org_id` prefix matches `card_signature` — guards against accidental
    cross-org cache pollution.

    `variant` carries attributes that change the *compiled code* without
    touching request/type/columns — today the map template's `fmt` and
    `template` declarations. Empty for every other card, so all existing
    on-disk signatures stay valid.
    """
    prefix = f"{org_id}|" if org_id else ""
    content = f"{prefix}{card_id}|{request}|{chart_type}|{columns_preview}"
    if variant:
        content += f"|{variant}"
    return quick_hash(content)


def map_chart_variant(chart_type: str, fmt: str | None, template: str | None) -> str:
    """Signature variant for map-only attrs that alter the emitted code.

    Changing `fmt="percent-unit"` or `template="off"` leaves request, type,
    and columns untouched, so without this the prewarmed spec from before the
    edit would keep serving and the declaration would silently never take
    effect. Non-map charts and undeclared maps return "" — their signatures
    are unchanged.
    """
    if chart_type != "map":
        return ""
    parts = []
    if (template or "").strip().lower() == "off":
        parts.append("template=off")
    fmt_norm = (fmt or "").strip().lower()
    if fmt_norm:
        parts.append(f"fmt={fmt_norm}")
    return ",".join(parts)


def card_rows_hash(rows: list[dict[str, Any]]) -> str:
    """Compact hash of a dataset's shape (first + middle + last row + count).

    Sampling three positions catches the common case where the first and
    last rows stay stable while the middle changes (e.g. a time-series
    that grew by one day) — without the cost of hashing every row.
    """
    if not rows:
        return ""
    mid_row = rows[len(rows) // 2]
    sample = f"{rows[0]}|{mid_row}|{rows[-1]}|{len(rows)}"
    return quick_hash(sample)


def compile_param_inputs(params: list[dict[str, Any]] | None) -> list[dict[str, str]]:
    """The fields of a query's threaded filters that can change its compiled SQL: name, type
    and column (a tree's column lists its levels), sorted by name.

    The compile prompt gives each filter the idiom these three spell. Its label or description
    only words the filter, its default is bound only to check a candidate, and its options,
    widget and the rest are what the control shows, so editing them keeps the SQL. The app lock
    compares the same projection (`app_lock.normalize_lock_params`).
    """
    projected = [
        {
            "name": str(p.get("name") or ""),
            "type": str(p.get("type") or ""),
            "column": str(p.get("column") or p.get("name") or ""),
        }
        for p in (params or [])
    ]
    return sorted(projected, key=lambda d: d["name"])


def _legacy_params_schema(params: list[dict[str, Any]] | None) -> str:
    """How signatures stored before #5977 hashed a query's filters: every field of each, label,
    default and options included."""
    normalized = sorted(
        (dict(sorted(p.items(), key=lambda kv: kv[0])) for p in (params or [])),
        key=lambda d: d.get("name", ""),
    )
    return json.dumps(normalized, sort_keys=True, default=str)


def query_signature(
    request: str,
    connection_id: str,
    lead_table: str,
    params: list[dict[str, Any]] | None = None,
    connector_type: str = "",
    declared_query_type: str = "",
    effective_connection: str = "",
    *,
    legacy: bool = False,
) -> str:
    """Signature for a request-form query's compiled SQL template.

    Changes whenever:
    - the natural-language request text changes
    - the connection changes (different schemas ⇒ different SQL)
    - the lead table changes
    - a threaded filter is added, removed, renamed, retyped or pointed at another column
    - the effective connector or declared semantic type changes
    - a plugin proxy is retargeted to another effective backend

    Does NOT change when param values, or a filter's label, default or options, change: none
    of them reaches the SQL (`compile_param_inputs`).

    `legacy` gives the form a template stored before #5977 carries for the same inputs.
    """
    schema = _legacy_params_schema(params) if legacy else json.dumps(compile_param_inputs(params), sort_keys=True)
    content = f"{request}||{connection_id}||{lead_table}||{schema}"
    if connector_type or declared_query_type:
        content += f"||connector={connector_type}||declared={declared_query_type}"
    if effective_connection:
        content += f"||effective={effective_connection}"
    return quick_hash(content)


def params_schema_from_dict(
    params_dict: dict[str, Any],
) -> list[dict[str, Any]]:
    """Build the params_schema list `query_signature` expects from a
    ``dict[str, CanonicalParam]`` (the shape stored in ``DotConfig.params``).

    The dict key IS the name field — CanonicalParam.name is typically None
    for dot-config dict-shaped params, so ``model_dump(exclude_none=True)``
    omits it. Promote the key explicitly so signatures computed here match
    what ``compile_query_request`` emits (where the agent-supplied param
    list carries explicit ``name`` fields).
    """
    schema: list[dict[str, Any]] = []
    for name, p in params_dict.items():
        dumped = p.model_dump(exclude_none=True) if hasattr(p, "model_dump") else dict(p)
        dumped.setdefault("name", name)
        schema.append(dumped)
    return schema


__all__ = [
    "CHART_DATA_PREP_VERSION",
    "card_rows_hash",
    "card_signature",
    "chart_spec_signature",
    "compile_param_inputs",
    "map_chart_variant",
    "params_schema_from_dict",
    "query_signature",
    "quick_hash",
]
