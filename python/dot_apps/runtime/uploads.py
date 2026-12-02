"""Temporary file upload store for `<filter type="file">`."""

from __future__ import annotations

import re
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

    def to_public_dict(self) -> dict[str, Any]:
        return {
            "upload_id": self.upload_id,
            "filename": self.filename,
            "size": self.size,
        }


class UploadStore:
    """Stores uploaded CSV/Parquet/JSON/Excel files for `<filter type="file">`."""

    def __init__(self, base_dir: Path, ttl_s: int = 3600):
        self.base_dir = base_dir
        self.base_dir.mkdir(parents=True, exist_ok=True)
        self.ttl_s = ttl_s
        self._lock = threading.Lock()
        self._records: dict[str, UploadedFileRecord] = {}
        self._sweep_orphans()

    def _sweep_orphans(self) -> None:
        """Remove stale files left behind from previous runs."""
        now = time.time()
        for fp in self.base_dir.iterdir():
            if fp.is_file():
                try:
                    if now - fp.stat().st_mtime > self.ttl_s:
                        fp.unlink()
                except OSError:
                    pass

    def save(self, filename: str, content: bytes, *, owner_key: str = "anonymous") -> UploadedFileRecord:
        if len(content) > MAX_UPLOAD_BYTES:
            raise ValueError(f"Uploaded file exceeds {MAX_UPLOAD_BYTES // (1024 * 1024)} MiB limit.")
        self._prune()
        upload_id = uuid.uuid4().hex
        orig = _sanitize_filename(filename)
        ext = Path(orig).suffix.lower()
        if not _SAFE_EXT_RE.match(ext):
            ext = ".dat"
        dest = self.base_dir / f"{upload_id}{ext}"
        dest.write_bytes(content)
        rec = UploadedFileRecord(
            upload_id=upload_id,
            filename=orig,
            path=dest,
            size=len(content),
            created_at=time.time(),
            owner_key=owner_key or "anonymous",
        )
        with self._lock:
            self._records[upload_id] = rec
        return rec

    def get(self, upload_id: str | dict[str, Any] | None, *, owner_key: str | None = None) -> UploadedFileRecord | None:
        if not upload_id:
            return None
        uid = upload_id.get("upload_id") if isinstance(upload_id, dict) else str(upload_id)
        if not uid:
            return None
        with self._lock:
            rec = self._records.get(uid)
            if rec is not None and (time.time() - rec.created_at > self.ttl_s):
                self._records.pop(uid, None)
                try:
                    if rec.path.exists():
                        rec.path.unlink()
                except OSError:
                    pass
                return None
        if rec is None or not rec.path.exists():
            return None
        if owner_key is not None and rec.owner_key != (owner_key or "anonymous"):
            return None
        return rec

    def _prune(self) -> None:
        now = time.time()
        with self._lock:
            expired = [k for k, v in self._records.items() if now - v.created_at > self.ttl_s]
            for k in expired:
                rec = self._records.pop(k, None)
                if rec and rec.path.exists():
                    try:
                        rec.path.unlink()
                    except OSError:
                        pass
