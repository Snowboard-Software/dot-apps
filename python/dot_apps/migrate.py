"""Deterministic migrator for legacy Dot Cloud `.app` files (`dot-app migrate`).

Converts legacy `<chart source="..." type="..." request="..."/>` prose charts into
declarative native charts (`x`, `y`, `series`, `mode`, `sort`, `fmt`, `show-values`, etc.),
copies pre-rendered `*.chart.json` artifacts into `{app_stem}.assets/` for offline playback
(such as `type="map"`), and optionally ejects `.app.lock` queries into literal SQL/Malloy.
"""

from __future__ import annotations

import contextlib
import difflib
import html
import json
import re
import shutil
import tempfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, TypeGuard

from bs4 import BeautifulSoup

from dot_apps.lock import eject_locked_queries_to_source, load_app_lock_detailed
from dot_apps.parser import DotDocument, parse_dot_html
from dot_apps.parser.app_parser import (
    CARD_TAG_NAMES,
    NATIVE_CHART_ATTRS,
    NATIVE_COLUMN_CHART_TYPES,
    iter_card_ids,
)
from dot_apps.parser.app_query_bodies import mask_markdown_bodies, mask_query_bodies, restore_query_bodies
from dot_apps.runtime.engine import (
    AppRuntimeEngine,
    ValidationIssue,
    _sibling_chart_artifact_paths,
    resolve_confined_asset_root,
    validate_chart_artifact_file,
)

_ENCODING_ATTRS = frozenset({"x", "y", "path", "col", "value"})
_TIME_COL_HINTS = (
    "date",
    "month",
    "quarter",
    "year",
    "week",
    "day",
    "period",
    "time",
    "timestamp",
    "dt",
    "ym",
)

# Match an opening <chart ...> or <chart ... /> tag safely (handles quoted '>' inside attr values).
_CHART_OPEN_TAG_RE = re.compile(
    r"""<chart\b(?P<attrs>(?:"[^"]*"|'[^']*'|[^>"'])*?)(?P<self_close>/?)>""",
    re.IGNORECASE | re.DOTALL,
)
_ATTR_RE = re.compile(
    r"""([A-Za-z_:][A-Za-z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?""",
    re.DOTALL,
)
_SKIP_BLOCK_RE = re.compile(
    r"<!--.*?-->|<script\b[^>]*>.*?</script\s*>|<style\b[^>]*>.*?</style\s*>",
    re.IGNORECASE | re.DOTALL,
)


@dataclass
class ChartMigration:
    card_id: str
    source: str
    before_type: str
    after_type: str
    added_attrs: dict[str, str] = field(default_factory=dict)
    artifact_copied: str | None = None
    skipped_reason: str | None = None


@dataclass
class MigrationResult:
    app_path: Path
    changed: bool = False
    written: bool = False
    ejected_queries: list[str] = field(default_factory=list)
    migrated_charts: list[ChartMigration] = field(default_factory=list)
    copied_artifacts: list[str] = field(default_factory=list)
    diff: str = ""
    validation_errors: list[ValidationIssue] = field(default_factory=list)
    validation_warnings: list[ValidationIssue] = field(default_factory=list)


def _is_numeric_value(val: Any) -> TypeGuard[int | float]:
    if isinstance(val, bool) or val is None:
        return False
    return isinstance(val, (int, float))


def _classify_columns(
    columns: list[str],
    rows: list[dict[str, Any]],
    col_types: dict[str, str] | None = None,
) -> tuple[list[str], list[str]]:
    """Return `(categorical_cols, numeric_cols)` preserving column declaration order."""
    cat_cols: list[str] = []
    num_cols: list[str] = []
    types_map = {k.lower(): v for k, v in (col_types or {}).items()}
    for col in columns:
        sample_vals = [r.get(col) for r in rows[:25] if isinstance(r, dict) and r.get(col) is not None]
        if sample_vals:
            if all(_is_numeric_value(v) for v in sample_vals):
                num_cols.append(col)
            else:
                cat_cols.append(col)
        elif types_map.get(col.lower()) == "number":
            num_cols.append(col)
        else:
            cat_cols.append(col)
    return cat_cols, num_cols


def _mentioned_columns(request_text: str, columns: list[str]) -> list[str]:
    """Return columns explicitly named in `request_text`, ordered by first appearance."""
    req_lower = request_text.lower()
    hits: list[tuple[int, str]] = []
    for col in columns:
        col_l = col.lower()
        # Match exact identifier or space-separated version (e.g. `new_users` or `new users`)
        variants = [re.escape(col_l)]
        if "_" in col_l:
            variants.append(re.escape(col_l.replace("_", " ")))
        best_pos: int | None = None
        for pat in variants:
            m = re.search(rf"(?<![a-z0-9_]){pat}(?![a-z0-9_])", req_lower)
            if m and (best_pos is None or m.start() < best_pos):
                best_pos = m.start()
        if best_pos is not None:
            hits.append((best_pos, col))
    hits.sort(key=lambda item: item[0])
    return [col for _, col in hits]


def _pick_time_col(cols: list[str]) -> str | None:
    for col in cols:
        low = col.lower()
        if any(
            tok == low or low.endswith(f"_{tok}") or low.startswith(f"{tok}_") or tok in low for tok in _TIME_COL_HINTS
        ):
            return col
    return None


