"""3-tier Python query runner for `<query type="python">`.

Tiers:
  - `subprocess` (default): **warm stripped-env worker pool** — pre-imports numpy/pandas/
    pyarrow/plotly/dot once so interactive slider updates run in ~10-90ms instead of 1.5s+
    cold starts, while NEVER passing warehouse/auth secrets into worker `env`, running each
    query in a fresh globals dict + isolated per-run temp directory, bounding concurrent
    workers via semaphore, and enforcing hard wall-clock timeouts with SIGKILL + respawn.
  - `bwrap`: cold Linux Bubblewrap sandboxing (`--unshare-net`, read-only host FS, writable
    per-run workdir) for untrusted multi-team hosting.
  - `disabled`: refuses Python execution cleanly (`--no-python`).
"""

from __future__ import annotations

import atexit
import contextlib
import errno
import io
import json
import os
import select
import shutil
import stat
import subprocess
import sys
import tempfile
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, BinaryIO, Literal

import pandas as pd

from dot_apps.auth import viewer_owner_key
from dot_apps.parser.json_utils import to_jsonable

PythonSandboxMode = Literal["subprocess", "bwrap", "disabled"]

# Only safe runtime env vars pass to subprocess; warehouse/auth secrets NEVER leak.
_BASE_ENV_KEYS = (
    "PATH",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "TZ",
    "SYSTEMROOT",
    "WINDIR",
    "VIRTUAL_ENV",
    "CONDA_PREFIX",
)

_SDK_DIR = Path(__file__).resolve().parent / "_sdk"
_WORKER_SCRIPT = Path(__file__).resolve().parent / "_worker.py"


@dataclass
class PythonRunResult:
    ok: bool
    df: pd.DataFrame | None = None
    figure: dict[str, Any] | None = None
    message: str | None = None
    stdout: str = ""
    stderr: str = ""
    error: str | None = None
    saved_outputs: list[str] = field(default_factory=list)


def _build_stripped_env(
    work_dir: Path,
    allowlist: tuple[str, ...] = (),
    extra: dict[str, str] | None = None,
) -> dict[str, str]:
    env: dict[str, str] = {}
    for key in _BASE_ENV_KEYS:
        if key in os.environ:
            env[key] = os.environ[key]
    for key in allowlist:
        if key in os.environ:
            env[key] = os.environ[key]
    existing_pp = os.environ.get("PYTHONPATH", "")
    sdk_str = str(_SDK_DIR)
    env["PYTHONPATH"] = f"{sdk_str}{os.pathsep}{existing_pp}" if existing_pp else sdk_str
    env["DOT_APPS_WORK_DIR"] = str(work_dir)
    env["HOME"] = str(work_dir)
    env["TMPDIR"] = str(work_dir)
    env["PYTHONNOUSERSITE"] = "1"
    if extra:
        env.update(extra)
    return env


def _preexec_limits(cpu_seconds: int, max_mem_mb: int | None) -> Callable[[], None]:
    def _apply() -> None:
        try:
            import resource

            resource.setrlimit(resource.RLIMIT_CPU, (cpu_seconds, cpu_seconds + 2))
            if max_mem_mb and sys.platform.startswith("linux"):
                mem_bytes = max_mem_mb * 1024 * 1024
                resource.setrlimit(resource.RLIMIT_AS, (mem_bytes, mem_bytes))
        except Exception:
            pass

    return _apply


