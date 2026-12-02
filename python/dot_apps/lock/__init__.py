"""Filesystem reader, validator, and maintainer utilities for `.app.lock` compiled query lockfiles.

Enables zero-LLM deterministic execution of `.app` files authored in Dot Cloud
that contain request-form queries (`<query type="sql">` or prose `<query type="malloy">`),
plus staleness detection, human-edit re-blessing (`dot-app lock bless`), and
one-command ejection to literal SQL/Malloy (`dot-app lock eject`).
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import yaml
from pydantic import BaseModel, Field

from dot_apps.parser.app_models import DotParam, DotQuery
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


@dataclass
class LockDiagnostic:
    query_name: str
    status: str  # valid | missing_lock | malformed_yaml | missing_entry | empty_compiled | digest_mismatch | stale_request | stale_lead_table | stale_params
    severity: str  # ok | warning | error
    message: str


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


def load_app_lock_detailed(app_path: Path) -> tuple[AppLock | None, str | None]:
    """Read sibling `{app_path}.lock`, returning `(lock, error_message)`."""
    lp = lock_path_for(app_path)
    if not lp.exists():
        return None, None
    try:
        raw = yaml.safe_load(lp.read_text(encoding="utf-8")) or {}
        if not isinstance(raw, dict):
            return None, f"Malformed lockfile '{lp.name}': expected a YAML mapping at top level."
        return AppLock.model_validate(raw), None
    except Exception as exc:
        return None, f"Malformed lockfile '{lp.name}': {exc}"


def load_app_lock(app_path: Path) -> AppLock | None:
    """Read sibling `{app_path}.lock` if present. Returns None if missing or malformed."""
    lock, _err = load_app_lock_detailed(app_path)
    return lock


def verify_lock_entry(entry: AppLockEntry) -> bool:
    """Return True if entry has compiled content and (if digest present) matches."""
    if not entry.compiled:
        return False
    if not entry.digest:
        return True
    return compute_entry_digest(entry.compiled) == entry.digest


def inspect_lock_entry(
    app_name: str,
    lock: AppLock | None,
    lock_error: str | None,
    query: DotQuery,
    doc_params: dict[str, DotParam] | None = None,
) -> LockDiagnostic:
    """Inspect a request-form query against its sibling lockfile for errors and staleness."""
    lock_name = f"{app_name}{LOCK_FILE_SUFFIX}"
    if lock_error:
        return LockDiagnostic(
            query_name=query.name,
            status="malformed_yaml",
            severity="error",
            message=f"{lock_error} Fix the YAML syntax or run `dot-app lock eject`.",
        )
    if lock is None:
        return LockDiagnostic(
            query_name=query.name,
            status="missing_lock",
            severity="error",
            message=(
                f"Query '{query.name}' is a natural-language request query with no sibling '{lock_name}'. "
                "Use literal type=\"raw-sql\" / type=\"malloy\" or commit a compiled .app.lock file from Dot Cloud."
            ),
        )
    entry = lock.by_name().get(query.name)
    if entry is None:
        return LockDiagnostic(
            query_name=query.name,
            status="missing_entry",
            severity="error",
            message=(
                f"Query '{query.name}' has no entry in '{lock_name}'. "
                "Re-export the lockfile from Dot Cloud or convert the query to literal type=\"raw-sql\" / type=\"malloy\"."
            ),
        )
    if not entry.compiled:
        return LockDiagnostic(
            query_name=query.name,
            status="empty_compiled",
            severity="error",
            message=f"Lock entry '{query.name}' in '{lock_name}' has an empty `compiled` body.",
        )
    if entry.digest and compute_entry_digest(entry.compiled) != entry.digest:
        return LockDiagnostic(
            query_name=query.name,
            status="digest_mismatch",
            severity="error",
            message=(
                f"Lock entry '{query.name}' in '{lock_name}' failed digest check (compiled SQL/Malloy was edited). "
                "Run `dot-app lock bless` to accept your edit, or `dot-app lock eject` to convert to literal SQL/Malloy."
            ),
        )

    # Structural staleness checks (matching Dot Cloud's `stale_fields()` semantics)
    if entry.request and normalize_block(query.body) and normalize_block(entry.request) != normalize_block(query.body):
        return LockDiagnostic(
            query_name=query.name,
            status="stale_request",
            severity="warning",
            message=(
                f"Lock entry '{query.name}' in '{lock_name}' is stale: the natural-language request in '{app_name}' "
                "changed since the lock was generated. Re-compile in Dot Cloud, run `dot-app lock bless --sync-request`, "
                "or convert to literal SQL/Malloy with `dot-app lock eject`."
            ),
        )
    if entry.lead_table and query.lead_table and entry.lead_table.strip() != query.lead_table.strip():
        return LockDiagnostic(
            query_name=query.name,
            status="stale_lead_table",
            severity="warning",
            message=(
                f"Lock entry '{query.name}' targets lead-table '{entry.lead_table}', "
                f"but '{app_name}' now declares '{query.lead_table}'."
            ),
        )
    if doc_params is not None and entry.params:
        locked_param_names = {str(p.get("name") or "").strip() for p in entry.params if isinstance(p, dict) and p.get("name")}
        declared_data_params = {
            (p.name or k.split(".", 1)[-1])
            for k, p in doc_params.items()
            if p.scope != "view" and p.filterable
        }
        missing_in_app = sorted(locked_param_names - declared_data_params)
        if missing_in_app:
            return LockDiagnostic(
                query_name=query.name,
                status="stale_params",
                severity="warning",
                message=(
                    f"Lock entry '{query.name}' expects filter(s) {', '.join(missing_in_app)} "
                    f"that are no longer declared in '{app_name}'."
                ),
            )

    return LockDiagnostic(
        query_name=query.name,
        status="valid",
        severity="ok",
        message="Valid lockfile entry.",
    )


class _LiteralDumper(yaml.SafeDumper):
    """YAML dumper matching Dot Cloud's clean `|` literal block scalar style for compiled queries."""