def _axis_mentioned_col(request_text: str, axis: str, columns: list[str]) -> str | None:
    """Find a column explicitly tied to `x-axis` or `y-axis` (e.g. 'month on x-axis' or 'source on y-axis')."""
    req_lower = request_text.lower()
    axis_pat = rf"{axis}[\s-]*axis"
    for col in columns:
        col_l = col.lower()
        variants = [re.escape(col_l)]
        if "_" in col_l:
            variants.append(re.escape(col_l.replace("_", " ")))
        for pat in variants:
            # e.g. "month on x-axis", "source on the y-axis", "x-axis: month"
            if re.search(rf"(?<![a-z0-9_]){pat}(?![a-z0-9_])\s+(?:on\s+(?:the\s+)?)?{axis_pat}", req_lower):
                return col
            if re.search(rf"{axis_pat}\s*(?:is|=|:|as)?\s*(?:the\s+)?(?<![a-z0-9_]){pat}(?![a-z0-9_])", req_lower):
                return col
    return None


def _numeric_max(rows: list[dict[str, Any]], cols: list[str]) -> float | None:
    vals: list[float] = []
    for r in rows[:50]:
        if not isinstance(r, dict):
            continue
        for c in cols:
            v = r.get(c)
            if _is_numeric_value(v):
                vals.append(abs(float(v)))
    return max(vals) if vals else None


def infer_native_chart_attrs(
    *,
    chart_type: str,
    request_text: str,
    columns: list[str],
    rows: list[dict[str, Any]],
    existing_attrs: dict[str, str],
    col_types: dict[str, str] | None = None,
) -> tuple[str, dict[str, str]] | None:
    """Infer `(new_type, attrs_to_add)` for a legacy `<chart request="..."/>` given query schema & sample rows.

    Returns `None` when the chart cannot be converted cleanly (e.g. `type="map"` or no columns).
    """
    raw_type = (chart_type or "").strip().lower()
    req_lower = (request_text or "").lower()

    if raw_type == "map" or ("choropleth" in req_lower or "geo map" in req_lower):
        return None
    if not columns:
        return None

    cat_cols, num_cols = _classify_columns(columns, rows, col_types=col_types)
    mentioned = _mentioned_columns(request_text, columns)
    mentioned_cats = [c for c in mentioned if c in cat_cols]
    mentioned_nums = [c for c in mentioned if c in num_cols]

    # Determine target chart type
    target_type = raw_type or "bar"
    if "donut" in req_lower or ("pie" in req_lower and raw_type in {"", "pie"}):
        target_type = "pie"
    elif "treemap" in req_lower:
        target_type = "treemap"
    elif "heatmap" in req_lower:
        target_type = "heatmap"
    elif "waterfall" in req_lower:
        target_type = "waterfall"
    elif "bubble" in req_lower:
        target_type = "bubble"
    elif "scatter" in req_lower:
        target_type = "scatter"
    elif "area" in req_lower and raw_type in {"", "line", "area"}:
        target_type = "area"
    elif target_type == "bar" and (
        "horizontal" in req_lower
        or "bar-h" in req_lower
        or (
            _axis_mentioned_col(request_text, "y", cat_cols) is not None
            and _axis_mentioned_col(request_text, "x", num_cols) is not None
        )
    ):
        target_type = "bar-h"

    added: dict[str, str] = {}

    # 1. Gauge / KPI
    if target_type in {"gauge", "kpi"}:
        col = mentioned_nums[0] if mentioned_nums else (num_cols[0] if num_cols else columns[0])
        added["col"] = col
        return target_type, added

    # 2. Heatmap
    if target_type == "heatmap":
        if len(cat_cols) >= 2 and num_cols:
            added["x"] = cat_cols[0]
            added["y"] = cat_cols[1]
            added["value"] = mentioned_nums[0] if mentioned_nums else num_cols[0]
            return target_type, added
        return None

    # 3. Treemap
    if target_type == "treemap":
        if cat_cols and num_cols:
            added["path"] = ",".join(mentioned_cats or cat_cols)
            added["y"] = mentioned_nums[0] if mentioned_nums else num_cols[0]
            return target_type, added
        return None

    # 4. Pie / Donut
    if target_type == "pie":
        x_col = mentioned_cats[0] if mentioned_cats else (cat_cols[0] if cat_cols else columns[0])
        y_col = (
            mentioned_nums[0]
            if mentioned_nums
            else (num_cols[0] if num_cols else (columns[1] if len(columns) > 1 else ""))
        )
        if not x_col or not y_col:
            return None
        added["x"] = x_col
        added["y"] = y_col
        if "donut" in req_lower and "donut" not in existing_attrs:
            added["donut"] = "true"
        if (
            any(k in req_lower for k in ("percent", "%", "show value", "show label"))
            and "show-values" not in existing_attrs
        ):
            added["show-values"] = "true"
        return target_type, added

    # 5. Scatter / Bubble
    if target_type in {"scatter", "bubble"}:
        if len(num_cols) < 2:
            return None
        nums = mentioned_nums if len(mentioned_nums) >= 2 else num_cols
        added["x"] = nums[0]
        added["y"] = nums[1]
        if target_type == "bubble":
            if len(nums) >= 3:
                added["size"] = nums[2]
            else:
                target_type = "scatter"
        if mentioned_cats or cat_cols:
            added["series"] = (mentioned_cats or cat_cols)[0]
        return target_type, added

    # 6. Waterfall
    if target_type == "waterfall":
        x_col = mentioned_cats[0] if mentioned_cats else (cat_cols[0] if cat_cols else columns[0])
        y_col = mentioned_nums[0] if mentioned_nums else (num_cols[0] if num_cols else "")
        if not x_col or not y_col:
            return None
        added["x"] = x_col
        added["y"] = y_col
        return target_type, added

    # 7. Cartesian charts: bar, bar-h, stacked-bar, stacked-bar-100, line, area, combo
    # Pick x-axis (note: in Dot Apps, `x` is ALWAYS the category/time axis, even for `bar-h`)
    x_col: str | None = None
    if target_type == "bar-h":
        x_col = _axis_mentioned_col(request_text, "y", cat_cols) or _axis_mentioned_col(request_text, "x", cat_cols)
    else:
        x_col = _axis_mentioned_col(request_text, "x", cat_cols)
    if not x_col:
        x_col = _pick_time_col(mentioned_cats) or _pick_time_col(cat_cols)
    if not x_col:
        x_col = mentioned_cats[0] if mentioned_cats else (cat_cols[0] if cat_cols else columns[0])

    other_cats = [c for c in cat_cols if c != x_col]
    avail_nums = [c for c in num_cols if c != x_col]
    if not avail_nums:
        return None
    mentioned_avail_nums = [c for c in mentioned_nums if c != x_col]

    # Pick y (single or multi-column wide CSV) and optional series (long-form)
    y_cols: list[str]
    series_col: str | None = None
    if len(mentioned_avail_nums) >= 2:
        y_cols = mentioned_avail_nums
    elif len(mentioned_avail_nums) == 1:
        y_cols = mentioned_avail_nums
        if other_cats:
            series_col = next((c for c in mentioned_cats if c != x_col), other_cats[0])
    elif not other_cats and len(avail_nums) >= 2:
        y_cols = avail_nums
    else:
        y_cols = [avail_nums[0]]
        if other_cats:
            series_col = next((c for c in mentioned_cats if c != x_col), other_cats[0])

    added["x"] = x_col
    added["y"] = ",".join(y_cols)
    if series_col and "series" not in existing_attrs:
        added["series"] = series_col

    kind = NATIVE_COLUMN_CHART_TYPES.get(target_type, "bar")
    allowed_attrs = NATIVE_CHART_ATTRS.get(kind, frozenset())

    # Stacking cues
    if "stack" in req_lower:
        if kind == "bar" and target_type not in {"stacked-bar", "stacked-bar-100"}:
            if "mode" in allowed_attrs and "mode" not in existing_attrs:
                added["mode"] = "stacked-100" if "100%" in req_lower else "stacked"
        elif kind == "line" and "stacked" in allowed_attrs and "stacked" not in existing_attrs:
            added["stacked"] = "true"

    # Sort cues
    if "sort" in allowed_attrs and "sort" not in existing_attrs:
        if any(k in req_lower for k in ("descending", "desc", "highest", "largest first", "top to bottom")):
            added["sort"] = "desc"
        elif any(k in req_lower for k in ("ascending", "asc", "lowest", "smallest first")):
            added["sort"] = "asc"

    # Format cues
    if "fmt" in allowed_attrs and "fmt" not in existing_attrs:
        if any(k in req_lower for k in ("currency", "dollar", "usd", "$")):
            added["fmt"] = "currency"
        elif any(k in req_lower for k in ("percent", "%")):
            max_val = _numeric_max(rows, y_cols)
            added["fmt"] = "percent-ratio" if (max_val is not None and max_val <= 1.5) else "percent-unit"

    # Value labels cue
    if (
        "show-values" in allowed_attrs
        and "show-values" not in existing_attrs
        and any(k in req_lower for k in ("show values", "data labels", "show numbers"))
    ):
        added["show-values"] = "true"

    return target_type, added


