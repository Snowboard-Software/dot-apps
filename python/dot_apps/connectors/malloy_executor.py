"""Malloy query execution via the standalone Node `malloy-engine` daemon.

Auto-spawns `packages/malloy-engine/src/server.js` on a loopback port when
`MALLOY_ENGINE_URL` is not provided, so `dot-app dev` and `dot-app serve` work
with zero manual sidecar setup.
"""

from __future__ import annotations

import atexit
import json
import os
import re
import socket
import subprocess
import threading
import time
from pathlib import Path
from typing import Any

import httpx
from loguru import logger

from dot_apps.connectors.config import ConnectionConfig, ConnectionsRegistry
from dot_apps.connectors.sql_executor import DEFAULT_MAX_ROWS, infer_column_type
from dot_apps.parser.app_models import ColumnDef
from dot_apps.parser.json_utils import to_jsonable

_MALLOY_ENV_SECRET_RE = re.compile(r'"env"\s*:\s*"([A-Za-z_][A-Za-z0-9_]*)"')


def _find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _locate_malloy_engine_script() -> Path | None:
    env_dir = os.environ.get("DOT_APPS_MALLOY_ENGINE_DIR")
    candidates: list[Path] = []
    if env_dir:
        candidates.append(Path(env_dir) / "src" / "server.js")
    # Repo layout: python/dot_apps/connectors/malloy_executor.py -> packages/malloy-engine/src/server.js
    here = Path(__file__).resolve()
    for parent in here.parents:
        cand = parent / "packages" / "malloy-engine" / "src" / "server.js"
        candidates.append(cand)
        if cand.exists():
            return cand
    # Docker standard path
    candidates.append(Path("/opt/malloy-engine/src/server.js"))
    for c in candidates:
        if c.exists():
            return c
    return None


class MalloyEngineManager:
    """Manages lifecycle of a local loopback `malloy-engine` process (or external URL)."""

    def __init__(self, engine_url: str | None = None):
        self._explicit_url = (engine_url or os.environ.get("MALLOY_ENGINE_URL") or "").strip().rstrip("/")
        self._proc: subprocess.Popen[bytes] | None = None
        self._url: str | None = self._explicit_url or None
        self._lock = threading.Lock()
        atexit.register(self.stop)

    def ensure_url(self) -> str:
        with self._lock:
            if self._explicit_url:
                return self._explicit_url
            if self._url and self._proc and self._proc.poll() is None:
                return self._url

            script = _locate_malloy_engine_script()
            if script is None:
                raise RuntimeError(
                    "malloy-engine not found. Set MALLOY_ENGINE_URL or install packages/malloy-engine."
                )
            port = _find_free_port()
            env = {
                **os.environ,
                "MALLOY_ENGINE_HOST": "127.0.0.1",
                "MALLOY_ENGINE_PORT": str(port),
                "MALLOY_DUCKDB_ALLOW_LOCAL_FILES": os.environ.get("MALLOY_DUCKDB_ALLOW_LOCAL_FILES", "1"),
            }
            self._proc = subprocess.Popen(
                ["node", str(script)],
                cwd=str(script.parent.parent),
                env=env,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
            )
            url = f"http://127.0.0.1:{port}"
            deadline = time.monotonic() + 30.0
            while time.monotonic() < deadline:
                if self._proc.poll() is not None:
                    stderr = (self._proc.stderr.read() if self._proc.stderr else b"").decode("utf-8", errors="replace")
                    raise RuntimeError(f"malloy-engine exited early: {stderr[:500]}")
                try:
                    resp = httpx.get(f"{url}/health", timeout=1.0)
                    if resp.status_code == 200:
                        self._url = url
                        logger.info(f"Started local malloy-engine at {url}")
                        return url
                except Exception:
                    time.sleep(0.15)
            self.stop()
            raise RuntimeError("Timed out waiting for local malloy-engine to start")

    def stop(self) -> None:
        proc = self._proc
        self._proc = None
        if proc and proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                proc.kill()


_DEFAULT_ENGINE = MalloyEngineManager()


def get_default_malloy_engine() -> MalloyEngineManager:
    return _DEFAULT_ENGINE


def _is_within_any(candidate: Path, allowed_roots: list[Path]) -> bool:
    resolved = candidate.resolve()
    return any(resolved.is_relative_to(r.resolve()) for r in allowed_roots)


