"""CLI entrypoint for `dot-app` (`dev`, `serve`, `validate`, `export`, `impact`, `search`, `init`, `doctor`)."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
import webbrowser
from pathlib import Path
from typing import Any, Optional

import typer

from dot_apps import __version__

cli = typer.Typer(
    name="dot-app",
    help="Open-source, self-hostable runtime for Dot .app interactive data applications.",
    no_args_is_help=True,
)


def _version_callback(value: bool) -> None:
    if value:
        typer.echo(f"dot-app {__version__}")
        raise typer.Exit(code=0)


@cli.callback()
def _root_callback(
    version: bool = typer.Option(
        False,
        "--version",
        "-V",
        callback=_version_callback,
        is_eager=True,
        help="Show dot-app version and exit.",
    ),
) -> None:
    """Dot Apps CLI."""


def _resolve_sandbox(python_sandbox: str, no_python: bool) -> str:
    if no_python:
        return "disabled"
    if python_sandbox not in {"subprocess", "bwrap", "disabled"}:
        raise typer.BadParameter("python-sandbox must be one of: subprocess, bwrap, disabled")
    return python_sandbox


def _require_existing_path(path: Path) -> None:
    if not path.exists():
        typer.echo(f"ERROR: Path does not exist: {path}", err=True)
        raise typer.Exit(code=1)


def _wait_for_healthz(url: str, timeout_s: float = 5.0) -> bool:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=0.5) as resp:
                if resp.status == 200:
                    return True
        except Exception:
            pass
        time.sleep(0.1)
    return False


def _detect_lan_ip() -> str | None:
    import socket

    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("10.255.255.255", 1))
            ip = s.getsockname()[0]
            if ip and not ip.startswith("127."):
                return str(ip)
    except Exception:
        pass
    return None


def _pick_available_port(host: str, preferred_port: int, attempts: int = 20) -> int:
    import socket

    bind_host = "127.0.0.1" if host in {"0.0.0.0", "::"} else host
    for candidate in range(preferred_port, preferred_port + attempts):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind((bind_host, candidate))
                return candidate
            except OSError:
                continue
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind((bind_host, 0))
        return int(s.getsockname()[1])


def _resolve_bundled_examples() -> Path | None:
    pkg_dir = Path(__file__).resolve().parent
    bundled = pkg_dir / "_examples"
    if bundled.is_dir() and any(bundled.glob("*.app")):
        return bundled
    for parent in pkg_dir.parents:
        cand = parent / "examples"
        if cand.is_dir() and any(cand.glob("*.app")):
            return cand
    return None


def _print_server_banner(
    *,
    mode_label: str,
    local_url: str,
    host: str,
    port: int,
    workspace: Path,
    app_count: int,
    python_sandbox: str,
    auth_mode: str = "none",
    dev_mode: bool = False,
    extra_note: str | None = None,
) -> None:
    use_color = sys.stdout.isatty() and not os.environ.get("NO_COLOR")

    def _c(text: str, fg: str | None = None, bold: bool = False, dim: bool = False) -> str:
        if not use_color:
            return text
        return typer.style(text, fg=fg, bold=bold, dim=dim)

    typer.echo("")
    typer.echo(
        f"  {_c('◆', fg='cyan', bold=True)} {_c('Dot Apps', bold=True)} "
        f"{_c(f'v{__version__}', dim=True)}  {_c(f'({mode_label})', fg='green' if dev_mode else 'blue')}"
    )
    typer.echo("")
    typer.echo(f"  {_c('➜', fg='green', bold=True)}  {_c('Local:', bold=True)}     {_c(local_url, fg='cyan')}")
    if host in {"0.0.0.0", "::"}:
        lan_ip = _detect_lan_ip()
        if lan_ip:
            typer.echo(f"  {_c('➜', fg='green', bold=True)}  {_c('Network:', bold=True)}   {_c(f'http://{lan_ip}:{port}', fg='cyan')}")
    typer.echo(f"  {_c('Workspace:', dim=True)} {workspace}")
    meta = f"{app_count} app(s) · Python: {python_sandbox}"
    if not dev_mode:
        meta += f" · Auth: {auth_mode}"
    else:
        meta += " · Hot reload: on"
    typer.echo(f"  {_c('Runtime:', dim=True)}   {meta}")
    if dev_mode:
        typer.echo(f"  {_c('Shortcuts:', dim=True)} R rerun · C clear cache · ⌘K palette · I inspector · ? help")
    if extra_note:
        typer.echo(f"  {_c('Note:', fg='yellow')}      {extra_note}")
    typer.echo("")


@cli.command("hello")
def cmd_hello(
    host: str = typer.Option("127.0.0.1", help="Bind host"),
    port: int = typer.Option(8501, help="Preferred bind port (auto-picks next free port if busy)"),
    no_open: bool = typer.Option(False, "--no-open", help="Do not automatically open the browser"),
    eject: Optional[Path] = typer.Option(None, "--eject", help="Copy the showcase gallery into a folder and exit"),
    dot_url: Optional[str] = typer.Option(None, "--dot-url", help="Optional Dot Cloud URL for 'Ask Dot' handoff"),
    verbose: bool = typer.Option(False, "--verbose", "-v", help="Show full Uvicorn request logs"),
) -> None:
    """Launch the built-in 4-app interactive showcase with zero setup (just like `streamlit hello`)."""
    examples_dir = _resolve_bundled_examples()
    if examples_dir is None:
        typer.echo("ERROR: Bundled showcase examples not found in this installation.", err=True)
        raise typer.Exit(code=1)

    if eject is not None:
        dest = eject.resolve()
        if dest.exists() and any(dest.iterdir()):
            typer.echo(f"ERROR: Target directory is not empty: {dest}", err=True)
            raise typer.Exit(code=1)
        shutil.copytree(
            examples_dir,
            dest,
            dirs_exist_ok=True,
            ignore=shutil.ignore_patterns(".dot-apps-cache", "__pycache__", "*.pyc"),
        )
        typer.echo(f"Ejected Dot Apps showcase gallery -> {dest}")
        typer.echo(f"  Run: dot-app dev {eject} --open")
        return

    import uvicorn
    from dot_apps.auth import AuthConfig
    from dot_apps.connectors.malloy_executor import _locate_malloy_engine_script
    from dot_apps.runtime import AppRuntimeEngine
    from dot_apps.server import create_app

    chosen_port = _pick_available_port(host, port)
    malloy_ready = bool(shutil.which("node") and _locate_malloy_engine_script())
    landing_path = "" if malloy_ready else "/app/02_sql_duckdb_analytics"
    extra_note = (
        None
        if malloy_ready
        else "Node/malloy-engine not detected — opening DuckDB SQL Explorer first (install Node 20+ for Malloy)."
    )

    with tempfile.TemporaryDirectory(prefix="dot-apps-hello-") as tmp_cache:
        engine = AppRuntimeEngine(
            examples_dir,
            cache_dir=Path(tmp_cache),
            python_sandbox="subprocess",
            dev_mode=True,
        )
        apps = engine.list_apps()
        display_host = "127.0.0.1" if host in {"0.0.0.0", "::"} else host
        local_url = f"http://{display_host}:{chosen_port}{landing_path}"
        _print_server_banner(
            mode_label="hello",
            local_url=local_url,
            host=host,
            port=chosen_port,
            workspace=examples_dir,
            app_count=len(apps),
            python_sandbox="subprocess",
            dev_mode=True,
            extra_note=extra_note,
        )
        if not no_open:
            def _open_when_ready() -> None:
                if _wait_for_healthz(f"http://{display_host}:{chosen_port}/healthz", timeout_s=8.0):
                    webbrowser.open(local_url)

            threading.Thread(target=_open_when_ready, daemon=True).start()

        app = create_app(engine, auth_config=AuthConfig.from_env("none"), dot_url=dot_url)
        uvicorn.run(
            app,
            host=host,
            port=chosen_port,
            log_level="info" if verbose else "warning",
            access_log=verbose,
        )


@cli.command("dev")
def cmd_dev(
    path: Path = typer.Argument(Path("."), help="Directory of .app files or a single .app file"),
    host: str = typer.Option("127.0.0.1", help="Bind host"),
    port: int = typer.Option(8501, help="Bind port"),
    connections: Optional[Path] = typer.Option(None, "--connections", "-c", help="Path to connections.yaml"),
    python_sandbox: str = typer.Option("subprocess", help="Python execution mode: subprocess | bwrap | disabled"),
    no_python: bool = typer.Option(False, "--no-python", help="Disable <query type='python'> execution"),
    python_env: list[str] = typer.Option(
        [],
        "--python-env",
        help="Allowlist an environment variable to pass into <query type='python'> (repeatable)",
    ),
    dot_url: Optional[str] = typer.Option(None, "--dot-url", help="Optional Dot Cloud URL for 'Ask Dot' handoff"),
    open_browser: bool = typer.Option(False, "--open", help="Open the app in your default browser once ready"),
    verbose: bool = typer.Option(False, "--verbose", "-v", help="Show full Uvicorn request logs"),
) -> None:
    """Run local dev server with instant file-watch hot reload and inline error overlay."""
    _require_existing_path(path)
    mode = _resolve_sandbox(python_sandbox, no_python)

    import uvicorn
    from dot_apps.auth import AuthConfig
    from dot_apps.runtime import AppRuntimeEngine
    from dot_apps.server import create_app

    engine = AppRuntimeEngine(
        path,
        connections_path=connections,
        python_sandbox=mode,  # type: ignore[arg-type]
        python_env_allowlist=tuple(python_env),
        dev_mode=True,
    )
    apps = engine.list_apps()
    display_host = "127.0.0.1" if host in {"0.0.0.0", "::"} else host
    local_url = f"http://{display_host}:{port}"
    _print_server_banner(
        mode_label="dev",
        local_url=local_url,
        host=host,
        port=port,
        workspace=path.resolve(),
        app_count=len(apps),
        python_sandbox=mode,
        dev_mode=True,
    )

    if open_browser:
        def _open_when_ready() -> None:
            if _wait_for_healthz(f"{local_url}/healthz", timeout_s=8.0):
                webbrowser.open(local_url)

        threading.Thread(target=_open_when_ready, daemon=True).start()

    app = create_app(engine, auth_config=AuthConfig.from_env("none"), dot_url=dot_url)
    uvicorn.run(
        app,
        host=host,
        port=port,
        log_level="info" if verbose else "warning",
        access_log=verbose,
    )


@cli.command("serve")
def cmd_serve(
    path: Path = typer.Argument(Path("."), help="Directory of .app files or a single .app file"),
    host: str = typer.Option("0.0.0.0", help="Bind host"),
    port: int = typer.Option(8501, help="Bind port"),
    connections: Optional[Path] = typer.Option(None, "--connections", "-c", help="Path to connections.yaml"),
    auth: Optional[str] = typer.Option(None, "--auth", envvar="DOT_APPS_AUTH", help="Auth mode: none | proxy | oidc"),
    python_sandbox: str = typer.Option(
        "subprocess",
        "--python-sandbox",
        envvar="DOT_APPS_PYTHON_SANDBOX",
        help="Python execution mode: subprocess | bwrap | disabled",
    ),
    no_python: bool = typer.Option(False, "--no-python", help="Disable <query type='python'> execution"),
    python_env: list[str] = typer.Option(
        [],
        "--python-env",
        help="Allowlist an environment variable to pass into <query type='python'> (repeatable)",
    ),
    cache_ttl: int = typer.Option(300, "--cache-ttl", help="Default query cache TTL in seconds"),
    dot_url: Optional[str] = typer.Option(None, "--dot-url", envvar="DOT_URL", help="Optional Dot Cloud URL for 'Ask Dot' handoff"),
) -> None:
    """Run production self-hosted server."""
    _require_existing_path(path)
    resolved_auth = (auth or os.environ.get("DOT_APPS_AUTH") or "none").strip().lower()
    if resolved_auth not in {"none", "proxy", "oidc"}:
        raise typer.BadParameter("auth must be one of: none, proxy, oidc")
    mode = _resolve_sandbox(python_sandbox, no_python)

    import uvicorn
    from dot_apps.auth import AuthConfig
    from dot_apps.runtime import AppRuntimeEngine
    from dot_apps.server import create_app

    engine = AppRuntimeEngine(
        path,
        connections_path=connections,
        python_sandbox=mode,  # type: ignore[arg-type]
        python_env_allowlist=tuple(python_env),
        default_ttl_s=cache_ttl,
        dev_mode=False,
    )
    apps = engine.list_apps()
    display_host = "127.0.0.1" if host in {"0.0.0.0", "::"} else host
    _print_server_banner(
        mode_label="serve",
        local_url=f"http://{display_host}:{port}",
        host=host,
        port=port,
        workspace=path.resolve(),
        app_count=len(apps),
        python_sandbox=mode,
        auth_mode=resolved_auth,
        dev_mode=False,
    )
    app = create_app(engine, auth_config=AuthConfig.from_env(resolved_auth), dot_url=dot_url)  # type: ignore[arg-type]
    uvicorn.run(app, host=host, port=port, log_level="info")


@cli.command("validate")
def cmd_validate(
    path: Path = typer.Argument(Path("."), help="Directory of .app files or a single .app file"),
    connections: Optional[Path] = typer.Option(None, "--connections", "-c", help="Path to connections.yaml"),
    no_explain: bool = typer.Option(False, "--no-explain", help="Skip SQL DESCRIBE / Malloy compile checks"),
    execute: bool = typer.Option(
        False,
        "--execute",
        "-x",
        help="Execute non-action queries (including Python) to catch runtime errors and validate Python output schemas",
    ),
    dot_cloud: bool = typer.Option(
        False,
        "--dot-cloud",
        help="Lint for Dot Cloud portability (flags standalone-only tags, 1-arg save_df, etc.)",
    ),
    as_json: bool = typer.Option(False, "--json", help="Emit machine-readable JSON output"),
    allow_empty: bool = typer.Option(False, "--allow-empty", help="Exit 0 when no .app files are found"),
    strict: bool = typer.Option(False, "--strict", help="Treat warnings as errors"),
    verbose: bool = typer.Option(False, "--verbose", "-v", help="Show debug/info logs during validation"),
) -> None:
    """Validate .app syntax, bindings, SQL schemas, Malloy compile, lockfiles, and Python AST for CI."""
    if not path.exists():
        msg = f"Path does not exist: {path}"
        if as_json:
            typer.echo(
                json.dumps(
                    {
                        "apps_checked": 0,
                        "ok": False,
                        "issues": [
                            {
                                "app_id": "",
                                "path": str(path),
                                "severity": "error",
                                "line": None,
                                "query": None,
                                "message": msg,
                            }
                        ],
                    },
                    indent=2,
                )
            )
        else:
            typer.echo(f"ERROR: {msg}", err=True)
        raise typer.Exit(code=1)

    from loguru import logger
    from dot_apps.connectors import close_sql_pools
    from dot_apps.runtime import AppRuntimeEngine

    if not verbose:
        logger.remove()
        logger.add(sys.stderr, level="WARNING")

    with tempfile.TemporaryDirectory(prefix="dot-apps-validate-") as tmp_cache:
        engine = AppRuntimeEngine(
            path,
            connections_path=connections,
            cache_dir=Path(tmp_cache),
            dev_mode=True,
        )
        try:
            apps = engine.list_apps()
            if not apps and not allow_empty:
                msg = f"No .app files found in {path.resolve()}"
                if as_json:
                    typer.echo(
                        json.dumps(
                            {
                                "apps_checked": 0,
                                "ok": False,
                                "issues": [
                                    {
                                        "app_id": "",
                                        "path": str(path),
                                        "severity": "error",
                                        "line": None,
                                        "query": None,
                                        "message": msg,
                                    }
                                ],
                            },
                            indent=2,
                        )
                    )
                else:
                    typer.echo(f"ERROR: {msg}", err=True)
                raise typer.Exit(code=1)

            issues = engine.validate_all(run_explain=not no_explain, execute=execute, dot_cloud=dot_cloud)
        finally:
            try:
                engine.malloy_engine.stop()
            except Exception:
                pass
            if execute:
                try:
                    from dot_apps.python_runner import shutdown_python_pool

                    shutdown_python_pool()
                except Exception:
                    pass
            try:
                close_sql_pools()
            except Exception:
                pass

    errors = [i for i in issues if i.severity == "error"]
    warnings = [i for i in issues if i.severity != "error"]
    failing = issues if strict else errors

    if as_json:
        typer.echo(
            json.dumps(
                {
                    "apps_checked": len(apps),
                    "ok": len(failing) == 0,
                    "error_count": len(errors),
                    "warning_count": len(warnings),
                    "issues": [
                        {
                            "app_id": i.app_id,
                            "path": i.path,
                            "severity": i.severity,
                            "code": i.code,
                            "line": i.line,
                            "query": i.query,
                            "message": i.message,
                            "suggestion": i.suggestion,
                            "fix": i.fix,
                        }
                        for i in issues
                    ],
                },
                indent=2,
            )
        )
    else:
        for i in issues:
            loc = f"{i.path}:{i.line}" if i.line else i.path
            q = f" ({i.query})" if i.query else ""
            prefix = f"[{i.code}]" if i.code else ("ERROR" if i.severity == "error" else "WARN")
            is_err = i.severity == "error" or strict
            typer.echo(f"{prefix} {loc}{q} — {i.message}", err=is_err)
            hint = i.fix or (f"Did you mean '{i.suggestion}'?" if i.suggestion else None)
            if hint:
                typer.echo(f"  Hint: {hint}", err=is_err)
        if not failing:
            suffix = f" ({len(warnings)} warning(s))" if warnings else ""
            typer.echo(f"OK: validated {len(apps)} app(s) with 0 errors{suffix}.")
        else:
            typer.echo(
                f"FAILED: {len(errors)} error(s), {len(warnings)} warning(s) across {len(apps)} app(s).",
                err=True,
            )
    if failing:
        raise typer.Exit(code=1)


@cli.command("export")
def cmd_export(
    app_file: Path = typer.Argument(..., help="Path to a .app file"),
    output: Path = typer.Option(Path("export.pdf"), "--output", "-o", help="Output .html, .pdf, or .json path"),
    fmt: str = typer.Option("auto", "--format", help="Output format: auto | html | json | pdf"),
    connections: Optional[Path] = typer.Option(None, "--connections", "-c", help="Path to connections.yaml"),
    filters: list[str] = typer.Option([], "--filter", "-f", help="Filter override as key=value"),
    allow_partial: bool = typer.Option(False, "--allow-partial", help="Still succeed when one or more queries fail"),
) -> None:
    """Export an app snapshot as a self-contained static HTML report, JSON data, or headless PDF."""
    if not app_file.is_file() or app_file.suffix != ".app":
        typer.echo(f"ERROR: App file not found or not a .app file: {app_file}", err=True)
        raise typer.Exit(code=1)

    chosen_fmt = fmt.strip().lower()
    if chosen_fmt not in {"auto", "html", "json", "pdf"}:
        raise typer.BadParameter("format must be one of: auto, html, json, pdf")
    if chosen_fmt == "auto":
        ext = output.suffix.lower()
        if ext in {".html", ".htm"}:
            chosen_fmt = "html"
        elif ext == ".json":
            chosen_fmt = "json"
        else:
            chosen_fmt = "pdf"

    param_values: dict[str, Any] = {}
    for spec in filters:
        if "=" not in spec:
            raise typer.BadParameter(f"Invalid --filter '{spec}'; expected key=value")
        k, v = spec.split("=", 1)
        key, val = k.strip(), v.strip()
        if key in param_values:
            existing = param_values[key]
            param_values[key] = [*existing, val] if isinstance(existing, list) else [existing, val]
        else:
            param_values[key] = val

    from dot_apps.connectors import close_sql_pools
    from dot_apps.export import build_static_html
    from dot_apps.python_runner import shutdown_python_pool
    from dot_apps.runtime import AppRuntimeEngine

    with tempfile.TemporaryDirectory(prefix="dot-apps-export-") as tmp_cache:
        engine = AppRuntimeEngine(
            app_file,
            connections_path=connections,
            cache_dir=Path(tmp_cache),
            dev_mode=False,
        )
        try:
            app_id = app_file.stem
            loaded = engine.load_app(app_id)
            datasets: dict[str, Any] = {}
            artifacts: dict[str, Any] = {}
            for ev in engine.stream_app_runtime(app_id, param_values=param_values, refresh=True, loaded=loaded):
                if ev["type"] == "dataset":
                    datasets[ev["query_name"]] = ev["dataset"]
                elif ev["type"] == "artifact":
                    artifacts[ev["card_id"]] = ev["artifact"]

            failed = [name for name, ds in datasets.items() if ds.get("status") == "failed"]
            if failed and not allow_partial:
                for name in failed:
                    typer.echo(f"ERROR [{name}]: {datasets[name].get('error') or 'Query failed'}", err=True)
                raise typer.Exit(code=1)

            output.parent.mkdir(parents=True, exist_ok=True)
            if chosen_fmt == "json":
                output.write_text(
                    json.dumps(
                        {
                            "id": app_id,
                            "title": loaded.entry.title,
                            "params": param_values,
                            "datasets": datasets,
                            "artifacts": artifacts,
                        },
                        indent=2,
                        allow_nan=False,
                    ),
                    encoding="utf-8",
                )
                typer.echo(f"Exported JSON snapshot -> {output}")
                return

            if chosen_fmt == "html":
                html_doc = build_static_html(
                    loaded,
                    datasets=datasets,
                    artifacts=artifacts,
                    param_values=param_values,
                )
                output.write_text(html_doc, encoding="utf-8")
                typer.echo(f"Exported standalone HTML report -> {output}")
                return

            # PDF export via Playwright if installed
            try:
                from playwright.sync_api import sync_playwright
            except ImportError:
                typer.echo(
                    "PDF export requires Playwright (`pip install playwright && playwright install chromium`). "
                    "Use `-o report.html` for standalone HTML export or `-o snapshot.json` for JSON export.",
                    err=True,
                )
                raise typer.Exit(code=1)

            import uvicorn
            from urllib.parse import urlencode
            from dot_apps.connectors.malloy_executor import _find_free_port
            from dot_apps.server import create_app

            port = _find_free_port()
            app = create_app(engine)
            config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error")
            server = uvicorn.Server(config)
            t = threading.Thread(target=server.run, daemon=True)
            t.start()
            if not _wait_for_healthz(f"http://127.0.0.1:{port}/healthz", timeout_s=8.0):
                server.should_exit = True
                typer.echo("ERROR: Local export server failed to start.", err=True)
                raise typer.Exit(code=1)
            try:
                qs = f"?{urlencode(param_values, doseq=True)}" if param_values else ""
                url = f"http://127.0.0.1:{port}/app/{app_id}{qs}"
                with sync_playwright() as p:
                    browser = p.chromium.launch()
                    page = browser.new_page(viewport={"width": 1280, "height": 900})
                    page.goto(url, wait_until="networkidle", timeout=30000)
                    page.wait_for_timeout(1000)
                    page.pdf(path=str(output), format="A4", print_background=True)
                    browser.close()
                typer.echo(f"Exported PDF -> {output}")
            finally:
                server.should_exit = True
        finally:
            try:
                engine.malloy_engine.stop()
            except Exception:
                pass
            try:
                shutdown_python_pool()
            except Exception:
                pass
            try:
                close_sql_pools()
            except Exception:
                pass


_STARTER_CSV = """order_month,region,category,revenue,orders
2025-01-01,North America,Enterprise,142000,28
2025-01-01,Europe,Enterprise,98500,21
2025-01-01,North America,Self-Serve,64000,95
2025-01-01,Europe,Self-Serve,41200,64
2025-02-01,North America,Enterprise,158000,31
2025-02-01,Europe,Enterprise,109400,24
2025-02-01,North America,Self-Serve,71500,108
2025-02-01,Europe,Self-Serve,46800,72
2025-03-01,North America,Enterprise,176500,35
2025-03-01,Europe,Enterprise,121000,27
2025-03-01,North America,Self-Serve,79200,119
2025-03-01,Europe,Self-Serve,53100,81
"""

_STARTER_SQL_APP = """<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Revenue Overview</title>
  <meta name="connection" content="duckdb" />
  <theme color="blue" />

  <filter name="region" type="select" label="Region" options="North America, Europe" />
  <filter name="scale" type="segmented" scope="view" label="Scale" options="linear, log" default="linear" />

  <query name="summary" type="raw-sql">
    SELECT
      SUM(revenue) AS total_revenue,
      SUM(orders) AS total_orders,
      ROUND(SUM(revenue) / NULLIF(SUM(orders), 0), 2) AS avg_order_value
    FROM read_csv_auto('data/sample.csv')
    WHERE ($region IS NULL OR region = $region)
  </query>

  <query name="monthly_trend" type="raw-sql">
    SELECT
      strftime(order_month, '%Y-%m') AS month,
      category,
      SUM(revenue) AS revenue,
      SUM(orders) AS orders
    FROM read_csv_auto('data/sample.csv')
    WHERE ($region IS NULL OR region = $region)
    GROUP BY 1, 2
    ORDER BY 1, 2
  </query>

  <query name="breakdown" type="raw-sql">
    SELECT region, category, SUM(revenue) AS revenue, SUM(orders) AS orders
    FROM read_csv_auto('data/sample.csv')
    WHERE ($region IS NULL OR region = $region)
    GROUP BY 1, 2
    ORDER BY revenue DESC
  </query>