def _extract_inline_data_schemas(doc: DotDocument) -> dict[str, tuple[list[str], list[dict[str, Any]]]]:
    schemas: dict[str, tuple[list[str], list[dict[str, Any]]]] = {}
    for q in doc.queries:
        if q.kind != "data":
            continue
        try:
            parsed = json.loads(q.body or "[]")
        except Exception:
            continue
        if not isinstance(parsed, list):
            continue
        rows = [r for r in parsed if isinstance(r, dict)]
        cols: list[str] = []
        for r in rows:
            for k in r:
                if k not in cols:
                    cols.append(str(k))
        if cols:
            schemas[q.name] = (cols, rows)
    return schemas


_READ_ONLY_LEADING_KEYWORDS = frozenset({"SELECT", "VALUES", "TABLE", "FROM", "PIVOT", "UNPIVOT"})
_SQL_TOKEN_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_]*|[(),;]")


def _skip_balanced_parens(tokens: list[str], idx: int) -> int:
    """Given `tokens[idx] == '('`, return the index immediately after the matching `)` (or `len(tokens)`)."""
    depth = 0
    n = len(tokens)
    while idx < n:
        tok = tokens[idx]
        if tok == "(":
            depth += 1
        elif tok == ")":
            depth -= 1
            if depth == 0:
                return idx + 1
        idx += 1
    return n