class _WarmWorker:
    """One persistent stripped-env Python worker communicating over dedicated control pipes."""

    def __init__(self, allowlist: tuple[str, ...], max_mem_mb: int | None, viewer_key: str = "") -> None:
        self.allowlist = allowlist
        self.max_mem_mb = max_mem_mb
        self.viewer_key = viewer_key
        self._base_tmp = tempfile.TemporaryDirectory(prefix="dot_apps_pyw_")
        base_dir = Path(self._base_tmp.name)
        self._cleaned = False
        self._tx = None
        self._rx_fd: int | None = None

        p_to_w_r, p_to_w_w = os.pipe()
        w_to_p_r, w_to_p_w = os.pipe()
        os.set_inheritable(p_to_w_r, True)
        os.set_inheritable(w_to_p_w, True)

        env = _build_stripped_env(
            base_dir,
            allowlist=allowlist,
            extra={
                "DOT_APPS_CTRL_IN_FD": str(p_to_w_r),
                "DOT_APPS_CTRL_OUT_FD": str(w_to_p_w),
                "DOT_APPS_MAX_MEM_MB": str(max_mem_mb or 1024),
            },
        )
        # Do not inherit DOT_APPS_WORK_DIR at boot so dot.py waits for _begin_run
        env.pop("DOT_APPS_WORK_DIR", None)

        try:
            self.proc = subprocess.Popen(
                [sys.executable, str(_WORKER_SCRIPT)],
                cwd=str(base_dir),
                env=env,
                pass_fds=(p_to_w_r, w_to_p_w),
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                start_new_session=True,
            )
        except Exception:
            for fd in (p_to_w_w, w_to_p_r):
                with contextlib.suppress(OSError):
                    os.close(fd)
            self._base_tmp.cleanup()
            raise
        finally:
            os.close(p_to_w_r)
            os.close(w_to_p_w)

        self._tx = os.fdopen(p_to_w_w, "w", encoding="utf-8", buffering=1)
        self._rx_fd = w_to_p_r
        self._rx_buf = b""
        self.alive = True

        # Wait for worker ready banner (pre-import ~1.5s once)
        ready, _status = self._read_json_line(timeout_s=30.0)
        if not ready or not ready.get("ready"):
            self.kill()
            raise RuntimeError("Warm Python worker failed to initialize")

    def _read_json_line(self, timeout_s: float) -> tuple[dict[str, Any] | None, str]:
        if self._rx_fd is None:
            return None, "crashed"
        deadline = time.monotonic() + timeout_s
        while True:
            nl = self._rx_buf.find(b"\n")
            if nl != -1:
                line = self._rx_buf[:nl]
                self._rx_buf = self._rx_buf[nl + 1 :]
                return json.loads(line.decode("utf-8")), "ok"
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return None, "timeout"
            rlist, _, _ = select.select([self._rx_fd], [], [], min(remaining, 0.25))
            if not rlist:
                if self.proc.poll() is not None:
                    return None, "crashed"
                continue
            chunk = os.read(self._rx_fd, 65536)
            if not chunk:
                return None, "crashed"
            self._rx_buf += chunk

    def execute(self, payload: dict[str, Any], timeout_s: float) -> tuple[dict[str, Any] | None, str]:
        if not self.alive or self._tx is None or self.proc.poll() is not None:
            self.alive = False
            return None, "stale"
        try:
            self._tx.write(json.dumps(payload) + "\n")
            self._tx.flush()
        except OSError:
            self.kill()
            return None, "stale"
        reply, status = self._read_json_line(timeout_s=timeout_s)
        if reply is None:
            exit_code = self.proc.poll()
            self.kill()
            if status == "crashed" and exit_code is not None:
                return None, f"crashed (exit code {exit_code})"
            return None, status
        if reply.get("recycle"):
            self.close()
        return reply, "ok"

    def close(self) -> None:
        if self._cleaned:
            return
        self.alive = False
        if self._tx is not None:
            try:
                self._tx.write(json.dumps({"cmd": "shutdown"}) + "\n")
                self._tx.flush()
            except Exception:
                pass
        self._cleanup(kill=False)

    def kill(self) -> None:
        self.alive = False
        self._cleanup(kill=True)

    def _cleanup(self, *, kill: bool) -> None:
        if self._cleaned:
            return
        self._cleaned = True
        if self._tx is not None:
            with contextlib.suppress(Exception):
                self._tx.close()
            self._tx = None
        if self._rx_fd is not None:
            with contextlib.suppress(Exception):
                os.close(self._rx_fd)
            self._rx_fd = None
        if self.proc.poll() is None:
            try:
                if kill:
                    os.killpg(self.proc.pid, 9)
                else:
                    self.proc.terminate()
                self.proc.wait(timeout=2)
            except Exception:
                try:
                    self.proc.kill()
                    self.proc.wait(timeout=1)
                except Exception:
                    pass
        with contextlib.suppress(Exception):
            self._base_tmp.cleanup()


