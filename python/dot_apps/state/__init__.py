"""SQLite-backed per-viewer state store for `window.dot.store`."""

from __future__ import annotations

import contextlib
import json
import sqlite3
import threading
from pathlib import Path
from typing import Any

MAX_STATE_BYTES = 256 * 1024


class AppStateStore:
    def __init__(self, db_path: Path) -> None:
        self.db_path = db_path
        self._lock = threading.RLock()
        self._init_db()

    def _init_db(self) -> None:
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        with contextlib.closing(sqlite3.connect(self.db_path, timeout=5.0)) as con:
            con.execute("PRAGMA journal_mode=WAL")
            con.execute("PRAGMA synchronous=NORMAL")
            con.execute(
                """
                CREATE TABLE IF NOT EXISTS app_state (
                    app_id TEXT NOT NULL,
                    viewer_key TEXT NOT NULL,
                    state_json TEXT NOT NULL,
                    PRIMARY KEY (app_id, viewer_key)
                )
                """
            )
            con.commit()

    def _connect(self) -> contextlib.closing[sqlite3.Connection]:
        if not self.db_path.exists():
            self._init_db()
        return contextlib.closing(sqlite3.connect(self.db_path, timeout=5.0))

    def get(self, app_id: str, viewer_key: str) -> dict[str, Any]:
        with self._lock, self._connect() as con:
            row = con.execute(
                "SELECT state_json FROM app_state WHERE app_id = ? AND viewer_key = ?",
                (app_id, viewer_key),
            ).fetchone()
        if not row:
            return {}
        try:
            data = json.loads(row[0])
            return data if isinstance(data, dict) else {}
        except Exception:
            return {}

    def update(
        self, app_id: str, viewer_key: str, *, key: str, value: Any = None, delete: bool = False
    ) -> dict[str, Any]:
        with self._lock:
            state = self.get(app_id, viewer_key)
            if delete:
                state.pop(key, None)
            else:
                state[key] = value
            raw = json.dumps(state)
            if len(raw.encode("utf-8")) > MAX_STATE_BYTES:
                raise ValueError(f"Saved state exceeds {MAX_STATE_BYTES} bytes limit.")
            with self._connect() as con:
                con.execute(
                    """
                    INSERT OR REPLACE INTO app_state (app_id, viewer_key, state_json)
                    VALUES (?, ?, ?)
                    """,
                    (app_id, viewer_key, raw),
                )
                con.commit()
            return state
