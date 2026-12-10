"""Malloy query execution via the standalone Node `malloy-engine` daemon.

Features:
  - Auto-spawns `packages/malloy-engine/src/server.js` on a loopback port when
    `MALLOY_ENGINE_URL` is not provided.
  - Drains subprocess stdout/stderr on daemon threads so OS 64 KB pipes never deadlock.
  - Passes deterministic `cacheKey` so `malloy-engine` reuses compiled models & warehouse schemas.
  - Reuses a persistent `httpx.Client` connection pool.
  - Coerces DuckDB stringified HUGEINT/DECIMAL numeric measures using Malloy field metadata.
"""

from __future__ import annotations

import atexit
import collections
import contextlib
import hashlib
import json
import os
import re
import shutil
import socket
import subprocess
import threading
import time
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlparse

import httpx
from loguru import logger

from dot_apps.connectors.config import ConnectionConfig, ConnectionsRegistry
from dot_apps.connectors.sql_executor import DEFAULT_MAX_ROWS, infer_column_type
from dot_apps.parser.app_models import ColumnDef
from dot_apps.parser.json_utils import to_jsonable

_MALLOY_ENV_SECRET_RE = re.compile(r'"env"\s*:\s*"([A-Za-z_][A-Za-z0-9_]*)"')
_RESERVED_INPUT_RE = re.compile(r"(?:no viable alternative at input|mismatched input)\s+'([A-Za-z_][A-Za-z0-9_]*)'")
_MALLOY_RESERVED_KEYWORDS = frozenset(
    [
        "all",
        "and",
        "as",
        "asc",
        "avg",
        "boolean",
        "by",
        "case",
        "cast",
        "compose",
        "condition",
        "count",
        "date",
        "day",
        "days",
        "desc",
        "distinct",
        "else",
        "end",
        "exclude",
        "export",
        "extend",
        "false",
        "filter",
        "for",
        "from",
        "full",
        "has",
        "hour",
        "hours",
        "import",
        "in",
        "include",
        "inner",
        "internal",
        "is",
        "json",
        "last",
        "left",
        "like",
        "max",
        "min",
        "minute",
        "minutes",
        "month",
        "months",
        "not",
        "now",
        "null",
        "number",
        "on",
        "or",
        "pick",
        "private",
        "public",
        "quarter",
        "quarters",
        "right",
        "second",
        "seconds",
        "source",
        "sql",
        "string",
        "sum",
        "table",
        "then",
        "this",
        "timestamp",
        "timestamptz",
        "to",
        "true",
        "turtle",
        "ungrouped",
        "virtual",
        "week",
        "weeks",
        "when",
        "with",
        "year",
        "years",
    ]
)


def _find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _locate_malloy_engine_script() -> Path | None:
    env_dir = os.environ.get("DOT_APPS_MALLOY_ENGINE_DIR")
    candidates: list[Path] = []
    if env_dir:
        candidates.append(Path(env_dir) / "src" / "server.js")
    here = Path(__file__).resolve()
    for parent in here.parents:
        cand = parent / "packages" / "malloy-engine" / "src" / "server.js"
        candidates.append(cand)
        if cand.exists():
            return cand
    candidates.append(Path("/opt/malloy-engine/src/server.js"))
    for c in candidates:
        if c.exists():
            return c
    return None


def _drain_stream(stream: Any, ring: collections.deque[str], *, is_stderr: bool) -> None:
    try:
        for raw in iter(stream.readline, b""):
            line = raw.decode("utf-8", errors="replace").rstrip()
            if line:
                ring.append(line)
                if is_stderr:
                    logger.debug(f"[malloy-engine stderr] {line}")
    except Exception:
        pass
    finally:
        with contextlib.suppress(Exception):
            stream.close()


class MalloyEngineUnavailableError(RuntimeError):
    """Raised when Node.js or `malloy-engine` is disabled or unavailable."""


def is_malloy_engine_disabled() -> bool:
    """Return True when `DOT_APPS_DISABLE_MALLOY_ENGINE` disables local/remote Malloy execution."""
    return (os.environ.get("DOT_APPS_DISABLE_MALLOY_ENGINE") or "").strip().lower() in {"1", "true", "yes", "on"}


