"""CLI entrypoint for `dot-app` (`dev`, `serve`, `validate`, `export`, `init`, `doctor`)."""

from __future__ import annotations

import json
import os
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
    typer.echo(f"dot-app dev · {len(apps)} app(s) found in {path.resolve()}")
    typer.echo(f"  Local: {local_url}")

    if open_browser:
        def _open_when_ready() -> None:
            if _wait_for_healthz(f"{local_url}/healthz", timeout_s=8.0):
                webbrowser.open(local_url)

        threading.Thread(target=_open_when_ready, daemon=True).start()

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
    app = create_app(engine, auth_config=AuthConfig.from_env(resolved_auth), dot_url=dot_url)  # type: ignore[arg-type]
    uvicorn.run(app, host=host, port=port, log_level="info")


@cli.command("validate")
def cmd_validate(
    path: Path = typer.Argument(Path("."), help="Directory of .app files or a single .app file"),
    connections: Optional[Path] = typer.Option(None, "--connections", "-c", help="Path to connections.yaml"),
    no_explain: bool = typer.Option(False, "--no-explain", help="Skip SQL DESCRIBE / Malloy compile checks"),
    as_json: bool = typer.Option(False, "--json", help="Emit machine-readable JSON output"),
    allow_empty: bool = typer.Option(False, "--allow-empty", help="Exit 0 when no .app files are found"),
    strict: bool = typer.Option(False, "--strict", help="Treat warnings as errors"),
    verbose: bool = typer.Option(False, "--verbose", "-v", help="Show debug/info logs during validation"),
) -> None:
    """Validate .app syntax, bindings, SQL schemas, Malloy compile, and Python AST for CI."""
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

            issues = engine.validate_all(run_explain=not no_explain)
        finally:
            try:
                engine.malloy_engine.stop()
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
        for i in issues:
            loc = f"{i.path}:{i.line}" if i.line else i.path
            q = f" [{i.query}]" if i.query else ""
            tag = "ERROR" if i.severity == "error" else "WARN"
            typer.echo(f"{tag} {loc}{q}: {i.message}", err=(i.severity == "error" or strict))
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
    output: Path = typer.Option(Path("export.pdf"), "--output", "-o", help="Output .pdf or .json path"),
    connections: Optional[Path] = typer.Option(None, "--connections", "-c", help="Path to connections.yaml"),
    filters: list[str] = typer.Option([], "--filter", "-f", help="Filter override as key=value"),
    allow_partial: bool = typer.Option(False, "--allow-partial", help="Still succeed when one or more queries fail"),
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

    from dot_apps.connectors import close_sql_pools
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
                from playwright.sync_api import sync_playwright
            except ImportError:
                typer.echo(
                    "PDF export requires Playwright (`pip install playwright && playwright install chromium`). "
                    "Use `-o snapshot.json` for JSON export.",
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


@cli.command("init")
def cmd_init(
    directory: Path = typer.Argument(Path("."), help="Target directory to scaffold a starter dot-apps workspace"),
    malloy: bool = typer.Option(False, "--malloy", help="Include a starter Malloy semantic model & app"),
    force: bool = typer.Option(False, "--force", help="Overwrite existing starter files"),
) -> None:
    """Scaffold a starter .app workspace (`connections.yaml`, sample CSV, and starter app)."""
    target = directory.resolve()
    target.mkdir(parents=True, exist_ok=True)
    (target / "data").mkdir(exist_ok=True)

    files: dict[Path, str] = {
        target / "connections.yaml": (
            "connections:\n"
            "  duckdb:\n"
            "    type: duckdb\n"
            "    path: \":memory:\"\n"
            "    default: true\n"
        ),
        target / "data" / "sample.csv": _STARTER_CSV,
        target / "01_overview.app": _STARTER_MALLOY_APP if malloy else _STARTER_SQL_APP,
    }
    if malloy:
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
                for cname, cfg in registry.connections.items():
                    if cfg.type == "malloy":
                        _record(f"conn:{cname}", "ok", f"malloy ({cfg.model_dir or 'workspace'})")
                        continue
                    try:
                        execute_sql(cfg, "SELECT 1 AS ok", registry, working_dir=base_dir)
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
