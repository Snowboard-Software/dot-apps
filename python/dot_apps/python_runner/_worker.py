"""Persistent stripped-env Python worker process for fast (<50-100ms) interactive queries.

Booted once per pool slot with stripped environment (zero warehouse/auth secrets).
Pre-imports numpy, pandas, pyarrow, plotly.graph_objects, and dot once, then executes
each query in a fresh globals dict over a dedicated control pipe (isolated from user stdout).
"""

from __future__ import annotations

import contextlib
import importlib
import io
import json
import linecache
import os
import sys
import traceback
from pathlib import Path
from typing import Any

# Pre-import heavy data/viz libraries ONCE at worker startup
import numpy  # noqa: F401
import pandas  # noqa: F401
import pyarrow  # noqa: F401

with contextlib.suppress(Exception):
    import plotly.graph_objects  # noqa: F401

dot: Any = importlib.import_module("dot")

_MAX_TASKS_PER_WORKER = 200


def _rss_mb() -> float:
    try:
        import resource

        usage = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        # macOS reports bytes, Linux reports KiB
        return (usage / (1024 * 1024)) if sys.platform == "darwin" else (usage / 1024)
    except Exception:
        return 0.0


def _format_user_traceback(exc: BaseException, display_filename: str) -> str:
    tb = traceback.TracebackException.from_exception(exc)
    # Keep frames starting from the user's compiled query (drop internal worker frames)
    frames = list(tb.stack)
    user_idx = next((i for i, f in enumerate(frames) if f.filename == display_filename), None)
    if user_idx is not None:
        frames = frames[user_idx:]
    lines = ["Traceback (most recent call last):"]
    for f in frames:
        lines.append(f'  File "{f.filename}", line {f.lineno}, in {f.name}')
        if f.line:
            lines.append(f"    {f.line}")
    lines.extend(tb.format_exception_only())
    return "".join(line if line.endswith("\n") else f"{line}\n" for line in lines).strip()


def _run_loop() -> None:
    in_fd = int(os.environ["DOT_APPS_CTRL_IN_FD"])
    out_fd = int(os.environ["DOT_APPS_CTRL_OUT_FD"])
    max_mem_mb = int(os.environ.get("DOT_APPS_MAX_MEM_MB") or "1024")
    base_dir = os.getcwd()
    baseline_env = dict(os.environ)
    baseline_sys_path = list(sys.path)

    ctrl_in = os.fdopen(in_fd, "r", encoding="utf-8", buffering=1)
    ctrl_out = os.fdopen(out_fd, "w", encoding="utf-8", buffering=1)

    # Signal ready to pool manager
    ctrl_out.write(json.dumps({"ready": True}) + "\n")
    ctrl_out.flush()

    tasks_done = 0
    for raw_line in ctrl_in:
        raw_line = raw_line.strip()
        if not raw_line:
            continue
        req = json.loads(raw_line)
        if req.get("cmd") == "shutdown":
            break

        work_dir = Path(req["work_dir"])
        code = str(req["code"])
        meta = req.get("meta") or {}
        display_filename = str(req.get("display_filename") or "query.py")
        line_offset = int(req.get("line_offset") or 0)

        stdout_buf = io.StringIO()
        stderr_buf = io.StringIO()
        before_modules = set(sys.modules.keys())
        ok = True
        error_msg = None

        # Pad with leading newlines so tracebacks report the exact .app file line number
        padded_code = ("\n" * max(0, line_offset)) + code
        linecache.cache[display_filename] = (
            len(padded_code),
            None,
            padded_code.splitlines(keepends=True),
            display_filename,
        )

        try:
            os.environ["DOT_APPS_WORK_DIR"] = str(work_dir)
            os.environ["HOME"] = str(work_dir)
            os.environ["TMPDIR"] = str(work_dir)
            os.chdir(work_dir)
            dot._begin_run(work_dir, meta)

            compiled = compile(padded_code, display_filename, "exec")
            exec_globals = {
                "__name__": "__main__",
                "__file__": display_filename,
                "__builtins__": __builtins__,
            }
            with contextlib.redirect_stdout(stdout_buf), contextlib.redirect_stderr(stderr_buf):
                exec(compiled, exec_globals)
        except BaseException as exc:
            if isinstance(exc, (KeyboardInterrupt, SystemExit)) and not isinstance(exc, SystemExit):
                raise
            ok = False
            if isinstance(exc, SystemExit):
                if exc.code in (None, 0):
                    ok = True
                else:
                    error_msg = f"SystemExit: {exc.code}"
            elif isinstance(exc, SyntaxError):
                src_line = (exc.text or "").strip()
                if src_line:
                    error_msg = f'File "{display_filename}", line {exc.lineno}:\n    {src_line}\nSyntaxError: {exc.msg}'
                else:
                    error_msg = f'File "{display_filename}", line {exc.lineno}: SyntaxError: {exc.msg}'
            else:
                error_msg = _format_user_traceback(exc, display_filename)
        finally:
            linecache.cache.pop(display_filename, None)
            dot._end_run()
            with contextlib.suppress(Exception):
                os.chdir(base_dir)
            # Restore os.environ and sys.path so mutations never leak across runs
            os.environ.clear()
            os.environ.update(baseline_env)
            sys.path[:] = baseline_sys_path
            # Evict synthetic modules and any modules imported from the ephemeral work_dir
            wd_str = str(work_dir)
            for mod_name in list(sys.modules.keys()):
                if mod_name not in before_modules:
                    mod = sys.modules.get(mod_name)
                    mod_file = getattr(mod, "__file__", None) or ""
                    if not mod_file or wd_str in mod_file:
                        sys.modules.pop(mod_name, None)

        tasks_done += 1
        recycle = tasks_done >= _MAX_TASKS_PER_WORKER or (max_mem_mb > 0 and _rss_mb() > max_mem_mb * 0.85)
        reply = {
            "ok": ok,
            "stdout": stdout_buf.getvalue()[:8000],
            "stderr": stderr_buf.getvalue()[:8000],
            "error": error_msg[:3000] if error_msg else None,
            "recycle": recycle,
        }
        ctrl_out.write(json.dumps(reply) + "\n")
        ctrl_out.flush()
        if recycle:
            break


if __name__ == "__main__":
    _run_loop()