</head>
<body>
  <header>
    <h1>Revenue Overview</h1>
    <p class="subtitle">Starter Dot App powered by DuckDB &amp; native components</p>
  </header>

  <filter-bar />

  <kpis source="summary">
    <kpi col="total_revenue" title="Total Revenue" fmt="currency" currency="USD" />
    <kpi col="total_orders" title="Orders" fmt="integer" />
    <kpi col="avg_order_value" title="Avg Order Value" fmt="currency" currency="USD" />
  </kpis>

  <grid cols="2">
    <chart
      source="monthly_trend"
      type="area"
      title="Monthly Revenue by Category"
      x="month"
      y="revenue"
      series="category"
      stacked="true"
      fmt="currency"
      currency="USD"
      view-scale="scale"
    />
    <data-table source="breakdown" title="Regional Breakdown" group-by="region,category">
      <column col="revenue" label="Revenue" fmt="currency" bar="true" />
      <column col="orders" label="Orders" fmt="integer" />
    </data-table>
  </grid>
</body>
</html>
"""

_STARTER_MALLOY_MODEL = """source: sample_orders is duckdb.table('../data/sample.csv') extend {
  measure:
    total_revenue is revenue.sum()
    total_orders is orders.sum()
    avg_order_value is total_revenue / nullif(total_orders, 0)
}
"""

_STARTER_MALLOY_APP = """<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Malloy Revenue Overview</title>
  <meta name="model" content="malloy/sample.malloy" />
  <theme color="blue" />

  <filter name="region" type="select" label="Region" options="North America, Europe" />

  <query name="summary" type="malloy">
    run: sample_orders -> {
      where: ($region is null or region ? $region)
      aggregate: total_revenue, total_orders, avg_order_value
    }
  </query>

  <query name="monthly_trend" type="malloy">
    run: sample_orders -> {
      where: ($region is null or region ? $region)
      group_by: order_month, category
      aggregate: total_revenue, total_orders
      order_by: order_month asc
    }
  </query>