def _collect_malloy_files(
    search_root: Path,
    model_path: str | None,
    conn: ConnectionConfig | None,
    workspace_root: Path | None = None,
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
    if ws_resolved != search_resolved:
        roots.append(ws_resolved)
        if (ws_resolved / "malloy").is_dir():
            roots.append((ws_resolved / "malloy").resolve())

    model_root = search_resolved
    entry_path = "index.malloy"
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
            # If the model sits inside a subdirectory that has its own malloy-config.json,
            # anchor model_root at that subdirectory so relative paths in malloy-config.json resolve cleanly.
            if (found_candidate.parent / "malloy-config.json").exists():
                model_root = found_candidate.parent.resolve()
            elif found_candidate.is_relative_to(found_base):
                model_root = found_base
            else:
                model_root = found_candidate.parent.resolve()
            entry_path = found_candidate.relative_to(model_root).as_posix()
        else:
            if escaped or ".." in raw_model_p.parts:
                raise ValueError(f"Malloy model path '{model_path}' escapes the workspace root.")
            entry_path = model_path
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

    files: dict[str, str] = {}
    for ext in ("*.malloy", "*.malloynb", "malloy-config.json"):
        for fp in model_root.rglob(ext):
            if "node_modules" in fp.parts or ".venv" in fp.parts or ".git" in fp.parts:
                continue
            if not fp.resolve().is_relative_to(model_root):
                continue
            rel = fp.relative_to(model_root).as_posix()
            files[rel] = fp.read_text(encoding="utf-8")

    # Auto-generate default DuckDB malloy-config.json pointing at model_root if missing
    if "malloy-config.json" not in files:
        if conn and conn.config_file:
            cfg_p = Path(conn.config_file)
            if not cfg_p.is_absolute():
                cfg_p = (ws_resolved / cfg_p).resolve()
            if cfg_p.exists():
                files["malloy-config.json"] = cfg_p.read_text(encoding="utf-8")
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
        # Resolve relative workingDirectory in duckdb config so DuckDB finds CSV/Parquet files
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

    # Extract secrets referenced by `{"env": "NAME"}` from current env + connection secrets
    secrets: dict[str, str] = {}
    if conn and conn.secrets:
        secrets.update(conn.secrets)
    for var_name in _MALLOY_ENV_SECRET_RE.findall(files.get("malloy-config.json", "")):
        if var_name not in secrets and var_name in os.environ:
            secrets[var_name] = os.environ[var_name]

    return files, entry_path, secrets


def execute_malloy(
    query: str,
    *,
    search_root: Path,
    workspace_root: Path | None = None,
    model_path: str | None = None,
    conn: ConnectionConfig | None = None,
    row_limit: int = DEFAULT_MAX_ROWS,
    compile_only: bool = False,
    engine: MalloyEngineManager | None = None,
) -> tuple[list[ColumnDef], list[dict[str, Any]], int, bool, str | None]:
    """Compile or run a Malloy query; returns (columns, rows, row_count, truncated, warehouse_sql)."""
    mgr = engine or _DEFAULT_ENGINE
    url = mgr.ensure_url()
    files, entry_path, secrets = _collect_malloy_files(
        search_root,
        model_path,
        conn,
        workspace_root=workspace_root,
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
    }
    if not compile_only:
        payload["rowLimit"] = row_limit + 1

    resp = httpx.post(f"{url}{endpoint}", json=payload, headers=headers, timeout=120.0)
    if resp.status_code >= 400:
        err_detail = f"Malloy engine returned HTTP {resp.status_code}"
        try:
            err_body = resp.json()
            if isinstance(err_body, dict) and err_body.get("error"):
                err_detail = str(err_body["error"])
        except Exception:
            pass
        raise RuntimeError(err_detail)
    data = resp.json()
    if not data.get("ok"):
        raise RuntimeError(data.get("error") or "Malloy query execution failed")

    warehouse_sql = data.get("sql")
    if compile_only:
        return [], [], 0, False, warehouse_sql

    raw_rows = data.get("rows") or []
    truncated = len(raw_rows) > row_limit
    sliced = raw_rows[:row_limit]
    dict_rows: list[dict[str, Any]] = []
    col_order: list[str] = []
    sample_values: dict[str, Any] = {}
    for r in sliced:
        if not isinstance(r, dict):
            continue
        rec: dict[str, Any] = {}
        for k, v in r.items():
            if k not in col_order:
                col_order.append(k)
            val = to_jsonable(v)
            rec[k] = val
            if k not in sample_values and val is not None:
                sample_values[k] = v
        dict_rows.append(rec)

    columns = [ColumnDef(name=c, type=infer_column_type(sample_values.get(c))) for c in col_order]
    return columns, dict_rows, len(dict_rows), truncated, warehouse_sql
