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
    connection_id: str = ""
    dialect: str = ""
    lead_table: str = ""
    request: str = ""
    required_columns: list[str] = Field(default_factory=list)
    params: list[dict[str, Any]] = Field(default_factory=list)
    compiled: Any = ""
    digest: str = ""
    source: str = ""


def resolve_locked_connection(
    query_connection: str | None,
    lock_entry: AppLockEntry,
    registry: Any | None = None,
) -> str | None:
    """Resolve the effective local connection a locked query actually executes against.

    Matches `AppRuntimeEngine._execute_query`: explicit query connection wins, then lockfile
    connection metadata (`connection` / `effective_connection` / `connection_id`). When a local
    `ConnectionsRegistry` is provided, an unmapped cloud connection identifier falls back to None
    (the registry's default connection), whereas any known local connection is preserved verbatim.
    """
    chosen = (
        (query_connection or "").strip()
        or (lock_entry.connection or "").strip()
        or (lock_entry.effective_connection or "").strip()
        or (lock_entry.connection_id or "").strip()
        or None
    )
    if chosen and registry is not None:
        conns = getattr(registry, "connections", {}) or {}
        if chosen not in conns and chosen not in {"duckdb", ":memory:"} and not chosen.endswith(".duckdb"):
            return None
    return chosen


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


def eject_locked_queries_to_source(
    source: str,
    lock: AppLock,
    *,
    registry: Any | None = None,
) -> tuple[str, list[str]]:
    """Replace ONLY parsed request-form `<query>` blocks backed by `lock` with literal `raw-sql` / `malloy` blocks.

    Literal `raw-sql`, `malloy`, `python`, and `data` queries are NEVER overwritten even if a stale
    lock entry shares their name. Any `request="..."` attribute is stripped during ejection, any
    effective locked connection is preserved as `connection="..."` on the ejected tag, and the
    rewritten candidate is reparsed to verify structural validity and identical connection routing.
    """
    from dot_apps.parser import parse_dot_html
    from dot_apps.parser.app_query_bodies import _SKIP_REGION

    doc, _orig_errs = parse_dot_html(source)
    orig_by_name = {q.name: q for q in doc.queries}
    request_form_names = {
        q.name for q in doc.queries if q.kind in {"sql_request", "dbt_sl_request"}
    }
    by_name = lock.by_name()
    ejected: list[str] = []

    skipped = [(m.start(), m.end()) for m in _SKIP_REGION.finditer(source)]

    def _in_skip(pos: int) -> bool:
        return any(s <= pos < e for s, e in skipped)

    # Matches either `<query ...>...</query>` or self-closing `<query ... />` (handles quoted '>' inside attrs)
    pattern = re.compile(
        r"""<query\b(?P<attrs>(?:"[^"]*"|'[^']*'|[^>"'])*?)(?:/>|>(?P<body>.*?)</query\s*>)""",
        re.IGNORECASE | re.DOTALL,
    )
    request_attr_re = re.compile(r"""\s+\brequest\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)""", re.IGNORECASE)
    type_attr_re = re.compile(r"""\btype\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`/]+)""", re.IGNORECASE)
    name_attr_re = re.compile(r"""\bname\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`/]+))""", re.IGNORECASE)
    conn_attr_re = re.compile(r"""\bconnection\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`/]+)""", re.IGNORECASE)

    default_conn = (doc.default_connection or "").strip()

    def _replace(match: re.Match[str]) -> str:
        if _in_skip(match.start()):
            return match.group(0)
        attrs = match.group("attrs")
        name_m = name_attr_re.search(attrs)
        if not name_m:
            return match.group(0)
        raw_name = next((g for g in name_m.groups() if g is not None), "")
        qname = raw_name.strip()
        if qname not in request_form_names:
            return match.group(0)
        entry = by_name.get(qname)
        if entry is None or not entry.compiled:
            return match.group(0)

        is_malloy = entry.connector_type == "malloy" or entry.declared_query_type == "malloy"
        new_type = "malloy" if is_malloy else "raw-sql"

        new_attrs = request_attr_re.sub("", attrs).rstrip()
        if type_attr_re.search(new_attrs):
            new_attrs = type_attr_re.sub(f'type="{new_type}"', new_attrs, count=1)
        else:
            new_attrs = f' type="{new_type}"{new_attrs}'

        orig_q = orig_by_name.get(qname)
        eff_conn = resolve_locked_connection(orig_q.connection if orig_q else None, entry, registry=registry)
        if eff_conn and not conn_attr_re.search(new_attrs) and eff_conn != default_conn:
            safe_conn = eff_conn.replace("&", "&amp;").replace('"', "&quot;")
            new_attrs = f'{new_attrs} connection="{safe_conn}"'

        compiled_text = normalize_block(str(entry.compiled))
        indented = "\n".join(f"    {ln}" if ln else "" for ln in compiled_text.splitlines())
        ejected.append(qname)
        return f"<query{new_attrs}>\n{indented}\n  </query>"

    updated = pattern.sub(_replace, source)
    if ejected:
        new_doc, new_errs = parse_dot_html(updated)
        ejected_set = set(ejected)
        ejected_errs = [
            e
            for e in new_errs
            if any(f'query[name="{qn}"]' == (e.element or "") for qn in ejected_set)
        ]
        if ejected_errs:
            details = "; ".join(e.message for e in ejected_errs)
            raise ValueError(f"Lock ejection produced invalid query markup: {details}")
        new_by_name = {q.name: q for q in new_doc.queries}
        for qn in ejected:
            q_after = new_by_name.get(qn)
            if q_after is None or q_after.kind not in {"sql", "malloy"}:
                raise ValueError(
                    f"Lock ejection verification failed: query '{qn}' did not reparse as literal SQL/Malloy."
                )
            orig_q = orig_by_name.get(qn)
            pre_conn = resolve_locked_connection(orig_q.connection if orig_q else None, by_name[qn], registry=registry)
            post_conn = (q_after.connection or "").strip() or None
            if registry is not None and q_after.kind == "sql":
                try:
                    pre_eff = registry.get(pre_conn).name
                except Exception:
                    pre_eff = pre_conn
                try:
                    post_eff = registry.get(post_conn).name
                except Exception:
                    post_eff = post_conn
                if pre_eff != post_eff:
                    raise ValueError(
                        f"Lock ejection connection verification failed for '{qn}': "
                        f"pre-ejection effective connection '{pre_eff}' != post-ejection '{post_eff}'."
                    )
            elif pre_conn != post_conn:
                raise ValueError(
                    f"Lock ejection connection verification failed for '{qn}': "
                    f"pre-ejection connection '{pre_conn}' != post-ejection '{post_conn}'."
                )
    return updated, ejected
