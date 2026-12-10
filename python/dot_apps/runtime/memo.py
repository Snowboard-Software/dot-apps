"""Per-query TTL memo cache (in-memory + optional SQLite WAL persistence)."""

from __future__ import annotations

import contextlib
import hashlib
import json
import re
import sqlite3
import threading
import time
from datetime import UTC, datetime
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
    raw = json.dumps(to_jsonable(parts, default=str), sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


class QueryMemoCache:
    """Thread-safe TTL cache backed by memory + optional SQLite WAL file, indexed by `app_id`.

    Cross-worker coherence uses:
      - `memo_generations` (`'*'` global + per-`app_id`) bumped atomically on `clear()`, AND
      - `row_rev` on `query_memo`, bumped atomically on in-place replacement in `put()`.
    Both L1 verification and SQLite loads execute as single-statement MVCC snapshot queries
    so concurrent clear/replace interleavings across processes can never tag an old row with
    a newer generation or serve a stale L1 entry after another worker refreshes a key.
    """

    def __init__(self, db_path: Path | None = None, max_memory_entries: int = 512) -> None:
        self._lock = threading.Lock()
        # key -> (created_ts, computed_at, payload, app_id, global_gen, app_gen, row_rev)
        self._mem: dict[str, tuple[float, str, dict[str, Any], str, int, int, int]] = {}
        self._max_mem = max_memory_entries
        self._writes = 0
        self._db_path = db_path
        if db_path is not None:
            self._init_db()

    def _init_db(self) -> None:
        assert self._db_path is not None
        self._db_path.parent.mkdir(parents=True, exist_ok=True)
        with contextlib.closing(sqlite3.connect(self._db_path, timeout=30.0, isolation_level=None)) as con:
            con.execute("PRAGMA busy_timeout=30000")
            for attempt in range(5):
                try:
                    cur_mode = str((con.execute("PRAGMA journal_mode").fetchone() or ("",))[0]).lower()
                    if cur_mode != "wal":
                        con.execute("PRAGMA journal_mode=WAL")
                    break
                except sqlite3.OperationalError as exc:
                    if "locked" not in str(exc).lower() or attempt == 4:
                        raise
                    time.sleep(0.05 * (attempt + 1))
            con.execute("PRAGMA synchronous=NORMAL")
            con.execute("BEGIN IMMEDIATE")
            try:
                con.execute(
                    """
                    CREATE TABLE IF NOT EXISTS query_memo (
                        cache_key TEXT PRIMARY KEY,
                        app_id TEXT NOT NULL DEFAULT '',
                        created_ts REAL NOT NULL,
                        computed_at TEXT NOT NULL,
                        payload TEXT NOT NULL,
                        row_rev INTEGER NOT NULL DEFAULT 1
                    )
                    """
                )
                con.execute(
                    """
                    CREATE TABLE IF NOT EXISTS memo_generations (
                        scope TEXT PRIMARY KEY,
                        gen INTEGER NOT NULL DEFAULT 0
                    )
                    """
                )
                cols = {str(r[1]) for r in con.execute("PRAGMA table_info(query_memo)").fetchall()}
                if "app_id" not in cols:
                    try:
                        con.execute("ALTER TABLE query_memo ADD COLUMN app_id TEXT NOT NULL DEFAULT ''")
                    except sqlite3.OperationalError as exc:
                        if "duplicate column name" not in str(exc).lower():
                            raise
                    # Drop unassignable pre-migration rows so app-scoped cache clears never miss stale entries
                    con.execute("DELETE FROM query_memo WHERE app_id = ''")
                if "row_rev" not in cols:
                    try:
                        con.execute("ALTER TABLE query_memo ADD COLUMN row_rev INTEGER NOT NULL DEFAULT 1")
                    except sqlite3.OperationalError as exc:
                        if "duplicate column name" not in str(exc).lower():
                            raise
                con.execute("CREATE INDEX IF NOT EXISTS idx_query_memo_app_id ON query_memo(app_id)")
                con.execute("COMMIT")
            except BaseException:
                with contextlib.suppress(sqlite3.Error):
                    con.execute("ROLLBACK")
                raise

    def _connect(self, *, autocommit: bool = False) -> contextlib.closing[sqlite3.Connection]:
        assert self._db_path is not None
        if not self._db_path.exists():
            self._init_db()
        if autocommit:
            return contextlib.closing(sqlite3.connect(self._db_path, timeout=30.0, isolation_level=None))
        return contextlib.closing(sqlite3.connect(self._db_path, timeout=30.0))

    @staticmethod
    def _ensure_generations_table(con: sqlite3.Connection) -> None:
        con.execute(
            """
            CREATE TABLE IF NOT EXISTS memo_generations (
                scope TEXT PRIMARY KEY,
                gen INTEGER NOT NULL DEFAULT 0
            )
            """
        )

    def _read_generations(self, con: sqlite3.Connection, app_id: str) -> tuple[int, int]:
        try:
            rows = con.execute(
                "SELECT scope, gen FROM memo_generations WHERE scope = '*' OR scope = ?",
                (app_id,),
            ).fetchall()
        except sqlite3.OperationalError:
            self._ensure_generations_table(con)
            rows = con.execute(
                "SELECT scope, gen FROM memo_generations WHERE scope = '*' OR scope = ?",
                (app_id,),
            ).fetchall()
        global_gen = 0
        app_gen = 0
        for scope, gen in rows:
            if scope == "*":
                global_gen = int(gen)
            elif scope == app_id:
                app_gen = int(gen)
        return global_gen, app_gen

    def _bump_generation(self, con: sqlite3.Connection, scope: str) -> None:
        self._ensure_generations_table(con)
        con.execute(
            """
            INSERT INTO memo_generations (scope, gen) VALUES (?, 1)
            ON CONFLICT(scope) DO UPDATE SET gen = gen + 1
            """,
            (scope,),
        )

    def _check_l1_snapshot(self, con: sqlite3.Connection, key: str, app_id: str) -> tuple[int, int, int | None]:
        """Atomically read `(global_gen, app_gen, row_rev)` in one SQLite snapshot."""
        row = con.execute(
            """
            SELECT
                COALESCE((SELECT gen FROM memo_generations WHERE scope = '*'), 0),
                COALESCE((SELECT gen FROM memo_generations WHERE scope = ?), 0),
                (SELECT row_rev FROM query_memo WHERE cache_key = ?)
            """,
            (app_id, key),
        ).fetchone()
        if row is None:
            return 0, 0, None
        return int(row[0]), int(row[1]), (int(row[2]) if row[2] is not None else None)

    def _load_row_snapshot(
        self, con: sqlite3.Connection, key: str
    ) -> tuple[float, str, str, str, int, int, int] | None:
        """Atomically read row payload + `row_rev` + `(global_gen, app_gen)` in ONE SQLite snapshot."""
        row = con.execute(
            """
            SELECT
                m.created_ts,
                m.computed_at,
                m.payload,
                m.app_id,
                m.row_rev,
                COALESCE((SELECT gen FROM memo_generations WHERE scope = '*'), 0),
                COALESCE((SELECT gen FROM memo_generations WHERE scope = m.app_id), 0)
            FROM query_memo AS m
            WHERE m.cache_key = ?
            """,
            (key,),
        ).fetchone()
        if row is None:
            return None
        return (
            float(row[0]),
            str(row[1]),
            str(row[2]),
            str(row[3] or ""),
            int(row[4]),
            int(row[5]),
            int(row[6]),
        )

    def get(self, key: str, ttl_s: int) -> DatasetResult | None:
        if ttl_s <= 0:
            return None
        now = time.time()
        with self._lock:
            hit = self._mem.get(key)
            if hit is not None:
                ts, computed_at, payload, entry_app_id, cached_global_gen, cached_app_gen, cached_row_rev = hit
                if now - ts <= ttl_s:
                    l1_valid = True
                    if self._db_path is not None:
                        try:
                            with self._connect(autocommit=True) as con:
                                cur_global_gen, cur_app_gen, cur_row_rev = self._check_l1_snapshot(
                                    con, key, entry_app_id
                                )
                            if cur_global_gen != cached_global_gen:
                                self._mem.clear()
                                l1_valid = False
                            elif cur_app_gen != cached_app_gen:
                                stale_keys = [
                                    k
                                    for k, ent in self._mem.items()
                                    if ent[3] in {entry_app_id, ""} and ent[5] != cur_app_gen
                                ]
                                for k in stale_keys:
                                    self._mem.pop(k, None)
                                l1_valid = False
                            elif cur_row_rev is None or cur_row_rev != cached_row_rev:
                                self._mem.pop(key, None)
                                l1_valid = False
                        except Exception:
                            l1_valid = False
                    if l1_valid:
                        res = DatasetResult.model_validate(payload)
                        res.computed_at = computed_at
                        res.served_from = "memo"
                        return res
                else:
                    self._mem.pop(key, None)

            if self._db_path is not None:
                try:
                    with self._connect(autocommit=True) as con:
                        snap = self._load_row_snapshot(con, key)
                        if snap is not None and (now - snap[0] <= ttl_s):
                            (
                                row_ts,
                                row_computed_at,
                                row_payload_raw,
                                row_app_id,
                                row_rev,
                                cur_global_gen,
                                cur_app_gen,
                            ) = snap
                            payload = json.loads(row_payload_raw)
                            res = DatasetResult.model_validate(payload)
                            res.computed_at = row_computed_at
                            res.served_from = "memo"
                            if len(self._mem) >= self._max_mem:
                                oldest = min(self._mem.items(), key=lambda kv: kv[1][0])[0]
                                self._mem.pop(oldest, None)
                            self._mem[key] = (
                                row_ts,
                                row_computed_at,
                                payload,
                                row_app_id,
                                cur_global_gen,
                                cur_app_gen,
                                row_rev,
                            )
                            return res
                except Exception:
                    pass
        return None

    def put(self, key: str, result: DatasetResult, *, app_id: str = "") -> None:
        if result.status != "completed":
            return
        now = time.time()
        computed_at = datetime.now(UTC).isoformat()
        payload = result.model_dump(mode="json")
        with self._lock:
            global_gen = 0
            app_gen = 0
            prev_ent = self._mem.get(key)
            row_rev = (prev_ent[6] + 1) if prev_ent is not None else 1
            if self._db_path is not None:
                self._writes += 1
                try:
                    with self._connect(autocommit=True) as con:
                        con.execute("BEGIN IMMEDIATE")
                        try:
                            con.execute(
                                """
                                INSERT INTO query_memo (cache_key, app_id, created_ts, computed_at, payload, row_rev)
                                VALUES (?, ?, ?, ?, ?, 1)
                                ON CONFLICT(cache_key) DO UPDATE SET
                                    app_id = excluded.app_id,
                                    created_ts = excluded.created_ts,
                                    computed_at = excluded.computed_at,
                                    payload = excluded.payload,
                                    row_rev = query_memo.row_rev + 1
                                """,
                                (key, app_id, now, computed_at, json.dumps(payload)),
                            )
                            if self._writes % _PRUNE_EVERY_WRITES == 0:
                                con.execute("DELETE FROM query_memo WHERE created_ts < ?", (now - _MAX_DISK_AGE_S,))
                            rev_row = con.execute(
                                "SELECT row_rev FROM query_memo WHERE cache_key = ?",
                                (key,),
                            ).fetchone()
                            if rev_row is not None:
                                row_rev = int(rev_row[0])
                            global_gen, app_gen = self._read_generations(con, app_id)
                            con.execute("COMMIT")
                        except Exception:
                            con.execute("ROLLBACK")
                            raise
                except Exception:
                    pass
            if len(self._mem) >= self._max_mem:
                oldest = min(self._mem.items(), key=lambda kv: kv[1][0])[0]
                self._mem.pop(oldest, None)
            self._mem[key] = (now, computed_at, payload, app_id, global_gen, app_gen, row_rev)

    def clear(self, app_id: str | None = None) -> None:
        with self._lock:
            if app_id is None:
                self._mem.clear()
                if self._db_path is not None:
                    try:
                        with self._connect(autocommit=True) as con:
                            con.execute("BEGIN IMMEDIATE")
                            try:
                                con.execute("DELETE FROM query_memo")
                                self._bump_generation(con, "*")
                                con.execute("COMMIT")
                            except Exception:
                                con.execute("ROLLBACK")
                                raise
                    except Exception:
                        pass
            else:
                to_drop = [k for k, entry in self._mem.items() if entry[3] in {app_id, ""}]
                for k in to_drop:
                    self._mem.pop(k, None)
                if self._db_path is not None:
                    try:
                        with self._connect(autocommit=True) as con:
                            con.execute("BEGIN IMMEDIATE")
                            try:
                                con.execute("DELETE FROM query_memo WHERE app_id = ? OR app_id = ''", (app_id,))
                                self._bump_generation(con, app_id)
                                con.execute("COMMIT")
                            except Exception:
                                con.execute("ROLLBACK")
                                raise
                    except Exception:
                        pass