def is_malloy_engine_available(engine: MalloyEngineManager | None = None) -> bool:
    """Return True when Malloy can be compiled/executed via an explicit URL or local Node + malloy-engine."""
    if is_malloy_engine_disabled():
        return False
    explicit = (
        engine._explicit_url if engine is not None else (os.environ.get("MALLOY_ENGINE_URL") or "").strip().rstrip("/")
    )
    if explicit:
        return True
    return bool(shutil.which("node") and _locate_malloy_engine_script())


class MalloyEngineManager:
    """Manages lifecycle of a local loopback `malloy-engine` process (or external URL) + HTTP pool."""

    def __init__(self, engine_url: str | None = None) -> None:
        self._explicit_url = (engine_url or os.environ.get("MALLOY_ENGINE_URL") or "").strip().rstrip("/")
        self._proc: subprocess.Popen[bytes] | None = None
        self._url: str | None = self._explicit_url or None
        self._stderr_ring: collections.deque[str] = collections.deque(maxlen=40)
        self._client: httpx.Client | None = None
        self._lock = threading.Lock()
        atexit.register(self.stop)

    def _get_client(self) -> httpx.Client:
        if self._client is None:
            self._client = httpx.Client(
                timeout=120.0,
                limits=httpx.Limits(max_connections=32, max_keepalive_connections=16),
            )
        return self._client

    def ensure_url(self) -> str:
        with self._lock:
            if is_malloy_engine_disabled():
                raise MalloyEngineUnavailableError("malloy-engine is disabled via DOT_APPS_DISABLE_MALLOY_ENGINE.")
            if self._explicit_url:
                return self._explicit_url
            if self._url and self._proc and self._proc.poll() is None:
                return self._url

            node_bin = shutil.which("node")
            if not node_bin:
                raise MalloyEngineUnavailableError(
                    "Node.js runtime not found in PATH. Install Node 20+ or set MALLOY_ENGINE_URL."
                )
            script = _locate_malloy_engine_script()
            if script is None:
                raise MalloyEngineUnavailableError(
                    "malloy-engine not found. Set MALLOY_ENGINE_URL or install packages/malloy-engine."
                )
            port = _find_free_port()
            env = {
                **os.environ,
                "MALLOY_ENGINE_HOST": "127.0.0.1",
                "MALLOY_ENGINE_PORT": str(port),
                "MALLOY_DUCKDB_ALLOW_LOCAL_FILES": os.environ.get("MALLOY_DUCKDB_ALLOW_LOCAL_FILES", "1"),
            }
            self._stderr_ring.clear()
            try:
                proc = subprocess.Popen(
                    [node_bin, str(script)],
                    cwd=str(script.parent.parent),
                    env=env,
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                )
            except FileNotFoundError as exc:
                raise MalloyEngineUnavailableError(
                    "Node.js runtime not found in PATH. Install Node 20+ or set MALLOY_ENGINE_URL."
                ) from exc
            self._proc = proc
            if proc.stdout:
                threading.Thread(
                    target=_drain_stream,
                    args=(proc.stdout, collections.deque(maxlen=10)),
                    kwargs={"is_stderr": False},
                    daemon=True,
                ).start()
            if proc.stderr:
                threading.Thread(
                    target=_drain_stream,
                    args=(proc.stderr, self._stderr_ring),
                    kwargs={"is_stderr": True},
                    daemon=True,
                ).start()

            url = f"http://127.0.0.1:{port}"
            client = self._get_client()
            deadline = time.monotonic() + 30.0
            while time.monotonic() < deadline:
                if proc.poll() is not None:
                    stderr_tail = "\n".join(self._stderr_ring)
                    raise RuntimeError(f"malloy-engine exited early: {stderr_tail[:500]}")
                try:
                    resp = client.get(f"{url}/health", timeout=1.0)
                    if resp.status_code == 200:
                        self._url = url
                        logger.info(f"Started local malloy-engine at {url}")
                        return url
                except Exception:
                    time.sleep(0.15)
            self._stop_unlocked()
            raise RuntimeError("Timed out waiting for local malloy-engine to start")

    def post(self, path: str, *, json_body: dict[str, Any], headers: dict[str, str]) -> httpx.Response:
        url = self.ensure_url()
        with self._lock:
            client = self._get_client()
        return client.post(f"{url}{path}", json=json_body, headers=headers)

    def _stop_unlocked(self) -> None:
        proc = self._proc
        self._proc = None
        if not self._explicit_url:
            self._url = None
        if proc and proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                proc.kill()
                with contextlib.suppress(Exception):
                    proc.wait(timeout=1)
        if self._client is not None:
            with contextlib.suppress(Exception):
                self._client.close()
            self._client = None

    def stop(self) -> None:
        with self._lock:
            self._stop_unlocked()