def _str_representer(dumper: yaml.SafeDumper, data: str):
    if "\n" in data:
        return dumper.represent_scalar("tag:yaml.org,2002:str", data, style="|")
    return dumper.represent_scalar("tag:yaml.org,2002:str", data)


_LiteralDumper.add_representer(str, _str_representer)


def write_app_lock(app_path: Path, lock: AppLock) -> Path:
    """Serialize `AppLock` to `{app_path}.lock` using clean `|` block scalars."""
    lp = lock_path_for(app_path)
    entries: list[dict[str, Any]] = []
    for entry in lock.queries:
        raw = entry.model_dump(mode="python")
        # Omit empty optional fields for clean diffs
        cleaned: dict[str, Any] = {}
        for k, v in raw.items():
            if v in ("", [], None) and k not in {"name", "kind", "compiled", "digest"}:
                continue
            if k == "compiled" and isinstance(v, str):
                cleaned[k] = normalize_block(v)
            else:
                cleaned[k] = v
        entries.append(cleaned)
    header = "# Generated lockfile for zero-LLM deterministic execution\n"
    body = yaml.dump({"queries": entries}, Dumper=_LiteralDumper, sort_keys=False, allow_unicode=True)
    lp.write_text(header + body, encoding="utf-8")
    return lp


def eject_locked_queries_to_source(source: str, lock: AppLock) -> tuple[str, list[str]]:
    """Replace NL `<query>` blocks backed by `lock` with literal `type="raw-sql"` / `type="malloy"` blocks."""
    by_name = lock.by_name()
    ejected: list[str] = []

    pattern = re.compile(
        r"(<query\b(?P<attrs>[^>]*)>)(?P<body>.*?)(</query\s*>)",
        re.IGNORECASE | re.DOTALL,
    )

    def _replace(match: re.Match[str]) -> str:
        open_tag, attrs, _body, close_tag = match.group(1), match.group("attrs"), match.group("body"), match.group(4)
        name_m = re.search(r'\bname\s*=\s*["\']([^"\']+)["\']', attrs)
        if not name_m:
            return match.group(0)
        qname = name_m.group(1).strip()
        entry = by_name.get(qname)
        if entry is None or not entry.compiled:
            return match.group(0)

        is_malloy = entry.connector_type == "malloy" or entry.declared_query_type == "malloy"
        new_type = "malloy" if is_malloy else "raw-sql"

        new_attrs = attrs
        if re.search(r'\btype\s*=\s*["\'][^"\']*["\']', new_attrs):
            new_attrs = re.sub(r'\btype\s*=\s*["\'][^"\']*["\']', f'type="{new_type}"', new_attrs, count=1)
        else:
            new_attrs = f' type="{new_type}"{new_attrs}'

        compiled_text = normalize_block(str(entry.compiled))
        indented = "\n".join(f"    {ln}" if ln else "" for ln in compiled_text.splitlines())
        ejected.append(qname)
        return f"<query{new_attrs}>\n{indented}\n  {close_tag}"

    updated = pattern.sub(_replace, source)
    return updated, ejected