class WarmPythonWorkerPool:
    """Thread-safe, concurrency-bounded pool of warm stripped-env Python workers."""

    def __init__(self, max_workers: int | None = None) -> None:
        self.max_workers = max_workers or min(4, max(2, os.cpu_count() or 2))
        self._lock = threading.Lock()
        self._slots = threading.BoundedSemaphore(self.max_workers)
        self._idle: dict[tuple[tuple[str, ...], str], list[_WarmWorker]] = {}
        self._all: set[_WarmWorker] = set()
        atexit.register(self.shutdown)

    def _acquire(
        self,
        allowlist: tuple[str, ...],
        max_mem_mb: int | None,
        viewer_key: str,
    ) -> _WarmWorker:
        pool_key = (allowlist, viewer_key)
        with self._lock:
            bucket = self._idle.get(pool_key)
            while bucket:
                w = bucket.pop()
                if not bucket:
                    self._idle.pop(pool_key, None)
                if w.alive and w.proc.poll() is None:
                    return w
                self._all.discard(w)
                w.kill()
            # Evict oldest idle worker from another bucket if at capacity
            while len(self._all) >= self.max_workers:
                evicted = None
                for k, b in list(self._idle.items()):
                    if b:
                        evicted = b.pop(0)
                        if not b:
                            self._idle.pop(k, None)
                        break
                if evicted is None:
                    break
                self._all.discard(evicted)
                evicted.close()

        worker = _WarmWorker(allowlist=allowlist, max_mem_mb=max_mem_mb, viewer_key=viewer_key)
        with self._lock:
            self._all.add(worker)
        return worker

    def _release(self, worker: _WarmWorker) -> None:
        pool_key = (worker.allowlist, worker.viewer_key)
        with self._lock:
            if not worker.alive or worker.proc.poll() is not None or len(self._all) > self.max_workers:
                self._all.discard(worker)
                worker.close()
                return
            self._idle.setdefault(pool_key, []).append(worker)

    def execute(
        self,
        *,
        work_dir: Path,
        code: str,
        meta: dict[str, Any],
        display_filename: str,
        line_offset: int,
        timeout_s: int,
        max_mem_mb: int | None,
        allowlist: tuple[str, ...],
        viewer_key: str,
    ) -> tuple[dict[str, Any] | None, str]:
        payload = {
            "work_dir": str(work_dir),
            "code": code,
            "meta": meta,
            "display_filename": display_filename,
            "line_offset": line_offset,
        }
        with self._slots:
            for attempt in range(2):
                worker = self._acquire(allowlist, max_mem_mb, viewer_key)
                try:
                    reply, status = worker.execute(payload, timeout_s=float(timeout_s))
                finally:
                    self._release(worker)
                if status == "stale" and attempt == 0:
                    continue
                return reply, status
        return None, "crashed"

    def shutdown(self) -> None:
        with self._lock:
            workers = list(self._all)
            self._all.clear()
            self._idle.clear()
        for w in workers:
            w.close()


_DEFAULT_POOL = WarmPythonWorkerPool()


def shutdown_python_pool() -> None:
    _DEFAULT_POOL.shutdown()


def _open_confined_regular_file(
    work_dir: Path,
    filename: str,
    *,
    boundary_root: Path | None = None,
) -> BinaryIO | None:
    """Safely open a single-segment regular file inside `work_dir` without following symlinks.

    Returns an open binary file object backed by a verified `O_NOFOLLOW` descriptor,
    or `None` if the file does not exist. Raises `PermissionError` / `ValueError` on
    traversal attempts, symlink components, or non-regular files (FIFOs, directories, etc.).
    """
    if (
        not isinstance(filename, str)
        or not filename
        or filename in {".", ".."}
        or "/" in filename
        or "\\" in filename
        or "\x00" in filename
        or Path(filename).name != filename
    ):
        raise ValueError(f"Unsafe worker output filename: {filename!r}")

    if work_dir.is_symlink():
        raise PermissionError(f"Refusing to read worker output from symlinked directory: '{work_dir.name}'")

    resolved_dir = work_dir.resolve()
    if boundary_root is not None:
        resolved_boundary = boundary_root.resolve()
        if not resolved_dir.is_relative_to(resolved_boundary):
            raise PermissionError(f"Worker output directory escapes boundary: '{work_dir}'")
        # Reject any symlink component between boundary_root and work_dir
        rel = work_dir.relative_to(boundary_root) if work_dir.is_relative_to(boundary_root) else None
        if rel is not None:
            cur = boundary_root
            for part in rel.parts:
                cur = cur / part
                if cur.is_symlink():
                    raise PermissionError(f"Refusing symlink component '{part}' in worker output path")

    candidate = work_dir / filename
    try:
        lst = os.lstat(candidate)
    except FileNotFoundError:
        return None
    if stat.S_ISLNK(lst.st_mode):
        raise PermissionError(f"Refusing to read symlinked worker output '{filename}'")

    resolved_candidate = candidate.resolve()
    if not resolved_candidate.is_relative_to(resolved_dir):
        raise PermissionError(f"Worker output '{filename}' resolves outside '{resolved_dir}'")
    if boundary_root is not None and not resolved_candidate.is_relative_to(boundary_root.resolve()):
        raise PermissionError(f"Worker output '{filename}' resolves outside worker boundary")

    file_flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    dir_flags = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0)

    fd: int
    try:
        if os.name == "posix" and os.open in os.supports_dir_fd:
            dir_fd = os.open(str(work_dir), dir_flags)
            try:
                dir_st = os.fstat(dir_fd)
                if not stat.S_ISDIR(dir_st.st_mode):
                    raise PermissionError(f"Worker output directory is not a directory: '{work_dir}'")
                fd = os.open(filename, file_flags, dir_fd=dir_fd)
            finally:
                os.close(dir_fd)
        else:
            fd = os.open(str(candidate), file_flags)
    except FileNotFoundError:
        return None
    except OSError as exc:
        if exc.errno in {errno.ELOOP, errno.ENOTDIR}:
            raise PermissionError(f"Refusing to follow symlink for worker output '{filename}'") from exc
        if exc.errno in {errno.ENXIO, errno.EISDIR}:
            raise PermissionError(f"Refusing non-regular worker output '{filename}'") from exc
        raise

    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode):
            raise PermissionError(f"Refusing non-regular worker output '{filename}'")
    except Exception:
        os.close(fd)
        raise

    return os.fdopen(fd, "rb")