</head>
<body>
  <header>
    <h1>Malloy Revenue Overview</h1>
    <p class="subtitle">Semantic-layer starter app backed by Malloy + DuckDB</p>
  </header>

  <filter-bar />

  <kpis source="summary">
    <kpi col="total_revenue" title="Total Revenue" fmt="currency" currency="USD" />
    <kpi col="total_orders" title="Orders" fmt="integer" />
    <kpi col="avg_order_value" title="Avg Order Value" fmt="currency" currency="USD" />
  </kpis>

  <chart
    source="monthly_trend"
    type="bar"
    title="Revenue by Month &amp; Category"
    x="order_month"
    y="total_revenue"
    series="category"
    mode="stacked"
    fmt="currency"
    currency="USD"
  />
</body>
</html>
"""


_STARTER_PYTHON_APP = """<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Interactive Growth Model</title>
  <theme color="#7C3AED" base="zinc" radius="0.6" space="3" card-style="bordered" />

  <filter name="starting_mrr" type="slider" label="Starting MRR ($k)" min="50" max="500" step="25" default="150" />
  <filter name="growth_pct" type="slider" label="Monthly Growth (%)" min="1" max="15" step="0.5" default="6" />
  <filter name="horizon" type="segmented" label="Horizon" options="12,24,36" default="24" />

  <query name="projection" type="python" uses="starting_mrr,growth_pct,horizon">