_DEFAULT_ENGINE = MalloyEngineManager()


def get_default_malloy_engine() -> MalloyEngineManager:
    return _DEFAULT_ENGINE


def _is_within_any(candidate: Path, allowed_roots: list[Path]) -> bool:
    resolved = candidate.resolve()
    return any(resolved.is_relative_to(r.resolve()) for r in allowed_roots)


def _format_malloy_error(raw_error: str) -> str:
    msg = str(raw_error or "Malloy query execution failed")
    m = _RESERVED_INPUT_RE.search(msg)
    if m and m.group(1).lower() in _MALLOY_RESERVED_KEYWORDS:
        kw = m.group(1)
        msg = f"{msg}\nHint: '{kw}' is a reserved keyword in Malloy — quote it with backticks (e.g. `{kw}`)."
    return msg


def _coerce_malloy_value(value: Any, field_type: str | None) -> Any:
    """Coerce DuckDB stringified HUGEINT/DECIMAL values when Malloy declares the field as `number`."""
    if value is None:
        return None
    if field_type == "number" and isinstance(value, str):
        s = value.strip()
        if s:
            try:
                if "." not in s and "e" not in s.lower():
                    return int(s)
                f = float(s)
                if f == f and abs(f) != float("inf"):
                    return f
            except (ValueError, OverflowError):
                pass
    return to_jsonable(value, default=str)


def _malloy_type_to_col_type(mtype: str | None, sample: Any) -> str:
    if mtype == "number":
        return "number"
    if mtype in {"date", "timestamp"}:
        return "date"
    if mtype == "boolean":
        return "boolean"
    if mtype == "string":
        return "text"
    return infer_column_type(sample)


def resolve_malloy_config_path(
    conn_cfg: ConnectionConfig | None,
    workspace_root: Path,
    model_dir: Path | None = None,
) -> tuple[Path | None, bool]:
    """Resolve `malloy-config.json` path consistently for both `malloy_executor` and `dot-app doctor`.

    Returns `(resolved_path, is_explicit)`:
      - When `conn_cfg.config_file` is explicitly configured, `is_explicit=True` and relative paths are
        checked against `workspace_root` first (so `malloy/malloy-config.json` is never double-prepended
        as `malloy/malloy/malloy-config.json`), then `model_dir` if provided. If neither exists, returns
        the workspace-relative path so callers can report the exact missing path.
      - When `config_file` is unset, `is_explicit=False` and checks `model_dir/malloy-config.json`
        then `workspace_root/malloy-config.json`, returning `(None, False)` if absent.
    """
    ws_resolved = workspace_root.resolve()
    mdir_resolved = model_dir.resolve() if model_dir is not None else None

    if conn_cfg and conn_cfg.config_file:
        raw = Path(conn_cfg.config_file)
        if raw.is_absolute():
            return raw, True
        cand_ws = (ws_resolved / raw).resolve()
        if cand_ws.is_file():
            return cand_ws, True
        if mdir_resolved is not None:
            cand_mdir = (mdir_resolved / raw).resolve()
            if cand_mdir.is_file():
                return cand_mdir, True
        return cand_ws, True

    if mdir_resolved is not None:
        cand = (mdir_resolved / "malloy-config.json").resolve()
        if cand.is_file():
            return cand, False
    cand_ws = (ws_resolved / "malloy-config.json").resolve()
    if cand_ws.is_file():
        return cand_ws, False
    return None, False