def _viewer_isolation_key(viewer: dict[str, Any] | None) -> str:
    return viewer_owner_key(viewer)


def _build_bwrap_cmd(bwrap: str, work_dir: Path, script_path: Path) -> list[str]:
    """Build a minimal-mount Linux Bubblewrap command without exposing `/`, `$HOME`, or the app workspace."""
    cmd: list[str] = [
        bwrap,
        "--unshare-all",
        "--die-with-parent",
        "--proc",
        "/proc",
        "--dev",
        "/dev",
        "--tmpfs",
        "/tmp",
    ]

    # Minimal read-only OS runtime mounts (no `/`, no `$HOME`, no workspace root)
    if Path("/usr").exists():
        cmd.extend(["--ro-bind", "/usr", "/usr"])
    else:
        cmd.extend(["--ro-bind-try", "/usr", "/usr"])

    for opt_path in (
        "/lib",
        "/lib64",
        "/bin",
        "/etc/alternatives",
        "/etc/ld.so.cache",
        "/etc/ld.so.conf",
        "/etc/ld.so.conf.d",
        "/etc/ssl",
    ):
        cmd.extend(["--ro-bind-try", opt_path, opt_path])

    mounted_roots: list[Path] = [Path("/usr").resolve()] if Path("/usr").exists() else []

    def _ro_mount_if_needed(raw_path: str | Path | None) -> None:
        if not raw_path:
            return
        try:
            resolved = Path(raw_path).resolve()
        except OSError:
            return
        if not resolved.exists():
            return
        # Never bind root `/` or `$HOME` directly
        if resolved == Path("/"):
            return
        home_env = os.environ.get("HOME")
        if home_env:
            try:
                if resolved == Path(home_env).resolve():
                    return
            except OSError:
                pass
        if any(resolved == m or resolved.is_relative_to(m) for m in mounted_roots):
            return
        mounted_roots.append(resolved)
        s = str(resolved)
        cmd.extend(["--ro-bind", s, s])

    # Mount Python interpreter prefixes (e.g. virtualenv, conda, /opt/python) and runner package dir
    for prefix in (
        sys.prefix,
        sys.base_prefix,
        getattr(sys, "exec_prefix", None),
        os.environ.get("VIRTUAL_ENV"),
        os.environ.get("CONDA_PREFIX"),
    ):
        _ro_mount_if_needed(prefix)

    # Ensure the executable binary's parent dir is accessible if outside prefixes
    try:
        exe_parent = Path(sys.executable).resolve().parent
        _ro_mount_if_needed(exe_parent)
    except OSError:
        pass

    # Mount dot_apps/python_runner (which holds _sdk/) read-only
    _ro_mount_if_needed(Path(__file__).resolve().parent)

    work_str = str(work_dir)
    cmd.extend(
        [
            "--bind",
            work_str,
            work_str,
            "--chdir",
            work_str,
            sys.executable,
            str(script_path),
        ]
    )
    return cmd