import pandas as pd
from dot import params, save_df

mrr = float(params.get("starting_mrr") or 150) * 1000.0
rate = float(params.get("growth_pct") or 6.0) / 100.0
months = int(float(params.get("horizon") or 24))

rows = []
for m in range(1, months + 1):
    mrr = mrr * (1.0 + rate)
    rows.append({"month": f"M{m:02d}", "mrr": round(mrr, 2), "arr": round(mrr * 12.0, 2)})
save_df(pd.DataFrame(rows))
  </query>

  <query name="summary" type="python" inputs="projection" uses="starting_mrr">
import pandas as pd
from dot import load_df, params, save_df

df = load_df("projection")
start_arr = float(params.get("starting_mrr") or 150) * 12000.0
end_arr = float(df["arr"].iloc[-1]) if len(df) else start_arr
save_df(pd.DataFrame([{
    "ending_arr": round(end_arr, 2),
    "ending_mrr": round(end_arr / 12.0, 2),
    "multiple": round(end_arr / start_arr, 2) if start_arr else 1.0,
}]))
  </query>
</head>
<body class="space-y-4 p-4">
  <header class="space-y-1">
    <h1 class="text-2xl font-semibold tracking-tight">Interactive Growth Model</h1>
    <p class="text-sm opacity-75">Starter Python app with live sliders and native BI components</p>
  </header>

  <filter-bar />

  <kpis source="summary">
    <kpi col="ending_arr" title="Ending ARR" fmt="currency" currency="USD" />
    <kpi col="ending_mrr" title="Ending MRR" fmt="currency" currency="USD" />
    <kpi col="multiple" title="Growth Multiple" fmt="decimal" suffix="×" />
  </kpis>

  <chart source="projection" type="area" title="Projected ARR" x="month" y="arr" fmt="currency" currency="USD" />