def _check_statement_read_only_tokens(tokens: list[str]) -> str | None:
    """Inspect only statement-leading SQL keywords (including inside WITH CTEs), never function/column names."""
    i = 0
    n = len(tokens)
    while i < n and tokens[i] == "(":
        i += 1
    if i >= n:
        return None
    kw = tokens[i].upper()
    if kw == "WITH":
        i += 1
        if i < n and tokens[i].upper() == "RECURSIVE":
            i += 1
        while i < n:
            # CTE name
            if not tokens[i][0].isalpha() and tokens[i][0] != "_":
                return "Malformed WITH clause cannot be verified as read-only SQL."
            i += 1
            # Optional column list `(col1, col2)`
            if i < n and tokens[i] == "(":
                i = _skip_balanced_parens(tokens, i)
            # Expect `AS`
            if i >= n or tokens[i].upper() != "AS":
                return "Malformed WITH clause cannot be verified as read-only SQL."
            i += 1
            # Optional `[NOT] MATERIALIZED`
            if i < n and tokens[i].upper() == "NOT":
                i += 1
            if i < n and tokens[i].upper() == "MATERIALIZED":
                i += 1
            if i >= n or tokens[i] != "(":
                return "Malformed WITH clause cannot be verified as read-only SQL."
            body_end = _skip_balanced_parens(tokens, i)
            cte_body = tokens[i + 1 : body_end - 1]
            cte_err = _check_statement_read_only_tokens(cte_body)
            if cte_err:
                return cte_err
            i = body_end
            if i < n and tokens[i] == ",":
                i += 1
                continue
            break
        return _check_statement_read_only_tokens(tokens[i:])
    if kw in _READ_ONLY_LEADING_KEYWORDS:
        return None
    return (
        f"Mutating or non-read-only SQL statement '{kw}' is not allowed during migration schema inspection "
        "or --sample-live (only read-only SELECT/WITH queries may be inspected)."
    )


def _strip_sql_literals_and_comments(sql: str) -> str:
    """Remove SQL comments and quoted string/identifier literals so keyword scans only inspect SQL syntax."""
    out: list[str] = []
    n = len(sql)
    i = 0
    while i < n:
        ch = sql[i]
        if ch == "-" and i + 1 < n and sql[i + 1] == "-":
            nl = sql.find("\n", i)
            i = n if nl == -1 else nl
            out.append(" ")
            continue
        if ch == "/" and i + 1 < n and sql[i + 1] == "*":
            end = sql.find("*/", i + 2)
            i = n if end == -1 else end + 2
            out.append(" ")
            continue
        if ch in ("'", '"'):
            j = i + 1
            while j < n:
                if sql[j] == ch:
                    if j + 1 < n and sql[j + 1] == ch:
                        j += 2
                        continue
                    j += 1
                    break
                j += 1
            i = j
            out.append(" ")
            continue
        if ch == "$":
            m = re.match(r"\$([A-Za-z_][A-Za-z0-9_]*)?\$", sql[i:])
            if m:
                delim = m.group(0)
                end = sql.find(delim, i + len(delim))
                i = n if end == -1 else end + len(delim)
                out.append(" ")
                continue
        out.append(ch)
        i += 1
    return "".join(out)


def _sql_read_only_violation(sql: str) -> str | None:
    """Return a diagnostic message if `sql` contains multi-statement SQL or a non-read-only statement."""
    cleaned = _strip_sql_literals_and_comments(sql or "").strip()
    if not cleaned:
        return None
    # Strip a single trailing semicolon; reject any embedded semicolon separating multiple statements
    no_trailing = cleaned.rstrip("; \t\r\n")
    if ";" in no_trailing:
        return "Multi-statement SQL is not allowed during migration schema inspection or --sample-live."
    tokens = _SQL_TOKEN_RE.findall(no_trailing)
    return _check_statement_read_only_tokens(tokens)