def _run_cold_subprocess(
    *,
    work_dir: Path,
    code: str,
    query_name: str,
    display_filename: str,
    line_offset: int,
    mode: PythonSandboxMode,
    timeout_s: int,
    max_mem_mb: int | None,
    env_allowlist: tuple[str, ...],
) -> tuple[bool, str, str, str | None]:
    script_path = work_dir / "query.py"
    padded_code = ("\n" * max(0, line_offset)) + code
    script_path.write_text(padded_code, encoding="utf-8")
    env = _build_stripped_env(work_dir, allowlist=env_allowlist)

    if mode == "bwrap":
        bwrap = shutil.which("bwrap")
        if not bwrap:
            return (
                False,
                "",
                "",
                "Bubblewrap (`bwrap`) is not installed; use --python-sandbox=subprocess or install bubblewrap.",
            )
        cmd = _build_bwrap_cmd(bwrap, work_dir, script_path)
        preexec = None
    else:
        cmd = [sys.executable, str(script_path)]
        preexec = _preexec_limits(timeout_s, max_mem_mb) if os.name == "posix" else None

    try:
        proc = subprocess.run(
            cmd,
            cwd=str(work_dir),
            env=env,
            capture_output=True,
            text=True,
            timeout=timeout_s,
            preexec_fn=preexec,
        )
    except subprocess.TimeoutExpired:
        return False, "", "", f"Python query '{query_name}' timed out after {timeout_s}s."

    if proc.returncode != 0:
        err_msg = (proc.stderr or proc.stdout or f"Exited with code {proc.returncode}").strip()
        err_msg = err_msg.replace(str(script_path), display_filename)
        if mode == "bwrap" and any(
            tok in err_msg.lower()
            for tok in ("mount proc", "new namespace", "operation not permitted", "permission denied")
        ):
            err_msg += (
                " (Hint: nested bwrap `/proc` mounts in Docker require "
                "`--security-opt apparmor=unconfined --security-opt seccomp=unconfined --cap-add SYS_ADMIN`; "
                "otherwise use `--python-sandbox=subprocess` where the container provides OS isolation. See SECURITY.md.)"
            )
        return False, proc.stdout, proc.stderr, err_msg[:3000]
    return True, proc.stdout, proc.stderr, None