</body>
</html>
"""


def _resolve_bundled_skills() -> Path | None:
    pkg_dir = Path(__file__).resolve().parent
    bundled = pkg_dir / "_skills" / "dot-app"
    if bundled.is_dir() and (bundled / "SKILL.md").is_file():
        return bundled
    for parent in pkg_dir.parents:
        cand = parent / "skills" / "dot-app"
        if cand.is_dir() and (cand / "SKILL.md").is_file():
            return cand
    return None


def _install_skill_to(dest_dir: Path, *, force: bool = True) -> Path:
    src = _resolve_bundled_skills()
    if src is None:
        typer.echo("ERROR: Bundled dot-app skill files not found in this installation.", err=True)
        raise typer.Exit(code=1)
    dest_dir.parent.mkdir(parents=True, exist_ok=True)
    if dest_dir.exists() and not force:
        return dest_dir
    shutil.copytree(src, dest_dir, dirs_exist_ok=True)
    return dest_dir


@cli.command("skills")
def cmd_skills(
    directory: Path = typer.Argument(Path("."), help="Project directory to install the dot-app coding-agent skill into"),
    claude: bool = typer.Option(False, "--claude", help="Also install into .claude/skills/dot-app"),
) -> None:
    """Install the dot-app coding-agent skill into `.agents/skills/dot-app/` (for Claude Code, Codex, Cursor, Antigravity)."""
    target_root = directory.resolve()
    agents_dest = _install_skill_to(target_root / ".agents" / "skills" / "dot-app")
    typer.echo(f"Installed dot-app skill (v{__version__}) -> {agents_dest}")
    if claude:
        claude_dest = _install_skill_to(target_root / ".claude" / "skills" / "dot-app")
        typer.echo(f"Installed dot-app skill (v{__version__}) -> {claude_dest}")
    typer.echo("Your coding agent will now auto-discover `.app` authoring, Malloy, Python, and validation conventions.")


@cli.command("run")
def cmd_run(
    app_file: Path = typer.Argument(..., help="Path to a .app file"),
    query: Optional[str] = typer.Option(None, "--query", "-q", help="Run only one named query (including on-demand/action queries)"),
    filters: list[str] = typer.Option([], "--filter", "-f", help="Filter override as key=value (repeatable)"),
    connections: Optional[Path] = typer.Option(None, "--connections", "-c", help="Path to connections.yaml"),
    rows: int = typer.Option(5, "--rows", "-n", help="Preview rows per dataset in terminal output"),
    as_json: bool = typer.Option(False, "--json", help="Emit structured JSON for coding agents & CI"),
) -> None:
    """Execute an app or single named query from the terminal and inspect schemas, rows, timings, and errors."""
    if not app_file.is_file() or app_file.suffix != ".app":
        typer.echo(f"ERROR: App file not found or not a .app file: {app_file}", err=True)
        raise typer.Exit(code=1)

    param_values: dict[str, Any] = {}
    for spec in filters:
        if "=" not in spec:
            raise typer.BadParameter(f"Invalid --filter '{spec}'; expected key=value")
        k, v = spec.split("=", 1)
        key, val = k.strip(), v.strip()
        if key in param_values:
            existing = param_values[key]
            param_values[key] = [*existing, val] if isinstance(existing, list) else [existing, val]
        else:
            param_values[key] = val

    from loguru import logger
    from dot_apps.connectors import close_sql_pools
    from dot_apps.python_runner import shutdown_python_pool
    from dot_apps.runtime import AppRuntimeEngine

    logger.remove()
    logger.add(sys.stderr, level="WARNING")

    with tempfile.TemporaryDirectory(prefix="dot-apps-run-") as tmp_cache:
        engine = AppRuntimeEngine(app_file, connections_path=connections, cache_dir=Path(tmp_cache), dev_mode=True)
        try:
            app_id = app_file.stem
            loaded = engine.load_app(app_id)
            datasets: dict[str, Any] = {}
            if query:
                try:
                    ds, _arts = engine.execute_named_query(app_id, query, param_values=param_values, refresh=True)
                    datasets[query] = ds.model_dump(mode="json")
                except KeyError as exc:
                    msg = exc.args[0] if exc.args else str(exc)
                    typer.echo(f"ERROR: {msg}", err=True)
                    raise typer.Exit(code=1)
            else:
                for ev in engine.stream_app_runtime(app_id, param_values=param_values, refresh=True, loaded=loaded):
                    if ev["type"] == "dataset":
                        datasets[ev["query_name"]] = ev["dataset"]
        finally:
            try:
                engine.malloy_engine.stop()
            except Exception:
                pass
            try:
                shutdown_python_pool()
            except Exception:
                pass
            try:
                close_sql_pools()
            except Exception:
                pass

    failed = [name for name, ds in datasets.items() if ds.get("status") == "failed"]
    if as_json:
        trimmed = {}
        for name, ds in datasets.items():
            d_copy = dict(ds)
            if isinstance(d_copy.get("rows"), list) and rows >= 0:
                d_copy["preview_rows"] = d_copy["rows"][:rows]
                if not query:
                    d_copy.pop("rows", None)
            trimmed[name] = d_copy
        typer.echo(
            json.dumps(
                {
                    "app": app_file.name,
                    "title": loaded.entry.title,
                    "params": param_values,
                    "ok": len(failed) == 0,
                    "datasets": trimmed,
                },
                indent=2,
                allow_nan=False,
            )
        )
    else:
        typer.echo(f"{loaded.entry.title} ({app_file.name}) · {len(datasets)} query(s)")
        for name, ds in datasets.items():
            status = ds.get("status")
            ms = ds.get("execution_time_ms")
            lang = ds.get("query_language") or "data"
            badge = "OK" if status == "completed" else "FAIL"
            cols = [f"{c['name']}:{c['type']}" for c in (ds.get("columns") or [])]
            typer.echo(f"\n[{badge}] {name} ({lang} · {ms}ms · {ds.get('row_count', 0)} rows)")
            if cols:
                typer.echo(f"  columns: {', '.join(cols)}")
            if ds.get("message"):
                typer.echo(f"  message: {ds['message']}")
            if ds.get("stdout"):
                typer.echo(f"  stdout:\n    " + "\n    ".join(str(ds["stdout"]).strip().splitlines()))
            if status == "failed":
                typer.echo(f"  error: {ds.get('error')}", err=True)
            elif rows > 0 and ds.get("rows"):
                for rec in ds["rows"][:rows]:
                    typer.echo(f"  {json.dumps(rec, default=str)}")
                if len(ds["rows"]) > rows:
                    typer.echo(f"  ... (+{len(ds['rows']) - rows} more rows)")

    if failed:
        raise typer.Exit(code=1)


lock_cli = typer.Typer(help="Inspect, re-bless, or eject `.app.lock` compiled query lockfiles.")
cli.add_typer(lock_cli, name="lock")


@lock_cli.command("status")
def cmd_lock_status(
    path: Path = typer.Argument(Path("."), help="Directory of .app files or a single .app file"),
    as_json: bool = typer.Option(False, "--json", help="Emit JSON lock status report"),
) -> None:
    """Show lockfile verification and staleness status for request-form queries."""
    _require_existing_path(path)
    from dot_apps.lock import inspect_lock_entry, load_app_lock_detailed
    from dot_apps.parser import parse_dot_html
    from dot_apps.runtime.engine import discover_apps

    entries = discover_apps(path)
    report: list[dict[str, Any]] = []
    has_issues = False
    for entry in entries:
        src = entry.path.read_text(encoding="utf-8")
        doc, _ = parse_dot_html(src)
        req_queries = [q for q in doc.queries if q.kind in {"sql_request", "dbt_sl_request"}]
        if not req_queries:
            continue
        lock, lock_err = load_app_lock_detailed(entry.path)
        for q in req_queries:
            diag = inspect_lock_entry(entry.path.name, lock, lock_err, q, doc.config.params)
            if diag.severity != "ok":
                has_issues = True
            report.append({
                "app": entry.rel_path,
                "query": q.name,
                "status": diag.status,
                "severity": diag.severity,
                "message": diag.message,
            })

    if as_json:
        typer.echo(json.dumps({"ok": not has_issues, "entries": report}, indent=2))
    elif not report:
        typer.echo("No natural-language request queries found (all queries are literal SQL/Malloy/Python).")
    else:
        for item in report:
            tag = {"ok": "[OK]  ", "warning": "[WARN]", "error": "[FAIL]"}[item["severity"]]
            typer.echo(f"  {tag} {item['app']} [{item['query']}]: {item['status']} — {item['message']}")

    if has_issues:
        raise typer.Exit(code=1)


@lock_cli.command("bless")
def cmd_lock_bless(
    app_file: Path = typer.Argument(..., help="Path to a .app file whose sibling .app.lock was edited"),
    sync_request: bool = typer.Option(
        False,
        "--sync-request",
        help="Also sync the lockfile's stored `request` text to match the current .app query prose",
    ),
) -> None:
    """Recompute SHA-256 digests in `{app_file}.lock` after intentionally editing locked SQL/Malloy."""
    if not app_file.is_file() or app_file.suffix != ".app":
        typer.echo(f"ERROR: App file not found or not a .app file: {app_file}", err=True)
        raise typer.Exit(code=1)

    from dot_apps.lock import compute_entry_digest, load_app_lock_detailed, normalize_block, write_app_lock
    from dot_apps.parser import parse_dot_html

    lock, err = load_app_lock_detailed(app_file)
    if err:
        typer.echo(f"ERROR: {err}", err=True)
        raise typer.Exit(code=1)
    if lock is None:
        typer.echo(f"ERROR: No lockfile found at {app_file}.lock", err=True)
        raise typer.Exit(code=1)

    doc, _ = parse_dot_html(app_file.read_text(encoding="utf-8"))
    by_name = {q.name: q for q in doc.queries}
    updated = 0
    for entry in lock.queries:
        new_digest = compute_entry_digest(entry.compiled)
        if entry.digest != new_digest:
            entry.digest = new_digest
            entry.source = "human"
            updated += 1
        if sync_request and entry.name in by_name:
            req_text = normalize_block(by_name[entry.name].body)
            if req_text and entry.request != req_text:
                entry.request = req_text
                updated += 1

    lp = write_app_lock(app_file, lock)
    typer.echo(f"Blessed {lp.name} ({updated} entry change(s) written).")


@lock_cli.command("eject")
def cmd_lock_eject(
    app_file: Path = typer.Argument(..., help="Path to a locked .app file to convert to literal SQL/Malloy"),
    remove_lock: bool = typer.Option(False, "--remove-lock", help="Delete the sibling .app.lock file after ejecting"),
) -> None:
    """Convert a Dot Cloud locked NL `.app` file into a standalone literal `raw-sql` / `malloy` app."""
    if not app_file.is_file() or app_file.suffix != ".app":
        typer.echo(f"ERROR: App file not found or not a .app file: {app_file}", err=True)
        raise typer.Exit(code=1)

    from dot_apps.lock import eject_locked_queries_to_source, load_app_lock_detailed, lock_path_for

    lock, err = load_app_lock_detailed(app_file)
    if err:
        typer.echo(f"ERROR: {err}", err=True)
        raise typer.Exit(code=1)
    if lock is None:
        typer.echo(f"ERROR: No lockfile found at {app_file}.lock", err=True)
        raise typer.Exit(code=1)

    src = app_file.read_text(encoding="utf-8")
    new_src, ejected = eject_locked_queries_to_source(src, lock)
    if not ejected:
        typer.echo("No lockfile-backed queries were found to eject.")
        return

    app_file.write_text(new_src, encoding="utf-8")
    if remove_lock:
        lock_path_for(app_file).unlink(missing_ok=True)
    typer.echo(f"Ejected {len(ejected)} locked query(s) ({', '.join(ejected)}) into literal SQL/Malloy in {app_file.name}.")


_CI_WORKFLOW_YML = """name: Validate Dot Apps

on:
  pull_request:
    paths:
      - "**/*.app"
      - "**/*.malloy"
      - "**/*.sql"
      - "**/*.py"
      - "**/connections.yaml"
  workflow_dispatch:

jobs:
  validate:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with:
          python-version: "3.12"
      - name: Install dot-apps
        run: pip install dot-apps
      - name: Validate .app files
        run: dot-app validate --strict .