def _inspect_query_schemas(
    app_path: Path,
    source: str,
    needed_queries: set[str],
    connections_path: Path | None,
    *,
    sample_live: bool = False,
) -> tuple[dict[str, tuple[list[str], list[dict[str, Any]], dict[str, str]]], dict[str, str]]:
    """Inspect schemas for non-inline queries needed for chart inference.

    Uses schema-only (`explain_only=True`) inspection by default and ALWAYS skips `trigger="action"`
    queries. Only executes read-only live sampling when `sample_live=True` is explicitly passed.
    Hydrates external `src=` query bodies on the candidate document before inspection and surfaces
    underlying diagnostics when schema discovery fails.
    """
    if not needed_queries:
        return {}, {}
    from dot_apps.parser.app_viewer_scope import ViewerScopeError, params_without_viewer_defaults

    schemas: dict[str, tuple[list[str], list[dict[str, Any]], dict[str, str]]] = {}
    diagnostics: dict[str, str] = {}
    with tempfile.TemporaryDirectory(prefix="dot-apps-migrate-") as tmp_cache:
        engine = AppRuntimeEngine(
            app_path,
            connections_path=connections_path,
            cache_dir=Path(tmp_cache),
            dev_mode=True,
        )
        try:
            doc, parse_errs = parse_dot_html(source)
            engine._hydrate_external_queries(app_path.resolve(), doc, parse_errs)
            cleared = params_without_viewer_defaults(doc.config.params)
            doc = doc.model_copy(update={"config": doc.config.model_copy(update={"params": cleared})})
            try:
                loaded = engine.load_app(app_path.stem)
            except ViewerScopeError:
                from dot_apps.runtime.engine import LoadedApp

                lock, lock_error = load_app_lock_detailed(app_path.resolve())
                entry = engine._parse_file_cached(app_path.resolve()).entry
                loaded = LoadedApp(
                    entry=entry,
                    source=source,
                    document=doc,
                    parse_errors=parse_errs,
                    lock=lock,
                    lock_error=lock_error,
                )
            loaded.document = doc
            # Enforce read-only DuckDB handles for all file-backed connections during migration inspection/sampling
            try:
                reg = engine._get_registry()
                for conn_cfg in reg.connections.values():
                    if conn_cfg.type.lower() == "duckdb" and conn_cfg.path and conn_cfg.path != ":memory:":
                        conn_cfg.read_only = True
            except Exception:
                pass

            def _sql_body_for_query(qobj: Any) -> str | None:
                if qobj.kind == "sql":
                    return qobj.body or ""
                if qobj.kind == "sql_request" and loaded.lock is not None:
                    ent = loaded.lock.by_name().get(qobj.name)
                    if (
                        ent is not None
                        and ent.compiled
                        and ent.connector_type != "malloy"
                        and ent.declared_query_type != "malloy"
                    ):
                        return str(ent.compiled)
                return None

            def _check_query_read_only(qobj: Any, seen: set[str] | None = None) -> str | None:
                visited = seen if seen is not None else set()
                if qobj.name in visited:
                    return None
                visited.add(qobj.name)
                sql_body = _sql_body_for_query(qobj)
                if sql_body is not None:
                    reason = _sql_read_only_violation(sql_body)
                    if reason:
                        return f"Skipped query '{qobj.name}': {reason}"
                for inp in qobj.inputs:
                    inp_q = by_name.get(inp)
                    if inp_q is not None:
                        sub_reason = _check_query_read_only(inp_q, visited)
                        if sub_reason:
                            return sub_reason
                return None

            by_name = {q.name: q for q in doc.queries}
            executed_cache: dict[str, Any] = {}
            for qname in sorted(needed_queries):
                q = by_name.get(qname)
                if q is None:
                    diagnostics[qname] = f"Query '{qname}' is not declared in this app."
                    continue
                if q.kind == "data":
                    continue
                if q.src_error:
                    diagnostics[qname] = q.src_error
                    continue
                if q.trigger == "action":
                    diagnostics[qname] = (
                        f"Skipped action query '{qname}' (trigger=\"action\" queries are never executed during migration)."
                    )
                    continue
                ro_violation = _check_query_read_only(q)
                if ro_violation:
                    diagnostics[qname] = ro_violation
                    continue

                # 1. Schema-only inspection first (never runs live query bodies)
                if q.kind != "python":
                    try:
                        res_exp = engine._execute_query(loaded, q, {}, {}, explain_only=True)
                        if res_exp.status == "completed" and res_exp.columns:
                            col_names = [c.name for c in res_exp.columns]
                            col_types = {c.name: c.type for c in res_exp.columns}
                            schemas[qname] = (col_names, [], col_types)
                            continue
                        if res_exp.status == "failed" and res_exp.error:
                            diagnostics[qname] = res_exp.error
                    except Exception as exc:
                        diagnostics[qname] = str(exc)

                # 2. Only execute live read-only sampling if `--sample-live` was explicitly opted into
                if not sample_live:
                    if qname not in diagnostics:
                        diagnostics[qname] = (
                            f"Schema-only inspection for '{qname}' ({q.kind}) returned no column metadata; "
                            "re-run with --sample-live to sample read-only rows."
                        )
                    continue

                # Run eligible read-only query (and any non-action upstream inputs) with driver-enforced read-only
                try:
                    if q.inputs:
                        for ev in engine.stream_app_runtime(
                            app_path.stem,
                            param_values={},
                            refresh=True,
                            only_queries={qname},
                            loaded=loaded,
                            read_only=True,
                        ):
                            if ev["type"] == "dataset":
                                from dot_apps.parser.app_models import DatasetResult

                                executed_cache[ev["query_name"]] = DatasetResult.model_validate(ev["dataset"])
                        res = executed_cache.get(qname)
                    else:
                        res = engine._execute_query(
                            loaded,
                            q,
                            {},
                            executed_cache,
                            explain_only=False,
                            read_only=True,
                        )
                    if res is not None and res.status == "completed" and res.columns:
                        col_names = [c.name for c in res.columns]
                        col_types = {c.name: c.type for c in res.columns}
                        schemas[qname] = (col_names, list(res.rows[:50]), col_types)
                        diagnostics.pop(qname, None)
                    elif res is not None and res.status == "failed" and res.error:
                        diagnostics[qname] = res.error
                except Exception as exc:
                    diagnostics[qname] = str(exc)
        except Exception as exc:
            for qname in needed_queries:
                diagnostics.setdefault(qname, str(exc))
        finally:
            with contextlib.suppress(Exception):
                engine.malloy_engine.stop()
    return schemas, diagnostics


def _inspect_live_schemas(
    app_path: Path,
    source: str,
    needed_queries: set[str],
    connections_path: Path | None,
    *,
    sample_live: bool = False,
) -> dict[str, tuple[list[str], list[dict[str, Any]]]]:
    """Back-compat wrapper returning `{query_name: (columns, rows)}` using schema-only inspection by default."""
    schemas, _diags = _inspect_query_schemas(
        app_path,
        source,
        needed_queries,
        connections_path,
        sample_live=sample_live,
    )
    return {k: (v[0], v[1]) for k, v in schemas.items()}


def _is_safe_artifact_stem(name: str) -> bool:
    """Validate an artifact identifier as a single filename stem with no separators or traversal."""
    if not name or "\x00" in name or "/" in name or "\\" in name:
        return False
    if name in {".", ".."} or ".." in Path(name).parts:
        return False
    if Path(name).name != name:
        return False
    fname = f"{name}.chart.json"
    return Path(fname).name == fname