def run_python_query(
    *,
    code: str,
    query_name: str,
    inputs: dict[str, pd.DataFrame],
    params: dict[str, Any],
    viewer: dict[str, Any] | None = None,
    uploads: dict[str, dict[str, Any]] | None = None,
    mode: PythonSandboxMode = "subprocess",
    timeout_s: int = 60,
    max_mem_mb: int | None = 1024,
    env_allowlist: tuple[str, ...] = (),
    source_file: str | None = None,
    start_line: int | None = None,
    app_dir: Path | None = None,
) -> PythonRunResult:
    if mode == "disabled":
        return PythonRunResult(
            ok=False,
            error="Python queries are disabled on this server (--no-python).",
        )

    display_filename = f"{source_file}::<query {query_name}>" if source_file else f"<query {query_name}>"
    line_offset = max(0, (start_line or 1) - 1) if start_line else 0

    with tempfile.TemporaryDirectory(prefix="dot_apps_py_") as tmp:
        work_dir = Path(tmp)
        inputs_dir = work_dir / "inputs"
        outputs_dir = work_dir / "outputs"
        inputs_dir.mkdir(parents=True, exist_ok=True)
        outputs_dir.mkdir(parents=True, exist_ok=True)

        for name, df in inputs.items():
            # Feather (uncompressed Arrow IPC) is 3-5x faster than Parquet; JSON fallback handles mixed-type object cols
            feather_path = inputs_dir / f"{name}.feather"
            parquet_path = inputs_dir / f"{name}.parquet"
            try:
                df.reset_index(drop=True).to_feather(feather_path)
            except Exception:
                feather_path.unlink(missing_ok=True)
                try:
                    df.to_parquet(parquet_path, index=False)
                except Exception:
                    parquet_path.unlink(missing_ok=True)
                    df.to_json(inputs_dir / f"{name}.json", orient="records", date_format="iso")

        staged_uploads: dict[str, dict[str, Any]] = {}
        if uploads:
            up_dir = work_dir / "uploads"
            up_dir.mkdir(exist_ok=True)
            for pname, info in uploads.items():
                src = Path(info["path"])
                if src.exists():
                    dst = up_dir / f"{pname}{src.suffix}"
                    shutil.copy2(src, dst)
                    staged_uploads[pname] = {**info, "path": str(dst)}

        meta = {
            "query_name": query_name,
            "params": to_jsonable(params, default=str),
            "viewer": to_jsonable(viewer or {}, default=str),
            "uploads": staged_uploads,
            "app_dir": str(app_dir.resolve()) if (app_dir is not None and mode != "bwrap") else None,
        }
        (work_dir / "meta.json").write_text(json.dumps(meta), encoding="utf-8")

        if mode == "subprocess" and os.name == "posix":
            reply, status = _DEFAULT_POOL.execute(
                work_dir=work_dir,
                code=code,
                meta=meta,
                display_filename=display_filename,
                line_offset=line_offset,
                timeout_s=timeout_s,
                max_mem_mb=max_mem_mb,
                allowlist=tuple(env_allowlist),
                viewer_key=_viewer_isolation_key(viewer),
            )
            if reply is None:
                if status == "timeout":
                    err_text = f"Python query '{query_name}' timed out after {timeout_s}s."
                else:
                    err_text = f"Python query '{query_name}' worker {status}."
                return PythonRunResult(ok=False, error=err_text)
            ok = bool(reply.get("ok"))
            stdout = str(reply.get("stdout") or "")
            stderr = str(reply.get("stderr") or "")
            err_msg = reply.get("error")
        else:
            ok, stdout, stderr, err_msg = _run_cold_subprocess(
                work_dir=work_dir,
                code=code,
                query_name=query_name,
                display_filename=display_filename,
                line_offset=line_offset,
                mode=mode,
                timeout_s=timeout_s,
                max_mem_mb=max_mem_mb,
                env_allowlist=tuple(env_allowlist),
            )

        if not ok:
            return PythonRunResult(
                ok=False,
                stdout=stdout,
                stderr=stderr,
                error=err_msg or "Python execution failed",
            )

        if outputs_dir.is_symlink() or not outputs_dir.resolve().is_relative_to(work_dir.resolve()):
            return PythonRunResult(
                ok=False,
                stdout=stdout,
                stderr=stderr,
                error=f"Python query '{query_name}' rejected unsafe symlinked outputs directory.",
            )

        saved_parquets = sorted(p.stem for p in outputs_dir.glob("*.parquet") if not p.is_symlink() and p.is_file())
        df: pd.DataFrame | None = None
        figure: dict[str, Any] | None = None
        message: str | None = None
        try:
            pq_fh = _open_confined_regular_file(outputs_dir, f"{query_name}.parquet", boundary_root=work_dir)
            if pq_fh is not None:
                with pq_fh:
                    df = pd.read_parquet(io.BytesIO(pq_fh.read()))
            else:
                feather_fh = _open_confined_regular_file(outputs_dir, f"{query_name}.feather", boundary_root=work_dir)
                if feather_fh is not None:
                    with feather_fh:
                        df = pd.read_feather(io.BytesIO(feather_fh.read()))

            fig_fh = _open_confined_regular_file(outputs_dir, f"{query_name}.figure.json", boundary_root=work_dir)
            if fig_fh is not None:
                with fig_fh:
                    figure = json.loads(fig_fh.read().decode("utf-8"))

            msg_fh = _open_confined_regular_file(outputs_dir, "_message.txt", boundary_root=work_dir)
            if msg_fh is not None:
                with msg_fh:
                    message = msg_fh.read().decode("utf-8").strip()
        except (PermissionError, ValueError) as exc:
            return PythonRunResult(
                ok=False,
                stdout=stdout,
                stderr=stderr,
                saved_outputs=saved_parquets,
                error=f"Python query '{query_name}' rejected unsafe worker output: {exc}",
            )

        if df is None and figure is None and message is None:
            if saved_parquets:
                hint = f"saved {saved_parquets} but expected save_df(df, '{query_name}') or save_df(df)"
            else:
                hint = "never called save_df(df), save_figure(fig), or set_message(...)"
            return PythonRunResult(
                ok=False,
                stdout=stdout,
                stderr=stderr,
                saved_outputs=saved_parquets,
                error=f"Python query '{query_name}' produced no output: {hint}",
            )

        return PythonRunResult(
            ok=True,
            df=df,
            figure=figure,
            message=message,
            stdout=stdout,
            stderr=stderr,
            saved_outputs=saved_parquets,
        )
