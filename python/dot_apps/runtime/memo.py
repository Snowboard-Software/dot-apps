"""Per-query TTL memo cache (in-memory + optional SQLite persistence)."""

from __future__ import annotations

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
    """Thread-safe TTL cache backed by memory + optional SQLite file."""

    def __init__(self, db_path: Path | None = None, max_memory_entries: int = 512):
        self._lock = threading.Lock()
        self._mem: dict[str, tuple[float, str, dict[str, Any]]] = {}
        self._max_mem = max_memory_entries
        self._db_path = db_path
        if db_path is not None:
            db_path.parent.mkdir(parents=True, exist_ok=True)
            with sqlite3.connect(db_path) as con:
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
                with sqlite3.connect(self._db_path) as con:
                    row = con.execute(
                        "SELECT created_ts, computed_at, payload FROM query_memo WHERE cache_key = ?",
                        (key,),
                    ).fetchone()
                if row and (now - float(row[0]) <= ttl_s):
                    payload = json.loads(row[2])
                    res = DatasetResult.model_validate(payload)
                    res.computed_at = row[1]
                    res.served_from = "memo"
                    with self._lock:
                        self._mem[key] = (float(row[0]), row[1], payload)
                    return res
            except Exception:
                pass
        return None

    def put(self, key: str, result: DatasetResult) -> None:
        # Never cache failed results (transient DB errors must not stick)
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
            try:
                with sqlite3.connect(self._db_path) as con:
                    con.execute(
                        """
                        INSERT OR REPLACE INTO query_memo (cache_key, created_ts, computed_at, payload)
                        VALUES (?, ?, ?, ?)
                        """,
                        (key, now, computed_at, json.dumps(payload)),
                    )
            except Exception:
                pass

    def clear(self) -> None:
        with self._lock:
            self._mem.clear()
        if self._db_path is not None:
            try:
                with sqlite3.connect(self._db_path) as con:
                    con.execute("DELETE FROM query_memo")
            except Exception:
                pass