def _find_artifact_in_dir(artifacts_dir: Path | None, card_id: str, source_name: str, app_stem: str) -> Path | None:
    if artifacts_dir is None or not artifacts_dir.is_dir():
        return None
    art_root = artifacts_dir.resolve()
    candidates: list[Path] = []
    safe_stem = app_stem if _is_safe_artifact_stem(app_stem) else ""
    for name in dict.fromkeys([card_id, source_name]):
        if not _is_safe_artifact_stem(name):
            continue
        candidates.append(art_root / f"{name}.chart.json")
        if safe_stem:
            candidates.append(art_root / f"{safe_stem}.assets" / f"{name}.chart.json")
        candidates.extend(
            [
                art_root / "cards" / f"{name}.chart.json",
                art_root / f"{name}.json",
                art_root / "cards" / f"{name}.json",
            ]
        )
    for cand in candidates:
        try:
            cand_resolved = cand.resolve()
        except OSError:
            continue
        if cand_resolved.is_relative_to(art_root) and cand_resolved.is_file():
            return cand_resolved
    return None


def _parse_tag_attrs(raw_attrs: str) -> list[tuple[str, str | None]]:
    out: list[tuple[str, str | None]] = []
    for m in _ATTR_RE.finditer(raw_attrs):
        key = m.group(1)
        if m.group(2) is not None:
            val: str | None = html.unescape(m.group(2))
        elif m.group(3) is not None:
            val = html.unescape(m.group(3))
        elif m.group(4) is not None:
            val = html.unescape(m.group(4))
        else:
            val = None
        out.append((key, val))
    return out


def _format_attr_value(val: str) -> str:
    escaped = val.replace("&", "&amp;").replace('"', "&quot;")
    return f'"{escaped}"'


def _rebuild_chart_open_tag(
    attrs_list: list[tuple[str, str | None]],
    *,
    new_type: str | None,
    added_attrs: dict[str, str],
    remove_request: bool,
    pin_id: str | None,
    self_close: str,
) -> str:
    rebuilt: list[tuple[str, str | None]] = []
    seen_keys: set[str] = set()
    for k, v in attrs_list:
        kl = k.lower()
        if remove_request and kl == "request":
            continue
        if kl == "type" and new_type is not None:
            rebuilt.append((k, new_type))
            seen_keys.add("type")
            continue
        if kl in added_attrs:
            rebuilt.append((k, added_attrs[kl]))
            seen_keys.add(kl)
            continue
        rebuilt.append((k, v))
        seen_keys.add(kl)

    if pin_id and "id" not in seen_keys:
        rebuilt.insert(0, ("id", pin_id))
        seen_keys.add("id")
    if new_type is not None and "type" not in seen_keys:
        rebuilt.append(("type", new_type))
        seen_keys.add("type")
    for k, v in added_attrs.items():
        if k.lower() not in seen_keys:
            rebuilt.append((k, v))
            seen_keys.add(k.lower())

    parts: list[str] = []
    for k, v in rebuilt:
        if v is None:
            parts.append(k)
        else:
            parts.append(f"{k}={_format_attr_value(v)}")
    joined = " ".join(parts)
    suffix = " /" if self_close else ""
    return f"<chart {joined}{suffix}>" if joined else f"<chart{suffix}>"


