"""Per-query TTL memo cache (in-memory + optional SQLite WAL persistence)."""

from __future__ import annotations

import contextlib
import hashlib
import json
import re
import sqlite3
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from dot_apps.parser.app_models import DatasetResult
from dot_apps.parser.json_utils import to_jsonable

_DURATION_RE = re.compile(r"^\s*(\d+)\s*(s|sec|secs|m|min|mins|h|hr|hrs|d|day|days)\s*$", re.IGNORECASE)
_PRUNE_EVERY_WRITES = 100
_MAX_DISK_AGE_S = 7 * 86400


def parse_refresh_ttl(refresh: str | None, default_s: int = 300) -> int:
    """Parse `<meta name="refresh" content="5m|1h|30s|off">` into seconds."""
    if not refresh:
        return default_s
    raw = refresh.strip().lower()
    if raw in {"off", "none", "0", "false", "live"}:
        return 0
    m = _DURATION_RE.match(raw)
    if not m:
        return default_s
    val = int(m.group(1))
    unit = m.group(2).lower()
    if unit.startswith("s"):
        return val
    if unit.startswith("m"):
        return val * 60
    if unit.startswith("h"):
        return val * 3600
    if unit.startswith("d"):
        return val * 86400
    return default_s


def make_cache_key(parts: dict[str, Any]) -> str:
    raw = json.dumps(to_jsonable(parts), sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


class QueryMemoCache:
    """Thread-safe TTL cache backed by memory + optional SQLite WAL file."""

    def __init__(self, db_path: Path | None = None, max_memory_entries: int = 512):
        self._lock = threading.Lock()
        self._mem: dict[str, tuple[float, str, dict[str, Any]]] = {}
        self._max_mem = max_memory_entries
        self._writes = 0
        self._db_path = db_path
        if db_path is not None:
            self._init_db()

    def _init_db(self) -> None:
        assert self._db_path is not None
        self._db_path.parent.mkdir(parents=True, exist_ok=True)
        with contextlib.closing(sqlite3.connect(self._db_path, timeout=5.0)) as con:
            con.execute("PRAGMA journal_mode=WAL")
            con.execute("PRAGMA synchronous=NORMAL")
            con.execute(
                """
                CREATE TABLE IF NOT EXISTS query_memo (
                    cache_key TEXT PRIMARY KEY,
                    created_ts REAL NOT NULL,
                    computed_at TEXT NOT NULL,
                    payload TEXT NOT NULL
                )
                """
            )
            con.commit()

    def _connect(self):
        assert self._db_path is not None
        if not self._db_path.exists():
            self._init_db()
        return contextlib.closing(sqlite3.connect(self._db_path, timeout=5.0))

    def get(self, key: str, ttl_s: int) -> DatasetResult | None:
        if ttl_s <= 0:
            return None
        now = time.time()
        with self._lock:
            hit = self._mem.get(key)
            if hit is not None:
                ts, computed_at, payload = hit
                if now - ts <= ttl_s:
                    res = DatasetResult.model_validate(payload)
                    res.computed_at = computed_at
                    res.served_from = "memo"
                    return res
                self._mem.pop(key, None)

            if self._db_path is not None:
                try:
                    with self._connect() as con:
                        row = con.execute(
                            "SELECT created_ts, computed_at, payload FROM query_memo WHERE cache_key = ?",
                            (key,),
                        ).fetchone()
                    if row and (now - float(row[0]) <= ttl_s):
                        payload = json.loads(row[2])
                        res = DatasetResult.model_validate(payload)
                        res.computed_at = row[1]
                        res.served_from = "memo"
                        self._mem[key] = (float(row[0]), row[1], payload)
                        return res
                except Exception:
                    pass
        return None

    def put(self, key: str, result: DatasetResult) -> None:
        if result.status != "completed":
            return
        now = time.time()
        computed_at = datetime.now(timezone.utc).isoformat()
        payload = result.model_dump(mode="json")
        with self._lock:
            if len(self._mem) >= self._max_mem:
                oldest = min(self._mem.items(), key=lambda kv: kv[1][0])[0]
                self._mem.pop(oldest, None)
            self._mem[key] = (now, computed_at, payload)

            if self._db_path is not None:
                self._writes += 1
                try:
                    with self._connect() as con:
                        con.execute(
                            """
                            INSERT OR REPLACE INTO query_memo (cache_key, created_ts, computed_at, payload)
                            VALUES (?, ?, ?, ?)
                            """,
                            (key, now, computed_at, json.dumps(payload)),
                        )
                        if self._writes % _PRUNE_EVERY_WRITES == 0:
                            con.execute("DELETE FROM query_memo WHERE created_ts < ?", (now - _MAX_DISK_AGE_S,))
                        con.commit()
                except Exception:
                    pass

    def clear(self) -> None:
        with self._lock:
            self._mem.clear()
            if self._db_path is not None:
                try:
                    with self._connect() as con:
                        con.execute("DELETE FROM query_memo")
                        con.commit()
                except Exception:
                    pass