def _sql_conn_to_malloy_entry(
    sql_conn: ConnectionConfig,
    *,
    model_root: Path,
    registry: ConnectionsRegistry | None = None,
) -> dict[str, Any] | None:
    """Convert a `connections.yaml` SQL connection into a Malloy `malloy-config.json` connection block."""
    ctype = (sql_conn.type or "").strip().lower()
    if ctype == "duckdb":
        entry: dict[str, Any] = {
            "is": "duckdb",
            "workingDirectory": str(model_root.resolve()),
        }
        if sql_conn.path and sql_conn.path != ":memory:":
            db_path = registry.resolve_path(sql_conn.path) if registry is not None else Path(sql_conn.path)
            entry["databasePath"] = str(db_path.resolve())
        return entry
    if ctype in {"postgres", "postgresql"}:
        host = sql_conn.host
        port = sql_conn.port
        database = sql_conn.database
        user = sql_conn.user
        password = sql_conn.password
        url_val = sql_conn.dsn or sql_conn.url
        if url_val and "://" in url_val:
            parsed = urlparse(url_val)
            host = host or parsed.hostname
            port = port or parsed.port
            if not database and parsed.path:
                database = parsed.path.lstrip("/")
            user = user or (unquote(parsed.username) if parsed.username else None)
            password = password or (unquote(parsed.password) if parsed.password else None)
        entry = {"is": "postgres"}
        if host:
            entry["host"] = host
        if port:
            entry["port"] = int(port)
        if database:
            entry["databaseName"] = database
        if user:
            entry["userName"] = user
        if password:
            entry["password"] = password
        return entry
    if ctype == "bigquery":
        entry = {"is": "bigquery"}
        if sql_conn.project:
            entry["projectId"] = sql_conn.project
        if sql_conn.location:
            entry["location"] = sql_conn.location
        if sql_conn.credentials_path:
            cred_p = (
                registry.resolve_path(sql_conn.credentials_path)
                if registry is not None
                else Path(sql_conn.credentials_path)
            )
            entry["serviceAccountKeyPath"] = str(cred_p.resolve())
        return entry
    if ctype == "snowflake":
        entry = {"is": "snowflake"}
        if sql_conn.account:
            entry["account"] = sql_conn.account
        if sql_conn.user:
            entry["username"] = sql_conn.user
        if sql_conn.password:
            entry["password"] = sql_conn.password
        if sql_conn.warehouse:
            entry["warehouse"] = sql_conn.warehouse
        if sql_conn.database:
            entry["database"] = sql_conn.database
        if sql_conn.schema_name:
            entry["schema"] = sql_conn.schema_name
        if sql_conn.role:
            entry["role"] = sql_conn.role
        return entry
    return None


