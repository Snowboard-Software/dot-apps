"""Stateless DAG execution runtime for standalone `.app` files."""

from __future__ import annotations

import ast
import hashlib
import json
import os
import re
import tempfile
import threading
import time
from collections import defaultdict, deque
from collections.abc import Iterator
from concurrent.futures import FIRST_COMPLETED, Future, ThreadPoolExecutor
from concurrent.futures import wait as wait_futures
from dataclasses import dataclass, field
from datetime import UTC, datetime
from difflib import get_close_matches
from pathlib import Path
from typing import Any, TypedDict

import pandas as pd
from loguru import logger

from dot_apps.auth import viewer_owner_key
from dot_apps.connectors import (
    DEFAULT_MAX_ROWS,
    ConnectionsRegistry,
    MalloyEngineManager,
    MalloyEngineUnavailableError,
    dialect_for_connection,
    execute_malloy,
    execute_sql,
    get_default_malloy_engine,
    is_malloy_engine_available,
    malloy_model_fingerprint,
)
from dot_apps.connectors.sql_executor import infer_column_type
from dot_apps.lock import (
    AppLock,
    inspect_lock_entry,
    load_app_lock_detailed,
    normalize_block,
    resolve_locked_connection,
    verify_lock_entry,
)
from dot_apps.params.adapters.malloy import insert_params as insert_malloy_params
from dot_apps.params.model import is_valid_identifier
from dot_apps.params.rewrite import referenced_param_names, resolve_param_values, rewrite_params
from dot_apps.parser import (
    ArtifactResult,
    ColumnDef,
    CompilationError,
    DatasetResult,
    DotDocument,
    DotNode,
    DotParam,
    DotQuery,
    parse_dot_html,
    visible_params,
)
from dot_apps.parser.app_parser import CHART_VIEW_BINDING_ATTRS, native_chart_alias_columns
from dot_apps.parser.app_table_spec import _column_defs, _levels, table_column_problem
from dot_apps.parser.app_viewer_scope import (
    ViewerScopeError,
    document_with_viewer_defaults,
    is_enforced_param,
    params_without_viewer_defaults,
    source_viewer_tokens,
)
from dot_apps.parser.json_utils import to_jsonable
from dot_apps.python_runner import PythonSandboxMode, run_python_query
from dot_apps.runtime.memo import QueryMemoCache, make_cache_key, parse_refresh_ttl
from dot_apps.runtime.uploads import UploadStore

_OPTS_PREFIX = "_opts_"
_OPTIONS_LIMIT = 10_000
DEFAULTS_FILENAME = "_defaults.app"

VALID_PIPE_FORMATTERS = frozenset(
    {
        "currency",
        "currency_whole",
        "currency_compact",
        "percent",
        "percent_ratio",
        "percent-ratio",
        "integer",
        "number",
        "compact",
        "date",
        "raw",
    }
)
_DECIMAL_PIPE_RE = re.compile(r"^decimal:[0-6]$")
_INTERP_WITH_FMT_RE = re.compile(
    r"\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\.\s*([A-Za-z_][A-Za-z0-9_]*)(?:\s*\|\s*([^}]+?))?\s*\}\}"
)


def is_valid_pipe_formatter(fmt: str) -> bool:
    """Return True if `fmt` is a supported `{{query.col | fmt}}` pipe formatter."""
    cleaned = fmt.strip()
    return cleaned in VALID_PIPE_FORMATTERS or bool(_DECIMAL_PIPE_RE.fullmatch(cleaned))


def resolve_query_src_path(app_path: Path, workspace_root: Path, src_raw: str) -> tuple[Path | None, str | None]:
    """Safely resolve a `<query src="...">` path relative to `app_path.parent` (fallback `workspace_root`).

    Enforces strict path-traversal containment within `workspace_root` or `app_path.parent`.
    """
    src_clean = (src_raw or "").strip()
    if not src_clean:
        return None, "Empty `src` attribute on <query>."

    ws_root = workspace_root.resolve()
    app_dir = app_path.resolve().parent
    raw_path = Path(src_clean)

    if raw_path.is_absolute():
        return None, (
            f'Path traversal blocked: external query `src="{src_raw}"` must be a relative path inside the workspace.'
        )

    def _is_contained(p: Path) -> bool:
        return p.is_relative_to(ws_root) or p.is_relative_to(app_dir)

    cand_app = (app_dir / raw_path).resolve()
    if not _is_contained(cand_app):
        return None, (f'Path traversal blocked: external query `src="{src_raw}"` resolves outside the workspace.')
    if cand_app.is_file():
        return cand_app, None

    cand_ws = (ws_root / raw_path).resolve()
    if not _is_contained(cand_ws):
        return None, (f'Path traversal blocked: external query `src="{src_raw}"` resolves outside the workspace.')
    if cand_ws.is_file():
        return cand_ws, None

    return None, (
        f"External query file not found: '{src_raw}' (searched relative to '{app_dir.name}/' and workspace root)."
    )


@dataclass
class AppEntry:
    app_id: str
    path: Path
    rel_path: str
    folder: str
    title: str
    owner: str = ""
    refresh: str = ""
    has_lock: bool = False
    mtime: float = 0.0
    parse_errors: list[CompilationError] = field(default_factory=list)
    description: str = ""
    category: str = ""
    theme_color: str | None = None
    query_kinds: list[str] = field(default_factory=list)
    has_plotly: bool = False
    has_markdown: bool = False
    query_count: int = 0
    chart_count: int = 0


def _display_query_kind(kind: str) -> str:
    return "raw-sql" if kind == "sql" else kind


def _infer_app_category(query_kinds: list[str], has_lock: bool) -> str:
    kinds = set(query_kinds)
    if "malloy" in kinds:
        return "BI & Semantic"
    if "python" in kinds:
        return "Python & Simulation"
    if has_lock or "sql_request" in kinds or "dbt_sl_request" in kinds:
        return "Dot Cloud Lockfile"
    return "SQL & Exploration"


class _GalleryMeta(TypedDict):
    description: str
    category: str
    theme_color: str | None
    query_kinds: list[str]
    has_plotly: bool
    has_markdown: bool
    query_count: int
    chart_count: int


def _default_gallery_meta(has_lock: bool) -> _GalleryMeta:
    return {
        "description": "",
        "category": "Dot Cloud Lockfile" if has_lock else "SQL & Exploration",
        "theme_color": None,
        "query_kinds": [],
        "has_plotly": False,
        "has_markdown": False,
        "query_count": 0,
        "chart_count": 0,
    }


def _extract_gallery_meta(doc: DotDocument, has_lock: bool) -> _GalleryMeta:
    user_queries = [q for q in doc.queries if not q.name.startswith(_OPTS_PREFIX)]
    query_kinds = sorted({_display_query_kind(q.kind) for q in user_queries if q.kind})
    nodes = _collect_nodes(doc.body)
    charts = [n for n in nodes if n.tag == "chart"]
    has_plotly = any((n.attrs.get("type") or "").strip().lower() == "plotly" for n in charts)
    has_markdown = any(n.tag in {"md", "markdown"} for n in nodes)
    category = (doc.category or "").strip() or _infer_app_category(query_kinds, has_lock)
    return {
        "description": (doc.description or "").strip(),
        "category": category,
        "theme_color": doc.config.theme.color,
        "query_kinds": query_kinds,
        "has_plotly": has_plotly,
        "has_markdown": has_markdown,
        "query_count": len(user_queries),
        "chart_count": len(charts),
    }


def resolve_confined_asset_root(asset_dir: Path, workspace_root: Path) -> Path | None:
    """Resolve `asset_dir` and return it ONLY if its resolved target stays inside `workspace_root.resolve()`.

    Rejects symlinked `.assets` / `assets` directories whose resolved target escapes the trusted workspace.
    """
    try:
        ws_root = workspace_root.resolve()
        resolved = asset_dir.resolve()
    except OSError:
        return None
    if not resolved.is_relative_to(ws_root):
        return None
    return resolved


def _sibling_chart_artifact_paths(app_path: Path, *, workspace_root: Path | None = None) -> dict[str, Path]:
    """Discover sibling `{app_stem}.assets/*.chart.json` files keyed by card id (stem before `.chart.json`)."""
    ws_root = workspace_root if workspace_root is not None else app_path.resolve().parent
    raw_assets_dir = app_path.parent / f"{app_path.stem}.assets"
    assets_root = resolve_confined_asset_root(raw_assets_dir, ws_root)
    if assets_root is None or not assets_root.is_dir():
        return {}
    found: dict[str, Path] = {}
    for fp in sorted(assets_root.glob("*.chart.json")):
        try:
            resolved_fp = fp.resolve()
        except OSError:
            continue
        if not resolved_fp.is_relative_to(assets_root) or not resolved_fp.is_file():
            continue
        card_id = fp.name[: -len(".chart.json")]
        if card_id:
            found[card_id] = resolved_fp
    return found


# Exact set of Plotly trace types registered in `packages/components/src/utils/staticPlotlyBundle.js`
# (`scatter` from `plotly.js/lib/core` + all 25 static bundle modules).
SUPPORTED_PLOTLY_TRACE_TYPES: frozenset[str] = frozenset(
    {
        "scatter",
        "bar",
        "pie",
        "indicator",
        "heatmap",
        "waterfall",
        "table",
        "funnel",
        "funnelarea",
        "histogram",
        "histogram2d",
        "box",
        "violin",
        "treemap",
        "sunburst",
        "icicle",
        "scatter3d",
        "surface",
        "choropleth",
        "scattergeo",
        "sankey",
        "candlestick",
        "ohlc",
        "contour",
        "scatterpolar",
        "barpolar",
    }
)


def validate_plotly_figure(obj: Any) -> tuple[bool, str | None]:
    """Strictly validate a Plotly figure payload (`data` non-empty list of dict traces + `layout` dict).

    Rejects empty `data`, null/non-dict trace entries (e.g. `{"data": [null], "layout": {}}`),
    non-string or empty trace `type` values, and trace types outside `SUPPORTED_PLOTLY_TRACE_TYPES`.
    """
    if isinstance(obj, str):
        try:
            obj = json.loads(obj)
        except Exception as exc:
            return False, f"Figure JSON string could not be parsed: {exc}"
    if not isinstance(obj, dict):
        return False, "Plotly figure must be a JSON object."
    if not isinstance(obj.get("layout"), dict):
        return False, "Plotly figure must include a `layout` object."
    data = obj.get("data")
    if not isinstance(data, list) or len(data) == 0:
        return False, "Plotly figure `data` must be a non-empty list of trace objects."
    for idx, trace in enumerate(data):
        if not isinstance(trace, dict):
            return False, f"Plotly figure trace at index {idx} must be a non-null object."
        if "type" in trace:
            trace_type = trace["type"]
            if not isinstance(trace_type, str) or not trace_type.strip():
                return False, f"Plotly figure trace at index {idx} has an invalid `type` (must be a non-empty string)."
            if trace_type not in SUPPORTED_PLOTLY_TRACE_TYPES:
                hint = (
                    f" (Plotly trace types are lowercase — use {trace_type.lower()!r})"
                    if trace_type.lower() in SUPPORTED_PLOTLY_TRACE_TYPES
                    else ""
                )
                return (
                    False,
                    f"Unsupported Plotly trace type {trace_type!r} at trace index {idx}{hint} "
                    f"(supported: {', '.join(sorted(SUPPORTED_PLOTLY_TRACE_TYPES))}).",
                )
    return True, None


def _is_valid_plotly_figure(obj: Any) -> bool:
    """Return True if `obj` (or JSON string encoding it) is a valid Plotly figure."""
    ok, _ = validate_plotly_figure(obj)
    return ok


def validate_chart_artifact_file(fp: Path, *, card_id: str | None = None) -> tuple[ArtifactResult | None, str | None]:
    """Validate and parse a `.chart.json` artifact into an `ArtifactResult`.

    Accepts either:
      1. A raw Plotly figure object (`{"data": [{...}], "layout": {...}}`), or
      2. A wrapped `ArtifactResult` dict (`{"status": "compiled", "output": <figure>}` or `{"figure": <figure>}`).

    Returns `(artifact, None)` on success or `(None, reason)` if malformed.
    """
    resolved_card_id = (card_id or "").strip() or (
        fp.name[: -len(".chart.json")] if fp.name.endswith(".chart.json") else fp.stem
    )
    try:
        raw = json.loads(fp.read_text(encoding="utf-8"))
    except Exception as exc:
        return None, f"Invalid JSON: {exc}"
    if not isinstance(raw, dict):
        return None, "Expected a JSON object at top level."

    # Shape 1: wrapped ArtifactResult (`output` or `figure` key)
    if "output" in raw or "figure" in raw:
        fig_payload = raw.get("output") if "output" in raw else raw.get("figure")
        ok_fig, fig_err = validate_plotly_figure(fig_payload)
        if not ok_fig:
            return None, f"Wrapped chart artifact is invalid: {fig_err}"
        return (
            ArtifactResult(
                card_id=resolved_card_id,
                status=str(raw.get("status") or "compiled"),
                kind=str(raw.get("kind") or "plotly"),
                output=fig_payload,
                svg=raw.get("svg"),
                viz_type=str(raw.get("viz_type") or ""),
            ),
            None,
        )

    # Shape 2: raw Plotly figure
    ok_fig, fig_err = validate_plotly_figure(raw)
    if ok_fig:
        return (
            ArtifactResult(
                card_id=resolved_card_id,
                status="compiled",
                kind="plotly",
                output=raw,
            ),
            None,
        )
    return (
        None,
        fig_err
        or "Chart artifact JSON must contain a valid Plotly figure (`data` list of trace objects and `layout` object).",
    )


def _load_sibling_chart_artifacts_detailed(
    app_path: Path,
    *,
    workspace_root: Path | None = None,
) -> tuple[list[ArtifactResult], list[tuple[Path, str]]]:
    """Load sibling `{app_stem}.assets/*.chart.json` files, returning `(valid_artifacts, invalid_errors)`."""
    results: list[ArtifactResult] = []
    errors: list[tuple[Path, str]] = []
    ws_root = workspace_root if workspace_root is not None else app_path.resolve().parent
    raw_assets_dir = app_path.parent / f"{app_path.stem}.assets"
    if (raw_assets_dir.exists() or raw_assets_dir.is_symlink()) and resolve_confined_asset_root(
        raw_assets_dir, ws_root
    ) is None:
        errors.append((raw_assets_dir, "Sibling assets directory resolves outside the trusted app workspace."))
        return results, errors
    for card_id, fp in _sibling_chart_artifact_paths(app_path, workspace_root=ws_root).items():
        art, err = validate_chart_artifact_file(fp, card_id=card_id)
        if art is not None:
            results.append(art)
        else:
            errors.append((fp, err or "Malformed chart artifact."))
    return results, errors


def _load_sibling_chart_artifacts(app_path: Path, *, workspace_root: Path | None = None) -> list[ArtifactResult]:
    """Load valid sibling `{app_stem}.assets/*.chart.json` files into compiled Plotly `ArtifactResult`s."""
    results, errors = _load_sibling_chart_artifacts_detailed(app_path, workspace_root=workspace_root)
    for fp, err in errors:
        logger.warning(f"Failed to load sibling chart artifact '{fp}': {err}")
    return results


@dataclass
class LoadedApp:
    entry: AppEntry
    source: str
    document: DotDocument
    parse_errors: list[CompilationError]
    lock: AppLock | None
    has_viewer_rls: bool = False
    lock_error: str | None = None


@dataclass
class ValidationIssue:
    app_id: str
    path: str
    severity: str  # error | warning
    message: str
    line: int | None = None
    query: str | None = None
    code: str | None = None
    suggestion: str | None = None
    fix: str | None = None


def _is_ignored(path: Path, *, root: Path | None = None) -> bool:
    ignored = {"node_modules", ".venv", ".git", "__pycache__", ".dot-apps-cache", "dist", "dist-lib"}
    rel = path.relative_to(root) if root is not None and path.is_relative_to(root) else path
    return any(part in ignored for part in rel.parts)


def _is_hidden_app_file(path: Path) -> bool:
    """Return True for internal/shared workspace files (e.g. `_defaults.app`) excluded from discovery."""
    return path.name.startswith("_")


def find_nearest_defaults(app_path: Path, workspace_root: Path | None = None) -> Path | None:
    """Locate the nearest `_defaults.app` from `app_path.parent` walking up to `workspace_root`."""
    if _is_hidden_app_file(app_path):
        return None
    try:
        app_dir = app_path.resolve().parent
        ws_root = workspace_root.resolve() if workspace_root is not None else app_dir
    except OSError:
        return None
    cur = app_dir
    while cur.is_relative_to(ws_root):
        cand = cur / DEFAULTS_FILENAME
        if cand.is_file():
            try:
                resolved = cand.resolve()
            except OSError:
                resolved = None
            if resolved is not None and resolved.is_relative_to(ws_root) and resolved.is_file():
                return resolved
        if cur == ws_root or cur.parent == cur:
            break
        cur = cur.parent
    return None


