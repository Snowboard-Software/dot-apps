"""Temporary file upload store for `<filter type="file">` (multi-worker SQLite WAL backed)."""

from __future__ import annotations

import contextlib
import re
import sqlite3
import threading
import time
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

_SAFE_EXT_RE = re.compile(r"^\.[A-Za-z0-9]{1,10}$")
_CONTROL_CHARS_RE = re.compile(r"[\x00-\x1f\x7f]+")
MAX_UPLOAD_BYTES = 50 * 1024 * 1024  # 50 MiB


def _sanitize_filename(filename: str | None) -> str:
    raw = _CONTROL_CHARS_RE.sub("", (filename or "").strip())
    # Handle both POSIX and Windows path separators
    leaf = re.split(r"[/\\]+", raw)[-1].strip()
    if not leaf or leaf in {".", ".."}:
        return "upload.csv"
    return leaf[:255]


@dataclass
class UploadedFileRecord:
    upload_id: str
    filename: str
    path: Path
    size: int
    created_at: float
    owner_key: str = "anonymous"
    content_type: str = ""
    expires_at: float = 0.0

    def to_public_dict(self) -> dict[str, Any]:
        return {
            "upload_id": self.upload_id,
            "filename": self.filename,
            "size": self.size,
        }


class UploadStore:
    """Stores uploaded CSV/Parquet/JSON/Excel files for `<filter type="file">`.

    Metadata (`upload_id`, `owner_key`, `filename`, `content_type`, `file_path`,
    `size_bytes`, `created_at`, `expires_at`) is persisted in a shared WAL-mode
    SQLite database so multiple worker processes sharing `cache_dir` resolve
    uploads consistently with owner and expiry enforcement.
    """

    def __init__(self, base_dir: Path, ttl_s: int = 3600, *, db_path: Path | None = None) -> None:
        self.base_dir = base_dir.resolve()
        self.base_dir.mkdir(parents=True, exist_ok=True)
        self.db_path = (db_path or (self.base_dir / "uploads.db")).resolve()
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.ttl_s = ttl_s
        self._lock = threading.Lock()
        self._init_db()
        self._sweep_orphans()

    def _init_db(self) -> None:
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        with contextlib.closing(sqlite3.connect(self.db_path, timeout=5.0)) as con:
            con.execute("PRAGMA journal_mode=WAL")
            con.execute("PRAGMA synchronous=NORMAL")
            con.execute(
                """
                CREATE TABLE IF NOT EXISTS uploads (
                    upload_id TEXT PRIMARY KEY,
                    owner_key TEXT NOT NULL,
                    filename TEXT NOT NULL,
                    content_type TEXT NOT NULL DEFAULT '',
                    file_path TEXT NOT NULL,
                    size_bytes INTEGER NOT NULL,
                    created_at REAL NOT NULL,
                    expires_at REAL NOT NULL
                )
                """
            )
            con.execute("CREATE INDEX IF NOT EXISTS idx_uploads_expires_at ON uploads(expires_at)")
            con.commit()

    def _connect(self) -> contextlib.closing[sqlite3.Connection]:
        if not self.db_path.exists():
            self._init_db()
        return contextlib.closing(sqlite3.connect(self.db_path, timeout=5.0))

    def _is_db_sidecar(self, fp: Path) -> bool:
        db_name = self.db_path.name
        return fp.name in {db_name, f"{db_name}-wal", f"{db_name}-shm", f"{db_name}-journal"}

    def _sweep_orphans(self) -> None:
        """Remove stale files left behind from previous runs."""
        now = time.time()
        self._prune()
        for fp in self.base_dir.iterdir():
            if self._is_db_sidecar(fp):
                continue
            if fp.is_file() and not fp.is_symlink():
                try:
                    if now - fp.stat().st_mtime > self.ttl_s:
                        fp.unlink()
                except OSError:
                    pass

    def save(
        self,
        filename: str,
        content: bytes,
        *,
        owner_key: str = "anonymous",
        content_type: str = "",
    ) -> UploadedFileRecord:
        if len(content) > MAX_UPLOAD_BYTES:
            raise ValueError(f"Uploaded file exceeds {MAX_UPLOAD_BYTES // (1024 * 1024)} MiB limit.")
        self._prune()
        upload_id = uuid.uuid4().hex
        orig = _sanitize_filename(filename)
        ext = Path(orig).suffix.lower()
        if not _SAFE_EXT_RE.match(ext):
            ext = ".dat"
        dest = (self.base_dir / f"{upload_id}{ext}").resolve()
        if not dest.is_relative_to(self.base_dir):
            raise ValueError("Resolved upload path escapes upload directory.")
        dest.write_bytes(content)
        now = time.time()
        expires_at = now + self.ttl_s
        eff_owner = owner_key or "anonymous"
        eff_ct = str(content_type or "").strip()
        with self._lock, self._connect() as con:
            con.execute(
                """
                    INSERT OR REPLACE INTO uploads
                        (upload_id, owner_key, filename, content_type, file_path, size_bytes, created_at, expires_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                (upload_id, eff_owner, orig, eff_ct, str(dest), len(content), now, expires_at),
            )
            con.commit()
        return UploadedFileRecord(
            upload_id=upload_id,
            filename=orig,
            path=dest,
            size=len(content),
            created_at=now,
            owner_key=eff_owner,
            content_type=eff_ct,
            expires_at=expires_at,
        )

    def get(self, upload_id: str | dict[str, Any] | None, *, owner_key: str | None = None) -> UploadedFileRecord | None:
        if not upload_id:
            return None
        uid = upload_id.get("upload_id") if isinstance(upload_id, dict) else str(upload_id)
        uid = str(uid or "").strip()
        if not uid:
            return None
        now = time.time()
        with self._lock:
            try:
                with self._connect() as con:
                    row = con.execute(
                        """
                        SELECT upload_id, owner_key, filename, content_type, file_path, size_bytes, created_at, expires_at
                        FROM uploads
                        WHERE upload_id = ?
                        """,
                        (uid,),
                    ).fetchone()
                    if row is None:
                        return None
                    r_uid, r_owner, r_filename, r_ct, r_path, r_size, r_created, r_expires = row
                    file_path = Path(str(r_path))
                    if now > float(r_expires) or (now - float(r_created) > self.ttl_s):
                        con.execute("DELETE FROM uploads WHERE upload_id = ?", (uid,))
                        con.commit()
                        try:
                            if file_path.exists() and not file_path.is_symlink():
                                file_path.unlink()
                        except OSError:
                            pass
                        return None
            except sqlite3.Error:
                return None

        try:
            resolved_path = file_path.resolve()
        except OSError:
            return None
        if file_path.is_symlink() or not resolved_path.is_relative_to(self.base_dir) or not resolved_path.is_file():
            return None
        if owner_key is not None and str(r_owner) != (owner_key or "anonymous"):
            return None
        return UploadedFileRecord(
            upload_id=str(r_uid),
            filename=str(r_filename),
            path=resolved_path,
            size=int(r_size),
            created_at=float(r_created),
            owner_key=str(r_owner),
            content_type=str(r_ct or ""),
            expires_at=float(r_expires),
        )

    def _prune(self) -> None:
        now = time.time()
        with self._lock:
            try:
                with self._connect() as con:
                    expired = con.execute(
                        "SELECT upload_id, file_path FROM uploads WHERE expires_at < ? OR created_at < ?",
                        (now, now - self.ttl_s),
                    ).fetchall()
                    if expired:
                        con.executemany("DELETE FROM uploads WHERE upload_id = ?", [(r[0],) for r in expired])
                        con.commit()
                        for _uid, raw_path in expired:
                            fp = Path(str(raw_path))
                            try:
                                if fp.exists() and not fp.is_symlink():
                                    fp.unlink()
                            except OSError:
                                pass
            except sqlite3.Error:
                pass