"""


def _write_ci_workflow(target: Path, *, force: bool = False) -> tuple[Path, bool]:
    wf_path = target / ".github" / "workflows" / "dot-apps-validate.yml"
    if wf_path.exists() and not force:
        return wf_path, False
    wf_path.parent.mkdir(parents=True, exist_ok=True)
    wf_path.write_text(_CI_WORKFLOW_YML, encoding="utf-8")
    return wf_path, True


def _workspace_root_for(root: Path) -> Path:
    if not root.is_file():
        return root
    cur = root.parent
    while True:
        if (cur / "connections.yaml").is_file() or any(
            (cur / d).is_dir() for d in ("malloy", "models", "data", "queries")
        ) or (cur / ".git").exists():
            return cur
        if cur.parent == cur:
            break
        cur = cur.parent
    return root.parent


def _make_snippet(text: str, needle: str, radius: int = 55) -> str:
    flat = " ".join(text.split())
    idx = flat.lower().find(needle.lower())
    if idx < 0:
        return flat[: radius * 2]
    start = max(0, idx - radius)
    end = min(len(flat), idx + len(needle) + radius)
    prefix = "..." if start > 0 else ""
    suffix = "..." if end < len(flat) else ""
    return f"{prefix}{flat[start:end]}{suffix}"


@cli.command("impact")
def cmd_impact(
    field: str = typer.Argument(..., help="Column, metric, filter, or identifier to trace"),
    path: Path = typer.Argument(Path("."), help="Workspace directory or single .app file to scan"),
    as_json: bool = typer.Option(False, "--json", help="Emit machine-readable JSON output"),
) -> None:
    """Trace every reference to a column/metric/identifier across .app files, src= files, and .malloy models."""
    _require_existing_path(path)
    from dot_apps.parser import parse_dot_html
    from dot_apps.parser.app_table_spec import _column_defs, _levels, _sort_target, link_placeholders
    from dot_apps.runtime.engine import (
        _INTERP_WITH_FMT_RE,
        _collect_nodes,
        _is_ignored,
        discover_apps,
        resolve_query_src_path,
    )

    root = path.resolve()
    ws_root = _workspace_root_for(root)
    field_re = re.compile(rf"(?<![A-Za-z0-9_]){re.escape(field)}(?![A-Za-z0-9_])", re.IGNORECASE)
    field_lower = field.lower()

    def _matches_ident(val: str | None) -> bool:
        if not val:
            return False
        s = val.strip()
        return s.lower() == field_lower or bool(field_re.search(s))

    entries = discover_apps(root)
    grouped: list[dict[str, Any]] = []
    seen_malloy: set[Path] = set()
    referenced_malloy: list[Path] = []

    for entry in entries:
        matches: list[dict[str, Any]] = []
        src = entry.path.read_text(encoding="utf-8")
        doc, _ = parse_dot_html(src)

        if doc.default_model:
            for base in (entry.path.parent, ws_root):
                cand = (base / doc.default_model).resolve()
                if cand.is_file() and cand not in seen_malloy:
                    referenced_malloy.append(cand)
                    break

        # 1. Queries (inline bodies + external src= files)
        for q in doc.queries:
            if q.model:
                for base in (entry.path.parent, ws_root):
                    cand = (base / q.model).resolve()
                    if cand.is_file() and cand not in seen_malloy:
                        referenced_malloy.append(cand)
                        break
            if q.src:
                resolved_src, err = resolve_query_src_path(entry.path, ws_root, q.src)
                if resolved_src is not None and not err:
                    ext_text = resolved_src.read_text(encoding="utf-8")
                    for lineno, line in enumerate(ext_text.splitlines(), start=1):
                        if field_re.search(line):
                            matches.append(
                                {
                                    "location": "query",
                                    "target": q.name,
                                    "src": q.src,
                                    "line": lineno,
                                    "detail": line.strip()[:140],
                                }
                            )
            elif q.body:
                base_line = q.body_start_line or q.start_line or 1
                for idx, line in enumerate(q.body.splitlines()):
                    if field_re.search(line):
                        matches.append(
                            {
                                "location": "query",
                                "target": q.name,
                                "line": base_line + idx,
                                "detail": line.strip()[:140],
                            }
                        )
            for attr_name, attr_val in (
                ("lead-table", q.lead_table),
                ("source", q.source),
            ):
                if _matches_ident(attr_val):
                    matches.append(
                        {
                            "location": "query",
                            "target": q.name,
                            "line": q.start_line,
                            "detail": f'<query name="{q.name}" {attr_name}="{attr_val}">',
                        }
                    )
            for token in q.uses + q.skips:
                parts = [p.strip() for p in token.split(":")]
                if any(p.lower() == field_lower for p in parts):
                    matches.append(
                        {
                            "location": "query",
                            "target": q.name,
                            "line": q.start_line,
                            "detail": f'<query name="{q.name}" ... "{token}">',
                        }
                    )

        # 2. Filters
        for key, pdef in doc.config.params.items():
            matched_attrs: list[str] = []
            if (pdef.name or "").lower() == field_lower:
                matched_attrs.append("name")
            if _matches_ident(pdef.column):
                matched_attrs.append(f'column="{pdef.column}"')
            if _matches_ident(pdef.options_column):
                matched_attrs.append(f'options="{pdef.options_column}"')
            if _matches_ident(pdef.table):
                matched_attrs.append(f'table="{pdef.table}"')
            if _matches_ident(pdef.lead_table):
                matched_attrs.append(f'lead-table="{pdef.lead_table}"')
            if _matches_ident(pdef.source):
                matched_attrs.append(f'source="{pdef.source}"')
            if pdef.levels and any(lv.lower() == field_lower for lv in pdef.levels):
                matched_attrs.append(f'levels="{",".join(pdef.levels)}"')
            if matched_attrs:
                matches.append(
                    {
                        "location": "filter",
                        "target": key,
                        "line": None,
                        "detail": f'<filter name="{key}"> ({", ".join(matched_attrs)})',
                    }
                )

        # 3. Body nodes: charts, kpis, data-tables, inline citations
        for node in _collect_nodes(doc.body):
            if node.tag == "chart":
                src_attr = node.attrs.get("source", "")
                for attr in (
                    "x", "y", "series", "size", "value", "col", "delta-col",
                    "target", "path", "role", "facet", "lower", "upper",
                    "tooltip-extra", "click-filter", "source",
                ):
                    raw_val = (node.attrs.get(attr) or "").strip()
                    if not raw_val:
                        continue
                    tokens: list[str] = []
                    if attr in {"y", "path"}:
                        tokens = [t.strip() for t in raw_val.split(",") if t.strip()]
                    elif attr == "tooltip-extra":
                        tokens = [t.partition(":")[0].strip() for t in raw_val.split(",") if t.strip()]
                    elif attr == "click-filter":
                        tokens = [t.strip() for t in raw_val.split(":") if t.strip()]
                    else:
                        tokens = [raw_val]
                    if any(t.lower() == field_lower for t in tokens):
                        matches.append(
                            {
                                "location": "chart",
                                "target": attr,
                                "line": node.start_line,
                                "detail": f'<chart source="{src_attr}" {attr}="{raw_val}">',
                            }
                        )
            elif node.tag == "kpi":
                src_attr = node.attrs.get("source", "")
                for attr in (
                    "col", "delta-col", "target", "share-of",
                    "spark-x", "spark-y", "spark-col", "spark-compare", "source",
                ):
                    raw_val = (node.attrs.get(attr) or "").strip()
                    if raw_val and raw_val.lower() == field_lower:
                        matches.append(
                            {
                                "location": "kpi",
                                "target": attr,
                                "line": node.start_line,
                                "detail": f'<kpi source="{src_attr}" {attr}="{raw_val}">',
                            }
                        )
            elif node.tag == "data-table":
                src_attr = node.attrs.get("source", "")
                for attr in ("group-by", "pivot"):
                    for lvl_name, _ in _levels(node.attrs.get(attr)):
                        if lvl_name.lower() == field_lower:
                            matches.append(
                                {
                                    "location": "table",
                                    "target": attr,
                                    "line": node.start_line,
                                    "detail": f'<data-table source="{src_attr}" {attr}="{node.attrs.get(attr, "")}">',
                                }
                            )
                sort_target, _ = _sort_target(node.attrs.get("sort"))
                if sort_target and sort_target.lower() == field_lower:
                    matches.append(
                        {
                            "location": "table",
                            "target": "sort",
                            "line": node.start_line,
                            "detail": f'<data-table source="{src_attr}" sort="{node.attrs.get("sort", "")}">',
                        }
                    )
                cf = (node.attrs.get("click-filter") or "").strip()
                if cf and any(p.strip().lower() == field_lower for p in cf.split(":")):
                    matches.append(
                        {
                            "location": "table",
                            "target": "click-filter",
                            "line": node.start_line,
                            "detail": f'<data-table source="{src_attr}" click-filter="{cf}">',
                        }
                    )
                if src_attr.lower() == field_lower:
                    matches.append(
                        {
                            "location": "table",
                            "target": "source",
                            "line": node.start_line,
                            "detail": f'<data-table source="{src_attr}">',
                        }
                    )
                for cdef in _column_defs(node):
                    for cattr in ("col", "name"):
                        cval = (cdef.attrs.get(cattr) or "").strip()
                        if cval and cval.lower() == field_lower:
                            matches.append(
                                {
                                    "location": "table",
                                    "target": f"column.{cattr}",
                                    "line": cdef.start_line or node.start_line,
                                    "detail": f'<column {cattr}="{cval}">',
                                }
                            )
                    formula = cdef.attrs.get("formula") or ""
                    if formula and field_re.search(formula):
                        matches.append(
                            {
                                "location": "table",
                                "target": "column.formula",
                                "line": cdef.start_line or node.start_line,
                                "detail": f'<column formula="{formula}">',
                            }
                        )
                    if "link" in cdef.attrs:
                        try:
                            placeholders, _ = link_placeholders(cdef.attrs["link"])
                        except ValueError:
                            placeholders = []
                        if any(p.lower() == field_lower for p in placeholders):
                            matches.append(
                                {
                                    "location": "table",
                                    "target": "column.link",
                                    "line": cdef.start_line or node.start_line,
                                    "detail": f'<column link="{cdef.attrs["link"]}">',
                                }
                            )

            if node.text and "{{" in node.text:
                for m in _INTERP_WITH_FMT_RE.finditer(node.text):
                    qname, cname = m.group(1), m.group(2)
                    if qname.lower() == field_lower or cname.lower() == field_lower:
                        matches.append(
                            {
                                "location": "citation",
                                "target": f"{qname}.{cname}",
                                "line": node.start_line,
                                "detail": m.group(0),
                            }
                        )

        if matches:
            grouped.append(
                {
                    "path": entry.rel_path,
                    "app_id": entry.app_id,
                    "matches": matches,
                }
            )

    # 4. .malloy files in workspace
    malloy_files: list[Path] = []
    if root.is_dir():
        malloy_files = [fp for fp in sorted(root.rglob("*.malloy")) if not _is_ignored(fp)]
    else:
        malloy_files = referenced_malloy + [
            fp for fp in sorted(root.parent.glob("*.malloy")) if not _is_ignored(fp)
        ]

    for mfp in malloy_files:
        resolved_m = mfp.resolve()
        if resolved_m in seen_malloy or not resolved_m.is_file():
            continue
        seen_malloy.add(resolved_m)
        m_matches: list[dict[str, Any]] = []
        for lineno, line in enumerate(resolved_m.read_text(encoding="utf-8").splitlines(), start=1):
            if field_re.search(line):
                m_matches.append(
                    {
                        "location": "malloy",
                        "target": resolved_m.name,
                        "line": lineno,
                        "detail": line.strip()[:140],
                    }
                )
        if m_matches:
            rel_m = (
                resolved_m.relative_to(ws_root).as_posix()
                if resolved_m.is_relative_to(ws_root)
                else resolved_m.name
            )
            grouped.append(
                {
                    "path": rel_m,
                    "app_id": None,
                    "matches": m_matches,
                }
            )

    total = sum(len(g["matches"]) for g in grouped)
    if as_json:
        typer.echo(
            json.dumps(
                {
                    "field": field,
                    "total_matches": total,
                    "files": grouped,
                },
                indent=2,
            )
        )
        return

    if not grouped:
        typer.echo(f"No references to '{field}' found.")
        return

    typer.echo(f"Impact analysis for '{field}': {total} reference(s) across {len(grouped)} file(s)")
    for g in grouped:
        typer.echo(f"\n{g['path']}")
        for m in g["matches"]:
            line_str = f":{m['line']}" if m.get("line") else ""
            src_str = f" ({m['src']})" if m.get("src") else ""
            typer.echo(f"  [{m['location']}]{src_str}{line_str} {m['detail']}")


@cli.command("search")
def cmd_search(
    term: str = typer.Argument(..., help="Case-insensitive search term"),
    path: Path = typer.Argument(Path("."), help="Workspace directory or single .app file to search"),
    as_json: bool = typer.Option(False, "--json", help="Emit machine-readable JSON output"),
) -> None:
    """Search across app titles, filenames, headings/markdown, component titles, and query names/bodies."""
    _require_existing_path(path)
    from dot_apps.parser import parse_dot_html
    from dot_apps.runtime.engine import _collect_nodes, discover_apps, resolve_query_src_path

    root = path.resolve()
    ws_root = _workspace_root_for(root)
    needle = term.lower()
    entries = discover_apps(root)
    results: list[dict[str, Any]] = []

    for entry in entries:
        matches: list[dict[str, Any]] = []
        src = entry.path.read_text(encoding="utf-8")
        doc, _ = parse_dot_html(src)

        if needle in entry.rel_path.lower():
            matches.append({"field": "filename", "line": None, "snippet": entry.rel_path})
        if doc.title and needle in doc.title.lower():
            matches.append({"field": "title", "line": None, "snippet": doc.title})

        for node in _collect_nodes(doc.body):
            if node.tag in {"h1", "h2", "h3", "h4", "h5", "h6"}:
                text = node.text or " ".join(c.text or "" for c in node.children if c.text)
                if text and needle in text.lower():
                    matches.append(
                        {"field": "heading", "line": node.start_line, "snippet": _make_snippet(text, term)}
                    )
            elif node.tag == "md" and node.text:
                for idx, line in enumerate(node.text.splitlines()):
                    if needle in line.lower():
                        ln = (node.start_line + idx) if node.start_line else None
                        matches.append(
                            {"field": "markdown", "line": ln, "snippet": _make_snippet(line, term)}
                        )
            elif node.tag in {"chart", "kpi", "kpis", "data-table", "tab", "section"}:
                for attr in ("title", "subtitle", "label", "description"):
                    val = node.attrs.get(attr)
                    if val and needle in val.lower():
                        matches.append(
                            {
                                "field": "component",
                                "line": node.start_line,
                                "snippet": f'<{node.tag} {attr}="{val}">',
                            }
                        )
            elif node.text and node.tag not in {"script", "style"} and needle in node.text.lower():
                matches.append(
                    {"field": "text", "line": node.start_line, "snippet": _make_snippet(node.text, term)}
                )

        for q in doc.queries:
            if needle in q.name.lower():
                matches.append(
                    {"field": "query", "line": q.start_line, "snippet": f'<query name="{q.name}" type="{q.kind}">'}
                )
            body_text = q.body
            base_line = q.body_start_line or q.start_line or 1
            if q.src:
                resolved_src, err = resolve_query_src_path(entry.path, ws_root, q.src)
                if resolved_src is not None and not err:
                    body_text = resolved_src.read_text(encoding="utf-8")
                    base_line = 1
            if body_text and needle in body_text.lower():
                for idx, line in enumerate(body_text.splitlines()):
                    if needle in line.lower():
                        matches.append(
                            {
                                "field": "query",
                                "line": base_line + idx,
                                "snippet": f"[{q.name}] {_make_snippet(line, term)}",
                            }
                        )
                        break

        if matches:
            results.append(
                {
                    "app_id": entry.app_id,
                    "path": entry.rel_path,
                    "title": entry.title,
                    "matches": matches,
                }
            )

    total = sum(len(r["matches"]) for r in results)
    if as_json:
        typer.echo(
            json.dumps(
                {
                    "term": term,
                    "total_matches": total,
                    "results": results,
                },
                indent=2,
            )
        )
        return

    if not results:
        typer.echo(f"No matches for '{term}'.")
        return

    typer.echo(f"Search '{term}': {total} match(es) across {len(results)} app(s)")
    for r in results:
        typer.echo(f"\n{r['path']} — {r['title']}")
        for m in r["matches"]:
            line_str = f":{m['line']}" if m.get("line") else ""
            typer.echo(f"  [{m['field']}]{line_str} {m['snippet']}")


@cli.command("init")
def cmd_init(
    directory: Path = typer.Argument(
        Path("."),
        help="Target directory to scaffold a starter workspace (or 'ci' to create the GitHub Actions validation workflow)",
    ),
    target_dir: Optional[Path] = typer.Argument(
        None,
        help="Optional target directory when running `dot-app init ci [path]`",
    ),
    template: str = typer.Option("sql", "--template", "-t", help="Starter template: sql | malloy | python"),
    malloy: bool = typer.Option(False, "--malloy", help="Shortcut for --template malloy"),
    with_skill: bool = typer.Option(False, "--with-skill", help="Also install .agents/skills/dot-app/ for coding agents"),
    ci: bool = typer.Option(False, "--ci", help="Also create .github/workflows/dot-apps-validate.yml"),
    force: bool = typer.Option(False, "--force", help="Overwrite existing starter files"),
) -> None:
    """Scaffold a starter .app workspace (`connections.yaml`, sample CSV, starter app) or CI workflow (`init ci`)."""
    if str(directory).strip() == "ci":
        target = (target_dir or Path(".")).resolve()
        target.mkdir(parents=True, exist_ok=True)
        wf_path, wrote = _write_ci_workflow(target, force=force)
        rel = str(wf_path.relative_to(target))
        if wrote:
            typer.echo(f"Created GitHub Actions CI workflow -> {wf_path}")
            typer.echo(f"  + {rel}")
        else:
            typer.echo(f"  = {rel} (kept existing; pass --force to overwrite)")
        return

    chosen = "malloy" if malloy else template.strip().lower()
    if chosen not in {"sql", "malloy", "python"}:
        raise typer.BadParameter("template must be one of: sql, malloy, python")

    target = directory.resolve()
    target.mkdir(parents=True, exist_ok=True)
    (target / "data").mkdir(exist_ok=True)

    app_content = {
        "sql": _STARTER_SQL_APP,
        "malloy": _STARTER_MALLOY_APP,
        "python": _STARTER_PYTHON_APP,
    }[chosen]

    files: dict[Path, str] = {
        target / "connections.yaml": (
            "connections:\n"
            "  duckdb:\n"
            "    type: duckdb\n"
            "    path: \":memory:\"\n"
            "    default: true\n"
        ),
        target / "data" / "sample.csv": _STARTER_CSV,
        target / "01_overview.app": app_content,
    }
    if chosen == "malloy":
        (target / "malloy").mkdir(exist_ok=True)
        files[target / "malloy" / "sample.malloy"] = _STARTER_MALLOY_MODEL
        files[target / "malloy" / "malloy-config.json"] = (
            '{\n'
            '  "connections": {\n'
            '    "duckdb": {\n'
            '      "is": "duckdb",\n'
            '      "workingDirectory": "."\n'
            '    }\n'
            '  }\n'
            '}\n'
        )

    created: list[str] = []
    skipped: list[str] = []
    for fp, content in files.items():
        if fp.exists() and not force:
            skipped.append(str(fp.relative_to(target)))
            continue
        fp.write_text(content, encoding="utf-8")
        created.append(str(fp.relative_to(target)))

    if with_skill:
        skill_dest = _install_skill_to(target / ".agents" / "skills" / "dot-app", force=force)
        created.append(str(skill_dest.relative_to(target)))

    if ci:
        wf_path, wrote = _write_ci_workflow(target, force=force)
        rel_wf = str(wf_path.relative_to(target))
        if wrote:
            created.append(rel_wf)
        else:
            skipped.append(rel_wf)

    typer.echo(f"Initialized Dot Apps workspace in {target}")
    for rel in created:
        typer.echo(f"  + {rel}")
    for rel in skipped:
        typer.echo(f"  = {rel} (kept existing; pass --force to overwrite)")
    typer.echo("")
    typer.echo("Next steps:")
    typer.echo(f"  dot-app validate {directory}")
    typer.echo(f"  dot-app dev {directory} --open")


@cli.command("doctor")
def cmd_doctor(
    path: Path = typer.Argument(Path("."), help="Workspace directory to inspect"),
    connections: Optional[Path] = typer.Option(None, "--connections", "-c", help="Path to connections.yaml"),
    as_json: bool = typer.Option(False, "--json", help="Emit machine-readable JSON report"),
) -> None:
    """Check Python, Node, Malloy engine, sandbox tools, and database connections."""
    checks: list[dict[str, Any]] = []
    ok_overall = True

    def _record(name: str, status: str, detail: str) -> None:
        nonlocal ok_overall
        if status == "fail":
            ok_overall = False
        checks.append({"name": name, "status": status, "detail": detail})

    # 1. Python
    _record("python", "ok", f"{sys.version.split()[0]} ({sys.executable})")

    # 2. Node.js
    node_bin = shutil.which("node")
    if node_bin:
        try:
            proc = subprocess.run([node_bin, "--version"], capture_output=True, text=True, timeout=5)
            _record("node", "ok" if proc.returncode == 0 else "warn", (proc.stdout or proc.stderr).strip() or node_bin)
        except Exception as exc:
            _record("node", "warn", f"failed to invoke node: {exc}")
    else:
        _record("node", "warn", "node not found on PATH (required only for type='malloy' queries)")

    # 3. Malloy engine package
    from dot_apps.connectors.malloy_executor import _locate_malloy_engine_script

    eng_script = _locate_malloy_engine_script()
    if eng_script and eng_script.is_file():
        eng_dir = eng_script.parent.parent
        has_deps = (eng_dir / "node_modules").is_dir()
        _record(
            "malloy-engine",
            "ok" if has_deps else "warn",
            f"{eng_dir}" if has_deps else f"{eng_dir} (run `npm install` inside packages/malloy-engine)",
        )
    else:
        _record("malloy-engine", "warn", "bundled malloy-engine not found (set MALLOY_ENGINE_URL to use external service)")

    # 4. Optional tools: bwrap, Playwright
    bwrap_bin = shutil.which("bwrap")
    _record(
        "bwrap",
        "ok" if bwrap_bin else "info",
        bwrap_bin if bwrap_bin else "not installed (optional; Linux-only for --python-sandbox=bwrap)",
    )
    try:
        import playwright  # noqa: F401

        _record("playwright", "ok", "installed (PDF export available)")
    except ImportError:
        _record("playwright", "info", "not installed (optional; needed only for PDF export)")

    # 5. Workspace & connections
    if not path.exists():
        _record("workspace", "fail", f"path does not exist: {path}")
    else:
        from dot_apps.connectors import ConnectionsRegistry, close_sql_pools, execute_sql

        base_dir = path.resolve().parent if path.resolve().is_file() else path.resolve()
        try:
            registry = ConnectionsRegistry.load(base_dir, config_path=connections)
            _record("connections.yaml", "ok", f"{len(registry.connections)} connection(s) loaded")
            try:
                from dot_apps.connectors.malloy_executor import _MALLOY_ENV_SECRET_RE

                for cname, cfg in registry.connections.items():
                    if cfg.type == "malloy":
                        mdir = registry.resolve_path(cfg.model_dir) if cfg.model_dir else base_dir
                        cfg_file = mdir / (cfg.config_file or "malloy-config.json")
                        dot_cloud_proj = mdir / "project.json"
                        if cfg_file.is_file():
                            try:
                                raw_cfg = cfg_file.read_text(encoding="utf-8")
                                json.loads(raw_cfg)
                                env_vars = sorted(set(_MALLOY_ENV_SECRET_RE.findall(raw_cfg)))
                                missing_vars = [v for v in env_vars if v not in (cfg.secrets or {}) and not os.environ.get(v)]
                                if missing_vars:
                                    _record(
                                        f"conn:{cname}",
                                        "warn",
                                        f"malloy ({cfg_file.name} valid, missing env var(s): {', '.join(missing_vars)})",
                                    )
                                else:
                                    _record(f"conn:{cname}", "ok", f"malloy ({cfg_file.relative_to(registry.config_dir)})")
                            except Exception as exc:
                                _record(f"conn:{cname}", "fail", f"invalid {cfg_file.name}: {exc}")
                        elif dot_cloud_proj.is_file():
                            _record(
                                f"conn:{cname}",
                                "warn",
                                "Dot Cloud managed Malloy project.json detected — add malloy-config.json for standalone execution",
                            )
                        else:
                            _record(f"conn:{cname}", "ok", f"malloy ({cfg.model_dir or 'workspace'}, implicit DuckDB)")
                        continue
                    try:
                        execute_sql(cfg, "SELECT 1 AS ok", registry, working_dir=base_dir, workspace_root=registry.config_dir)
                        _record(f"conn:{cname}", "ok", f"{cfg.type} connected")
                    except Exception as exc:
                        _record(f"conn:{cname}", "fail", registry.redact_secrets(str(exc), conn=cfg))
            finally:
                close_sql_pools()
        except Exception as exc:
            _record("connections.yaml", "fail", str(exc))

    if as_json:
        typer.echo(json.dumps({"ok": ok_overall, "version": __version__, "checks": checks}, indent=2))
    else:
        typer.echo(f"dot-app doctor (v{__version__})")
        for c in checks:
            badge = {"ok": "[OK]  ", "warn": "[WARN]", "info": "[INFO]", "fail": "[FAIL]"}[c["status"]]
            typer.echo(f"  {badge} {c['name']}: {c['detail']}")

    if not ok_overall:
        raise typer.Exit(code=1)


def main() -> None:
    cli()


if __name__ == "__main__":
    main()