def _load_workspace_defaults(
    app_path: Path,
    workspace_root: Path | None = None,
) -> tuple[DotDocument | None, Path | None, tuple[tuple[Path, int, int], ...]]:
    """Load the nearest `_defaults.app` document and its file stat for cache invalidation."""
    defaults_path = find_nearest_defaults(app_path, workspace_root=workspace_root)
    if defaults_path is None:
        return None, None, ()
    try:
        st = defaults_path.stat()
        source = defaults_path.read_text(encoding="utf-8")
        doc, _errs = parse_dot_html(source)
        return doc, defaults_path, ((defaults_path, st.st_mtime_ns, st.st_size),)
    except OSError:
        return None, defaults_path, ()


def serialize_app_entry(entry: AppEntry) -> dict[str, Any]:
    """Serialize an `AppEntry` to the exact metadata shape returned by `/api/apps`."""
    return {
        "id": entry.app_id,
        "title": entry.title,
        "folder": entry.folder,
        "rel_path": entry.rel_path,
        "owner": entry.owner,
        "refresh": entry.refresh,
        "has_lock": entry.has_lock,
        "mtime": entry.mtime,
        "error_count": len(entry.parse_errors),
        "description": entry.description,
        "category": entry.category,
        "theme_color": entry.theme_color,
        "query_kinds": list(entry.query_kinds),
        "has_plotly": entry.has_plotly,
        "has_markdown": entry.has_markdown,
        "query_count": entry.query_count,
        "chart_count": entry.chart_count,
    }


def format_compiled_sql(
    loaded: LoadedApp,
    *,
    datasets: dict[str, Any] | None = None,
    registry: ConnectionsRegistry | None = None,
) -> str | None:
    """Format compiled SQL for an app from runtime datasets, sibling lockfile, or literal SQL queries.

    Returns `None` when the app has no SQL queries or compiled SQL (e.g. Python/inline-data only).
    Never reads environment variables or connection secrets.
    """
    lock_by_name = loaded.lock.by_name() if (loaded.lock is not None and not loaded.lock_error) else {}
    blocks: list[str] = []
    seen: set[str] = set()

    for q in loaded.document.queries:
        if q.name.startswith(_OPTS_PREFIX):
            continue
        sql_text: str | None = None
        if datasets and isinstance(datasets.get(q.name), dict):
            ds = datasets[q.name]
            if isinstance(ds.get("warehouse_sql"), str) and ds["warehouse_sql"].strip():
                sql_text = ds["warehouse_sql"]
            elif (
                ds.get("query_language") == "sql"
                and isinstance(ds.get("compiled_query"), str)
                and ds["compiled_query"].strip()
            ):
                sql_text = ds["compiled_query"]
        if sql_text is None and q.name in lock_by_name:
            lentry = lock_by_name[q.name]
            if lentry.compiled and lentry.connector_type != "malloy" and lentry.declared_query_type != "malloy":
                sql_text = str(lentry.compiled)
        if sql_text is None and q.kind == "sql" and q.body.strip():
            sql_text = q.body

        cleaned = normalize_block(sql_text) if sql_text else ""
        if cleaned:
            blocks.append(f"-- query: {q.name}\n{cleaned}")
            seen.add(q.name)

    for qname, lentry in lock_by_name.items():
        if qname in seen or qname.startswith(_OPTS_PREFIX):
            continue
        if lentry.compiled and lentry.connector_type != "malloy" and lentry.declared_query_type != "malloy":
            cleaned = normalize_block(str(lentry.compiled))
            if cleaned:
                blocks.append(f"-- query: {qname}\n{cleaned}")
                seen.add(qname)

    if not blocks:
        return None
    combined = "\n\n".join(blocks)
    if registry is not None:
        combined = registry.redact_secrets(combined)
    return combined


def discover_apps(apps_root: Path) -> list[AppEntry]:
    root = apps_root.resolve()
    files: list[Path] = []
    if root.is_file() and root.suffix == ".app":
        files = [root]
        base = root.parent
    else:
        base = root
        for fp in sorted(root.rglob("*.app")):
            if not _is_ignored(fp, root=base) and not _is_hidden_app_file(fp):
                files.append(fp)

    entries: list[AppEntry] = []
    for fp in files:
        rel = fp.relative_to(base).as_posix()
        app_id = rel[:-4] if rel.endswith(".app") else rel
        folder = str(Path(rel).parent.as_posix())
        if folder == ".":
            folder = ""
        has_lock = Path(f"{fp}.lock").exists()
        try:
            source = fp.read_text(encoding="utf-8")
            defaults_doc, _defaults_path, _defaults_stats = _load_workspace_defaults(fp, workspace_root=base)
            doc, errs = parse_dot_html(source, defaults=defaults_doc)
            title = doc.title or fp.stem.replace("_", " ").replace("-", " ").title()
            owner = doc.owner
            refresh = doc.refresh
            gmeta = _extract_gallery_meta(doc, has_lock)
        except Exception as exc:
            title = fp.stem
            owner = ""
            refresh = ""
            errs = [CompilationError(element="app", message=str(exc))]
            gmeta = _default_gallery_meta(has_lock)
        entries.append(
            AppEntry(
                app_id=app_id,
                path=fp,
                rel_path=rel,
                folder=folder,
                title=title,
                owner=owner,
                refresh=refresh,
                has_lock=has_lock,
                mtime=fp.stat().st_mtime,
                parse_errors=errs,
                **gmeta,
            )
        )
    return entries


def _pandas_series_col_type(series: pd.Series) -> str:
    """Infer canonical column type from pandas dtype first, then non-null sample value."""
    dtype = series.dtype
    if pd.api.types.is_bool_dtype(dtype):
        return "boolean"
    if pd.api.types.is_numeric_dtype(dtype):
        return "number"
    if pd.api.types.is_datetime64_any_dtype(dtype):
        return "date"
    non_null = series.dropna()
    if len(non_null) > 0:
        return infer_column_type(non_null.iloc[0])
    return "text"


def _referenced_filter_names(doc: DotDocument, lock: AppLock | None = None) -> set[str]:
    """Collect filter names referenced by queries, lock entries, view bindings, scripts, or filter bars."""
    used: set[str] = set()
    lock_by_name = lock.by_name() if lock is not None else {}

    for q in doc.queries:
        if q.name.startswith(_OPTS_PREFIX):
            continue
        if q.body:
            used.update(referenced_param_names(q.body))
        if q.uses:
            for u in q.uses:
                token = u.split(":", 1)[0].strip()
                if token:
                    used.add(token)
        if q.kind == "python" and q.body:
            for pname in doc.config.params:
                base = pname.split(".", 1)[-1]
                if re.search(rf"""['"]{re.escape(base)}['"]""", q.body):
                    used.add(base)
                    used.add(pname)
        lentry = lock_by_name.get(q.name)
        if lentry is not None:
            if lentry.compiled:
                used.update(referenced_param_names(str(lentry.compiled)))
            for lp in lentry.params:
                if isinstance(lp, dict) and isinstance(lp.get("name"), str) and lp["name"].strip():
                    used.add(lp["name"].strip())

    for qname, lentry in lock_by_name.items():
        if qname.startswith(_OPTS_PREFIX):
            continue
        if lentry.compiled:
            used.update(referenced_param_names(str(lentry.compiled)))
        for lp in lentry.params:
            if isinstance(lp, dict) and isinstance(lp.get("name"), str) and lp["name"].strip():
                used.add(lp["name"].strip())

    for pdef in doc.config.params.values():
        if pdef.inherited or not pdef.disabled_when:
            continue
        target = re.split(r"!=|=", pdef.disabled_when, maxsplit=1)[0].strip()
        if target:
            used.add(target)

    for node in _collect_nodes(doc.body):
        if node.tag == "filter-bar":
            raw_filters = (node.attrs.get("filters") or "").strip()
            if raw_filters:
                for token in raw_filters.split(","):
                    cleaned = token.strip()
                    if cleaned:
                        used.add(cleaned)
        elif node.tag == "control":
            raw_ctrl = (node.attrs.get("for") or node.attrs.get("name") or "").strip()
            if raw_ctrl:
                for token in raw_ctrl.split(","):
                    cleaned = token.strip()
                    if cleaned:
                        used.add(cleaned)
        click_filter = (node.attrs.get("click-filter") or "").strip()
        if click_filter:
            cf_name = click_filter.split(":", 1)[0].strip()
            if cf_name:
                used.add(cf_name)
        for attr in (*CHART_VIEW_BINDING_ATTRS, "view-columns", "when", "condition"):
            val = (node.attrs.get(attr) or "").strip()
            if val:
                for token in re.findall(r"[A-Za-z_][A-Za-z0-9_]*", val):
                    used.add(token)
        if node.tag == "script" and node.text:
            for token in re.findall(r"[A-Za-z_][A-Za-z0-9_]*", node.text):
                used.add(token)
        if node.text and "{{" in node.text:
            for token in re.findall(r"[A-Za-z_][A-Za-z0-9_]*", node.text):
                used.add(token)

    return used


def _synthesize_filter_options(doc: DotDocument, *, lock: AppLock | None = None) -> DotDocument:
    """Catalog-free option synthesis for filters with `column=` + (`table=`|`lead-table=`|`model=`/`source=`).

    Applies server-enforced viewer-scoped filters to synthesized option queries so viewers cannot
    enumerate dropdown values outside their assigned tenant scope. Skips unused filters inherited
    from `_defaults.app` so unrelated apps do not run queries against tables they never reference.
    """
    existing_names = {q.name for q in doc.queries}
    extra_queries: list[DotQuery] = []
    updated_params: dict[str, DotParam] | None = None
    has_inherited = any(p.inherited for p in doc.config.params.values())
    referenced = _referenced_filter_names(doc, lock=lock) if has_inherited else set()

    for key, param in doc.config.params.items():
        if param.scope == "view":
            continue
        if param.options is not None or param.options_query:
            continue
        if param.type not in {"select", "multi_select", "searchable_multi_select", "tree"}:
            continue
        if param.inherited:
            base = key.split(".", 1)[-1]
            if key not in referenced and base not in referenced:
                continue

        col = param.options_column or param.column
        if not col and param.type == "tree" and param.levels:
            col = param.levels[0]
        if not col:
            continue

        qname = f"{_OPTS_PREFIX}{key.replace('.', '_')}"
        if qname in existing_names:
            continue

        model = param.model or doc.default_model
        source = param.source
        table = param.table or param.lead_table or doc.default_lead_table
        conn = param.connection or doc.default_connection or None

        vis_params = visible_params(doc.config.params, param.section)

        # Malloy options query when model + source (or lead_table starts with malloy.)
        if model and (source or table):
            src_name = source or (table.split(".")[-1] if table else "")
            if src_name and is_valid_identifier(src_name):
                malloy_where_parts: list[str] = []
                if param.type != "tree":
                    if not is_valid_identifier(col):
                        continue
                    malloy_where_parts.append(f"`{col}` is not null")
                for ep_name, ep in vis_params.items():
                    if ep.scope == "view" or not is_enforced_param(ep):
                        continue
                    ep_table = ep.table or ep.lead_table or doc.default_lead_table
                    ep_model = ep.model or doc.default_model
                    ep_source = ep.source or (ep_table.split(".")[-1] if ep_table else "")
                    if ep_model and ep_model != model:
                        continue
                    if ep_source and ep_source != src_name:
                        continue
                    ep_col = ep.column or (
                        ep_name if (ep.table or ep.lead_table or ep.source or ep_name == col) else None
                    )
                    if ep_col and is_valid_identifier(ep_col):
                        malloy_where_parts.append(f"(${ep_name} is null or `{ep_col}` ? ${ep_name})")
                where_clause = f"where: {' and '.join(malloy_where_parts)}; " if malloy_where_parts else ""
                if param.type == "tree" and param.levels:
                    if not all(is_valid_identifier(lv) for lv in param.levels):
                        continue
                    cols = ", ".join(f"`{lv}`" for lv in param.levels)
                    body = f"run: `{src_name}` -> {{ {where_clause}group_by: {cols}; limit: {_OPTIONS_LIMIT} }}"
                else:
                    body = f"run: `{src_name}` -> {{ {where_clause}group_by: `{col}`; order_by: `{col}` asc; limit: {_OPTIONS_LIMIT} }}"
                extra_queries.append(
                    DotQuery(
                        name=qname,
                        kind="malloy",
                        body=body,
                        connection=conn,
                        model=model,
                        source=src_name,
                        section=param.section,
                    )
                )
                if updated_params is None:
                    updated_params = dict(doc.config.params)
                updated_params[key] = param.model_copy(update={"options_query": qname})
                existing_names.add(qname)
                continue

        # Direct SQL options query against `table=` / `lead-table=`
        if table and is_valid_identifier(table):
            sql_where_parts: list[str] = []
            if param.type != "tree":
                if not is_valid_identifier(col):
                    continue
                sql_where_parts.append(f"{col} IS NOT NULL")
            for ep_name, ep in vis_params.items():
                if ep.scope == "view" or not is_enforced_param(ep):
                    continue
                ep_table = ep.table or ep.lead_table or doc.default_lead_table
                if ep_table and ep_table != table:
                    continue
                ep_col = ep.column or (ep_name if (ep.table or ep.lead_table or ep_name == col) else None)
                if ep_col and is_valid_identifier(ep_col):
                    if ep.type in {"multi_select", "searchable_multi_select"}:
                        sql_where_parts.append(f"(${ep_name} IS NULL OR {ep_col} IN ${ep_name})")
                    else:
                        sql_where_parts.append(f"(${ep_name} IS NULL OR {ep_col} = ${ep_name})")
            where_sql = f" WHERE {' AND '.join(sql_where_parts)}" if sql_where_parts else ""
            if param.type == "tree" and param.levels:
                if not all(is_valid_identifier(lv) for lv in param.levels):
                    continue
                cols_sql = ", ".join(param.levels)
                body = f"SELECT DISTINCT {cols_sql} FROM {table}{where_sql} LIMIT {_OPTIONS_LIMIT}"
            else:
                body = f"SELECT DISTINCT {col} FROM {table}{where_sql} ORDER BY 1 LIMIT {_OPTIONS_LIMIT}"
            extra_queries.append(
                DotQuery(
                    name=qname,
                    kind="sql",
                    body=body,
                    connection=conn,
                    lead_table=table,
                    section=param.section,
                )
            )
            if updated_params is None:
                updated_params = dict(doc.config.params)
            updated_params[key] = param.model_copy(update={"options_query": qname})
            existing_names.add(qname)

    if extra_queries:
        updates: dict[str, Any] = {"queries": [*doc.queries, *extra_queries]}
        if updated_params is not None:
            updates["config"] = doc.config.model_copy(update={"params": updated_params})
        doc = doc.model_copy(update=updates)
    return doc


def _collect_nodes(node: DotNode) -> list[DotNode]:
    out: list[DotNode] = [node]
    for child in node.children:
        out.extend(_collect_nodes(child))
    return out


def _collect_chart_cards(node: DotNode) -> list[DotNode]:
    return [n for n in _collect_nodes(node) if n.tag == "chart"]


def _format_exc(exc: Exception) -> str:
    if isinstance(exc, KeyError) and exc.args:
        return str(exc.args[0])
    return str(exc)


def _python_emits_output(code: str) -> bool:
    """Return True if Python query AST calls save_df, save_figure, or set_message."""
    try:
        tree = ast.parse(code)
    except SyntaxError:
        return True
    output_fns = {"save_df", "save_figure", "set_message"}
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            fn = node.func
            if isinstance(fn, ast.Name) and fn.id in output_fns:
                return True
            if isinstance(fn, ast.Attribute) and fn.attr in output_fns:
                return True
    return False


_SQL_UNGUARDED_EQ_RE = re.compile(
    r"(?:=|!=|<>|<=?|>=?)\s*\$([a-zA-Z_][a-zA-Z0-9_]*)\b",
    re.IGNORECASE,
)


def _find_unguarded_unset_sql_params(sql: str, param_defs: dict[str, DotParam]) -> list[str]:
    """Return param names used in bare `= $p` comparisons when default is None and no NULL guard exists."""
    skip_types = {"date_range", "relative_date", "multi_select", "searchable_multi_select", "tree", "toggle"}
    found: list[str] = []
    for m in _SQL_UNGUARDED_EQ_RE.finditer(sql):
        pname = m.group(1)
        pdef = param_defs.get(pname)
        if pdef is None or pdef.default is not None or pdef.type in skip_types or not pdef.filterable:
            continue
        # Check if the query already guards `$p IS NULL` or `COALESCE($p`
        guard_re = re.compile(
            rf"(?:\${re.escape(pname)}\s+IS\s+NULL|\bCOALESCE\s*\(\s*\${re.escape(pname)}\b|\bIFNULL\s*\(\s*\${re.escape(pname)}\b)",
            re.IGNORECASE,
        )
        if not guard_re.search(sql) and pname not in found:
            found.append(pname)
    return found