def synthesize_malloy_config_from_project(
    model_root: Path,
    workspace_root: Path,
    registry: ConnectionsRegistry | None = None,
) -> tuple[dict[str, Any] | None, str | None]:
    """Synthesize a Malloy config dict from Dot Cloud's `malloy/project.json` + `connections.yaml`.

    Returns `(config_dict, mapped_connection_name)` or `(None, None)` when no `project.json`
    or matching SQL connection is present.
    """
    candidates = [
        model_root.resolve() / "project.json",
        workspace_root.resolve() / "malloy" / "project.json",
    ]
    proj_path = next((p for p in candidates if p.is_file()), None)
    if proj_path is None:
        return None, None
    try:
        proj = json.loads(proj_path.read_text(encoding="utf-8"))
    except Exception:
        return None, None
    if not isinstance(proj, dict):
        return None, None

    reg = registry
    if reg is None:
        try:
            reg = ConnectionsRegistry.load(workspace_root)
        except Exception:
            reg = None
    if reg is None:
        return None, None

    sql_conns = [c for c in reg.connections.values() if (c.type or "").lower() != "malloy"]
    chosen: ConnectionConfig | None = None
    explicit_candidates: list[str] = []
    for raw_cand in (
        proj.get("warehouse_connection_id"),
        proj.get("connection_id"),
        proj.get("default_connection"),
        proj.get("connection_name"),
    ):
        cand = str(raw_cand or "").strip()
        if cand and cand not in explicit_candidates:
            explicit_candidates.append(cand)

    for cand in explicit_candidates:
        if cand in reg.connections and (reg.connections[cand].type or "").lower() != "malloy":
            chosen = reg.connections[cand]
            break

    if chosen is None:
        if len(sql_conns) > 1:
            available = ", ".join(sorted(c.name for c in sql_conns))
            wanted = ", ".join(explicit_candidates) if explicit_candidates else "(none)"
            raise ValueError(
                f"Multiple local SQL connections exist ({available}) and none matched Malloy project.json "
                f"warehouse_connection_id/connection_name ({wanted}); map warehouse_connection_id/connection_name "
                "explicitly in connections.yaml or add malloy-config.json."
            )
        chosen = sql_conns[0] if sql_conns else None
    if chosen is None:
        return None, None

    malloy_entry = _sql_conn_to_malloy_entry(chosen, model_root=model_root, registry=reg)
    if malloy_entry is None:
        return None, None

    connections_map: dict[str, Any] = {}
    canonical_alias = "postgres" if chosen.type.lower() in {"postgres", "postgresql"} else chosen.type.lower()
    connections_map[canonical_alias] = dict(malloy_entry)
    if chosen.name and chosen.name not in connections_map:
        connections_map[chosen.name] = dict(malloy_entry)
    for alias in explicit_candidates:
        if alias not in connections_map:
            connections_map[alias] = dict(malloy_entry)

    return {"connections": connections_map}, chosen.name


