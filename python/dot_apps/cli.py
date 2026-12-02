"""CLI entrypoint for `dot-app` (`dev`, `serve`, `validate`, `export`)."""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import Any, Optional

import typer
import uvicorn

from dot_apps.auth import AuthConfig
from dot_apps.python_runner import PythonSandboxMode
from dot_apps.runtime import AppRuntimeEngine
from dot_apps.server import create_app

cli = typer.Typer(
    name="dot-app",
    help="Open-source, self-hostable runtime for Dot .app interactive data applications.",
    no_args_is_help=True,
)


def _resolve_sandbox(python_sandbox: str, no_python: bool) -> PythonSandboxMode:
    if no_python:
        return "disabled"
    if python_sandbox not in {"subprocess", "bwrap", "disabled"}:
        raise typer.BadParameter("python-sandbox must be one of: subprocess, bwrap, disabled")
    return python_sandbox  # type: ignore[return-value]


@cli.command("dev")
def cmd_dev(
    path: Path = typer.Argument(Path("."), help="Directory of .app files or a single .app file"),
    host: str = typer.Option("127.0.0.1", help="Bind host"),
    port: int = typer.Option(8501, help="Bind port"),
    connections: Optional[Path] = typer.Option(None, "--connections", "-c", help="Path to connections.yaml"),
    python_sandbox: str = typer.Option("subprocess", help="Python execution mode: subprocess | bwrap | disabled"),
    no_python: bool = typer.Option(False, "--no-python", help="Disable <query type='python'> execution"),
    dot_url: Optional[str] = typer.Option(None, "--dot-url", help="Optional Dot Cloud URL for 'Ask Dot' handoff"),
) -> None:
    """Run local dev server with instant file-watch hot reload and inline error overlay."""
    mode = _resolve_sandbox(python_sandbox, no_python)
    engine = AppRuntimeEngine(
        path,
        connections_path=connections,
        python_sandbox=mode,
        dev_mode=True,
    )
    apps = engine.list_apps()
    typer.echo(f"dot-app dev · {len(apps)} app(s) found in {path.resolve()}")
    typer.echo(f"  Local: http://{host}:{port}")
    app = create_app(engine, auth_config=AuthConfig.from_env("none"), dot_url=dot_url)
    uvicorn.run(app, host=host, port=port, log_level="info")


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
    cache_ttl: int = typer.Option(300, "--cache-ttl", help="Default query cache TTL in seconds"),
    dot_url: Optional[str] = typer.Option(None, "--dot-url", envvar="DOT_URL", help="Optional Dot Cloud URL for 'Ask Dot' handoff"),
) -> None:
    """Run production self-hosted server."""
    resolved_auth = (auth or os.environ.get("DOT_APPS_AUTH") or "none").strip().lower()
    if resolved_auth not in {"none", "proxy", "oidc"}:
        raise typer.BadParameter("auth must be one of: none, proxy, oidc")
    mode = _resolve_sandbox(python_sandbox, no_python)
    engine = AppRuntimeEngine(
        path,
        connections_path=connections,
        python_sandbox=mode,
        default_ttl_s=cache_ttl,
        dev_mode=False,
    )
    app = create_app(engine, auth_config=AuthConfig.from_env(resolved_auth), dot_url=dot_url)  # type: ignore[arg-type]
    uvicorn.run(app, host=host, port=port, log_level="info")


@cli.command("validate")
def cmd_validate(
    path: Path = typer.Argument(Path("."), help="Directory of .app files or a single .app file"),
    connections: Optional[Path] = typer.Option(None, "--connections", "-c", help="Path to connections.yaml"),
    no_explain: bool = typer.Option(False, "--no-explain", help="Skip SQL EXPLAIN / Malloy compile checks"),
    as_json: bool = typer.Option(False, "--json", help="Emit machine-readable JSON output"),
) -> None:
    """Validate .app syntax, bindings, SQL EXPLAIN, Malloy compile, and Python AST for CI."""
    if not path.exists():
        msg = f"Path does not exist: {path}"
        if as_json:
            typer.echo(json.dumps({"apps_checked": 0, "ok": False, "issues": [{"app_id": "", "path": str(path), "severity": "error", "line": None, "query": None, "message": msg}]}, indent=2))
        else:
            typer.echo(f"ERROR: {msg}", err=True)
        raise typer.Exit(code=1)
    engine = AppRuntimeEngine(path, connections_path=connections, dev_mode=True)
    apps = engine.list_apps()
    issues = engine.validate_all(run_explain=not no_explain)
    if as_json:
        typer.echo(
            json.dumps(
                {
                    "apps_checked": len(apps),
                    "ok": len(issues) == 0,
                    "issues": [
                        {
                            "app_id": i.app_id,
                            "path": i.path,
                            "severity": i.severity,
                            "line": i.line,
                            "query": i.query,
                            "message": i.message,
                        }
                        for i in issues
                    ],
                },
                indent=2,
            )
        )
    else:
        if not issues:
            typer.echo(f"OK: validated {len(apps)} app(s) with 0 errors.")
        else:
            for i in issues:
                loc = f"{i.path}:{i.line}" if i.line else i.path
                q = f" [{i.query}]" if i.query else ""
                typer.echo(f"ERROR {loc}{q}: {i.message}", err=True)
            typer.echo(f"FAILED: {len(issues)} issue(s) across {len(apps)} app(s).", err=True)
    if issues:
        raise typer.Exit(code=1)


@cli.command("export")
def cmd_export(
    app_file: Path = typer.Argument(..., help="Path to a .app file"),
    output: Path = typer.Option(Path("export.pdf"), "--output", "-o", help="Output .pdf or .json path"),
    connections: Optional[Path] = typer.Option(None, "--connections", "-c", help="Path to connections.yaml"),
    filters: list[str] = typer.Option([], "--filter", "-f", help="Filter override as key=value"),
) -> None:
    """Export an app snapshot as JSON data or headless PDF (requires Playwright/Chromium for PDF)."""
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

    engine = AppRuntimeEngine(app_file, connections_path=connections, dev_mode=False)
    app_id = app_file.stem
    loaded = engine.load_app(app_id)
    datasets = {}
    artifacts = {}
    for ev in engine.stream_app_runtime(app_id, param_values=param_values, refresh=True):
        if ev["type"] == "dataset":
            datasets[ev["query_name"]] = ev["dataset"]
        elif ev["type"] == "artifact":
            artifacts[ev["card_id"]] = ev["artifact"]

    output.parent.mkdir(parents=True, exist_ok=True)
    if output.suffix.lower() == ".json":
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

    # PDF export via Playwright if installed
    try:
        import threading
        import time
        from playwright.sync_api import sync_playwright
    except ImportError:
        typer.echo(
            "PDF export requires Playwright (`pip install playwright && playwright install chromium`). "
            "Use `-o snapshot.json` for JSON export.",
            err=True,
        )
        raise typer.Exit(code=1)

    from dot_apps.connectors.malloy_executor import _find_free_port

    port = _find_free_port()
    app = create_app(engine)
    config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error")
    server = uvicorn.Server(config)
    t = threading.Thread(target=server.run, daemon=True)
    t.start()
    time.sleep(0.8)
    try:
        from urllib.parse import urlencode

        qs = f"?{urlencode(param_values)}" if param_values else ""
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


def main() -> None:
    cli()


if __name__ == "__main__":
    main()