@dataclass
class _ParsedCacheEntry:
    mtime_ns: int
    size: int
    entry: AppEntry
    source: str
    document: DotDocument
    parse_errors: list[CompilationError]
    dep_stats: tuple[tuple[Path, int, int], ...] = ()
    defaults_path: Path | None = None


def _resolve_cache_dir(base_dir: Path, explicit: Path | None) -> Path:
    """Resolve a writable cache directory, falling back to tempdir when base_dir is read-only (e.g. Docker `:ro`)."""
    env_dir = (os.environ.get("DOT_APPS_CACHE_DIR") or "").strip()
    candidates: list[Path] = []
    if explicit is not None:
        candidates.append(explicit)
    elif env_dir:
        candidates.append(Path(env_dir))
    else:
        candidates.append(base_dir / ".dot-apps-cache")

    digest = hashlib.sha256(str(base_dir.resolve()).encode("utf-8")).hexdigest()[:12]
    candidates.append(Path(tempfile.gettempdir()) / f"dot-apps-cache-{digest}")

    for cand in candidates:
        try:
            cand.mkdir(parents=True, exist_ok=True)
            probe = cand / ".write_probe"
            probe.write_bytes(b"")
            probe.unlink(missing_ok=True)
            return cand
        except OSError:
            continue
    return candidates[-1]


def _viewer_cache_key(viewer: dict[str, Any] | None) -> str:
    if not viewer:
        return ""
    return make_cache_key(
        {
            "iss": str(viewer.get("iss") or "").strip().rstrip("/"),
            "sub": str(viewer.get("sub") or "").strip(),
            "email": str(viewer.get("email") or "").strip().lower(),
            "groups": sorted(str(g) for g in (viewer.get("groups") or [])),
            "attributes": viewer.get("attributes") or {},
        }
    )


