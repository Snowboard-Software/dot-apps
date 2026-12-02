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
from concurrent.futures import FIRST_COMPLETED, Future, ThreadPoolExecutor, wait as wait_futures
from dataclasses import dataclass, field
from datetime import datetime, timezone
from difflib import get_close_matches
from pathlib import Path
from typing import Any

import pandas as pd
from loguru import logger

from dot_apps.auth import viewer_owner_key
from dot_apps.connectors import (
    ConnectionsRegistry,
    DEFAULT_MAX_ROWS,
    MalloyEngineManager,
    dialect_for_connection,
    execute_malloy,
    execute_sql,
    get_default_malloy_engine,
    malloy_model_fingerprint,
)
from dot_apps.connectors.sql_executor import infer_column_type
from dot_apps.lock import (
    AppLock,
    inspect_lock_entry,
    load_app_lock,
    load_app_lock_detailed,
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
    params_without_viewer_defaults,
    source_viewer_tokens,
)
from dot_apps.parser.json_utils import to_jsonable
from dot_apps.python_runner import PythonSandboxMode, run_python_query
from dot_apps.runtime.memo import QueryMemoCache, make_cache_key, parse_refresh_ttl
from dot_apps.runtime.uploads import UploadStore

_OPTS_PREFIX = "_opts_"
_OPTIONS_LIMIT = 10_000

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
            f"Path traversal blocked: external query `src=\"{src_raw}\"` must be a relative path "
            "inside the workspace."
        )

    def _is_contained(p: Path) -> bool:
        return p.is_relative_to(ws_root) or p.is_relative_to(app_dir)

    cand_app = (app_dir / raw_path).resolve()
    if not _is_contained(cand_app):
        return None, (
            f"Path traversal blocked: external query `src=\"{src_raw}\"` resolves outside the workspace."
        )
    if cand_app.is_file():
        return cand_app, None

    cand_ws = (ws_root / raw_path).resolve()
    if not _is_contained(cand_ws):
        return None, (
            f"Path traversal blocked: external query `src=\"{src_raw}\"` resolves outside the workspace."
        )
    if cand_ws.is_file():
        return cand_ws, None

    return None, (
        f"External query file not found: '{src_raw}' "
        f"(searched relative to '{app_dir.name}/' and workspace root)."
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


def _is_ignored(path: Path) -> bool:
    ignored = {"node_modules", ".venv", ".git", "__pycache__", ".dot-apps-cache", "dist", "dist-lib"}
    return any(part in ignored for part in path.parts)


def discover_apps(apps_root: Path) -> list[AppEntry]:
    root = apps_root.resolve()
    files: list[Path] = []
    if root.is_file() and root.suffix == ".app":
        files = [root]
        base = root.parent
    else:
        base = root
        for fp in sorted(root.rglob("*.app")):
            if not _is_ignored(fp):
                files.append(fp)

    entries: list[AppEntry] = []
    for fp in files:
        rel = fp.relative_to(base).as_posix()
        app_id = rel[:-4] if rel.endswith(".app") else rel
        folder = str(Path(rel).parent.as_posix())
        if folder == ".":
            folder = ""
        try:
            source = fp.read_text(encoding="utf-8")
            doc, errs = parse_dot_html(source)
            title = doc.title or fp.stem.replace("_", " ").replace("-", " ").title()
            owner = doc.owner
            refresh = doc.refresh
        except Exception as exc:
            title = fp.stem
            owner = ""
            refresh = ""
            errs = [CompilationError(element="app", message=str(exc))]
        entries.append(
            AppEntry(
                app_id=app_id,
                path=fp,
                rel_path=rel,
                folder=folder,
                title=title,
                owner=owner,
                refresh=refresh,
                has_lock=Path(f"{fp}.lock").exists(),
                mtime=fp.stat().st_mtime,
                parse_errors=errs,
            )
        )
    return entries


def _synthesize_filter_options(doc: DotDocument) -> DotDocument:
    """Catalog-free option synthesis for filters with `column=` + (`table=`|`lead-table=`|`model=`/`source=`)."""
    existing_names = {q.name for q in doc.queries}
    extra_queries: list[DotQuery] = []

    for key, param in doc.config.params.items():
        if param.scope == "view":
            continue
        if param.options is not None or param.options_query:
            continue
        if param.type not in {"select", "multi_select", "searchable_multi_select", "tree"}:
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

        # Malloy options query when model + source (or lead_table starts with malloy.)
        if model and (source or table):
            src_name = source or (table.split(".")[-1] if table else "")
            if src_name and is_valid_identifier(src_name):
                if param.type == "tree" and param.levels:
                    if not all(is_valid_identifier(lv) for lv in param.levels):
                        continue
                    cols = ", ".join(f"`{lv}`" for lv in param.levels)
                    body = f"run: `{src_name}` -> {{ group_by: {cols}; limit: {_OPTIONS_LIMIT} }}"
                else:
                    if not is_valid_identifier(col):
                        continue
                    body = f"run: `{src_name}` -> {{ where: `{col}` is not null; group_by: `{col}`; order_by: `{col}` asc; limit: {_OPTIONS_LIMIT} }}"
                extra_queries.append(
                    DotQuery(
                        name=qname,
                        kind="malloy",
                        body=body,
                        connection=conn,
                        model=model,
                        source=src_name,
                    )
                )
                param.options_query = qname
                existing_names.add(qname)
                continue

        # Direct SQL options query against `table=` / `lead-table=`
        if table and is_valid_identifier(table):
            if param.type == "tree" and param.levels:
                if not all(is_valid_identifier(lv) for lv in param.levels):
                    continue
                cols_sql = ", ".join(param.levels)
                body = f"SELECT DISTINCT {cols_sql} FROM {table} LIMIT {_OPTIONS_LIMIT}"
            else:
                if not is_valid_identifier(col):
                    continue
                body = (
                    f"SELECT DISTINCT {col} FROM {table} "
                    f"WHERE {col} IS NOT NULL ORDER BY 1 LIMIT {_OPTIONS_LIMIT}"
                )
            extra_queries.append(
                DotQuery(
                    name=qname,
                    kind="sql",
                    body=body,
                    connection=conn,
                )
            )
            param.options_query = qname
            existing_names.add(qname)

    if extra_queries:
        doc = doc.model_copy(update={"queries": [*doc.queries, *extra_queries]})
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
    return make_cache_key({
        "email": str(viewer.get("email") or "").strip().lower(),
        "groups": sorted(str(g) for g in (viewer.get("groups") or [])),
        "attributes": viewer.get("attributes") or {},
    })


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
    ):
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
        self.uploads = UploadStore(base_dir=cdir / "uploads")

    def _resolve_workspace_root(self) -> Path:
        """Resolve true workspace root for nested single-file invocations (`dot-app validate finance/rev.app`)."""
        cfg_dir = self.registry.config_dir.resolve()
        if self.base_dir.is_relative_to(cfg_dir) and cfg_dir != self.base_dir:
            return cfg_dir
        if self.apps_root.is_file():
            cur = self.base_dir
            while True:
                if any((cur / d).is_dir() for d in ("malloy", "models", "data")) or (cur / ".git").exists():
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

    def clear_parse_cache(self) -> None:
        with self._parse_cache_lock:
            self._parse_cache.clear()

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
        with self._parse_cache_lock:
            cached = self._parse_cache.get(resolved)
            if cached is not None and cached.mtime_ns == mtime_ns and cached.size == size:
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
        try:
            source = resolved.read_text(encoding="utf-8")
            doc, errs = parse_dot_html(source)
            dep_stats = self._hydrate_external_queries(resolved, doc, errs)
            doc = _synthesize_filter_options(doc)
            title = doc.title or resolved.stem.replace("_", " ").replace("-", " ").title()
            owner = doc.owner
            refresh = doc.refresh
        except Exception as exc:
            source = ""
            doc = DotDocument()
            title = resolved.stem
            owner = ""
            refresh = ""
            errs = [CompilationError(element="app", message=str(exc))]
        entry = AppEntry(
            app_id=app_id,
            path=resolved,
            rel_path=rel,
            folder=folder,
            title=title,
            owner=owner,
            refresh=refresh,
            has_lock=Path(f"{resolved}.lock").exists(),
            mtime=st.st_mtime,
            parse_errors=errs,
        )
        parsed = _ParsedCacheEntry(
            mtime_ns=mtime_ns,
            size=size,
            entry=entry,
            source=source,
            document=doc,
            parse_errors=errs,
            dep_stats=dep_stats,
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
        if not candidate.is_relative_to(self.base_dir) or _is_ignored(candidate) or not candidate.is_file():
            raise FileNotFoundError(f"App '{app_id}' not found")
        return candidate

    def list_apps(self) -> list[AppEntry]:
        files: list[Path]
        if self.apps_root.is_file() and self.apps_root.suffix == ".app":
            files = [self.apps_root]
        else:
            files = [fp for fp in sorted(self.base_dir.rglob("*.app")) if not _is_ignored(fp)]
        return [self._parse_file_cached(fp).entry for fp in files]

    def load_app(self, app_id: str, viewer: dict[str, Any] | None = None) -> LoadedApp:
        fp = self._resolve_app_path(app_id)
        parsed = self._parse_file_cached(fp)
        doc = parsed.document
        has_rls = bool(source_viewer_tokens(doc.config.params))
        if has_rls:
            doc = document_with_viewer_defaults(doc, "local", viewer)
        lock, lock_error = load_app_lock_detailed(parsed.entry.path)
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
            if not pdef.filterable:
                effective[name] = pdef.default
                continue
            qualified = f"{pdef.section}.{name}" if pdef.section else name
            if qualified in raw:
                effective[name] = raw[qualified]
            elif not pdef.section and name in raw:
                effective[name] = raw[name]
            elif pdef.section and name not in file_level_names and name in raw:
                effective[name] = raw[name]
            else:
                effective[name] = pdef.default
        return effective

    def _ttl_for_app(self, doc: DotDocument, refresh_flag: bool) -> int:
        if refresh_flag:
            return 0
        return parse_refresh_ttl(doc.refresh, default_s=self.default_ttl_s)

    def _execute_query(
        self,
        loaded: LoadedApp,
        query: DotQuery,
        param_values: dict[str, Any],
        datasets: dict[str, DatasetResult],
        *,
        viewer: dict[str, Any] | None = None,
        ttl_s: int = 0,
        explain_only: bool = False,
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
            chosen_conn = query.connection or lock_entry.connection or None
            if chosen_conn and chosen_conn not in registry.connections and chosen_conn not in {"duckdb", ":memory:"} and not chosen_conn.endswith(".duckdb"):
                logger.warning(
                    f"Locked query '{query.name}' references cloud connection '{chosen_conn}' not found in local "
                    "connections.yaml; falling back to default local connection."
                )
                chosen_conn = None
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
                explain_only=explain_only,
            )

        # 3. Literal SQL (`raw-sql`)
        if query.kind == "sql":
            registry = self._get_registry()
            conn = None
            try:
                conn = registry.get(query.connection)
                dialect = dialect_for_connection(conn)
                rendered_sql, _ = rewrite_params(
                    query.body,
                    scoped_values,
                    scoped_param_defs,
                    connector_type=dialect,
                )
                cache_key = make_cache_key({
                    "app": loaded.entry.app_id,
                    "q": query.name,
                    "kind": "sql",
                    "conn": conn.name,
                    "sql": rendered_sql,
                    "viewer": viewer_key,
                })
                if not explain_only and ttl_s > 0:
                    cached = self.memo.get(cache_key, ttl_s)
                    if cached is not None:
                        return cached

                columns, rows, row_count, truncated = execute_sql(
                    conn,
                    rendered_sql,
                    registry,
                    explain_only=explain_only,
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
                    computed_at=datetime.now(timezone.utc).isoformat(),
                    served_from="executed",
                    execution_time_ms=int((time.monotonic() - start) * 1000),
                )
                if not explain_only and ttl_s > 0:
                    self.memo.put(cache_key, res)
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
            try:
                conn = registry.get(query.connection) if query.connection else None
                rendered_malloy, _ = insert_malloy_params(query.body, scoped_param_defs, scoped_values)
                model_path_eff = query.model or doc.default_model or None
                model_fp = (
                    malloy_model_fingerprint(
                        search_root=loaded.entry.path.parent,
                        workspace_root=self.workspace_root,
                        model_path=model_path_eff,
                        conn=conn,
                    )
                    if (not explain_only and ttl_s > 0)
                    else (model_path_eff or "")
                )
                cache_key = make_cache_key({
                    "app": loaded.entry.app_id,
                    "q": query.name,
                    "kind": "malloy",
                    "model": model_path_eff or "",
                    "model_fp": model_fp,
                    "query": rendered_malloy,
                    "viewer": viewer_key,
                })
                if not explain_only and ttl_s > 0:
                    cached = self.memo.get(cache_key, ttl_s)
                    if cached is not None:
                        return cached

                columns, rows, row_count, truncated, warehouse_sql = execute_malloy(
                    rendered_malloy,
                    search_root=loaded.entry.path.parent,
                    workspace_root=self.workspace_root,
                    model_path=query.model or doc.default_model or None,
                    conn=conn,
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
                    computed_at=datetime.now(timezone.utc).isoformat(),
                    served_from="executed",
                    execution_time_ms=int((time.monotonic() - start) * 1000),
                )
                if not explain_only and ttl_s > 0:
                    self.memo.put(cache_key, res)
                return res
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

            # Resolve typed params (including `uses=` filter subset if specified, else all data params)
            resolved_params = resolve_param_values(scoped_param_defs, scoped_values)
            if query.uses:
                allowed = {u.split(":", 1)[0] for u in query.uses}
                py_params = {k: v for k, v in resolved_params.items() if k in allowed}
            else:
                py_params = resolved_params

            # Resolve uploaded files for `<filter type="file">` (scoped to viewer owner)
            owner_key = viewer_owner_key(viewer)
            upload_map: dict[str, dict[str, Any]] = {}
            for pname, pdef in scoped_param_defs.items():
                if pdef.type == "file":
                    rec = self.uploads.get(scoped_values.get(pname), owner_key=owner_key)
                    if rec is not None:
                        upload_map[pname] = {
                            "upload_id": rec.upload_id,
                            "filename": rec.filename,
                            "path": str(rec.path),
                            "size": rec.size,
                        }

            # Verify upstream inputs succeeded
            input_dfs: dict[str, pd.DataFrame] = {}
            input_hashes: dict[str, str] = {}
            for inp in query.inputs:
                ds = datasets.get(inp)
                if ds is None or ds.status != "completed":
                    return DatasetResult(
                        query_name=query.name,
                        status="failed",
                        error=f"Upstream input query '{inp}' failed or did not produce data.",
                        execution_time_ms=int((time.monotonic() - start) * 1000),
                    )
                cols = [c.name for c in ds.columns]
                input_dfs[inp] = pd.DataFrame(ds.rows) if ds.rows else pd.DataFrame(columns=cols)
                input_hashes[inp] = make_cache_key({"rows": ds.rows, "n": ds.row_count})

            cache_key = make_cache_key({
                "app": loaded.entry.app_id,
                "q": query.name,
                "kind": "python",
                "code": query.body,
                "params": py_params,
                "uploads": {k: v["upload_id"] for k, v in upload_map.items()},
                "inputs": input_hashes,
                "viewer": viewer_key,
            })
            # Never cache action-triggered queries
            use_ttl = 0 if query.trigger == "action" else ttl_s
            if use_ttl > 0:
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
            )
            if self.dev_mode and run_res.stdout and run_res.stdout.strip():
                for line in run_res.stdout.rstrip("\n").splitlines():
                    logger.info(f"[{loaded.entry.app_id}:{query.name}] {line}")
            elapsed_ms = int((time.monotonic() - start) * 1000)
            py_stdout = run_res.stdout[:16000] if (self.dev_mode and run_res.stdout and run_res.stdout.strip()) else None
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
            truncated = False
            if run_res.df is not None:
                df = run_res.df
                truncated = len(df) > DEFAULT_MAX_ROWS
                sliced_df = df.iloc[:DEFAULT_MAX_ROWS]
                rows = [
                    {str(k): to_jsonable(v) for k, v in rec.items()}
                    for rec in sliced_df.to_dict("records")
                ]
                columns = [
                    ColumnDef(
                        name=str(c),
                        type=infer_column_type(sliced_df[c].dropna().iloc[0] if len(sliced_df[c].dropna()) > 0 else None),
                    )
                    for c in sliced_df.columns
                ]

            res = DatasetResult(
                query_name=query.name,
                status="completed",
                columns=columns,
                rows=rows,
                row_count=len(rows),
                row_limit=DEFAULT_MAX_ROWS,
                truncated=truncated,
                compiled_query=query.body,
                query_language="python",
                figure=to_jsonable(run_res.figure) if run_res.figure is not None else None,
                message=run_res.message,
                stdout=py_stdout,
                computed_at=datetime.now(timezone.utc).isoformat(),
                served_from="executed",
                execution_time_ms=elapsed_ms,
            )
            if use_ttl > 0:
                self.memo.put(cache_key, res)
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
        loaded: LoadedApp | None = None,
        cancel_event: threading.Event | None = None,
    ) -> Iterator[dict[str, Any]]:
        """Execute query DAG dynamically as dependencies finish, yielding SSE-ready event dicts."""
        loaded_app = loaded if loaded is not None else self.load_app(app_id, viewer=viewer)
        doc = loaded_app.document
        ttl_s = self._ttl_for_app(doc, refresh)

        # Select non-on-demand queries (unless specifically requested)
        selected: dict[str, DotQuery] = {}
        for q in doc.queries:
            if only_queries is not None:
                if q.name in only_queries:
                    selected[q.name] = q
            elif not q.on_demand:
                selected[q.name] = q

        # Include upstream inputs of any selected query
        queue_in = deque(list(selected.values()))
        all_by_name = {q.name: q for q in doc.queries}
        while queue_in:
            cur = queue_in.popleft()
            for inp in cur.inputs:
                if inp not in selected and inp in all_by_name:
                    selected[inp] = all_by_name[inp]
                    queue_in.append(all_by_name[inp])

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
                        yield {"type": "dataset", "query_name": name, "dataset": ds.model_dump(mode="json")}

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
                yield {"type": "dataset", "query_name": name, "dataset": ds.model_dump(mode="json")}

        yield {
            "type": "done",
            "data_computed_at": datetime.now(timezone.utc).isoformat(),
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

        # Closure of inputs
        needed: set[str] = set()
        stack = [query_name]
        while stack:
            cur = stack.pop()
            if cur in needed:
                continue
            needed.add(cur)
            for inp in by_name[cur].inputs:
                if inp in by_name:
                    stack.append(inp)

        results: dict[str, DatasetResult] = {}
        artifacts: list[ArtifactResult] = []
        for ev in self.stream_app_runtime(
            app_id,
            param_values=param_values,
            viewer=viewer,
            refresh=refresh or by_name[query_name].trigger == "action",
            only_queries=needed,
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
    ) -> list[ValidationIssue]:
        """Validate all `.app` files under `apps_root` for CI (`dot-app validate`)."""
        issues: list[ValidationIssue] = []
        for entry in self.list_apps():
            try:
                loaded = self.load_app(entry.app_id, viewer={"email": "ci@example.com", "attributes": {}})
            except ViewerScopeError:
                source = entry.path.read_text(encoding="utf-8")
                doc, errs = parse_dot_html(source)
                self._hydrate_external_queries(entry.path, doc, errs)
                doc = _synthesize_filter_options(doc)
                cleared = params_without_viewer_defaults(doc.config.params)
                doc = doc.model_copy(update={"config": doc.config.model_copy(update={"params": cleared})})
                lock, lock_error = load_app_lock_detailed(entry.path)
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
            by_name = {q.name: q for q in doc.queries}

            for q in doc.queries:
                if q.src_error:
                    continue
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
                                fix=f"Guard with `(${pname} IS NULL OR col = ${pname})` or add default= on <filter name=\"{pname}\">.",
                            )
                        )
                elif q.kind == "python":
                    if not _python_emits_output(q.body):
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

            # Optional Dot Cloud portability lint (`dot-app validate --dot-cloud`)
            if dot_cloud:
                self._validate_dot_cloud_compat(entry, loaded, all_nodes, issues)

        return issues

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
        formatter_candidates = sorted(VALID_PIPE_FORMATTERS) + ["decimal:2"]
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
                                    "`trigger=\"action\"` (it will also run automatically on every page load)."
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
                            message=f"<{node.tag} click-filter=\"\"> needs a filter name (e.g. click-filter=\"region\").",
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
                                        f"<{node.tag} click-filter=\"{raw}\"> references missing column '{target_col}' on source=\"{src}\".{did_you_mean} "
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
                        "[dot-cloud] `<meta name=\"connection\">` is standalone-only; Dot Cloud requires "
                        "`connection=` or `lead-table=` directly on each `<query type=\"raw-sql\">`."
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
                        "[dot-cloud] `<meta name=\"model\">` is standalone-only; Dot Cloud binds Malloy sources via "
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
                        f"[dot-cloud] `<theme preset=\"{doc.config.theme.preset}\">` named theme presets are standalone-only; "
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
                        message=f"[dot-cloud] `<filter name=\"{key}\" type=\"file\">` is standalone-only (not supported in Dot Cloud).",
                    )
                )
            if pdef.table and not pdef.lead_table:
                issues.append(
                    ValidationIssue(
                        app_id=entry.app_id,
                        path=entry.rel_path,
                        severity="warning",
                        message=(
                            f"[dot-cloud] `<filter name=\"{key}\" table=\"{pdef.table}\">`: use `lead-table=\"{pdef.table}\"` "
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
                            f"[dot-cloud] `<query name=\"{q.name}\" src=\"{q.src}\">` external query files are standalone-only; "
                            "inline the query body before pushing to Dot Cloud."
                        ),
                        line=q.start_line,
                        query=q.name,
                    )
                )
            if q.kind == "malloy":
                issues.append(
                    ValidationIssue(
                        app_id=entry.app_id,
                        path=entry.rel_path,
                        severity="warning",
                        message=(
                            f"[dot-cloud] Literal Malloy query '{q.name}' (`run: ...` / `model=`) is standalone-only; "
                            "Dot Cloud expects NL `type=\"malloy\"` with `lead-table=` + `.app.lock`."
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
                            f"[dot-cloud] `<query name=\"{q.name}\" type=\"raw-sql\">` needs `connection=` or `lead-table=` "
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
                                f"[dot-cloud] `<query name=\"{q.name}\" trigger=\"action\">` is standalone-only "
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
                if re.search(r"\bsave_df\s*\(\s*[^,)]+\s*\)", q.body):
                    issues.append(
                        ValidationIssue(
                            app_id=entry.app_id,
                            path=entry.rel_path,
                            severity="warning",
                            message=(
                                f"[dot-cloud] Python query '{q.name}' calls 1-arg `save_df(df)`; pass 2-arg "
                                f"`save_df(df, \"{q.name}\")` for Dot Cloud parity."
                            ),
                            line=q.start_line,
                            query=q.name,
                        )
                    )
        for node in nodes:
            if node.tag == "chart" and (node.attrs.get("type") or "").strip().lower() == "plotly":
                issues.append(
                    ValidationIssue(
                        app_id=entry.app_id,
                        path=entry.rel_path,
                        severity="warning",
                        message="[dot-cloud] `<chart type=\"plotly\">` (deterministic Python Plotly) is standalone-only.",
                        line=node.start_line,
                    )
                )
            elif node.tag == "button" and node.attrs.get("action"):
                issues.append(
                    ValidationIssue(
                        app_id=entry.app_id,
                        path=entry.rel_path,
                        severity="warning",
                        message=f"[dot-cloud] `<button action=\"{node.attrs['action']}\">` is standalone-only.",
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
                            f"[dot-cloud] `<{node.tag} click-filter=\"{node.attrs['click-filter']}\">` is standalone-only."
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
                    fix=(
                        f"Replace '{missing_col}' with '{suggestion}'."
                        if suggestion
                        else f"Use one of: {shown}."
                    ),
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
                        desc=f"<{kpi_node.tag} {attr}=\"{cname}\"> on source=\"{src}\"",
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
                            desc=f"<{kpi_node.tag} {spark_attr}=\"{spark_col}\"> on spark-source=\"{spark_src}\"",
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
                    node.attrs[a].strip()
                    for a in ("x", "label", "kind", "until")
                    if (node.attrs.get(a) or "").strip()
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
                            message=f"<data-table source=\"{src}\">: {prob}{did_you_mean}",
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
                                    desc=f"<data-table source=\"{src}\"> <column name=\"{cname}\">",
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
                    _check_all_null(src, c, f"<chart type=\"{chart_type or 'chart'}\">", node.start_line)
                for attr in ("value", "col"):
                    c = (node.attrs.get(attr) or "").strip()
                    if c:
                        _check_all_null(src, c, f"<chart type=\"{chart_type or 'chart'}\">", node.start_line)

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
                                            f"<chart type=\"{chart_type}\" source=\"{src}\"> has only 1 distinct '{x_col}' value ({only_val!r}); "
                                            f"a {chart_type} chart renders as a single point."
                                        ),
                                        line=node.start_line,
                                        query=src,
                                        code="WARN-SINGLE-VALUE-AXIS",
                                        suggestion="bar",
                                        fix="Widen the date range/group-by, or use type=\"bar\" or <kpi> for a single reading.",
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
            for attr in CHART_VIEW_BINDING_ATTRS + ("view-columns", "when", "condition"):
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
            if not pdef.filterable:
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
