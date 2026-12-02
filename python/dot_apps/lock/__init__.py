"""Filesystem reader for `.app.lock` compiled query lockfiles.

Enables zero-LLM deterministic execution of `.app` files authored in Dot Cloud
that contain request-form queries (`<query type="sql">` or prose `<query type="malloy">`).
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import yaml
from pydantic import BaseModel, Field

from dot_apps.parser.app_signatures import quick_hash

LOCK_FILE_SUFFIX = ".lock"


class AppLockEntry(BaseModel):
    name: str
    kind: str = "sql_request"
    connector_type: str = ""
    declared_query_type: str = ""
    effective_connection: str = ""
    connection: str = ""
    dialect: str = ""
    lead_table: str = ""
    request: str = ""
    required_columns: list[str] = Field(default_factory=list)
    params: list[dict[str, Any]] = Field(default_factory=list)
    compiled: Any = ""
    digest: str = ""
    source: str = ""


class AppLock(BaseModel):
    queries: list[AppLockEntry] = Field(default_factory=list)

    def by_name(self) -> dict[str, AppLockEntry]:
        return {e.name: e for e in self.queries}


def normalize_block(text: str | None) -> str:
    lines = [ln.rstrip() for ln in (text or "").splitlines()]
    while lines and not lines[0]:
        lines.pop(0)
    while lines and not lines[-1]:
        lines.pop()
    return "\n".join(lines)


def compute_entry_digest(compiled: Any) -> str:
    if isinstance(compiled, str):
        payload = normalize_block(compiled)
    else:
        payload = yaml.safe_dump(compiled, sort_keys=True)
    return quick_hash(payload)[:16]


def lock_path_for(app_path: Path) -> Path:
    return Path(f"{app_path}{LOCK_FILE_SUFFIX}")


def load_app_lock(app_path: Path) -> AppLock | None:
    """Read sibling `{app_path}.lock` if present. Returns None if missing or malformed."""
    lp = lock_path_for(app_path)
    if not lp.exists():
        return None
    try:
        raw = yaml.safe_load(lp.read_text(encoding="utf-8")) or {}
        if not isinstance(raw, dict):
            return None
        return AppLock.model_validate(raw)
    except Exception:
        return None


def verify_lock_entry(entry: AppLockEntry) -> bool:
    """Return True if entry has compiled content and (if digest present) matches."""
    if not entry.compiled:
        return False
    if not entry.digest:
        return True
    return compute_entry_digest(entry.compiled) == entry.digest