def _collect_malloy_files(
    search_root: Path,
    model_path: str | None,
    conn: ConnectionConfig | None,
    workspace_root: Path | None = None,
    registry: ConnectionsRegistry | None = None,
) -> tuple[dict[str, str], str, dict[str, str]]:
    """Collect `.malloy` and `malloy-config.json` files relative to model root."""
    search_resolved = search_root.resolve()
    ws_resolved = (workspace_root or search_root).resolve()

    allowed_roots: list[Path] = [ws_resolved, search_resolved]
    roots: list[Path] = []
    if conn and conn.model_dir:
        mdir = Path(conn.model_dir) if Path(conn.model_dir).is_absolute() else (ws_resolved / conn.model_dir)
        mdir_resolved = mdir.resolve()
        roots.append(mdir_resolved)
        allowed_roots.append(mdir_resolved)
    roots.append(search_resolved)
    if (search_resolved / "malloy").is_dir():
        roots.append((search_resolved / "malloy").resolve())
    if (search_resolved / "models").is_dir():
        roots.append((search_resolved / "models").resolve())
    if ws_resolved != search_resolved:
        roots.append(ws_resolved)
        if (ws_resolved / "malloy").is_dir():
            roots.append((ws_resolved / "malloy").resolve())
        if (ws_resolved / "models").is_dir():
            roots.append((ws_resolved / "models").resolve())

    model_root = search_resolved
    entry_path: str | None = None
    if model_path:
        raw_model_p = Path(model_path)
        if raw_model_p.is_absolute():
            raise ValueError(f"Malloy model path '{model_path}' must be relative to the workspace.")
        escaped = False
        found_candidate: Path | None = None
        found_base: Path | None = None
        for base in roots:
            candidate = (base / raw_model_p).resolve()
            if not _is_within_any(candidate, allowed_roots):
                escaped = True
                continue
            if candidate.exists() and candidate.is_file():
                found_candidate = candidate
                found_base = base.resolve()
                break
        if found_candidate is None and search_resolved.parent.is_relative_to(ws_resolved):
            candidate = (search_resolved.parent / raw_model_p).resolve()
            if _is_within_any(candidate, allowed_roots) and candidate.exists() and candidate.is_file():
                found_candidate = candidate
                found_base = search_resolved.parent.resolve()
        if found_candidate is not None and found_base is not None:
            if (found_candidate.parent / "malloy-config.json").exists() or (
                found_candidate.parent / "project.json"
            ).exists():
                model_root = found_candidate.parent.resolve()
            elif found_candidate.is_relative_to(found_base):
                model_root = found_base
            else:
                model_root = found_candidate.parent.resolve()
            entry_path = found_candidate.relative_to(model_root).as_posix()
        else:
            if escaped or ".." in raw_model_p.parts:
                raise ValueError(
                    f"Malloy model path '{model_path}' escapes the workspace root ({ws_resolved}). "
                    "Keep models inside the served directory or configure `model_dir` in connections.yaml."
                )
            raise FileNotFoundError(f"Malloy model file '{model_path}' not found under {search_resolved}.")
    else:
        for base in roots:
            if (base / "index.malloy").exists():
                model_root = base.resolve()
                entry_path = "index.malloy"
                break
            malloy_files = sorted(base.glob("*.malloy"))
            if malloy_files:
                model_root = base.resolve()
                entry_path = malloy_files[0].relative_to(model_root).as_posix()
                break
        if entry_path is None:
            raise FileNotFoundError(
                f'No Malloy model specified (add `model="path/to/model.malloy"` or `<meta name="model">`) '
                f"and no .malloy files found under {search_resolved}."
            )

    files: dict[str, str] = {}
    for ext in ("*.malloy", "*.malloynb", "malloy-config.json"):
        for fp in model_root.rglob(ext):
            if "node_modules" in fp.parts or ".venv" in fp.parts or ".git" in fp.parts:
                continue
            if not fp.resolve().is_relative_to(model_root):
                continue
            rel = fp.relative_to(model_root).as_posix()
            files[rel] = fp.read_text(encoding="utf-8")

    if "malloy-config.json" not in files:
        cfg_p, is_explicit = resolve_malloy_config_path(conn, ws_resolved, model_dir=model_root)
        if is_explicit:
            if cfg_p is None or not cfg_p.is_file():
                raise FileNotFoundError(
                    f"Configured Malloy config_file '{conn.config_file if conn else ''}' not found (checked: {cfg_p})."
                )
            files["malloy-config.json"] = cfg_p.read_text(encoding="utf-8")
        elif cfg_p is not None and cfg_p.is_file():
            files["malloy-config.json"] = cfg_p.read_text(encoding="utf-8")
    if "malloy-config.json" not in files:
        synth_cfg, _mapped = synthesize_malloy_config_from_project(
            model_root,
            ws_resolved,
            registry=registry,
        )
        if synth_cfg is not None:
            files["malloy-config.json"] = json.dumps(synth_cfg, indent=2)
    if "malloy-config.json" not in files:
        default_cfg = {
            "connections": {
                "duckdb": {
                    "is": "duckdb",
                    "workingDirectory": str(model_root),
                }
            }
        }
        files["malloy-config.json"] = json.dumps(default_cfg, indent=2)
    else:
        try:
            parsed_cfg = json.loads(files["malloy-config.json"])
            for cdef in (parsed_cfg.get("connections") or {}).values():
                if isinstance(cdef, dict) and cdef.get("is") == "duckdb":
                    wd = cdef.get("workingDirectory")
                    if not wd:
                        cdef["workingDirectory"] = str(model_root)
                    elif not Path(wd).is_absolute():
                        cdef["workingDirectory"] = str((model_root / wd).resolve())
                    dbp = cdef.get("databasePath")
                    if dbp and dbp != ":memory:" and not Path(dbp).is_absolute():
                        cdef["databasePath"] = str((model_root / dbp).resolve())
            files["malloy-config.json"] = json.dumps(parsed_cfg)
        except Exception:
            pass

    secrets: dict[str, str] = {}
    if conn and conn.secrets:
        secrets.update(conn.secrets)
    for var_name in _MALLOY_ENV_SECRET_RE.findall(files.get("malloy-config.json", "")):
        if var_name not in secrets and var_name in os.environ:
            secrets[var_name] = os.environ[var_name]

    return files, entry_path, secrets


