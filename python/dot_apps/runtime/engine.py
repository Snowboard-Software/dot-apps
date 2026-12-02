"""Stateless DAG execution runtime for standalone `.app` files."""

from __future__ import annotations

import ast
import hashlib
import json
import os
import tempfile
import time
from collections import defaultdict, deque
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass, field
from datetime import datetime, timezone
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
)
from dot_apps.connectors.sql_executor import infer_column_type
from dot_apps.lock import AppLock, load_app_lock, verify_lock_entry
from dot_apps.params.adapters.malloy import insert_params as insert_malloy_params
from dot_apps.params.model import is_valid_identifier
from dot_apps.params.rewrite import resolve_param_values, rewrite_params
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


@dataclass
class ValidationIssue:
    app_id: str
    path: str
    severity: str  # error | warning
    message: str
    line: int | None = None
    query: str | None = None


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


def _collect_chart_cards(node: DotNode) -> list[DotNode]:
    out: list[DotNode] = []
    if node.tag == "chart":
        out.append(node)
    for child in node.children:
        out.extend(_collect_chart_cards(child))
    return out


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
        self.registry = ConnectionsRegistry.load(self.base_dir, config_path=connections_path)
        self.python_sandbox: PythonSandboxMode = python_sandbox
        self.python_timeout_s = python_timeout_s
        self.python_env_allowlist = python_env_allowlist
        self.default_ttl_s = 0 if dev_mode else default_ttl_s
        self.dev_mode = dev_mode
        self.malloy_engine = malloy_engine or get_default_malloy_engine()

        cdir = _resolve_cache_dir(self.base_dir, cache_dir)
        self.cache_dir = cdir
        self.memo = QueryMemoCache(db_path=None if dev_mode else (cdir / "memo.sqlite"))
        self.uploads = UploadStore(base_dir=cdir / "uploads")

    def reload_connections(self) -> None:
        self.registry = ConnectionsRegistry.load(self.base_dir, config_path=self.connections_path)

    def list_apps(self) -> list[AppEntry]:
        return discover_apps(self.apps_root)

    def load_app(self, app_id: str, viewer: dict[str, Any] | None = None) -> LoadedApp:
        entries = {e.app_id: e for e in self.list_apps()}
        entry = entries.get(app_id)
        if entry is None:
            raise FileNotFoundError(f"App '{app_id}' not found")
        source = entry.path.read_text(encoding="utf-8")
        doc, errs = parse_dot_html(source)
        doc = _synthesize_filter_options(doc)
        has_rls = bool(source_viewer_tokens(doc.config.params))
        if has_rls:
            doc = document_with_viewer_defaults(doc, "local", viewer)
        lock = load_app_lock(entry.path)
        return LoadedApp(entry=entry, source=source, document=doc, parse_errors=errs, lock=lock, has_viewer_rls=has_rls)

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
            lock_entry = loaded.lock.by_name().get(query.name) if loaded.lock else None
            if lock_entry is None or not verify_lock_entry(lock_entry):
                return DatasetResult(
                    query_name=query.name,
                    status="failed",
                    error=(
                        f"Query '{query.name}' is a natural-language request query with no valid sibling "
                        f"'{loaded.entry.path.name}.lock' entry. Use literal type=\"raw-sql\" / type=\"malloy\" "
                        "or commit a compiled .app.lock file."
                    ),
                    execution_time_ms=int((time.monotonic() - start) * 1000),
                )
            is_malloy_lock = lock_entry.connector_type == "malloy" or lock_entry.declared_query_type == "malloy"
            compiled_text = str(lock_entry.compiled)
            rewritten_query = query.model_copy(
                update={
                    "kind": "malloy" if is_malloy_lock else "sql",
                    "body": compiled_text,
                    "connection": query.connection or lock_entry.connection or None,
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
            conn = None
            try:
                conn = self.registry.get(query.connection)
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
                    self.registry,
                    explain_only=explain_only,
                    working_dir=loaded.entry.path.parent,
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
                    execution_time_ms=int((time.monotonic() - start) * 1000),
                )
                if not explain_only and ttl_s > 0:
                    self.memo.put(cache_key, res)
                return res
            except Exception as exc:
                return DatasetResult(
                    query_name=query.name,
                    status="failed",
                    error=self.registry.redact_secrets(str(exc), conn=conn),
                    compiled_query=query.body,
                    query_language="sql",
                    execution_time_ms=int((time.monotonic() - start) * 1000),
                )

        # 4. Literal Malloy (`type="malloy"`)
        if query.kind == "malloy":
            conn = None
            try:
                conn = self.registry.get(query.connection) if query.connection else None
                rendered_malloy, _ = insert_malloy_params(query.body, scoped_param_defs, scoped_values)
                cache_key = make_cache_key({
                    "app": loaded.entry.app_id,
                    "q": query.name,
                    "kind": "malloy",
                    "model": query.model or doc.default_model or "",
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
                    workspace_root=self.base_dir,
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
                    execution_time_ms=int((time.monotonic() - start) * 1000),
                )
                if not explain_only and ttl_s > 0:
                    self.memo.put(cache_key, res)
                return res
            except Exception as exc:
                return DatasetResult(
                    query_name=query.name,
                    status="failed",
                    error=self.registry.redact_secrets(str(exc), conn=conn),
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
            )
            elapsed_ms = int((time.monotonic() - start) * 1000)
            if not run_res.ok:
                return DatasetResult(
                    query_name=query.name,
                    status="failed",
                    error=run_res.error or "Python execution failed",
                    compiled_query=query.body,
                    query_language="python",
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
                computed_at=datetime.now(timezone.utc).isoformat(),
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
    ) -> Iterator[dict[str, Any]]:
        """Execute query DAG in topological waves, yielding SSE-ready event dicts."""
        loaded = self.load_app(app_id, viewer=viewer)
        doc = loaded.document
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

        # Topological waves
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

        while ready:
            wave = list(ready)
            ready = []
            with ThreadPoolExecutor(max_workers=min(8, max(1, len(wave)))) as pool:
                future_map = {
                    pool.submit(
                        self._execute_query,
                        loaded,
                        selected[name],
                        param_values or {},
                        datasets,
                        viewer=viewer,
                        ttl_s=ttl_s,
                    ): name
                    for name in wave
                }
                for fut in as_completed(future_map):
                    name = future_map[fut]
                    try:
                        ds = fut.result()
                    except Exception as exc:
                        ds = DatasetResult(query_name=name, status="failed", error=str(exc))
                    datasets[name] = ds
                    yield {"type": "dataset", "query_name": name, "dataset": ds.model_dump(mode="json")}

                    for art in self._build_artifacts_for_dataset(doc, ds):
                        artifacts[art.card_id] = art
                        yield {"type": "artifact", "card_id": art.card_id, "artifact": art.model_dump(mode="json")}

                    for dep in dependents[name]:
                        in_degree[dep] -= 1
                        if in_degree[dep] == 0:
                            ready.append(dep)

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
        ):
            if ev["type"] == "dataset":
                results[ev["query_name"]] = DatasetResult.model_validate(ev["dataset"])
            elif ev["type"] == "artifact":
                artifacts.append(ArtifactResult.model_validate(ev["artifact"]))

        return results[query_name], artifacts

    def validate_all(self, *, run_explain: bool = True) -> list[ValidationIssue]:
        """Validate all `.app` files under `apps_root` for CI (`dot-app validate`)."""
        issues: list[ValidationIssue] = []
        for entry in self.list_apps():
            try:
                loaded = self.load_app(entry.app_id, viewer={"email": "ci@example.com", "attributes": {}})
            except ViewerScopeError:
                source = entry.path.read_text(encoding="utf-8")
                doc, errs = parse_dot_html(source)
                doc = _synthesize_filter_options(doc)
                cleared = params_without_viewer_defaults(doc.config.params)
                doc = doc.model_copy(update={"config": doc.config.model_copy(update={"params": cleared})})
                loaded = LoadedApp(entry=entry, source=source, document=doc, parse_errors=errs, lock=load_app_lock(entry.path))

            for err in loaded.parse_errors:
                issues.append(
                    ValidationIssue(
                        app_id=entry.app_id,
                        path=entry.rel_path,
                        severity="error",
                        message=err.message,
                        line=err.start_line,
                    )
                )

            if run_explain:
                for q in loaded.document.queries:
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
        return issues
