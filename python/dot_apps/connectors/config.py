"""Workspace connection configuration (`connections.yaml`) with env var interpolation."""

from __future__ import annotations

import os
import re
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlparse

import yaml
from pydantic import BaseModel, Field

_ENV_RE = re.compile(r"\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}")


def _interpolate_env(value: Any) -> Any:
    if isinstance(value, str):

        def _repl(match: re.Match[str]) -> str:
            var, default = match.group(1), match.group(2)
            env_val = os.environ.get(var)
            if env_val is not None and (default is None or env_val != ""):
                return env_val
            if default is not None:
                return default
            return ""

        return _ENV_RE.sub(_repl, value)
    if isinstance(value, dict):
        return {k: _interpolate_env(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_interpolate_env(v) for v in value]
    return value


class ConnectionConfig(BaseModel):
    name: str
    type: str = "duckdb"  # duckdb | postgres | bigquery | snowflake | clickhouse | malloy
    default: bool = False
    # DuckDB
    path: str | None = None
    read_only: bool = False
    # Postgres / generic URL
    dsn: str | None = None
    url: str | None = None
    host: str | None = None
    port: int | None = None
    database: str | None = None
    user: str | None = None
    password: str | None = None
    # BigQuery
    project: str | None = None
    credentials_path: str | None = None
    location: str | None = None
    # Snowflake
    account: str | None = None
    warehouse: str | None = None
    schema_name: str | None = Field(default=None, alias="schema")
    role: str | None = None
    # Malloy
    model_dir: str | None = None
    config_file: str | None = None
    secrets: dict[str, str] = Field(default_factory=dict)
    # Extra driver kwargs
    options: dict[str, Any] = Field(default_factory=dict)

    model_config = {"populate_by_name": True, "extra": "allow"}


class ConnectionsRegistry:
    """Loaded set of named connections for a dot-apps workspace."""

    def __init__(
        self,
        workspace_root: Path,
        connections: dict[str, ConnectionConfig] | None = None,
        *,
        config_dir: Path | None = None,
    ) -> None:
        self.workspace_root = workspace_root.resolve()
        self.config_dir = (config_dir or workspace_root).resolve()
        self.connections: dict[str, ConnectionConfig] = dict(connections or {})
        if "duckdb" not in self.connections and not self.connections:
            self.connections["duckdb"] = ConnectionConfig(name="duckdb", type="duckdb", path=":memory:", default=True)

    @classmethod
    def load(cls, workspace_root: Path, config_path: Path | None = None) -> ConnectionsRegistry:
        root = workspace_root.resolve()
        if config_path is not None:
            resolved_cfg = config_path.resolve()
            if not resolved_cfg.exists():
                raise FileNotFoundError(f"Connections config file not found: {config_path}")
            found: Path | None = resolved_cfg
        else:
            found = None
            cur = root
            while True:
                for fname in ("connections.yaml", "connections.yml"):
                    cand = cur / fname
                    if cand.exists():
                        found = cand
                        break
                if found is not None or (cur / ".git").exists() or cur.parent == cur:
                    break
                cur = cur.parent
        if not found:
            return cls(root)

        raw = yaml.safe_load(found.read_text(encoding="utf-8")) or {}
        raw = _interpolate_env(raw)
        entries = raw.get("connections") if isinstance(raw, dict) and "connections" in raw else raw
        parsed: dict[str, ConnectionConfig] = {}
        if isinstance(entries, dict):
            for name, cfg in entries.items():
                if not isinstance(cfg, dict):
                    continue
                cfg_copy = dict(cfg)
                cfg_copy.setdefault("name", str(name))
                parsed[str(name)] = ConnectionConfig.model_validate(cfg_copy)
        return cls(root, parsed, config_dir=found.parent)

    def get(self, name: str | None = None) -> ConnectionConfig:
        if name and name in self.connections:
            return self.connections[name]
        if name:
            # Allow direct DuckDB file path or ":memory:" shorthand (confined to workspace_root)
            if name == "duckdb" or name == ":memory:":
                return ConnectionConfig(name=name, type="duckdb", path=":memory:")
            if name.endswith(".duckdb"):
                raw_p = Path(name)
                if raw_p.is_absolute():
                    raise ValueError(
                        f"Ad-hoc DuckDB path '{name}' must be relative to the workspace; configure it in connections.yaml instead."
                    )
                resolved = (self.workspace_root / raw_p).resolve()
                if not resolved.is_relative_to(self.workspace_root):
                    raise ValueError(f"Ad-hoc DuckDB path '{name}' escapes the workspace root.")
                return ConnectionConfig(name=name, type="duckdb", path=str(resolved))
            raise KeyError(
                f"Unknown connection '{name}'. Configured: {', '.join(sorted(self.connections)) or '(none)'}"
            )
        for conn in self.connections.values():
            if conn.default:
                return conn
        if self.connections:
            return next(iter(self.connections.values()))
        return ConnectionConfig(name="duckdb", type="duckdb", path=":memory:", default=True)

    def resolve_path(self, raw_path: str) -> Path:
        p = Path(raw_path)
        if p.is_absolute():
            return p
        cand_cfg = (self.config_dir / p).resolve()
        if cand_cfg.exists():
            return cand_cfg
        return (self.workspace_root / p).resolve()

    def redact_secrets(self, message: str, conn: ConnectionConfig | None = None) -> str:
        """Strip configured passwords, DSN credentials, and tokens from user-facing error text."""
        if not message:
            return message
        secrets_set: set[str] = set()
        conns = [conn] if conn is not None else list(self.connections.values())
        for c in conns:
            if c is None:
                continue
            if c.password:
                secrets_set.add(c.password)
            for v in (c.secrets or {}).values():
                if v:
                    secrets_set.add(v)
            for url_val in (c.dsn, c.url):
                if not url_val:
                    continue
                secrets_set.add(url_val)
                try:
                    parsed = urlparse(url_val)
                    if parsed.password:
                        secrets_set.add(parsed.password)
                        secrets_set.add(unquote(parsed.password))
                except Exception:
                    pass
        engine_token = (os.environ.get("MALLOY_ENGINE_TOKEN") or "").strip()
        if engine_token:
            secrets_set.add(engine_token)

        redacted = message
        for secret in sorted((s for s in secrets_set if len(s) >= 3), key=len, reverse=True):
            redacted = redacted.replace(secret, "<redacted>")
        return redacted
