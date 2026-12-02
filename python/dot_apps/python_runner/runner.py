"""3-tier Python query runner for `<query type="python">`.

Tiers:
  - `subprocess` (default): child Python process with stripped `env` (never passes
    warehouse/auth secrets!), typed JSON `params`, Arrow/Parquet DataFrame exchange,
    timeout, and Unix CPU/memory limits. Works cross-platform (macOS/Linux/Windows,
    Cloud Run, ECS, Fly, Kubernetes).
  - `bwrap`: Linux Bubblewrap sandboxing (`--unshare-net`, read-only host FS, writable
    per-run workdir) for untrusted multi-team hosting.
  - `disabled`: refuses Python execution cleanly (`--no-python`).
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

import pandas as pd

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


def _build_stripped_env(work_dir: Path, allowlist: tuple[str, ...] = ()) -> dict[str, str]:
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
    return env


def _preexec_limits(cpu_seconds: int, max_mem_mb: int | None):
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
) -> PythonRunResult:
    if mode == "disabled":
        return PythonRunResult(
            ok=False,
            error="Python queries are disabled on this server (--no-python).",
        )

    with tempfile.TemporaryDirectory(prefix="dot_apps_py_") as tmp:
        work_dir = Path(tmp)
        inputs_dir = work_dir / "inputs"
        outputs_dir = work_dir / "outputs"
        inputs_dir.mkdir(parents=True, exist_ok=True)
        outputs_dir.mkdir(parents=True, exist_ok=True)

        for name, df in inputs.items():
            df.to_parquet(inputs_dir / f"{name}.parquet", index=False)

        # Stage uploaded files inside work_dir so even bwrap can read them cleanly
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
            "params": to_jsonable(params),
            "viewer": to_jsonable(viewer or {}),
            "uploads": staged_uploads,
        }
        (work_dir / "meta.json").write_text(json.dumps(meta), encoding="utf-8")
        script_path = work_dir / "query.py"
        script_path.write_text(code, encoding="utf-8")

        env = _build_stripped_env(work_dir, allowlist=env_allowlist)

        if mode == "bwrap":
            bwrap = shutil.which("bwrap")
            if not bwrap:
                return PythonRunResult(
                    ok=False,
                    error="Bubblewrap (`bwrap`) is not installed; use --python-sandbox=subprocess or install bubblewrap.",
                )
            cmd = [
                bwrap,
                "--ro-bind", "/", "/",
                "--dev", "/dev",
                "--proc", "/proc",
                "--tmpfs", "/tmp",
                "--bind", str(work_dir), str(work_dir),
                "--unshare-net",
                "--die-with-parent",
                sys.executable,
                str(script_path),
            ]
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
            return PythonRunResult(
                ok=False,
                error=f"Python query '{query_name}' timed out after {timeout_s}s.",
            )

        if proc.returncode != 0:
            err_msg = (proc.stderr or proc.stdout or f"Exited with code {proc.returncode}").strip()
            return PythonRunResult(
                ok=False,
                stdout=proc.stdout,
                stderr=proc.stderr,
                error=err_msg[:3000],
            )

        saved_parquets = sorted(p.stem for p in outputs_dir.glob("*.parquet"))
        df: pd.DataFrame | None = None
        expected_parquet = outputs_dir / f"{query_name}.parquet"
        if expected_parquet.exists():
            df = pd.read_parquet(expected_parquet)

        figure: dict[str, Any] | None = None
        expected_fig = outputs_dir / f"{query_name}.figure.json"
        if expected_fig.exists():
            figure = json.loads(expected_fig.read_text(encoding="utf-8"))

        message: str | None = None
        msg_path = outputs_dir / "_message.txt"
        if msg_path.exists():
            message = msg_path.read_text(encoding="utf-8").strip()

        if df is None and figure is None and message is None:
            if saved_parquets:
                hint = f"saved {saved_parquets} but expected save_df(df, '{query_name}') or save_df(df)"
            else:
                hint = f"never called save_df(df), save_figure(fig), or set_message(...)"
            return PythonRunResult(
                ok=False,
                stdout=proc.stdout,
                stderr=proc.stderr,
                saved_outputs=saved_parquets,
                error=f"Python query '{query_name}' produced no output: {hint}",
            )

        return PythonRunResult(
            ok=True,
            df=df,
            figure=figure,
            message=message,
            stdout=proc.stdout,
            stderr=proc.stderr,
            saved_outputs=saved_parquets,
        )