def _model_cache_key(entry_path: str, files: dict[str, str]) -> str:
    h = hashlib.sha256()
    h.update(entry_path.encode("utf-8"))
    for k in sorted(files.keys()):
        h.update(b"\0")
        h.update(k.encode("utf-8"))
        h.update(b"\0")
        h.update(files[k].encode("utf-8"))
    return h.hexdigest()[:32]


def malloy_model_fingerprint(
    *,
    search_root: Path,
    workspace_root: Path | None = None,
    model_path: str | None = None,
    conn: ConnectionConfig | None = None,
    registry: ConnectionsRegistry | None = None,
) -> str:
    """Content hash of `.malloy` & `malloy-config.json` files for production memo invalidation."""
    try:
        files, entry_path, _ = _collect_malloy_files(
            search_root,
            model_path,
            conn,
            workspace_root=workspace_root,
            registry=registry,
        )
        return _model_cache_key(entry_path, files)
    except Exception:
        return model_path or ""


def execute_malloy(
    query: str,
    *,
    search_root: Path,
    workspace_root: Path | None = None,
    model_path: str | None = None,
    conn: ConnectionConfig | None = None,
    registry: ConnectionsRegistry | None = None,
    row_limit: int = DEFAULT_MAX_ROWS,
    compile_only: bool = False,
    engine: MalloyEngineManager | None = None,
) -> tuple[list[ColumnDef], list[dict[str, Any]], int, bool, str | None]:
    """Compile or run a Malloy query; returns (columns, rows, row_count, truncated, warehouse_sql)."""
    mgr = engine or _DEFAULT_ENGINE
    if not is_malloy_engine_available(mgr):
        mgr.ensure_url()
    files, entry_path, secrets = _collect_malloy_files(
        search_root,
        model_path,
        conn,
        workspace_root=workspace_root,
        registry=registry,
    )

    headers: dict[str, str] = {}
    token = (os.environ.get("MALLOY_ENGINE_TOKEN") or "").strip()
    if token:
        headers["X-Engine-Token"] = token

    endpoint = "/compile" if compile_only else "/run"
    payload: dict[str, Any] = {
        "files": files,
        "entryPath": entry_path,
        "query": query,
        "secrets": secrets,
        "cacheKey": _model_cache_key(entry_path, files),
    }
    if not compile_only:
        payload["rowLimit"] = row_limit + 1

    resp = mgr.post(endpoint, json_body=payload, headers=headers)
    if resp.status_code >= 400:
        err_detail = f"Malloy engine returned HTTP {resp.status_code}"
        try:
            err_body = resp.json()
            if isinstance(err_body, dict) and err_body.get("error"):
                err_detail = str(err_body["error"])
        except Exception:
            pass
        raise RuntimeError(_format_malloy_error(err_detail))
    data = resp.json()
    if not data.get("ok"):
        raise RuntimeError(_format_malloy_error(data.get("error") or "Malloy query execution failed"))

    warehouse_sql = data.get("sql")
    field_types: dict[str, str] = {
        str(f["name"]): str(f.get("type") or "")
        for f in (data.get("fields") or [])
        if isinstance(f, dict) and f.get("name")
    }
    if compile_only:
        cols = [ColumnDef(name=n, type=_malloy_type_to_col_type(t, None)) for n, t in field_types.items()]
        return cols, [], 0, False, warehouse_sql

    raw_rows = data.get("rows") or []
    truncated = len(raw_rows) > row_limit
    sliced = raw_rows[:row_limit]
    dict_rows: list[dict[str, Any]] = []
    col_order: list[str] = list(field_types.keys())
    sample_values: dict[str, Any] = {}
    for r in sliced:
        if not isinstance(r, dict):
            continue
        rec: dict[str, Any] = {}
        for k, v in r.items():
            if k not in col_order:
                col_order.append(k)
            val = _coerce_malloy_value(v, field_types.get(k))
            rec[k] = val
            if k not in sample_values and val is not None:
                sample_values[k] = val
        dict_rows.append(rec)

    columns = [
        ColumnDef(name=c, type=_malloy_type_to_col_type(field_types.get(c), sample_values.get(c))) for c in col_order
    ]
    return columns, dict_rows, len(dict_rows), truncated, warehouse_sql