def migrate_app_file(
    app_path: Path,
    *,
    write: bool = False,
    eject_lock: bool = False,
    artifacts_dir: Path | None = None,
    connections_path: Path | None = None,
    validate: bool = True,
    sample_live: bool = False,
) -> MigrationResult:
    """Deterministically migrate a single `.app` file (dry-run unless `write=True`).

    Schema discovery uses schema-only inspection (`explain_only=True`) by default and never executes
    live query bodies or `trigger="action"` queries unless `sample_live=True` is explicitly passed
    (action queries are always skipped).
    """
    resolved = app_path.resolve()
    original_source = resolved.read_text(encoding="utf-8")
    working_source = original_source
    result = MigrationResult(app_path=resolved)

    # 1. Optional lockfile ejection
    if eject_lock:
        lock, _lock_err = load_app_lock_detailed(resolved)
        if lock is not None:
            reg_for_eject = None
            try:
                from dot_apps.connectors import ConnectionsRegistry

                reg_for_eject = ConnectionsRegistry.load(resolved.parent, config_path=connections_path)
            except Exception:
                reg_for_eject = None
            working_source, ejected = eject_locked_queries_to_source(working_source, lock, registry=reg_for_eject)
            result.ejected_queries = ejected

    # 2. Parse document & gather schemas
    doc, _parse_errs = parse_dot_html(working_source)
    inline_schemas = _extract_inline_data_schemas(doc)
    schemas: dict[str, tuple[list[str], list[dict[str, Any]], dict[str, str]]] = {
        k: (cols, rows, {}) for k, (cols, rows) in inline_schemas.items()
    }
    schema_diagnostics: dict[str, str] = {}

    # Map chart tags in document order to resolved card_ids
    masked_src, q_mask = mask_query_bodies(working_source)
    masked_src, _md_mask = mask_markdown_bodies(masked_src)
    soup = BeautifulSoup(masked_src, "html.parser")
    chart_card_ids: list[str] = [
        cid for tag, cid in iter_card_ids(soup.find_all(CARD_TAG_NAMES)) if tag.name == "chart"
    ]

    # Collect skipped spans (comments, <script>, <style>) in masked_src so regex only hits real <chart> tags
    skip_spans = [(m.start(), m.end()) for m in _SKIP_BLOCK_RE.finditer(masked_src)]

    def _in_skip(pos: int) -> bool:
        return any(s <= pos < e for s, e in skip_spans)

    chart_matches = [m for m in _CHART_OPEN_TAG_RE.finditer(masked_src) if not _in_skip(m.start())]

    # Determine which non-inline queries need schema inspection
    needed_live_queries: set[str] = set()
    for m in chart_matches:
        attrs_dict = {k.lower(): (v or "") for k, v in _parse_tag_attrs(m.group("attrs"))}
        if not attrs_dict.get("request", "").strip():
            continue
        if attrs_dict.get("type", "").strip().lower() == "plotly":
            continue
        if any(attrs_dict.get(a, "").strip() for a in _ENCODING_ATTRS):
            continue
        src_name = attrs_dict.get("source", "").strip()
        if src_name and src_name not in schemas:
            needed_live_queries.add(src_name)

    if needed_live_queries:
        inspected, schema_diagnostics = _inspect_query_schemas(
            resolved,
            working_source,
            needed_live_queries,
            connections_path,
            sample_live=sample_live,
        )
        schemas.update(inspected)

    ws_root = resolved.parent
    raw_assets_dir = resolved.parent / f"{resolved.stem}.assets"
    assets_root = resolve_confined_asset_root(raw_assets_dir, ws_root)
    art_dir_root = artifacts_dir.resolve() if (artifacts_dir is not None and artifacts_dir.is_dir()) else None
    existing_sibling_artifacts = _sibling_chart_artifact_paths(resolved, workspace_root=ws_root)
    # Each entry: (src_path, dst_path, rel_display, allowed_src_root)
    planned_artifact_copies: list[tuple[Path, Path, str, Path]] = []
    replacements: list[tuple[int, int, str]] = []

    for idx, m in enumerate(chart_matches):
        raw_attrs = m.group("attrs")
        self_close = m.group("self_close")
        attrs_list = _parse_tag_attrs(raw_attrs)
        attrs_dict = {k.lower(): (v or "") for k, v in attrs_list}

        req_text = attrs_dict.get("request", "").strip()
        if not req_text:
            continue
        before_type = attrs_dict.get("type", "").strip().lower()
        if before_type == "plotly":
            continue
        if any(attrs_dict.get(a, "").strip() for a in _ENCODING_ATTRS):
            continue

        explicit_id = attrs_dict.get("id", "").strip()
        src_name = attrs_dict.get("source", "").strip()
        # Match DashboardRenderer.vue: `node.attrs?.id || node.attrs?.source`
        renderer_card_id = explicit_id or src_name
        card_id = renderer_card_id or (chart_card_ids[idx] if idx < len(chart_card_ids) else "") or f"chart-{idx + 1}"

        # Case A: Sibling artifact already exists or can be copied from --artifacts-dir
        art_src = _find_artifact_in_dir(artifacts_dir, card_id, src_name, resolved.stem)
        sibling_src: Path | None = None
        if art_src is None:
            if _is_safe_artifact_stem(card_id) and card_id in existing_sibling_artifacts:
                sibling_src = existing_sibling_artifacts[card_id]
            elif _is_safe_artifact_stem(src_name) and src_name in existing_sibling_artifacts:
                sibling_src = existing_sibling_artifacts[src_name]

        cand_path = art_src if art_src is not None else sibling_src
        cand_root = art_dir_root if art_src is not None else assets_root

        # Reject unsafe/traversing authored identifiers before any artifact binding
        if (cand_path is not None or before_type == "map") and not _is_safe_artifact_stem(card_id):
            result.migrated_charts.append(
                ChartMigration(
                    card_id=card_id,
                    source=src_name,
                    before_type=before_type or "chart",
                    after_type=before_type or "chart",
                    skipped_reason=(
                        f"Refused unsafe chart identifier '{card_id}': artifact filenames must be a single "
                        "filename without path separators or '..'."
                    ),
                )
            )
            continue

        if cand_path is not None:
            if assets_root is None:
                result.migrated_charts.append(
                    ChartMigration(
                        card_id=card_id,
                        source=src_name,
                        before_type=before_type or "chart",
                        after_type=before_type or "chart",
                        skipped_reason=(
                            f"Refused chart artifact: destination '{raw_assets_dir.name}' resolves outside the app workspace."
                        ),
                    )
                )
                continue
            try:
                cand_resolved = cand_path.resolve()
                dest_name = f"{card_id}.chart.json"
                dest_path = (assets_root / dest_name).resolve()
            except OSError as exc:
                result.migrated_charts.append(
                    ChartMigration(
                        card_id=card_id,
                        source=src_name,
                        before_type=before_type or "chart",
                        after_type=before_type or "chart",
                        skipped_reason=f"Failed to resolve chart artifact path: {exc}",
                    )
                )
                continue

            if (
                cand_root is None
                or not cand_resolved.is_relative_to(cand_root)
                or not dest_path.is_relative_to(assets_root)
            ):
                result.migrated_charts.append(
                    ChartMigration(
                        card_id=card_id,
                        source=src_name,
                        before_type=before_type or "chart",
                        after_type=before_type or "chart",
                        skipped_reason=(
                            f"Refused chart artifact outside allowed asset directory boundary for card '{card_id}'."
                        ),
                    )
                )
                continue

            art_obj, art_err = validate_chart_artifact_file(cand_resolved, card_id=card_id)
            if art_obj is None:
                result.migrated_charts.append(
                    ChartMigration(
                        card_id=card_id,
                        source=src_name,
                        before_type=before_type or "chart",
                        after_type=before_type or "chart",
                        skipped_reason=f"Invalid chart artifact '{cand_path.name}': {art_err}",
                    )
                )
                continue

            needs_copy = cand_resolved != dest_path
            copied_rel = f"{resolved.stem}.assets/{dest_name}" if needs_copy else None
            if needs_copy:
                planned_artifact_copies.append((cand_resolved, dest_path, copied_rel or dest_name, cand_root))
            new_tag = _rebuild_chart_open_tag(
                attrs_list,
                new_type=None,
                added_attrs={},
                remove_request=True,
                pin_id=card_id if not renderer_card_id else None,
                self_close=self_close,
            )
            replacements.append((m.start(), m.end(), new_tag))
            result.migrated_charts.append(
                ChartMigration(
                    card_id=card_id,
                    source=src_name,
                    before_type=before_type or "chart",
                    after_type=before_type or "chart",
                    artifact_copied=copied_rel,
                )
            )
            continue

        # Case B: Infer declarative native chart attributes from dataset schema + request prose
        cols, rows, col_types = schemas.get(src_name, ([], [], {}))
        inferred = infer_native_chart_attrs(
            chart_type=before_type,
            request_text=req_text,
            columns=cols,
            rows=rows,
            existing_attrs=attrs_dict,
            col_types=col_types,
        )
        if inferred is None:
            diag_detail = schema_diagnostics.get(src_name)
            if before_type == "map":
                reason = "Map/custom chart requires a valid sibling .chart.json artifact via --artifacts-dir"
            elif diag_detail:
                reason = f"Could not inspect schema for source '{src_name}': {diag_detail}"
            else:
                reason = f"Could not inspect schema for source '{src_name}'"
            result.migrated_charts.append(
                ChartMigration(
                    card_id=card_id,
                    source=src_name,
                    before_type=before_type or "chart",
                    after_type=before_type or "chart",
                    skipped_reason=reason,
                )
            )
            continue

        after_type, added_attrs = inferred
        new_tag = _rebuild_chart_open_tag(
            attrs_list,
            new_type=after_type if after_type != before_type else None,
            added_attrs=added_attrs,
            remove_request=True,
            pin_id=None,
            self_close=self_close,
        )
        replacements.append((m.start(), m.end(), new_tag))
        result.migrated_charts.append(
            ChartMigration(
                card_id=card_id,
                source=src_name,
                before_type=before_type or "bar",
                after_type=after_type,
                added_attrs=added_attrs,
            )
        )

    # Apply replacements in reverse offset order on masked_src, then restore query & md bodies
    if replacements:
        updated_masked = masked_src
        for start, end, repl in reversed(replacements):
            updated_masked = updated_masked[:start] + repl + updated_masked[end:]
        # Restore markdown bodies first, then query bodies
        updated_source = _md_mask.restore(updated_masked)
        updated_source = restore_query_bodies(q_mask, updated_source, "migrate_app_file")
    else:
        updated_source = working_source

    result.changed = (updated_source != original_source) or bool(planned_artifact_copies)
    result.copied_artifacts = [rel for _, _, rel, _ in planned_artifact_copies]
    if updated_source != original_source:
        result.diff = "".join(
            difflib.unified_diff(
                original_source.splitlines(keepends=True),
                updated_source.splitlines(keepends=True),
                fromfile=f"a/{resolved.name}",
                tofile=f"b/{resolved.name}",
            )
        )

    if write and result.changed:
        # Preflight the complete artifact copy plan before mutating anything on disk
        if planned_artifact_copies:
            if assets_root is None or resolve_confined_asset_root(raw_assets_dir, ws_root) != assets_root:
                raise ValueError(
                    f"Artifact copy preflight failed: destination '{raw_assets_dir}' resolves outside '{ws_root}'."
                )
            if assets_root.exists() and not assets_root.is_dir():
                raise ValueError(f"Cannot write chart artifacts: '{assets_root}' exists and is not a directory.")
            for src_art, dst_art, _rel, src_root in planned_artifact_copies:
                src_res = src_art.resolve()
                dst_res = dst_art.resolve()
                if not src_res.is_relative_to(src_root) or not src_res.is_file():
                    raise ValueError(f"Artifact copy preflight failed: source '{src_art}' escapes '{src_root}'.")
                if not dst_res.is_relative_to(assets_root):
                    raise ValueError(
                        f"Artifact copy preflight failed: destination '{dst_art}' escapes '{assets_root}'."
                    )
                if dst_art.exists() and dst_art.is_dir():
                    raise ValueError(f"Artifact copy preflight failed: destination '{dst_art}' is a directory.")

        for src_art, dst_art, _rel, _src_root in planned_artifact_copies:
            dst_art.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src_art, dst_art)
        if updated_source != original_source:
            resolved.write_text(updated_source, encoding="utf-8")
        result.written = True

    if validate and write:
        with tempfile.TemporaryDirectory(prefix="dot-apps-migrate-val-") as tmp_cache:
            engine = AppRuntimeEngine(
                resolved,
                connections_path=connections_path,
                cache_dir=Path(tmp_cache),
                dev_mode=True,
            )
            try:
                issues = engine.validate_all(run_explain=True, execute=False)
                result.validation_errors = [i for i in issues if i.severity == "error"]
                result.validation_warnings = [i for i in issues if i.severity != "error"]
            finally:
                with contextlib.suppress(Exception):
                    engine.malloy_engine.stop()

    return result