class AppRuntimeEngine:
    """Stateless execution engine for a directory (or single file) of `.app` files."""

    def __init__(
        self,
        apps_root: Path,
        *,
        connections_path: Path | None = None,
        cache_dir: Path | None = None,
        python_sandbox: PythonSandboxMode = "subprocess",
        python_timeout_s: int = 60,
        python_env_allowlist: tuple[str, ...] = (),
        default_ttl_s: int = 300,
        dev_mode: bool = False,
        malloy_engine: MalloyEngineManager | None = None,
    ) -> None:
        self.apps_root = apps_root.resolve()
        self.base_dir = self.apps_root.parent if self.apps_root.is_file() else self.apps_root
        self.connections_path = connections_path
        self._registry_lock = threading.RLock()
        self.registry = ConnectionsRegistry.load(self.base_dir, config_path=connections_path)
        self.workspace_root = self._resolve_workspace_root()
        self.python_sandbox: PythonSandboxMode = python_sandbox
        self.python_timeout_s = python_timeout_s
        self.python_env_allowlist = python_env_allowlist
        self.default_ttl_s = 0 if dev_mode else default_ttl_s
        self.dev_mode = dev_mode
        self.malloy_engine = malloy_engine or get_default_malloy_engine()

        self._parse_cache_lock = threading.Lock()
        self._parse_cache: dict[Path, _ParsedCacheEntry] = {}

        cdir = _resolve_cache_dir(self.base_dir, cache_dir)
        self.cache_dir = cdir
        self.memo = QueryMemoCache(db_path=None if dev_mode else (cdir / "memo.sqlite"))
        self.uploads = UploadStore(base_dir=cdir / "uploads", db_path=cdir / "uploads.db")

    def _resolve_workspace_root(self) -> Path:
        """Resolve true workspace root for nested single-file invocations (`dot-app validate finance/rev.app`)."""
        cfg_dir = self.registry.config_dir.resolve()
        if self.base_dir.is_relative_to(cfg_dir) and cfg_dir != self.base_dir:
            return cfg_dir
        if self.apps_root.is_file():
            cur = self.base_dir
            while True:
                if (
                    any((cur / d).is_dir() for d in ("malloy", "models", "data"))
                    or (cur / ".git").exists()
                    or (cur / DEFAULTS_FILENAME).is_file()
                ):
                    return cur
                if cur.parent == cur:
                    break
                cur = cur.parent
        return self.base_dir

    def _get_registry(self) -> ConnectionsRegistry:
        with self._registry_lock:
            return self.registry

    def reload_connections(self) -> None:
        fresh = ConnectionsRegistry.load(self.base_dir, config_path=self.connections_path)
        with self._registry_lock:
            self.registry = fresh

    def clear_parse_cache(self, app_id: str | None = None) -> None:
        with self._parse_cache_lock:
            if app_id is None:
                self._parse_cache.clear()
                return
            to_drop = [p for p, cached in self._parse_cache.items() if cached.entry.app_id == app_id]
            for p in to_drop:
                self._parse_cache.pop(p, None)

    def clear_app_cache(self, app_id: str) -> None:
        """Invalidate parse cache and memo entries for a single app without evicting unrelated apps."""
        self.clear_parse_cache(app_id=app_id)
        self.memo.clear(app_id=app_id)

    def _hydrate_external_queries(
        self,
        app_path: Path,
        doc: DotDocument,
        errors: list[CompilationError],
    ) -> tuple[tuple[Path, int, int], ...]:
        """Resolve `<query src="...">` files into `query.body` with strict workspace containment."""
        dep_stats: list[tuple[Path, int, int]] = []
        for q in doc.queries:
            if not q.src:
                continue
            resolved_path, err_msg = resolve_query_src_path(app_path, self.workspace_root, q.src)
            if err_msg or resolved_path is None:
                q.src_error = err_msg or f"Failed to resolve external query '{q.src}'."
                errors.append(
                    CompilationError(
                        element=f'query[name="{q.name}"]',
                        attr="src",
                        message=f"Query '{q.name}': {q.src_error}",
                        start_line=q.start_line,
                        code="ERR-QUERY-SRC",
                        fix=f"Verify '{q.src}' exists inside the workspace and uses a relative path without '..' escaping the root.",
                    )
                )
                continue
            try:
                content = resolved_path.read_text(encoding="utf-8")
                st = resolved_path.stat()
                dep_stats.append((resolved_path, st.st_mtime_ns, st.st_size))
                q.body = content.rstrip("\n") if q.kind == "python" else content.strip()
                if q.kind == "python":
                    q.body_start_line = 1
            except OSError as exc:
                q.src_error = f"Could not read external query file '{q.src}': {exc}"
                errors.append(
                    CompilationError(
                        element=f'query[name="{q.name}"]',
                        attr="src",
                        message=f"Query '{q.name}': {q.src_error}",
                        start_line=q.start_line,
                        code="ERR-QUERY-SRC",
                        fix=f"Check file permissions and encoding for '{q.src}'.",
                    )
                )
        return tuple(dep_stats)

    def _parse_file_cached(self, fp: Path) -> _ParsedCacheEntry:
        resolved = fp.resolve()
        st = resolved.stat()
        mtime_ns = st.st_mtime_ns
        size = st.st_size
        current_defaults = find_nearest_defaults(resolved, workspace_root=self.workspace_root)
        with self._parse_cache_lock:
            cached = self._parse_cache.get(resolved)
            if (
                cached is not None
                and cached.mtime_ns == mtime_ns
                and cached.size == size
                and cached.defaults_path == current_defaults
            ):
                has_lock = Path(f"{resolved}.lock").exists()
                if cached.entry.has_lock == has_lock:
                    deps_fresh = True
                    for dep_path, dep_mtime_ns, dep_size in cached.dep_stats:
                        try:
                            dst = dep_path.stat()
                            if dst.st_mtime_ns != dep_mtime_ns or dst.st_size != dep_size:
                                deps_fresh = False
                                break
                        except OSError:
                            deps_fresh = False
                            break
                    if deps_fresh:
                        return cached

        rel = resolved.relative_to(self.base_dir).as_posix()
        app_id = rel[:-4] if rel.endswith(".app") else rel
        folder = str(Path(rel).parent.as_posix())
        if folder == ".":
            folder = ""
        dep_stats: tuple[tuple[Path, int, int], ...] = ()
        defaults_path: Path | None = None
        has_lock = Path(f"{resolved}.lock").exists()
        try:
            source = resolved.read_text(encoding="utf-8")
            defaults_doc, defaults_path, defaults_dep_stats = _load_workspace_defaults(
                resolved,
                workspace_root=self.workspace_root,
            )
            doc, errs = parse_dot_html(source, defaults=defaults_doc)
            query_dep_stats = self._hydrate_external_queries(resolved, doc, errs)
            dep_stats = (*defaults_dep_stats, *query_dep_stats)
            title = doc.title or resolved.stem.replace("_", " ").replace("-", " ").title()
            owner = doc.owner
            refresh = doc.refresh
            gmeta = _extract_gallery_meta(doc, has_lock)
        except Exception as exc:
            source = ""
            doc = DotDocument()
            title = resolved.stem
            owner = ""
            refresh = ""
            errs = [CompilationError(element="app", message=str(exc))]
            gmeta = _default_gallery_meta(has_lock)
        entry = AppEntry(
            app_id=app_id,
            path=resolved,
            rel_path=rel,
            folder=folder,
            title=title,
            owner=owner,
            refresh=refresh,
            has_lock=has_lock,
            mtime=st.st_mtime,
            parse_errors=errs,
            **gmeta,
        )
        parsed = _ParsedCacheEntry(
            mtime_ns=mtime_ns,
            size=size,
            entry=entry,
            source=source,
            document=doc,
            parse_errors=errs,
            dep_stats=dep_stats,
            defaults_path=defaults_path,
        )
        with self._parse_cache_lock:
            self._parse_cache[resolved] = parsed
        return parsed

    def _resolve_app_path(self, app_id: str) -> Path:
        cleaned = (app_id or "").strip().strip("/")
        if not cleaned or ".." in Path(cleaned).parts:
            raise FileNotFoundError(f"App '{app_id}' not found")
        if self.apps_root.is_file():
            expected_id = self.apps_root.stem
            if cleaned == expected_id:
                return self.apps_root
            raise FileNotFoundError(f"App '{app_id}' not found")
        candidate = (self.base_dir / f"{cleaned}.app").resolve()
        if (
            not candidate.is_relative_to(self.base_dir)
            or _is_ignored(candidate, root=self.base_dir)
            or _is_hidden_app_file(candidate)
            or not candidate.is_file()
        ):
            raise FileNotFoundError(f"App '{app_id}' not found")
        return candidate

    def list_apps(self) -> list[AppEntry]:
        files: list[Path]
        if self.apps_root.is_file() and self.apps_root.suffix == ".app":
            files = [self.apps_root]
        else:
            files = [
                fp
                for fp in sorted(self.base_dir.rglob("*.app"))
                if not _is_ignored(fp, root=self.base_dir) and not _is_hidden_app_file(fp)
            ]
        return [self._parse_file_cached(fp).entry for fp in files]

    def load_app(self, app_id: str, viewer: dict[str, Any] | None = None) -> LoadedApp:
        fp = self._resolve_app_path(app_id)
        parsed = self._parse_file_cached(fp)
        lock, lock_error = load_app_lock_detailed(parsed.entry.path)
        doc = _synthesize_filter_options(parsed.document, lock=lock if not lock_error else None)
        has_viewer_tokens = bool(source_viewer_tokens(doc.config.params))
        has_rls = has_viewer_tokens or any(is_enforced_param(p) for p in doc.config.params.values())
        if has_viewer_tokens:
            doc = document_with_viewer_defaults(doc, "local", viewer)
        return LoadedApp(
            entry=parsed.entry,
            source=parsed.source,
            document=doc,
            parse_errors=list(parsed.parse_errors),
            lock=lock,
            has_viewer_rls=has_rls,
            lock_error=lock_error,
        )

    def _effective_params(
        self,
        doc: DotDocument,
        provided: dict[str, Any] | None,
        section: str | None = None,
    ) -> dict[str, Any]:
        params_map = visible_params(doc.config.params, section)
        raw = dict(provided or {})
        file_level_names = {k for k, p in doc.config.params.items() if p.section is None}
        effective: dict[str, Any] = {}
        for name, pdef in params_map.items():
            if pdef.scope == "view":
                continue
            if not pdef.filterable or pdef.enforced:
                effective[name] = pdef.default
                continue
            qualified = f"{pdef.section}.{name}" if pdef.section else name
            if qualified in raw:
                effective[name] = raw[qualified]
            elif (not pdef.section and name in raw) or (pdef.section and name not in file_level_names and name in raw):
                effective[name] = raw[name]
            else:
                effective[name] = pdef.default
        return effective

    def _ttl_for_app(self, doc: DotDocument, refresh_flag: bool = False) -> int:
        # Configured TTL for memo storage; `refresh_flag` bypasses reads without disabling cache writes.
        return parse_refresh_ttl(doc.refresh, default_s=self.default_ttl_s)

    def _apply_implicit_enforced_filters_to_opts_sql(
        self,
        sql_body: str,
        query: DotQuery,
        scoped_param_defs: dict[str, DotParam],
        conn: Any,
        registry: ConnectionsRegistry,
        working_dir: Path,
    ) -> str:
        """For synthesized `_opts_*` SQL queries, also enforce viewer-bound filters whose bare name
        matches a column on the target table even when the author omitted `column=`/`table=`."""
        if not query.name.startswith(_OPTS_PREFIX) or not query.lead_table or not is_valid_identifier(query.lead_table):
            return sql_body
        candidates: list[tuple[str, DotParam]] = []
        for pname, pdef in scoped_param_defs.items():
            if pdef.scope == "view" or not is_enforced_param(pdef):
                continue
            if re.search(rf"\${re.escape(pname)}\b", sql_body):
                continue
            if pdef.table or pdef.lead_table or pdef.column:
                continue
            if is_valid_identifier(pname):
                candidates.append((pname, pdef))
        if not candidates or conn.type.lower() != "duckdb":
            return sql_body
        try:
            desc_cols, _, _, _ = execute_sql(
                conn,
                f"SELECT * FROM {query.lead_table} LIMIT 0",
                registry,
                explain_only=True,
                working_dir=working_dir,
                workspace_root=self.workspace_root,
            )
            table_cols = {c.name.lower(): c.name for c in desc_cols}
        except Exception:
            return sql_body
        extra_preds: list[str] = []
        for pname, pdef in candidates:
            actual_col = table_cols.get(pname.lower())
            if actual_col and is_valid_identifier(actual_col):
                if pdef.type in {"multi_select", "searchable_multi_select"}:
                    extra_preds.append(f"(${pname} IS NULL OR {actual_col} IN ${pname})")
                else:
                    extra_preds.append(f"(${pname} IS NULL OR {actual_col} = ${pname})")
        if not extra_preds:
            return sql_body
        conj = " AND ".join(extra_preds)
        if re.search(r"\bWHERE\b", sql_body, re.IGNORECASE):
            return re.sub(
                r"\b(ORDER\s+BY|LIMIT)\b",
                f"AND {conj} \\1",
                sql_body,
                count=1,
                flags=re.IGNORECASE,
            )
        return re.sub(
            r"\b(ORDER\s+BY|LIMIT)\b",
            f"WHERE {conj} \\1",
            sql_body,
            count=1,
            flags=re.IGNORECASE,
        )

    def _verify_enforced_param_values(
        self,
        query: DotQuery,
        scoped_param_defs: dict[str, DotParam],
        scoped_values: dict[str, Any],
        *,
        explain_only: bool,
    ) -> None:
        """Fail closed before live execution if any mandatory enforced filter is unset/empty."""
        if explain_only:
            return
        code = "ERR-RLS-OPTION-SCOPE" if query.name.startswith(_OPTS_PREFIX) else "ERR-RLS-SCOPE"
        for pname, pdef in scoped_param_defs.items():
            if pdef.scope == "view" or not is_enforced_param(pdef):
                continue
            val = scoped_values.get(pname)
            if isinstance(val, (list, tuple, set)):
                cleaned = [v for v in val if v is not None and v != ""]
                is_empty = len(cleaned) == 0
            else:
                is_empty = val is None or val == ""
            if is_empty:
                raise ViewerScopeError(
                    f"{code}: Enforced filter '{pname}' has an unresolved or empty value; "
                    f"refusing to run unscoped query '{query.name}'."
                )

    def _verify_opts_enforced_scope(
        self,
        query: DotQuery,
        query_body: str,
        scoped_param_defs: dict[str, DotParam],
        scoped_values: dict[str, Any],
        *,
        explain_only: bool,
    ) -> None:
        """Fail closed for synthesized `_opts_*` queries unless ALL enforced filters in scope apply.

        Whenever enforced filters (`enforced=True` / `filterable=False`) are active in scope, a
        synthesized option query MUST reference EVERY enforced filter in scope AND every enforced
        filter must have a resolved non-empty value at live execution time.
        """
        self._verify_enforced_param_values(query, scoped_param_defs, scoped_values, explain_only=explain_only)
        if explain_only or not query.name.startswith(_OPTS_PREFIX):
            return
        enforced_params = [
            (pname, pdef)
            for pname, pdef in scoped_param_defs.items()
            if pdef.scope != "view" and is_enforced_param(pdef)
        ]
        if not enforced_params:
            return
        missing = [pname for pname, _pdef in enforced_params if not re.search(rf"\${re.escape(pname)}\b", query_body)]
        if missing:
            names = ", ".join(missing)
            target = query.lead_table or query.source or "target source"
            raise ViewerScopeError(
                f"ERR-RLS-OPTION-SCOPE: Refusing to run partially scoped or unscoped option query '{query.name}' "
                f"on '{target}' because required enforced filter(s) ({names}) could not be applied to this source. "
                "Declare matching table/column metadata on every enforced filter or define an explicit scoped options-query."
            )

    def _resolve_malloy_sql_fallback(
        self,
        loaded: LoadedApp,
        query: DotQuery,
        registry: ConnectionsRegistry,
    ) -> DotQuery | None:
        """Resolve a verified SQL fallback for a Malloy query when Node/`malloy-engine` is unavailable.

        1. Checks `loaded.lock` for a digest-verified compiled SQL entry matching `query.name`.
        2. For synthesized `_opts_*` Malloy filter-option queries, translates the option query to
           equivalent SQL against the local warehouse table (preserving enforced RLS filters).
        """

        def _non_malloy_conn(raw_conn: str | None) -> str | None:
            name = (raw_conn or "").strip()
            if not name:
                return None
            cfg = registry.connections.get(name)
            if cfg is not None and (cfg.type or "").strip().lower() == "malloy":
                return None
            return name

        # 1. Verified sibling `.app.lock` SQL fallback
        if loaded.lock is not None and not loaded.lock_error:
            lock_entry = loaded.lock.by_name().get(query.name)
            if (
                lock_entry is not None
                and verify_lock_entry(lock_entry)
                and lock_entry.connector_type != "malloy"
                and lock_entry.declared_query_type != "malloy"
            ):
                chosen_conn = _non_malloy_conn(query.connection) or resolve_locked_connection(
                    None,
                    lock_entry,
                    registry=registry,
                )
                return query.model_copy(
                    update={
                        "kind": "sql",
                        "body": str(lock_entry.compiled),
                        "connection": chosen_conn,
                        "lead_table": lock_entry.lead_table or query.lead_table or query.source,
                    }
                )

        # 2. Synthesized `_opts_*` filter option fallback against the corresponding warehouse table
        if query.name.startswith(_OPTS_PREFIX):
            doc = loaded.document
            param = next((p for p in doc.config.params.values() if p.options_query == query.name), None)
            if param is None:
                return None
            table = (param.source or query.source or param.table or param.lead_table or "").strip()
            if not table or not is_valid_identifier(table):
                return None
            col = param.options_column or param.column
            if not col and param.type == "tree" and param.levels:
                col = param.levels[0]
            if not col:
                return None

            vis_params = visible_params(doc.config.params, param.section)
            sql_where_parts: list[str] = []
            if param.type != "tree":
                if not is_valid_identifier(col):
                    return None
                sql_where_parts.append(f"{col} IS NOT NULL")
            for ep_name, ep in vis_params.items():
                if ep.scope == "view" or not is_enforced_param(ep):
                    continue
                ep_table = ep.source or ep.table or ep.lead_table or doc.default_lead_table
                if ep_table and ep_table != table:
                    continue
                ep_col = ep.column or (ep_name if (ep.table or ep.lead_table or ep.source or ep_name == col) else None)
                if ep_col and is_valid_identifier(ep_col):
                    if ep.type in {"multi_select", "searchable_multi_select"}:
                        sql_where_parts.append(f"(${ep_name} IS NULL OR {ep_col} IN ${ep_name})")
                    else:
                        sql_where_parts.append(f"(${ep_name} IS NULL OR {ep_col} = ${ep_name})")
            where_sql = f" WHERE {' AND '.join(sql_where_parts)}" if sql_where_parts else ""
            if param.type == "tree" and param.levels:
                if not all(is_valid_identifier(lv) for lv in param.levels):
                    return None
                cols_sql = ", ".join(param.levels)
                sql_body = f"SELECT DISTINCT {cols_sql} FROM {table}{where_sql} LIMIT {_OPTIONS_LIMIT}"
            else:
                sql_body = f"SELECT DISTINCT {col} FROM {table}{where_sql} ORDER BY 1 LIMIT {_OPTIONS_LIMIT}"

            chosen_conn = _non_malloy_conn(param.connection) or _non_malloy_conn(query.connection)
            if chosen_conn is None and loaded.lock is not None and not loaded.lock_error:
                for lentry in loaded.lock.queries:
                    if lentry.connector_type != "malloy" and lentry.declared_query_type != "malloy":
                        cand_conn = resolve_locked_connection(None, lentry, registry=registry)
                        if cand_conn:
                            chosen_conn = cand_conn
                            break
            return query.model_copy(
                update={
                    "kind": "sql",
                    "body": sql_body,
                    "connection": chosen_conn,
                    "lead_table": table,
                }
            )
        return None

    def _execute_query(
        self,
        loaded: LoadedApp,
        query: DotQuery,
        param_values: dict[str, Any],
        datasets: dict[str, DatasetResult],
        *,
        viewer: dict[str, Any] | None = None,
        ttl_s: int = 0,
        bypass_cache_read: bool = False,
        explain_only: bool = False,
        read_only: bool = False,
    ) -> DatasetResult:
        start = time.monotonic()
        if query.src_error:
            return DatasetResult(
                query_name=query.name,
                status="failed",
                error=query.src_error,
                execution_time_ms=0,
            )
        doc = loaded.document
        scoped_param_defs = visible_params(doc.config.params, query.section)
        scoped_values = self._effective_params(doc, param_values, section=query.section)
        viewer_key = _viewer_cache_key(viewer) if (loaded.has_viewer_rls or query.kind == "python") else ""

        # 1. Inline JSON data query
        if query.kind == "data":
            try:
                parsed = json.loads(query.body or "[]")
                if not isinstance(parsed, list):
                    raise ValueError("Inline data query body must be a JSON array")
                rows = [r if isinstance(r, dict) else {"value": r} for r in parsed]
                col_names: list[str] = []
                samples: dict[str, Any] = {}
                for r in rows:
                    for k, v in r.items():
                        if k not in col_names:
                            col_names.append(k)
                        if k not in samples and v is not None:
                            samples[k] = v
                columns = [ColumnDef(name=c, type=infer_column_type(samples.get(c))) for c in col_names]
                return DatasetResult(
                    query_name=query.name,
                    status="completed",
                    columns=columns,
                    rows=rows[:DEFAULT_MAX_ROWS],
                    row_count=len(rows[:DEFAULT_MAX_ROWS]),
                    row_limit=DEFAULT_MAX_ROWS,
                    truncated=len(rows) > DEFAULT_MAX_ROWS,
                    execution_time_ms=int((time.monotonic() - start) * 1000),
                )
            except Exception as exc:
                return DatasetResult(
                    query_name=query.name,
                    status="failed",
                    error=f"Invalid inline JSON data: {exc}",
                    execution_time_ms=int((time.monotonic() - start) * 1000),
                )

        # 2. Request-form query -> resolve from sibling `.app.lock` (zero LLM)
        if query.kind in {"sql_request", "dbt_sl_request"}:
            diag = inspect_lock_entry(loaded.entry.path.name, loaded.lock, loaded.lock_error, query, doc.config.params)
            if diag.severity == "error":
                return DatasetResult(
                    query_name=query.name,
                    status="failed",
                    error=diag.message,
                    execution_time_ms=int((time.monotonic() - start) * 1000),
                )
            assert loaded.lock is not None
            lock_entry = loaded.lock.by_name()[query.name]
            is_malloy_lock = lock_entry.connector_type == "malloy" or lock_entry.declared_query_type == "malloy"
            compiled_text = str(lock_entry.compiled)
            registry = self._get_registry()
            raw_conn = resolve_locked_connection(query.connection, lock_entry, registry=None)
            chosen_conn = resolve_locked_connection(query.connection, lock_entry, registry=registry)
            if raw_conn and chosen_conn is None:
                logger.warning(
                    f"Locked query '{query.name}' references cloud connection '{raw_conn}' not found in local "
                    "connections.yaml; falling back to default local connection."
                )
            rewritten_query = query.model_copy(
                update={
                    "kind": "malloy" if is_malloy_lock else "sql",
                    "body": compiled_text,
                    "connection": chosen_conn,
                }
            )
            return self._execute_query(
                loaded,
                rewritten_query,
                param_values,
                datasets,
                viewer=viewer,
                ttl_s=ttl_s,
                bypass_cache_read=bypass_cache_read,
                explain_only=explain_only,
                read_only=read_only,
            )

        # 3. Literal SQL (`raw-sql`)
        if query.kind == "sql":
            registry = self._get_registry()
            conn = None
            try:
                conn = registry.get(query.connection)
                dialect = dialect_for_connection(conn)
                sql_template = self._apply_implicit_enforced_filters_to_opts_sql(
                    query.body,
                    query,
                    scoped_param_defs,
                    conn,
                    registry,
                    loaded.entry.path.parent,
                )
                self._verify_opts_enforced_scope(
                    query,
                    sql_template,
                    scoped_param_defs,
                    scoped_values,
                    explain_only=explain_only,
                )
                rendered_sql, _ = rewrite_params(
                    sql_template,
                    scoped_values,
                    scoped_param_defs,
                    connector_type=dialect,
                    allow_unset_enforced=explain_only,
                )
                cache_key = make_cache_key(
                    {
                        "app": loaded.entry.app_id,
                        "q": query.name,
                        "kind": "sql",
                        "conn": conn.name,
                        "sql": rendered_sql,
                        "viewer": viewer_key,
                    }
                )
                use_ttl = 0 if query.trigger == "action" else ttl_s
                if not explain_only and use_ttl > 0 and not bypass_cache_read:
                    cached = self.memo.get(cache_key, use_ttl)
                    if cached is not None:
                        return cached

                columns, rows, row_count, truncated = execute_sql(
                    conn,
                    rendered_sql,
                    registry,
                    explain_only=explain_only,
                    read_only=read_only,
                    working_dir=loaded.entry.path.parent,
                    workspace_root=self.workspace_root,
                )
                res = DatasetResult(
                    query_name=query.name,
                    status="completed",
                    columns=columns,
                    rows=rows,
                    row_count=row_count,
                    row_limit=DEFAULT_MAX_ROWS,
                    truncated=truncated,
                    compiled_query=rendered_sql,
                    query_language="sql",
                    computed_at=datetime.now(UTC).isoformat(),
                    served_from="executed",
                    execution_time_ms=int((time.monotonic() - start) * 1000),
                )
                if not explain_only and use_ttl > 0:
                    self.memo.put(cache_key, res, app_id=loaded.entry.app_id)
                return res
            except Exception as exc:
                return DatasetResult(
                    query_name=query.name,
                    status="failed",
                    error=registry.redact_secrets(_format_exc(exc), conn=conn),
                    compiled_query=query.body,
                    query_language="sql",
                    execution_time_ms=int((time.monotonic() - start) * 1000),
                )

        # 4. Literal Malloy (`type="malloy"`)
        if query.kind == "malloy":
            registry = self._get_registry()
            conn = None
            if not is_malloy_engine_available(self.malloy_engine):
                fallback_q = self._resolve_malloy_sql_fallback(loaded, query, registry)
                if fallback_q is not None:
                    logger.debug(
                        f"Malloy engine unavailable for '{loaded.entry.app_id}:{query.name}'; "
                        "executing verified SQL fallback."
                    )
                    return self._execute_query(
                        loaded,
                        fallback_q,
                        param_values,
                        datasets,
                        viewer=viewer,
                        ttl_s=ttl_s,
                        bypass_cache_read=bypass_cache_read,
                        explain_only=explain_only,
                        read_only=read_only,
                    )
            try:
                conn = registry.get(query.connection) if query.connection else None
                self._verify_opts_enforced_scope(
                    query,
                    query.body,
                    scoped_param_defs,
                    scoped_values,
                    explain_only=explain_only,
                )
                rendered_malloy, _ = insert_malloy_params(
                    query.body,
                    scoped_param_defs,
                    scoped_values,
                    allow_unset_enforced=explain_only,
                )
                model_path_eff = query.model or doc.default_model or None
                use_ttl = 0 if query.trigger == "action" else ttl_s
                model_fp = (
                    malloy_model_fingerprint(
                        search_root=loaded.entry.path.parent,
                        workspace_root=self.workspace_root,
                        model_path=model_path_eff,
                        conn=conn,
                        registry=registry,
                    )
                    if (not explain_only and use_ttl > 0)
                    else (model_path_eff or "")
                )
                cache_key = make_cache_key(
                    {
                        "app": loaded.entry.app_id,
                        "q": query.name,
                        "kind": "malloy",
                        "model": model_path_eff or "",
                        "model_fp": model_fp,
                        "query": rendered_malloy,
                        "viewer": viewer_key,
                    }
                )
                if not explain_only and use_ttl > 0 and not bypass_cache_read:
                    cached = self.memo.get(cache_key, use_ttl)
                    if cached is not None:
                        return cached

                columns, rows, row_count, truncated, warehouse_sql = execute_malloy(
                    rendered_malloy,
                    search_root=loaded.entry.path.parent,
                    workspace_root=self.workspace_root,
                    model_path=query.model or doc.default_model or None,
                    conn=conn,
                    registry=registry,
                    compile_only=explain_only,
                    engine=self.malloy_engine,
                )
                res = DatasetResult(
                    query_name=query.name,
                    status="completed",
                    columns=columns,
                    rows=rows,
                    row_count=row_count,
                    row_limit=DEFAULT_MAX_ROWS,
                    truncated=truncated,
                    compiled_query=rendered_malloy,
                    warehouse_sql=warehouse_sql,
                    query_language="malloy",
                    computed_at=datetime.now(UTC).isoformat(),
                    served_from="executed",
                    execution_time_ms=int((time.monotonic() - start) * 1000),
                )
                if not explain_only and use_ttl > 0:
                    self.memo.put(cache_key, res, app_id=loaded.entry.app_id)
                return res
            except MalloyEngineUnavailableError as exc:
                fallback_q = self._resolve_malloy_sql_fallback(loaded, query, registry)
                if fallback_q is not None:
                    logger.debug(
                        f"Malloy engine unavailable for '{loaded.entry.app_id}:{query.name}'; "
                        "executing verified SQL fallback."
                    )
                    return self._execute_query(
                        loaded,
                        fallback_q,
                        param_values,
                        datasets,
                        viewer=viewer,
                        ttl_s=ttl_s,
                        bypass_cache_read=bypass_cache_read,
                        explain_only=explain_only,
                        read_only=read_only,
                    )
                return DatasetResult(
                    query_name=query.name,
                    status="failed",
                    error=registry.redact_secrets(_format_exc(exc), conn=conn),
                    compiled_query=query.body,
                    query_language="malloy",
                    execution_time_ms=int((time.monotonic() - start) * 1000),
                )
            except Exception as exc:
                return DatasetResult(
                    query_name=query.name,
                    status="failed",
                    error=registry.redact_secrets(_format_exc(exc), conn=conn),
                    compiled_query=query.body,
                    query_language="malloy",
                    execution_time_ms=int((time.monotonic() - start) * 1000),
                )

        # 5. Interactive Python (`type="python"`)
        if query.kind == "python":
            if explain_only:
                try:
                    ast.parse(query.body)
                    return DatasetResult(
                        query_name=query.name,
                        status="completed",
                        execution_time_ms=int((time.monotonic() - start) * 1000),
                    )
                except SyntaxError as exc:
                    return DatasetResult(
                        query_name=query.name,
                        status="failed",
                        error=f"Python syntax error on line {exc.lineno}: {exc.msg}",
                        execution_time_ms=int((time.monotonic() - start) * 1000),
                    )

            # Fail closed if any mandatory enforced RLS filter is unresolved/empty
            try:
                self._verify_enforced_param_values(
                    query,
                    scoped_param_defs,
                    scoped_values,
                    explain_only=explain_only,
                )
            except ViewerScopeError as exc:
                return DatasetResult(
                    query_name=query.name,
                    status="failed",
                    error=str(exc),
                    compiled_query=query.body,
                    query_language="python",
                    execution_time_ms=int((time.monotonic() - start) * 1000),
                )

            # Resolve typed params (including `uses=` filter subset if specified, else all data params)
            resolved_params = resolve_param_values(scoped_param_defs, scoped_values)
            allowed: set[str] | None = None
            if query.uses:
                allowed = {u.split(":", 1)[0] for u in query.uses}
                py_params = {k: v for k, v in resolved_params.items() if k in allowed}
            else:
                py_params = resolved_params

            # Resolve uploaded files for `<filter type="file">` (scoped to viewer owner)
            owner_key = viewer_owner_key(viewer)
            upload_map: dict[str, dict[str, Any]] = {}
            for pname, pdef in scoped_param_defs.items():
                if pdef.type != "file":
                    continue
                if allowed is not None and pname not in allowed:
                    continue
                raw_upload = scoped_values.get(pname)
                supplied_uid = (
                    str(raw_upload.get("upload_id") or "").strip()
                    if isinstance(raw_upload, dict)
                    else (str(raw_upload).strip() if raw_upload is not None else "")
                )
                if not supplied_uid:
                    continue
                rec = self.uploads.get(supplied_uid, owner_key=owner_key)
                if rec is None:
                    return DatasetResult(
                        query_name=query.name,
                        status="failed",
                        error=(
                            f"ERR-UPLOAD-NOT-FOUND: Uploaded file '{supplied_uid}' for filter '{pname}' "
                            "could not be found, has expired, or is not accessible to the current viewer. "
                            "Please re-upload the file and retry."
                        ),
                        compiled_query=query.body,
                        query_language="python",
                        execution_time_ms=int((time.monotonic() - start) * 1000),
                    )
                upload_map[pname] = {
                    "upload_id": rec.upload_id,
                    "filename": rec.filename,
                    "path": str(rec.path),
                    "size": rec.size,
                }

            # Verify upstream inputs succeeded (and guard against silently consuming truncated upstream inputs)
            input_dfs: dict[str, pd.DataFrame] = {}
            input_hashes: dict[str, str] = {}
            truncated_inputs: list[str] = []
            for inp in query.inputs:
                ds = datasets.get(inp)
                if ds is None or ds.status != "completed":
                    return DatasetResult(
                        query_name=query.name,
                        status="failed",
                        error=f"Upstream input query '{inp}' failed or did not produce data.",
                        execution_time_ms=int((time.monotonic() - start) * 1000),
                    )
                if ds.truncated:
                    truncated_inputs.append(inp)
                cols = [c.name for c in ds.columns]
                input_dfs[inp] = pd.DataFrame(ds.rows) if ds.rows else pd.DataFrame(columns=cols)
                input_hashes[inp] = make_cache_key({"rows": ds.rows, "n": ds.row_count, "trunc": bool(ds.truncated)})

            if truncated_inputs and not query.allow_truncated:
                names = ", ".join(truncated_inputs)
                return DatasetResult(
                    query_name=query.name,
                    status="failed",
                    error=(
                        f"ERR-TRUNCATED-INPUT: Upstream input query ({names}) was truncated at the "
                        f"{DEFAULT_MAX_ROWS:,}-row cap, so Python query '{query.name}' would silently "
                        "compute on partial data. Aggregate or filter in SQL/Malloy before passing to Python, "
                        f'or add `allow-truncated="true"` on <query name="{query.name}"> to explicitly accept partial data.'
                    ),
                    incomplete_inputs=truncated_inputs,
                    execution_time_ms=int((time.monotonic() - start) * 1000),
                )

            cache_key = make_cache_key(
                {
                    "app": loaded.entry.app_id,
                    "q": query.name,
                    "kind": "python",
                    "code": query.body,
                    "params": py_params,
                    "uploads": {k: v["upload_id"] for k, v in upload_map.items()},
                    "inputs": input_hashes,
                    "viewer": viewer_key,
                }
            )
            # Never cache action-triggered queries
            use_ttl = 0 if query.trigger == "action" else ttl_s
            if use_ttl > 0 and not bypass_cache_read:
                cached = self.memo.get(cache_key, use_ttl)
                if cached is not None:
                    return cached

            run_res = run_python_query(
                code=query.body,
                query_name=query.name,
                inputs=input_dfs,
                params=py_params,
                viewer=viewer,
                uploads=upload_map,
                mode=self.python_sandbox,
                timeout_s=self.python_timeout_s,
                env_allowlist=self.python_env_allowlist,
                source_file=loaded.entry.rel_path,
                start_line=query.body_start_line or query.start_line,
                app_dir=loaded.entry.path.parent,
            )
            if self.dev_mode and run_res.stdout and run_res.stdout.strip():
                for line in run_res.stdout.rstrip("\n").splitlines():
                    logger.info(f"[{loaded.entry.app_id}:{query.name}] {line}")
            elapsed_ms = int((time.monotonic() - start) * 1000)
            py_stdout = (
                run_res.stdout[:16000] if (self.dev_mode and run_res.stdout and run_res.stdout.strip()) else None
            )
            if not run_res.ok:
                return DatasetResult(
                    query_name=query.name,
                    status="failed",
                    error=run_res.error or "Python execution failed",
                    compiled_query=query.body,
                    query_language="python",
                    stdout=py_stdout,
                    served_from="executed",
                    execution_time_ms=elapsed_ms,
                )

            columns: list[ColumnDef] = []
            rows: list[dict[str, Any]] = []
            truncated = bool(truncated_inputs)
            if run_res.df is not None:
                df = run_res.df
                if df.columns.duplicated().any():
                    dups = list(dict.fromkeys(str(c) for c in df.columns[df.columns.duplicated()]))
                    return DatasetResult(
                        query_name=query.name,
                        status="failed",
                        error=f"Duplicate column name(s) {', '.join(repr(d) for d in dups)} in Python DataFrame output.",
                        compiled_query=query.body,
                        query_language="python",
                        stdout=py_stdout,
                        served_from="executed",
                        execution_time_ms=elapsed_ms,
                    )
                truncated = truncated or (len(df) > DEFAULT_MAX_ROWS)
                sliced_df = df.iloc[:DEFAULT_MAX_ROWS]
                rows = [
                    {str(k): to_jsonable(v, default=str) for k, v in rec.items()}
                    for rec in sliced_df.to_dict("records")
                ]
                columns = [
                    ColumnDef(
                        name=str(c),
                        type=_pandas_series_col_type(sliced_df[c]),
                    )
                    for c in sliced_df.columns
                ]

            figure_payload = to_jsonable(run_res.figure) if run_res.figure is not None else None
            if figure_payload is not None:
                ok_fig, fig_err = validate_plotly_figure(figure_payload)
                if not ok_fig:
                    return DatasetResult(
                        query_name=query.name,
                        status="failed",
                        error=f"ERR-INVALID-FIGURE: Python query '{query.name}' produced an invalid Plotly figure: {fig_err}",
                        compiled_query=query.body,
                        query_language="python",
                        stdout=py_stdout,
                        served_from="executed",
                        execution_time_ms=elapsed_ms,
                    )

            res = DatasetResult(
                query_name=query.name,
                status="completed",
                columns=columns,
                rows=rows,
                row_count=len(rows),
                row_limit=DEFAULT_MAX_ROWS,
                truncated=truncated,
                incomplete_inputs=truncated_inputs,
                compiled_query=query.body,
                query_language="python",
                figure=figure_payload,
                message=run_res.message,
                stdout=py_stdout,
                computed_at=datetime.now(UTC).isoformat(),
                served_from="executed",
                execution_time_ms=elapsed_ms,
            )
            if use_ttl > 0:
                self.memo.put(cache_key, res, app_id=loaded.entry.app_id)
            return res

        return DatasetResult(
            query_name=query.name,
            status="failed",
            error=f"Unsupported query kind '{query.kind}'",
            execution_time_ms=int((time.monotonic() - start) * 1000),
        )

    def _build_artifacts_for_dataset(self, doc: DotDocument, dataset: DatasetResult) -> list[ArtifactResult]:
        if dataset.figure is None:
            return []
        artifacts: list[ArtifactResult] = []
        for card in _collect_chart_cards(doc.body):
            if card.attrs.get("source") == dataset.query_name:
                card_id = card.attrs.get("id") or dataset.query_name
                artifacts.append(
                    ArtifactResult(
                        card_id=card_id,
                        status="compiled",
                        kind="plotly",
                        output=dataset.figure,
                    )
                )
        return artifacts

    def stream_app_runtime(
        self,
        app_id: str,
        *,
        param_values: dict[str, Any] | None = None,
        viewer: dict[str, Any] | None = None,
        refresh: bool = False,
        only_queries: set[str] | None = None,
        allow_actions: set[str] | None = None,
        loaded: LoadedApp | None = None,
        cancel_event: threading.Event | None = None,
        read_only: bool = False,
    ) -> Iterator[dict[str, Any]]:
        """Execute query DAG dynamically as dependencies finish, yielding SSE-ready event dicts."""
        loaded_app = loaded if loaded is not None else self.load_app(app_id, viewer=viewer)
        doc = loaded_app.document
        ttl_s = self._ttl_for_app(doc, refresh)
        allowed_actions = set(allow_actions or ())

        # Select non-on-demand, non-action queries (unless explicitly requested & allowed)
        selected: dict[str, DotQuery] = {}
        blocked_action_errors: dict[str, str] = {}
        for q in doc.queries:
            if only_queries is not None:
                if q.name in only_queries:
                    if q.trigger == "action" and q.name not in allowed_actions:
                        blocked_action_errors[q.name] = (
                            f"ERR-ACTION-DEPENDENCY: Action query '{q.name}' requires explicit action invocation."
                        )
                    else:
                        selected[q.name] = q
            elif not q.on_demand and q.trigger != "action":
                selected[q.name] = q

        # Include upstream inputs of any selected query, NEVER pulling in `trigger="action"` unless explicitly allowed
        queue_in = deque(list(selected.values()))
        all_by_name = {q.name: q for q in doc.queries}
        while queue_in:
            cur = queue_in.popleft()
            for inp in cur.inputs:
                inp_q = all_by_name.get(inp)
                if inp_q is None:
                    continue
                if inp_q.trigger == "action" and inp not in allowed_actions:
                    continue
                if inp not in selected:
                    selected[inp] = inp_q
                    queue_in.append(inp_q)

        # Compute FULL transitive blocked-by-action closure across the complete query graph
        # BEFORE removing any nodes so multi-hop chains (action -> q2 -> q3 -> q4) all fail cleanly.
        blocked_by_action: dict[str, str] = {
            q.name: q.name for q in doc.queries if q.trigger == "action" and q.name not in allowed_actions
        }
        changed = True
        while changed:
            changed = False
            for q in doc.queries:
                if q.name in blocked_by_action:
                    continue
                for inp in q.inputs:
                    if inp in blocked_by_action:
                        blocked_by_action[q.name] = blocked_by_action[inp]
                        changed = True
                        break

        for qname in list(selected.keys()):
            action_dep = blocked_by_action.get(qname)
            if action_dep is not None:
                selected.pop(qname, None)
                blocked_action_errors[qname] = (
                    f"ERR-ACTION-DEPENDENCY: Query '{qname}' cannot auto-execute action query '{action_dep}' via `inputs=`."
                )

        # Dependency graph
        in_degree: dict[str, int] = {name: 0 for name in selected}
        dependents: dict[str, list[str]] = defaultdict(list)
        for name, q in selected.items():
            for inp in q.inputs:
                if inp in selected:
                    in_degree[name] += 1
                    dependents[inp].append(name)

        ready = [name for name, deg in in_degree.items() if deg == 0]
        datasets: dict[str, DatasetResult] = {}
        artifacts: dict[str, ArtifactResult] = {}
        run_start = time.monotonic()
        start_offsets: dict[str, int] = {}

        def _dataset_event_payload(ds_res: DatasetResult) -> dict[str, Any]:
            payload = ds_res.model_dump(mode="json")
            if ds_res.served_from is not None:
                payload["served_from"] = ds_res.served_from
            return payload

        for bname, berr in blocked_action_errors.items():
            ds = DatasetResult(query_name=bname, status="failed", error=berr)
            datasets[bname] = ds
            yield {"type": "dataset", "query_name": bname, "dataset": _dataset_event_payload(ds)}

        if selected:
            max_workers = min(8, max(1, len(selected)))
            pool = ThreadPoolExecutor(max_workers=max_workers)
            pending: dict[Future[DatasetResult], str] = {}
            try:

                def _submit(qname: str) -> int:
                    offset_ms = int((time.monotonic() - run_start) * 1000)
                    start_offsets[qname] = offset_ms
                    fut = pool.submit(
                        self._execute_query,
                        loaded_app,
                        selected[qname],
                        param_values or {},
                        dict(datasets),
                        viewer=viewer,
                        ttl_s=ttl_s,
                        bypass_cache_read=refresh,
                        read_only=read_only,
                    )
                    pending[fut] = qname
                    return offset_ms

                for qname in ready:
                    if cancel_event is not None and cancel_event.is_set():
                        break
                    off = _submit(qname)
                    yield {"type": "query_start", "query_name": qname, "offset_ms": off}

                while pending:
                    if cancel_event is not None and cancel_event.is_set():
                        for fut in pending:
                            fut.cancel()
                        break
                    done_futs, _ = wait_futures(
                        pending.keys(),
                        timeout=0.25 if cancel_event is not None else None,
                        return_when=FIRST_COMPLETED,
                    )
                    for fut in done_futs:
                        name = pending.pop(fut)
                        try:
                            ds = fut.result()
                        except Exception as exc:
                            ds = DatasetResult(query_name=name, status="failed", error=_format_exc(exc))
                        ds.started_offset_ms = start_offsets.get(name, 0)
                        datasets[name] = ds
                        if cancel_event is not None and cancel_event.is_set():
                            continue
                        yield {"type": "dataset", "query_name": name, "dataset": _dataset_event_payload(ds)}

                        for art in self._build_artifacts_for_dataset(doc, ds):
                            artifacts[art.card_id] = art
                            yield {"type": "artifact", "card_id": art.card_id, "artifact": art.model_dump(mode="json")}

                        for dep in dependents[name]:
                            in_degree[dep] -= 1
                            if in_degree[dep] == 0:
                                off = _submit(dep)
                                yield {"type": "query_start", "query_name": dep, "offset_ms": off}
            finally:
                cancelled = cancel_event is not None and cancel_event.is_set()
                pool.shutdown(wait=not cancelled, cancel_futures=cancelled)

        if cancel_event is not None and cancel_event.is_set():
            return

        # Any selected queries never scheduled are blocked by a cyclic `inputs=` dependency
        for name in selected:
            if name not in datasets:
                ds = DatasetResult(
                    query_name=name,
                    status="failed",
                    error=f"Query '{name}' could not run because of a cyclic dependency in `inputs=`.",
                )
                datasets[name] = ds
                yield {"type": "dataset", "query_name": name, "dataset": _dataset_event_payload(ds)}

        # Emit pre-rendered sibling `{app_stem}.assets/*.chart.json` artifacts (offline Dot Cloud charts/maps)
        if only_queries is None:
            for art in _load_sibling_chart_artifacts(loaded_app.entry.path, workspace_root=self.workspace_root):
                if art.card_id not in artifacts:
                    artifacts[art.card_id] = art
                    yield {"type": "artifact", "card_id": art.card_id, "artifact": art.model_dump(mode="json")}

        yield {
            "type": "done",
            "data_computed_at": datetime.now(UTC).isoformat(),
            "datasets_count": len(datasets),
            "failed_count": sum(1 for d in datasets.values() if d.status == "failed"),
        }

    def execute_named_query(
        self,
        app_id: str,
        query_name: str,
        *,
        param_values: dict[str, Any] | None = None,
        viewer: dict[str, Any] | None = None,
        refresh: bool = False,
    ) -> tuple[DatasetResult, list[ArtifactResult]]:
        """Execute a single named query (including on-demand drill-downs & action triggers) with its input closure."""
        loaded = self.load_app(app_id, viewer=viewer)
        doc = loaded.document
        by_name = {q.name: q for q in doc.queries}
        if query_name not in by_name:
            raise KeyError(f"Unknown query '{query_name}' in app '{app_id}'")

        # Closure of non-action inputs (never pull transitive trigger="action" queries)
        is_explicit_action = by_name[query_name].trigger == "action"
        allowed_actions = {query_name} if is_explicit_action else set()
        needed: set[str] = set()
        stack = [query_name]
        while stack:
            cur = stack.pop()
            if cur in needed:
                continue
            needed.add(cur)
            for inp in by_name[cur].inputs:
                if inp in by_name:
                    if by_name[inp].trigger == "action" and inp not in allowed_actions:
                        continue
                    stack.append(inp)

        results: dict[str, DatasetResult] = {}
        artifacts: list[ArtifactResult] = []
        for ev in self.stream_app_runtime(
            app_id,
            param_values=param_values,
            viewer=viewer,
            refresh=refresh or is_explicit_action,
            only_queries=needed,
            allow_actions=allowed_actions or None,
            loaded=loaded,
        ):
            if ev["type"] == "dataset":
                results[ev["query_name"]] = DatasetResult.model_validate(ev["dataset"])
            elif ev["type"] == "artifact":
                artifacts.append(ArtifactResult.model_validate(ev["artifact"]))

        return results[query_name], artifacts

    def validate_all(
        self,
        *,
        run_explain: bool = True,
        execute: bool = False,
        dot_cloud: bool = False,
        smoke_filters: bool = False,
        execution_summaries: dict[str, dict[str, Any]] | None = None,
    ) -> list[ValidationIssue]:
        """Validate all `.app` files under `apps_root` for CI (`dot-app validate`)."""
        issues: list[ValidationIssue] = []
        if smoke_filters:
            execute = True
        for entry in self.list_apps():
            try:
                loaded = self.load_app(entry.app_id, viewer={"email": "ci@example.com", "attributes": {}})
            except ViewerScopeError:
                source = entry.path.read_text(encoding="utf-8")
                defaults_doc, _defaults_path, _defaults_stats = _load_workspace_defaults(
                    entry.path,
                    workspace_root=self.workspace_root,
                )
                doc, errs = parse_dot_html(source, defaults=defaults_doc)
                self._hydrate_external_queries(entry.path, doc, errs)
                lock, lock_error = load_app_lock_detailed(entry.path)
                doc = _synthesize_filter_options(doc, lock=lock if not lock_error else None)
                cleared = params_without_viewer_defaults(doc.config.params)
                doc = doc.model_copy(update={"config": doc.config.model_copy(update={"params": cleared})})
                loaded = LoadedApp(
                    entry=entry,
                    source=source,
                    document=doc,
                    parse_errors=errs,
                    lock=lock,
                    lock_error=lock_error,
                )

            for err in loaded.parse_errors:
                q_match = re.match(r'^query\[name="([^"]+)"\]$', err.element or "")
                issues.append(
                    ValidationIssue(
                        app_id=entry.app_id,
                        path=entry.rel_path,
                        severity="error",
                        message=err.message,
                        line=err.start_line,
                        query=q_match.group(1) if q_match else None,
                        code=err.code,
                        suggestion=err.suggestion,
                        fix=err.fix,
                    )
                )

            doc = loaded.document
            query_columns: dict[str, list[str]] = {}
            executed_datasets: dict[str, dict[str, Any]] = {}
            executed_artifacts: dict[str, dict[str, Any]] = {}
            by_name = {q.name: q for q in doc.queries}
            app_issue_start = len(issues)

            for q in doc.queries:
                if q.src_error:
                    continue
                if q.trigger != "action":
                    # Non-action queries must never pull a trigger="action" query via direct or transitive inputs=
                    seen_deps: set[str] = set()
                    dep_stack = list(q.inputs)
                    while dep_stack:
                        dep_name = dep_stack.pop()
                        if dep_name in seen_deps:
                            continue
                        seen_deps.add(dep_name)
                        dep_q = by_name.get(dep_name)
                        if dep_q is None:
                            continue
                        if dep_q.trigger == "action":
                            issues.append(
                                ValidationIssue(
                                    app_id=entry.app_id,
                                    path=entry.rel_path,
                                    severity="error",
                                    code="ERR-ACTION-DEPENDENCY",
                                    line=q.start_line,
                                    query=q.name,
                                    message=(
                                        f"Non-action query '{q.name}' depends on action query '{dep_name}' via `inputs=`. "
                                        'Action queries (`trigger="action"`) cannot run automatically.'
                                    ),
                                    fix=(
                                        f'Remove "{dep_name}" from inputs= on <query name="{q.name}">, '
                                        f'or mark <query name="{q.name}" trigger="action">.'
                                    ),
                                )
                            )
                        else:
                            dep_stack.extend(dep_q.inputs)
                if q.kind in {"sql_request", "dbt_sl_request"}:
                    diag = inspect_lock_entry(entry.path.name, loaded.lock, loaded.lock_error, q, doc.config.params)
                    if diag.severity == "warning":
                        issues.append(
                            ValidationIssue(
                                app_id=entry.app_id,
                                path=entry.rel_path,
                                severity="warning",
                                message=diag.message,
                                line=q.start_line,
                                query=q.name,
                            )
                        )
                    elif diag.severity == "error" and not run_explain and not execute:
                        issues.append(
                            ValidationIssue(
                                app_id=entry.app_id,
                                path=entry.rel_path,
                                severity="error",
                                message=diag.message,
                                line=q.start_line,
                                query=q.name,
                            )
                        )
                elif q.kind == "sql":
                    scoped_defs = visible_params(doc.config.params, q.section)
                    for pname in _find_unguarded_unset_sql_params(q.body, scoped_defs):
                        issues.append(
                            ValidationIssue(
                                app_id=entry.app_id,
                                path=entry.rel_path,
                                severity="warning",
                                message=(
                                    f"Query '{q.name}' compares against `${pname}` without a NULL guard and "
                                    f"filter '{pname}' has no default; when unset it evaluates to `= NULL` (0 rows). "
                                    f"Guard with `(${pname} IS NULL OR col = ${pname})` or set `default=`."
                                ),
                                line=q.start_line,
                                query=q.name,
                                fix=f'Guard with `(${pname} IS NULL OR col = ${pname})` or add default= on <filter name="{pname}">.',
                            )
                        )
                elif q.kind == "python" and not _python_emits_output(q.body):
                    issues.append(
                        ValidationIssue(
                            app_id=entry.app_id,
                            path=entry.rel_path,
                            severity="warning",
                            message=(
                                f"Python query '{q.name}' never calls save_df(), save_figure(), or set_message()."
                            ),
                            line=q.start_line,
                            query=q.name,
                            fix="Call save_df(df), save_figure(fig), or set_message(...) at the end of the Python query.",
                        )
                    )

            if execute:
                # Execute full non-action DAG (including Python!) to catch runtime errors and validate schemas + data quality
                for ev in self.stream_app_runtime(
                    entry.app_id,
                    param_values={},
                    viewer={"email": "ci@example.com", "attributes": {}},
                    refresh=True,
                    loaded=loaded,
                ):
                    if ev["type"] == "dataset":
                        qname = ev["query_name"]
                        ds_dict = ev["dataset"]
                        qobj = by_name.get(qname)
                        if ds_dict.get("status") == "failed":
                            if qobj is not None and qobj.src_error:
                                continue
                            issues.append(
                                ValidationIssue(
                                    app_id=entry.app_id,
                                    path=entry.rel_path,
                                    severity="error",
                                    message=ds_dict.get("error") or "Query execution failed",
                                    line=qobj.start_line if qobj else None,
                                    query=qname,
                                )
                            )
                        else:
                            executed_datasets[qname] = ds_dict
                            if ds_dict.get("columns"):
                                query_columns[qname] = [str(c["name"]) for c in ds_dict["columns"]]
                    elif ev["type"] == "artifact":
                        art_dict = ev.get("artifact")
                        if isinstance(art_dict, dict):
                            art_key = str(ev.get("card_id") or art_dict.get("card_id") or "")
                            if art_key:
                                executed_artifacts[art_key] = art_dict
                # Also validate on-demand queries with explain_only so they aren't skipped
                if run_explain:
                    for q in doc.queries:
                        if q.src_error:
                            continue
                        if q.on_demand and q.name not in query_columns:
                            res = self._execute_query(loaded, q, {}, {}, explain_only=True)
                            if res.status == "failed":
                                issues.append(
                                    ValidationIssue(
                                        app_id=entry.app_id,
                                        path=entry.rel_path,
                                        severity="error",
                                        message=res.error or "Query validation failed",
                                        line=q.start_line,
                                        query=q.name,
                                    )
                                )
                            elif res.columns:
                                query_columns[q.name] = [c.name for c in res.columns]
            elif run_explain:
                for q in doc.queries:
                    if q.src_error:
                        continue
                    res = self._execute_query(
                        loaded,
                        q,
                        {},
                        {},
                        explain_only=True,
                    )
                    if res.status == "failed":
                        issues.append(
                            ValidationIssue(
                                app_id=entry.app_id,
                                path=entry.rel_path,
                                severity="error",
                                message=res.error or "Query validation failed",
                                line=q.start_line,
                                query=q.name,
                            )
                        )
                    elif res.columns:
                        query_columns[q.name] = [c.name for c in res.columns]

            all_nodes = _collect_nodes(doc.body)
            # Validate <button action="..."> targets and {{query.column | fmt}} interpolations
            self._validate_actions_and_interpolations(entry, by_name, all_nodes, query_columns, issues)

            # Validate declarative click-filter="..." on <chart> and <data-table>
            self._validate_click_filters(entry, doc, query_columns, issues)

            # Card column-binding checks against real query schemas (DuckDB DESCRIBE, Malloy /compile, inline data, or executed Python)
            if query_columns:
                self._validate_card_columns(entry, all_nodes, query_columns, issues)

            # Data-quality warnings for blind coding agents when --execute ran
            if execute and executed_datasets:
                self._validate_executed_data_quality(entry, all_nodes, executed_datasets, by_name, issues)

            # Unused filter check (warnings only)
            self._validate_unused_filters(entry, loaded, all_nodes, issues)

            # Validate sibling `{app_stem}.assets/*.chart.json` artifacts
            valid_sibling_arts, invalid_sibling_arts = _load_sibling_chart_artifacts_detailed(
                entry.path,
                workspace_root=self.workspace_root,
            )
            for fp, reason in invalid_sibling_arts:
                issues.append(
                    ValidationIssue(
                        app_id=entry.app_id,
                        path=entry.rel_path,
                        severity="error",
                        code="ERR-INVALID-ARTIFACT",
                        message=f"Malformed chart artifact '{fp.name}' in '{fp.parent.name}/': {reason}",
                        fix=f"Fix or regenerate '{fp.parent.name}/{fp.name}' as valid Plotly JSON (`data` list + `layout` object).",
                    )
                )

            # Unmigrated legacy `<chart request="..."/>` warning
            self._validate_unmigrated_chart_requests(
                entry,
                all_nodes,
                issues,
                valid_sibling_ids={art.card_id for art in valid_sibling_arts},
            )

            # Optional Dot Cloud portability lint (`dot-app validate --dot-cloud`)
            if dot_cloud:
                self._validate_dot_cloud_compat(entry, loaded, all_nodes, issues)

            # Optional compact execution summary + non-null filter smoke pass (`--execute` / `--smoke-filters`)
            if execute:
                opt_queries = doc.options_query_names
                app_summary: dict[str, Any] = {"app_id": entry.app_id, "queries": []}
                if execution_summaries is not None:
                    for q in doc.queries:
                        if q.name in opt_queries or q.name not in executed_datasets:
                            continue
                        ds_dict = executed_datasets[q.name]
                        rows_list = ds_dict.get("rows") or []
                        cols_list = [str(c["name"]) for c in (ds_dict.get("columns") or []) if isinstance(c, dict)]
                        sample_row: dict[str, Any] | None = None
                        if rows_list and isinstance(rows_list[0], dict):
                            sample_row = {}
                            for k, v in list(rows_list[0].items())[:6]:
                                if isinstance(v, float):
                                    sample_row[str(k)] = round(v, 4)
                                elif isinstance(v, str) and len(v) > 40:
                                    sample_row[str(k)] = v[:37] + "..."
                                else:
                                    sample_row[str(k)] = v
                        plotly_traces: int | None = None
                        fig_obj = ds_dict.get("figure")
                        if isinstance(fig_obj, dict) and isinstance(fig_obj.get("data"), list):
                            plotly_traces = len(fig_obj["data"])
                        else:
                            art_for_q = executed_artifacts.get(q.name)
                            if isinstance(art_for_q, dict) and art_for_q.get("kind") == "plotly":
                                spec = art_for_q.get("plotly_spec") or art_for_q.get("figure")
                                if isinstance(spec, dict) and isinstance(spec.get("data"), list):
                                    plotly_traces = len(spec["data"])
                        app_summary["queries"].append(
                            {
                                "query": q.name,
                                "row_count": len(rows_list),
                                "columns": cols_list,
                                "sample_row": sample_row,
                                "plotly_traces": plotly_traces,
                            }
                        )

                app_has_errors = any(i.severity == "error" for i in issues[app_issue_start:])
                if smoke_filters and not app_has_errors:
                    smoke_params: dict[str, Any] = {}
                    for pname, pdef in doc.config.params.items():
                        if pdef.scope == "view" or pdef.type not in {
                            "select",
                            "multi-select",
                            "searchable-multi-select",
                            "segmented",
                            "pills",
                        }:
                            continue
                        chosen: str | None = None
                        if pdef.options:
                            for opt in pdef.options:
                                s = str(opt).strip()
                                if s:
                                    chosen = s
                                    break
                        elif pdef.options_query and pdef.options_query in executed_datasets:
                            opt_rows = executed_datasets[pdef.options_query].get("rows") or []
                            for r in opt_rows:
                                if not isinstance(r, dict) or not r:
                                    continue
                                raw_val = r.get(pdef.options_column) if pdef.options_column else next(iter(r.values()))
                                if raw_val is not None and str(raw_val).strip():
                                    chosen = str(raw_val)
                                    break
                        if chosen is not None:
                            smoke_params[pname] = (
                                [chosen]
                                if pdef.type in {"multi-select", "searchable-multi-select", "pills"}
                                else chosen
                            )

                    if smoke_params:
                        smoke_ok = 0
                        smoke_total = 0
                        smoke_first_row: dict[str, Any] | None = None
                        for ev in self.stream_app_runtime(
                            entry.app_id,
                            param_values=smoke_params,
                            viewer={"email": "ci@example.com", "attributes": {}},
                            refresh=True,
                            loaded=loaded,
                        ):
                            if ev["type"] != "dataset":
                                continue
                            qname = ev["query_name"]
                            if qname in opt_queries:
                                continue
                            smoke_total += 1
                            ds_dict = ev["dataset"]
                            qobj = by_name.get(qname)
                            if ds_dict.get("status") == "failed":
                                issues.append(
                                    ValidationIssue(
                                        app_id=entry.app_id,
                                        path=entry.rel_path,
                                        severity="error",
                                        code="ERR-FILTER-SMOKE",
                                        line=qobj.start_line if qobj else None,
                                        query=qname,
                                        message=(
                                            f"Query '{qname}' failed with filters {smoke_params}: "
                                            f"{ds_dict.get('error') or 'Query execution failed'}"
                                        ),
                                        fix="Verify SQL $param guards and Python params handling for non-null filter values.",
                                    )
                                )
                            else:
                                smoke_ok += 1
                                srows = ds_dict.get("rows") or []
                                if smoke_first_row is None and srows and isinstance(srows[0], dict):
                                    smoke_first_row = {
                                        str(k): (round(v, 4) if isinstance(v, float) else v)
                                        for k, v in list(srows[0].items())[:4]
                                    }
                        app_summary["smoke_filters"] = {
                            "params": smoke_params,
                            "queries_ok": smoke_ok,
                            "queries_total": smoke_total,
                            "sample_row": smoke_first_row,
                        }

                if execution_summaries is not None:
                    execution_summaries[entry.rel_path] = app_summary

        return issues

    def _validate_unmigrated_chart_requests(
        self,
        entry: AppEntry,
        nodes: list[DotNode],
        issues: list[ValidationIssue],
        *,
        valid_sibling_ids: set[str] | None = None,
    ) -> None:
        """Warn on legacy `<chart request="..."/>` lacking native encoding attrs and valid sibling `.chart.json`."""
        if valid_sibling_ids is None:
            valid_arts, _ = _load_sibling_chart_artifacts_detailed(entry.path, workspace_root=self.workspace_root)
            sibling_ids = {art.card_id for art in valid_arts}
        else:
            sibling_ids = valid_sibling_ids
        encoding_attrs = ("x", "y", "path", "col", "value")
        for node in nodes:
            if node.tag != "chart":
                continue
            req = (node.attrs.get("request") or "").strip()
            if not req:
                continue
            chart_type = (node.attrs.get("type") or "").strip().lower()
            if chart_type == "plotly":
                continue
            if any((node.attrs.get(a) or "").strip() for a in encoding_attrs):
                continue
            resolved_card_id = (node.attrs.get("id") or "").strip() or (node.attrs.get("source") or "").strip()
            src = (node.attrs.get("source") or "").strip()
            if resolved_card_id and resolved_card_id in sibling_ids:
                continue
            issues.append(
                ValidationIssue(
                    app_id=entry.app_id,
                    path=entry.rel_path,
                    severity="warning",
                    code="WARN-CHART-REQUEST-UNMIGRATED",
                    line=node.start_line,
                    query=src or None,
                    message=(
                        f'<chart source="{src}"> uses legacy `request=` prose without native encoding '
                        "attributes (`x`, `y`, `path`, `col`, `value`) or a sibling `.assets/<id>.chart.json` artifact."
                    ),
                    fix=(
                        "Run 'dot-app migrate <file> --write' to convert legacy request charts into "
                        "declarative native charts or copy *.chart.json artifacts."
                    ),
                )
            )

    @staticmethod
    def _closest_match(target: str, candidates: list[str] | set[str], cutoff: float = 0.5) -> str | None:
        by_lower: dict[str, str] = {}
        for cand in sorted(candidates):
            by_lower.setdefault(cand.lower(), cand)
        if not by_lower:
            return None
        matches = get_close_matches(target.lower(), list(by_lower.keys()), n=1, cutoff=cutoff)
        return by_lower[matches[0]] if matches else None

    def _validate_actions_and_interpolations(
        self,
        entry: AppEntry,
        by_name: dict[str, DotQuery],
        nodes: list[DotNode],
        query_columns: dict[str, list[str]],
        issues: list[ValidationIssue],
    ) -> None:
        query_names = set(by_name)
        formatter_candidates = [*sorted(VALID_PIPE_FORMATTERS), "decimal:2"]
        for node in nodes:
            if node.tag == "button":
                action = (node.attrs.get("action") or "").strip()
                if action:
                    target = by_name.get(action)
                    if target is None:
                        suggestion = self._closest_match(action, query_names)
                        did_you_mean = f" Did you mean '{suggestion}'?" if suggestion else ""
                        issues.append(
                            ValidationIssue(
                                app_id=entry.app_id,
                                path=entry.rel_path,
                                severity="error",
                                message=f"<button action=\"{action}\"> references unknown query '{action}'.{did_you_mean}",
                                line=node.start_line,
                                query=action,
                                code="ERR-QUERY-REF",
                                suggestion=suggestion,
                                fix=(
                                    f'Change action="{action}" to action="{suggestion}".'
                                    if suggestion
                                    else f'Declare <query name="{action}" trigger="action" ...> in <head>.'
                                ),
                            )
                        )
                    elif target.trigger != "action" and not target.on_demand:
                        issues.append(
                            ValidationIssue(
                                app_id=entry.app_id,
                                path=entry.rel_path,
                                severity="warning",
                                message=(
                                    f"<button action=\"{action}\"> points to query '{action}' which does not set "
                                    '`trigger="action"` (it will also run automatically on every page load).'
                                ),
                                line=node.start_line,
                                query=action,
                                fix=f'Add trigger="action" to <query name="{action}">.',
                            )
                        )
            if node.text and "{{" in node.text:
                for m in _INTERP_WITH_FMT_RE.finditer(node.text):
                    qname, cname = m.group(1), m.group(2)
                    fmt_raw = (m.group(3) or "").strip()
                    raw_expr = f"{qname}.{cname} | {fmt_raw}" if fmt_raw else f"{qname}.{cname}"
                    if qname not in by_name:
                        suggestion = self._closest_match(qname, query_names)
                        did_you_mean = f" Did you mean '{suggestion}'?" if suggestion else ""
                        issues.append(
                            ValidationIssue(
                                app_id=entry.app_id,
                                path=entry.rel_path,
                                severity="error",
                                message=(
                                    f"Inline citation `{{{{{raw_expr}}}}}` references unknown query '{qname}'.{did_you_mean}"
                                ),
                                line=node.start_line,
                                query=qname,
                                code="ERR-QUERY-REF",
                                suggestion=suggestion,
                                fix=(
                                    f"Replace '{qname}' with '{suggestion}'."
                                    if suggestion
                                    else f'Declare <query name="{qname}" ...> in <head>.'
                                ),
                            )
                        )
                    elif qname in query_columns:
                        cols = query_columns[qname]
                        if cname.lower() not in {c.lower() for c in cols}:
                            shown = ", ".join(cols[:20])
                            suggestion = self._closest_match(cname, cols)
                            did_you_mean = f" Did you mean '{suggestion}'?" if suggestion else ""
                            issues.append(
                                ValidationIssue(
                                    app_id=entry.app_id,
                                    path=entry.rel_path,
                                    severity="error",
                                    message=(
                                        f"Inline citation `{{{{{raw_expr}}}}}` references missing column '{cname}'.{did_you_mean} "
                                        f"Query '{qname}' returns: {shown}."
                                    ),
                                    line=node.start_line,
                                    query=qname,
                                    code="ERR-COLUMN-NOT-FOUND",
                                    suggestion=suggestion,
                                    fix=(
                                        f"Replace '{cname}' with '{suggestion}'."
                                        if suggestion
                                        else f"Use one of: {shown}."
                                    ),
                                )
                            )
                    if fmt_raw and not is_valid_pipe_formatter(fmt_raw):
                        suggestion = self._closest_match(fmt_raw, formatter_candidates)
                        did_you_mean = f" Did you mean '{suggestion}'?" if suggestion else ""
                        valid_list = ", ".join(sorted(VALID_PIPE_FORMATTERS)) + ", decimal:<0-6>"
                        issues.append(
                            ValidationIssue(
                                app_id=entry.app_id,
                                path=entry.rel_path,
                                severity="warning",
                                message=(
                                    f"Inline citation `{{{{{raw_expr}}}}}` uses unknown formatter '{fmt_raw}'.{did_you_mean} "
                                    f"Valid formatters: {valid_list}."
                                ),
                                line=node.start_line,
                                query=qname if qname in by_name else None,
                                code="WARN-UNKNOWN-FORMATTER",
                                suggestion=suggestion,
                                fix=(
                                    f"Change '| {fmt_raw}' to '| {suggestion}'."
                                    if suggestion
                                    else f"Use one of: {valid_list}."
                                ),
                            )
                        )

    def _validate_click_filters(
        self,
        entry: AppEntry,
        doc: DotDocument,
        query_columns: dict[str, list[str]],
        issues: list[ValidationIssue],
    ) -> None:
        """Validate declarative `click-filter="filter[:col]"` on `<chart>` and `<data-table>`."""
        params = doc.config.params

        def _walk(node: DotNode, section: str | None = None) -> None:
            if node.tag == "section":
                sid = node.attrs.get("id")
                if sid and any(p.section == sid for p in params.values()):
                    section = sid
            if node.tag in {"chart", "data-table"} and "click-filter" in node.attrs:
                raw = (node.attrs.get("click-filter") or "").strip()
                filter_names = set(visible_params(params, section))
                if not raw:
                    issues.append(
                        ValidationIssue(
                            app_id=entry.app_id,
                            path=entry.rel_path,
                            severity="error",
                            message=f'<{node.tag} click-filter=""> needs a filter name (e.g. click-filter="region").',
                            line=node.start_line,
                            code="ERR-FILTER-REF",
                            fix="Set click-filter to the name of a declared <filter>.",
                        )
                    )
                else:
                    target_filter, _, target_col = raw.partition(":")
                    target_filter = target_filter.strip()
                    target_col = target_col.strip()
                    if target_filter not in filter_names:
                        suggestion = self._closest_match(target_filter, filter_names)
                        did_you_mean = f" Did you mean '{suggestion}'?" if suggestion else ""
                        replacement = f"{suggestion}:{target_col}" if (suggestion and target_col) else suggestion
                        issues.append(
                            ValidationIssue(
                                app_id=entry.app_id,
                                path=entry.rel_path,
                                severity="error",
                                message=(
                                    f"<{node.tag} click-filter=\"{raw}\"> references undefined filter '{target_filter}'.{did_you_mean}"
                                ),
                                line=node.start_line,
                                code="ERR-FILTER-REF",
                                suggestion=suggestion,
                                fix=(
                                    f'Change click-filter="{raw}" to click-filter="{replacement}".'
                                    if replacement
                                    else f'Declare <filter name="{target_filter}" ... /> in <head>.'
                                ),
                            )
                        )
                    elif target_col:
                        src = (node.attrs.get("source") or "").strip()
                        cols = query_columns.get(src)
                        if cols and target_col.lower() not in {c.lower() for c in cols}:
                            suggestion = self._closest_match(target_col, cols)
                            did_you_mean = f" Did you mean '{suggestion}'?" if suggestion else ""
                            shown = ", ".join(cols[:20])
                            issues.append(
                                ValidationIssue(
                                    app_id=entry.app_id,
                                    path=entry.rel_path,
                                    severity="error",
                                    message=(
                                        f'<{node.tag} click-filter="{raw}"> references missing column \'{target_col}\' on source="{src}".{did_you_mean} '
                                        f"Query returns: {shown}."
                                    ),
                                    line=node.start_line,
                                    query=src,
                                    code="ERR-COLUMN-NOT-FOUND",
                                    suggestion=suggestion,
                                    fix=(
                                        f'Change click-filter="{raw}" to click-filter="{target_filter}:{suggestion}".'
                                        if suggestion
                                        else f"Use one of: {shown}."
                                    ),
                                )
                            )
            for child in node.children:
                _walk(child, section)

        _walk(doc.body)

    def _validate_dot_cloud_compat(
        self,
        entry: AppEntry,
        loaded: LoadedApp,
        nodes: list[DotNode],
        issues: list[ValidationIssue],
    ) -> None:
        """Check standalone-only features that require adjustment before pushing to Dot Cloud."""
        doc = loaded.document
        if doc.default_connection:
            issues.append(
                ValidationIssue(
                    app_id=entry.app_id,
                    path=entry.rel_path,
                    severity="warning",
                    message=(
                        '[dot-cloud] `<meta name="connection">` is standalone-only; Dot Cloud requires '
                        '`connection=` or `lead-table=` directly on each `<query type="raw-sql">`.'
                    ),
                )
            )
        if doc.default_model:
            issues.append(
                ValidationIssue(
                    app_id=entry.app_id,
                    path=entry.rel_path,
                    severity="warning",
                    message=(
                        '[dot-cloud] `<meta name="model">` is standalone-only; Dot Cloud binds Malloy sources via '
                        "`lead-table=` + `.app.lock`."
                    ),
                )
            )
        if doc.config.theme.preset:
            issues.append(
                ValidationIssue(
                    app_id=entry.app_id,
                    path=entry.rel_path,
                    severity="warning",
                    message=(
                        f'[dot-cloud] `<theme preset="{doc.config.theme.preset}">` named theme presets are standalone-only; '
                        "expand explicit `color=`, `base=`, `space=`, `radius=` attributes for Dot Cloud."
                    ),
                )
            )
        for key, pdef in doc.config.params.items():
            if pdef.type == "file":
                issues.append(
                    ValidationIssue(
                        app_id=entry.app_id,
                        path=entry.rel_path,
                        severity="warning",
                        message=f'[dot-cloud] `<filter name="{key}" type="file">` is standalone-only (not supported in Dot Cloud).',
                    )
                )
            if pdef.table and not pdef.lead_table:
                issues.append(
                    ValidationIssue(
                        app_id=entry.app_id,
                        path=entry.rel_path,
                        severity="warning",
                        message=(
                            f'[dot-cloud] `<filter name="{key}" table="{pdef.table}">`: use `lead-table="{pdef.table}"` '
                            "for Dot Cloud compatibility."
                        ),
                    )
                )
        for q in doc.queries:
            if q.name.startswith(_OPTS_PREFIX):
                continue
            if q.src:
                issues.append(
                    ValidationIssue(
                        app_id=entry.app_id,
                        path=entry.rel_path,
                        severity="warning",
                        message=(
                            f'[dot-cloud] `<query name="{q.name}" src="{q.src}">` external query files are standalone-only; '
                            "inline the query body before pushing to Dot Cloud."
                        ),
                        line=q.start_line,
                        query=q.name,
                    )
                )
            if q.raw_type == "raw-malloy":
                issues.append(
                    ValidationIssue(
                        app_id=entry.app_id,
                        path=entry.rel_path,
                        severity="warning",
                        message=(
                            f'[dot-cloud] `<query name="{q.name}" type="raw-malloy">` is standalone-only; '
                            'Dot Cloud expects `type="malloy"` with `lead-table=` + `.app.lock`.'
                        ),
                        line=q.start_line,
                        query=q.name,
                    )
                )
            elif q.kind == "malloy":
                issues.append(
                    ValidationIssue(
                        app_id=entry.app_id,
                        path=entry.rel_path,
                        severity="warning",
                        message=(
                            f"[dot-cloud] Literal Malloy query '{q.name}' (`run: ...` / `model=`) is standalone-only; "
                            'Dot Cloud expects NL `type="malloy"` with `lead-table=` + `.app.lock`.'
                        ),
                        line=q.start_line,
                        query=q.name,
                    )
                )
            elif q.kind == "sql" and not q.connection and not q.lead_table:
                issues.append(
                    ValidationIssue(
                        app_id=entry.app_id,
                        path=entry.rel_path,
                        severity="warning",
                        message=(
                            f'[dot-cloud] `<query name="{q.name}" type="raw-sql">` needs `connection=` or `lead-table=` '
                            "on the tag for Dot Cloud."
                        ),
                        line=q.start_line,
                        query=q.name,
                    )
                )
            elif q.kind == "python":
                if q.trigger == "action":
                    issues.append(
                        ValidationIssue(
                            app_id=entry.app_id,
                            path=entry.rel_path,
                            severity="warning",
                            message=(
                                f'[dot-cloud] `<query name="{q.name}" trigger="action">` is standalone-only '
                                "(Dot Cloud executes non-on-demand queries on page load)."
                            ),
                            line=q.start_line,
                            query=q.name,
                        )
                    )
                for fn in ("save_figure", "load_file", "load_file_df", "set_message"):
                    if re.search(rf"\b{fn}\b", q.body):
                        issues.append(
                            ValidationIssue(
                                app_id=entry.app_id,
                                path=entry.rel_path,
                                severity="warning",
                                message=f"[dot-cloud] Python helper `{fn}` in '{q.name}' is standalone-only.",
                                line=q.start_line,
                                query=q.name,
                            )
                        )
                try:
                    py_tree = ast.parse(q.body)
                except SyntaxError:
                    py_tree = None
                if py_tree is not None:
                    imported_dot_only: list[str] = []
                    list_dict_save_df = False
                    single_arg_save_df = False
                    for py_node in ast.walk(py_tree):
                        if isinstance(py_node, ast.ImportFrom) and py_node.module == "dot":
                            for alias in py_node.names:
                                if alias.name in {"params", "viewer"} and alias.name not in imported_dot_only:
                                    imported_dot_only.append(alias.name)
                        elif isinstance(py_node, ast.Call):
                            fn = py_node.func
                            is_save_df = (isinstance(fn, ast.Name) and fn.id == "save_df") or (
                                isinstance(fn, ast.Attribute) and fn.attr == "save_df"
                            )
                            if is_save_df:
                                has_star = any(isinstance(a, ast.Starred) for a in py_node.args) or any(
                                    kw.arg is None for kw in py_node.keywords
                                )
                                total_args = len(py_node.args) + len(py_node.keywords)
                                if total_args == 1 and not has_star:
                                    single_arg_save_df = True
                                if py_node.args:
                                    first_arg = py_node.args[0]
                                    if isinstance(first_arg, (ast.List, ast.ListComp, ast.Dict)):
                                        list_dict_save_df = True
                    if single_arg_save_df:
                        issues.append(
                            ValidationIssue(
                                app_id=entry.app_id,
                                path=entry.rel_path,
                                severity="warning",
                                message=(
                                    f"[dot-cloud] Python query '{q.name}' calls 1-arg `save_df(df)`; pass 2-arg "
                                    f'`save_df(df, "{q.name}")` for Dot Cloud parity.'
                                ),
                                line=q.start_line,
                                query=q.name,
                            )
                        )
                    for sym in imported_dot_only:
                        issues.append(
                            ValidationIssue(
                                app_id=entry.app_id,
                                path=entry.rel_path,
                                severity="warning",
                                message=(
                                    f"[dot-cloud] Python query '{q.name}' uses `from dot import {sym}`, "
                                    "which is standalone-only in Dot Apps."
                                ),
                                line=q.start_line,
                                query=q.name,
                            )
                        )
                    if list_dict_save_df:
                        issues.append(
                            ValidationIssue(
                                app_id=entry.app_id,
                                path=entry.rel_path,
                                severity="warning",
                                message=(
                                    f"[dot-cloud] Python query '{q.name}' passes a list/dict literal directly to `save_df(...)`; "
                                    "wrap it in `pd.DataFrame(...)` for Dot Cloud compatibility."
                                ),
                                line=q.start_line,
                                query=q.name,
                            )
                        )
        sibling_charts = _sibling_chart_artifact_paths(entry.path, workspace_root=self.workspace_root)
        if sibling_charts:
            chart_files = ", ".join(sorted(p.name for p in sibling_charts.values()))
            issues.append(
                ValidationIssue(
                    app_id=entry.app_id,
                    path=entry.rel_path,
                    severity="warning",
                    message=(
                        f"[dot-cloud] Sibling `{entry.path.stem}.assets/` contains offline chart artifact(s) "
                        f"({chart_files}), which are standalone-only."
                    ),
                )
            )
        for node in nodes:
            if node.tag == "chart" and (node.attrs.get("type") or "").strip().lower() == "plotly":
                issues.append(
                    ValidationIssue(
                        app_id=entry.app_id,
                        path=entry.rel_path,
                        severity="warning",
                        message='[dot-cloud] `<chart type="plotly">` (deterministic Python Plotly) is standalone-only.',
                        line=node.start_line,
                    )
                )
            elif node.tag == "button" and node.attrs.get("action"):
                issues.append(
                    ValidationIssue(
                        app_id=entry.app_id,
                        path=entry.rel_path,
                        severity="warning",
                        message=f'[dot-cloud] `<button action="{node.attrs["action"]}">` is standalone-only.',
                        line=node.start_line,
                    )
                )
            elif node.tag == "md":
                issues.append(
                    ValidationIssue(
                        app_id=entry.app_id,
                        path=entry.rel_path,
                        severity="warning",
                        message="[dot-cloud] `<md>` / `<markdown>` narrative blocks are standalone-only; use standard HTML elements for Dot Cloud.",
                        line=node.start_line,
                    )
                )
            if node.attrs.get("click-filter"):
                issues.append(
                    ValidationIssue(
                        app_id=entry.app_id,
                        path=entry.rel_path,
                        severity="warning",
                        message=(
                            f'[dot-cloud] `<{node.tag} click-filter="{node.attrs["click-filter"]}">` is standalone-only.'
                        ),
                        line=node.start_line,
                    )
                )
            if node.text and "{{" in node.text:
                for m in _INTERP_WITH_FMT_RE.finditer(node.text):
                    fmt_raw = (m.group(3) or "").strip()
                    if fmt_raw:
                        issues.append(
                            ValidationIssue(
                                app_id=entry.app_id,
                                path=entry.rel_path,
                                severity="warning",
                                message=(
                                    f"[dot-cloud] Pipe formatter `{{{{{m.group(1)}.{m.group(2)} | {fmt_raw}}}}}` is standalone-only; "
                                    "Dot Cloud supports bare `{{query.col}}` interpolations."
                                ),
                                line=node.start_line,
                                query=m.group(1),
                            )
                        )

    def _validate_card_columns(
        self,
        entry: AppEntry,
        nodes: list[DotNode],
        query_columns: dict[str, list[str]],
        issues: list[ValidationIssue],
    ) -> None:
        from dot_apps.parser.app_parser import is_literal_target

        nested_kpis: set[int] = set()

        def _append_missing_col(
            *,
            desc: str,
            missing_col: str,
            src: str,
            cols: list[str],
            line: int | None,
        ) -> None:
            shown = ", ".join(cols[:20]) + (f", +{len(cols) - 20} more" if len(cols) > 20 else "")
            suggestion = self._closest_match(missing_col, cols)
            did_you_mean = f" Did you mean '{suggestion}'?" if suggestion else ""
            issues.append(
                ValidationIssue(
                    app_id=entry.app_id,
                    path=entry.rel_path,
                    severity="error",
                    message=f"{desc} not found.{did_you_mean} Available columns: {shown}.",
                    line=line,
                    query=src,
                    code="ERR-COLUMN-NOT-FOUND",
                    suggestion=suggestion,
                    fix=(f"Replace '{missing_col}' with '{suggestion}'." if suggestion else f"Use one of: {shown}."),
                )
            )

        def _check_kpi(kpi_node: DotNode, parent_src: str = "", fallback_line: int | None = None) -> None:
            src = (kpi_node.attrs.get("source") or parent_src).strip()
            cols = query_columns.get(src)
            if not cols:
                return
            cols_lower = {c.lower() for c in cols}
            for attr in ("col", "delta-col", "share-of", "target"):
                cname = (kpi_node.attrs.get(attr) or "").strip()
                if attr == "target" and cname and is_literal_target(cname):
                    continue
                if cname and cname.lower() not in cols_lower:
                    _append_missing_col(
                        desc=f'<{kpi_node.tag} {attr}="{cname}"> on source="{src}"',
                        missing_col=cname,
                        src=src,
                        cols=cols,
                        line=kpi_node.start_line or fallback_line,
                    )
            spark_src = (kpi_node.attrs.get("spark-source") or src).strip()
            for spark_attr in ("spark-col", "spark-x", "spark-y", "spark-compare"):
                spark_col = (kpi_node.attrs.get(spark_attr) or "").strip()
                if spark_col and spark_src in query_columns:
                    scols = query_columns[spark_src]
                    if spark_col.lower() not in {c.lower() for c in scols}:
                        _append_missing_col(
                            desc=f'<{kpi_node.tag} {spark_attr}="{spark_col}"> on spark-source="{spark_src}"',
                            missing_col=spark_col,
                            src=spark_src,
                            cols=scols,
                            line=kpi_node.start_line or fallback_line,
                        )

        for node in nodes:
            if node.tag == "kpis":
                parent_src = (node.attrs.get("source") or "").strip()
                for child in node.children:
                    if child.tag == "kpi":
                        nested_kpis.add(id(child))
                        _check_kpi(child, parent_src=parent_src, fallback_line=node.start_line)

        for node in nodes:
            if node.tag == "chart":
                src = (node.attrs.get("source") or "").strip()
                cols = query_columns.get(src)
                if not cols:
                    continue
                cols_lower = {c.lower() for c in cols}
                chart_type = (node.attrs.get("type") or "").strip().lower()
                expected = list(native_chart_alias_columns(node.attrs))
                # Always verify core column bindings (x, y, series, size, value) even when partial
                for attr_name in ("x", "series", "size", "value"):
                    v = (node.attrs.get(attr_name) or "").strip()
                    if v and v not in expected:
                        expected.append(v)
                for y_col in [p.strip() for p in (node.attrs.get("y") or "").split(",") if p.strip()]:
                    if y_col not in expected:
                        expected.append(y_col)
                if chart_type in {"kpi", "gauge"}:
                    for a in ("col", "delta-col", "value", "target"):
                        v = (node.attrs.get(a) or "").strip()
                        if a == "target" and v and is_literal_target(v):
                            continue
                        if v and v not in expected:
                            expected.append(v)
                missing = [c for c in expected if c.lower() not in cols_lower]
                for miss in missing:
                    _append_missing_col(
                        desc=f"<chart source=\"{src}\"> column '{miss}'",
                        missing_col=miss,
                        src=src,
                        cols=cols,
                        line=node.start_line,
                    )
            elif node.tag == "markers":
                src = (node.attrs.get("source") or "").strip()
                cols = query_columns.get(src)
                if not cols:
                    continue
                cols_lower = {c.lower() for c in cols}
                expected = [
                    node.attrs[a].strip() for a in ("x", "label", "kind", "until") if (node.attrs.get(a) or "").strip()
                ]
                for miss in [c for c in expected if c.lower() not in cols_lower]:
                    _append_missing_col(
                        desc=f"<markers source=\"{src}\"> column '{miss}'",
                        missing_col=miss,
                        src=src,
                        cols=cols,
                        line=node.start_line,
                    )
            elif node.tag == "data-table":
                src = (node.attrs.get("source") or "").strip()
                cols = query_columns.get(src)
                if not cols:
                    continue
                cols_lower = {c.lower() for c in cols}
                prob = table_column_problem(node, cols)
                if prob:
                    # Extract first missing column candidate for fuzzy suggestion
                    missing_cands: list[str] = []
                    for attr in ("group-by", "pivot"):
                        for lvl_name, _ in _levels(node.attrs.get(attr)):
                            if lvl_name and lvl_name.lower() not in cols_lower:
                                missing_cands.append(lvl_name)
                    for cdef in _column_defs(node):
                        col_ref = (cdef.attrs.get("col") or cdef.attrs.get("name") or "").strip()
                        if col_ref and not cdef.attrs.get("formula") and col_ref.lower() not in cols_lower:
                            missing_cands.append(col_ref)
                    suggestion = self._closest_match(missing_cands[0], cols) if missing_cands else None
                    did_you_mean = f" Did you mean '{suggestion}'?" if suggestion else ""
                    issues.append(
                        ValidationIssue(
                            app_id=entry.app_id,
                            path=entry.rel_path,
                            severity="error",
                            message=f'<data-table source="{src}">: {prob}{did_you_mean}',
                            line=node.start_line,
                            query=src,
                            code="ERR-COLUMN-NOT-FOUND",
                            suggestion=suggestion,
                            fix=(
                                f"Replace '{missing_cands[0]}' with '{suggestion}'."
                                if (suggestion and missing_cands)
                                else f"Use one of: {', '.join(cols[:20])}."
                            ),
                        )
                    )
                else:
                    # Also check <column name="..."> when written without col= or formula=
                    for cdef in _column_defs(node):
                        if not cdef.attrs.get("col") and not cdef.attrs.get("formula"):
                            cname = (cdef.attrs.get("name") or "").strip()
                            if cname and cname.lower() not in cols_lower:
                                _append_missing_col(
                                    desc=f'<data-table source="{src}"> <column name="{cname}">',
                                    missing_col=cname,
                                    src=src,
                                    cols=cols,
                                    line=cdef.start_line or node.start_line,
                                )
            elif node.tag == "kpi" and id(node) not in nested_kpis:
                _check_kpi(node)

    def _validate_executed_data_quality(
        self,
        entry: AppEntry,
        nodes: list[DotNode],
        executed_datasets: dict[str, dict[str, Any]],
        by_name: dict[str, DotQuery],
        issues: list[ValidationIssue],
    ) -> None:
        """Emit agent-readable data-quality warnings on executed datasets (`validate --execute`)."""
        # 1. WARN-EMPTY-RESULT
        for qname, ds in executed_datasets.items():
            if qname.startswith(_OPTS_PREFIX):
                continue
            if ds.get("status") != "completed":
                continue
            if ds.get("figure") is not None or ds.get("message") is not None:
                continue
            if int(ds.get("row_count") or 0) == 0:
                qobj = by_name.get(qname)
                issues.append(
                    ValidationIssue(
                        app_id=entry.app_id,
                        path=entry.rel_path,
                        severity="warning",
                        message=f"Query '{qname}' executed cleanly but returned 0 rows.",
                        line=qobj.start_line if qobj else None,
                        query=qname,
                        code="WARN-EMPTY-RESULT",
                        fix="Check WHERE filters, default filter values, or underlying source data.",
                    )
                )

        def _exact_col_key(rows: list[dict[str, Any]], col: str) -> str | None:
            if not rows or not col:
                return None
            sample = rows[0]
            if col in sample:
                return col
            target = col.lower()
            for k in sample:
                if str(k).lower() == target:
                    return str(k)
            return None

        # 2. WARN-COLUMN-ALL-NULL and 3. WARN-SINGLE-VALUE-AXIS
        seen_null_warnings: set[tuple[str, str, int | None]] = set()
        nested_kpis: set[int] = set()

        def _check_all_null(src: str, col: str, label: str, line: int | None) -> None:
            ds = executed_datasets.get(src)
            if not ds or ds.get("status") != "completed":
                return
            rows = ds.get("rows") or []
            if not rows:
                return
            exact = _exact_col_key(rows, col)
            if exact is None:
                return
            if all(r.get(exact) is None for r in rows):
                key = (src, exact.lower(), line)
                if key in seen_null_warnings:
                    return
                seen_null_warnings.add(key)
                issues.append(
                    ValidationIssue(
                        app_id=entry.app_id,
                        path=entry.rel_path,
                        severity="warning",
                        message=(
                            f"{label} column '{col}' on source=\"{src}\" is 100% NULL across all {len(rows)} returned row(s)."
                        ),
                        line=line,
                        query=src,
                        code="WARN-COLUMN-ALL-NULL",
                        fix=f"Inspect the expression producing '{col}' in query '{src}' (possible broken join, cast, or division by zero).",
                    )
                )

        for node in nodes:
            if node.tag == "kpis":
                parent_src = (node.attrs.get("source") or "").strip()
                for child in node.children:
                    if child.tag == "kpi":
                        nested_kpis.add(id(child))
                        src = (child.attrs.get("source") or parent_src).strip()
                        col = (child.attrs.get("col") or "").strip()
                        if src and col:
                            _check_all_null(src, col, "<kpi>", child.start_line or node.start_line)

        for node in nodes:
            if node.tag == "kpi" and id(node) not in nested_kpis:
                src = (node.attrs.get("source") or "").strip()
                col = (node.attrs.get("col") or "").strip()
                if src and col:
                    _check_all_null(src, col, "<kpi>", node.start_line)
            elif node.tag == "chart":
                src = (node.attrs.get("source") or "").strip()
                if not src:
                    continue
                chart_type = (node.attrs.get("type") or "").strip().lower()
                # Check all-NULL on y / value / col
                y_cols = [p.strip() for p in (node.attrs.get("y") or "").split(",") if p.strip()]
                for c in y_cols:
                    _check_all_null(src, c, f'<chart type="{chart_type or "chart"}">', node.start_line)
                for attr in ("value", "col"):
                    c = (node.attrs.get(attr) or "").strip()
                    if c:
                        _check_all_null(src, c, f'<chart type="{chart_type or "chart"}">', node.start_line)

                # Check single-value x axis on line / area charts
                if chart_type in {"line", "area"}:
                    x_col = (node.attrs.get("x") or "").strip()
                    ds = executed_datasets.get(src)
                    if x_col and ds and ds.get("status") == "completed":
                        rows = ds.get("rows") or []
                        exact_x = _exact_col_key(rows, x_col)
                        if exact_x is not None:
                            distinct_x = {r.get(exact_x) for r in rows if r.get(exact_x) is not None}
                            if len(distinct_x) == 1:
                                only_val = next(iter(distinct_x))
                                issues.append(
                                    ValidationIssue(
                                        app_id=entry.app_id,
                                        path=entry.rel_path,
                                        severity="warning",
                                        message=(
                                            f'<chart type="{chart_type}" source="{src}"> has only 1 distinct \'{x_col}\' value ({only_val!r}); '
                                            f"a {chart_type} chart renders as a single point."
                                        ),
                                        line=node.start_line,
                                        query=src,
                                        code="WARN-SINGLE-VALUE-AXIS",
                                        suggestion="bar",
                                        fix='Widen the date range/group-by, or use type="bar" or <kpi> for a single reading.',
                                    )
                                )

    def _validate_unused_filters(
        self,
        entry: AppEntry,
        loaded: LoadedApp,
        nodes: list[DotNode],
        issues: list[ValidationIssue],
    ) -> None:
        doc = loaded.document
        if not doc.config.params:
            return
        used: set[str] = set()
        has_open_param_consumer = False
        lock_by_name = loaded.lock.by_name() if loaded.lock else {}
        for q in doc.queries:
            if q.name.startswith(_OPTS_PREFIX):
                continue
            used.update(referenced_param_names(q.body))
            if q.name in lock_by_name and lock_by_name[q.name].compiled:
                used.update(referenced_param_names(str(lock_by_name[q.name].compiled)))
            if q.uses:
                for u in q.uses:
                    used.add(u.split(":", 1)[0])
            if q.kind == "python":
                if not q.uses:
                    has_open_param_consumer = True
                for pname in doc.config.params:
                    base = pname.split(".", 1)[-1]
                    if re.search(rf"""['"]{re.escape(base)}['"]""", q.body):
                        used.add(base)
                        used.add(pname)
            elif q.kind in {"sql_request", "dbt_sl_request"} and q.name not in lock_by_name:
                has_open_param_consumer = True
        for node in nodes:
            for attr in (*CHART_VIEW_BINDING_ATTRS, "view-columns", "when", "condition"):
                val = (node.attrs.get(attr) or "").strip()
                if val:
                    for token in re.findall(r"[A-Za-z_][A-Za-z0-9_]*", val):
                        used.add(token)
            if node.tag == "script" and node.text:
                for token in re.findall(r"[A-Za-z_][A-Za-z0-9_]*", node.text):
                    used.add(token)
            if node.text and "{{" in node.text:
                for token in re.findall(r"[A-Za-z_][A-Za-z0-9_]*", node.text):
                    used.add(token)

        for key, pdef in doc.config.params.items():
            if not pdef.filterable or pdef.inherited:
                continue
            base = key.split(".", 1)[-1]
            if base in used or key in used:
                continue
            if pdef.scope != "view" and has_open_param_consumer:
                continue
            issues.append(
                ValidationIssue(
                    app_id=entry.app_id,
                    path=entry.rel_path,
                    severity="warning",
                    message=f"Filter '{key}' is declared but not referenced by any query or view binding.",
                )
            )
