"""Iteration 4 tests: multi-app nested workspaces, lockfile maintenance/eject, validate --execute/--dot-cloud, dot-app run, dot-app skills, and doctor Malloy checks."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

from fastapi.testclient import TestClient

from dot_apps.auth import AuthConfig
from dot_apps.runtime import AppRuntimeEngine
from dot_apps.server import create_app

REPO_ROOT = Path(__file__).resolve().parents[1]
EXAMPLES_DIR = REPO_ROOT / "examples"
CLI_BIN = Path(sys.executable).parent / "dot-app"


def _run_cli(
    *args: str, cwd: Path | None = None, env: dict[str, str] | None = None
) -> subprocess.CompletedProcess[str]:
    merged = {**os.environ, **(env or {})}
    return subprocess.run(
        [str(CLI_BIN), *args],
        cwd=str(cwd or REPO_ROOT),
        env=merged,
        capture_output=True,
        text=True,
        timeout=60,
    )


def test_nested_multi_app_workspace_paths_assets_and_non_root_cwd(tmp_path: Path):
    ws = tmp_path / "ws"
    (ws / "apps" / "finance").mkdir(parents=True)
    (ws / "data").mkdir()
    (ws / "malloy").mkdir()
    (ws / "assets").mkdir()

    shutil.copy(EXAMPLES_DIR / "connections.yaml", ws / "connections.yaml")
    shutil.copy(EXAMPLES_DIR / "data" / "orders.csv", ws / "data" / "orders.csv")
    shutil.copy(EXAMPLES_DIR / "data" / "warehouse.duckdb", ws / "data" / "warehouse.duckdb")
    shutil.copy(EXAMPLES_DIR / "malloy" / "sales.malloy", ws / "malloy" / "sales.malloy")
    shutil.copy(EXAMPLES_DIR / "malloy" / "malloy-config.json", ws / "malloy" / "malloy-config.json")
    (ws / "assets" / "logo.png").write_bytes(b"\x89PNG\r\n\x1a\n")

    nested_app = ws / "apps" / "finance" / "rev.app"
    nested_app.write_text(
        """<!doctype html>
<html>
<head>
  <title>Nested Finance</title>
  <meta name="model" content="malloy/sales.malloy" />
  <query name="sql_wh" type="raw-sql" connection="warehouse">SELECT COUNT(*) AS n FROM orders</query>
  <query name="sql_csv" type="raw-sql" connection="duckdb">SELECT COUNT(*) AS c FROM read_csv_auto('data/orders.csv')</query>
  <query name="mal_q" type="malloy">run: orders -> { aggregate: total_revenue }</query>
</head>
<body>
  <data-table source="sql_wh" />
  <data-table source="sql_csv" />
  <data-table source="mal_q" />
</body>
</html>
""",
        encoding="utf-8",
    )

    # Single-file validate & run from /tmp (non-root CWD!) on a 2-level-deep nested app
    r_val = _run_cli("validate", str(nested_app), cwd=Path("/tmp"))
    assert r_val.returncode == 0, r_val.stderr + r_val.stdout

    r_run = _run_cli("run", str(nested_app), "--json", cwd=Path("/tmp"))
    assert r_run.returncode == 0, r_run.stderr + r_run.stdout
    out = json.loads(r_run.stdout)
    assert out["ok"] is True
    assert out["datasets"]["sql_wh"]["status"] == "completed"
    assert out["datasets"]["sql_csv"]["status"] == "completed"
    assert out["datasets"]["mal_q"]["status"] == "completed"

    # Shared root assets/ AND Dot Cloud {stem}.assets/ both serve cleanly for nested apps
    (ws / "apps" / "finance" / "rev.assets").mkdir()
    (ws / "apps" / "finance" / "rev.assets" / "local.txt").write_text("hi", encoding="utf-8")
    engine = AppRuntimeEngine(ws, cache_dir=tmp_path / "cache", dev_mode=True)
    with TestClient(create_app(engine, auth_config=AuthConfig(mode="none"))) as client:
        r_root_asset = client.get("/api/apps/apps/finance/rev/assets/logo.png")
        assert r_root_asset.status_code == 200
        r_cloud_asset = client.get("/api/apps/apps/finance/rev/assets/local.txt")
        assert r_cloud_asset.status_code == 200
        assert r_cloud_asset.text == "hi"


def test_lockfile_staleness_bless_eject_and_cloud_connection_fallback(tmp_path: Path):
    ws = tmp_path / "lock_ws"
    ws.mkdir()
    shutil.copy(EXAMPLES_DIR / "connections.yaml", ws / "connections.yaml")
    shutil.copytree(EXAMPLES_DIR / "data", ws / "data")
    app_file = ws / "report.app"
    lock_file = ws / "report.app.lock"
    shutil.copy(EXAMPLES_DIR / "04_locked_dot_cloud.app", app_file)
    shutil.copy(EXAMPLES_DIR / "04_locked_dot_cloud.app.lock", lock_file)

    # 1. Valid lock passes status
    assert _run_cli("lock", "status", str(app_file)).returncode == 0

    # 2. Editing NL request prose triggers stale_request warning (fails --strict & lock status!)
    src = app_file.read_text(encoding="utf-8").replace(
        "Total revenue and won deals per region, highest revenue first.",
        "Monthly revenue by segment for 2026 only.",
    )
    app_file.write_text(src, encoding="utf-8")
    r_strict = _run_cli("validate", "--strict", str(app_file))
    assert r_strict.returncode == 1
    assert "stale" in (r_strict.stderr + r_strict.stdout).lower()
    assert _run_cli("lock", "status", str(app_file)).returncode == 1

    # 3. Cloud connection ID not in local connections.yaml falls back cleanly to default SQL connection
    lock_txt = lock_file.read_text(encoding="utf-8").replace("connection: warehouse", "connection: cloud_conn_xyz_999")
    lock_file.write_text(lock_txt, encoding="utf-8")
    r_run = _run_cli("run", str(app_file), "--json")
    assert r_run.returncode == 0, r_run.stderr + r_run.stdout

    # 4. Bless syncs request & updates digest cleanly
    r_bless = _run_cli("lock", "bless", str(app_file), "--sync-request")
    assert r_bless.returncode == 0, r_bless.stderr
    assert _run_cli("lock", "status", str(app_file)).returncode == 0

    # 5. Eject converts NL query to literal raw-sql and removes lockfile
    r_eject = _run_cli("lock", "eject", str(app_file), "--remove-lock")
    assert r_eject.returncode == 0, r_eject.stderr
    assert not lock_file.exists()
    ejected_src = app_file.read_text(encoding="utf-8")
    assert 'type="raw-sql"' in ejected_src
    assert "SELECT region" in ejected_src
    assert _run_cli("validate", "--strict", str(app_file)).returncode == 0


def test_validate_catches_actions_interpolations_execute_python_and_dot_cloud_lint(tmp_path: Path):
    app_file = tmp_path / "broken_py.app"
    app_file.write_text(
        """<!doctype html>
<html>
<head>
  <title>Broken Py</title>
  <meta name="connection" content="duckdb" />
  <query name="base" type="raw-sql">SELECT 10 AS actual_col</query>
  <query name="py_step" type="python" inputs="base">
from dot import load_df, save_df
df = load_df("base")
save_df(df.rename(columns={"actual_col": "renamed_col"}))
  </query>
</head>
<body>
  <p>Total: {{base.missing_interp_col}}</p>
  <button action="nonexistent_action">Run</button>
  <kpis source="py_step">
    <kpi col="still_old_col" title="Broken KPI" />
  </kpis>
</body>
</html>
""",
        encoding="utf-8",
    )
    # Standard validate catches missing interpolation col AND missing button action
    r_std = _run_cli("validate", str(app_file), "--json")
    assert r_std.returncode == 1
    data_std = json.loads(r_std.stdout)
    msgs_std = [i["message"] for i in data_std["issues"]]
    assert any("missing_interp_col" in m for m in msgs_std), msgs_std
    assert any("nonexistent_action" in m for m in msgs_std), msgs_std

    # --execute ALSO executes py_step and catches the renamed column 'still_old_col' on the Python output!
    r_exec = _run_cli("validate", "--execute", str(app_file), "--json")
    assert r_exec.returncode == 1
    data_exec = json.loads(r_exec.stdout)
    msgs_exec = [i["message"] for i in data_exec["issues"]]
    assert any("still_old_col" in m for m in msgs_exec), msgs_exec

    # --dot-cloud flags standalone-only <meta name="connection"> and 1-arg save_df(df)
    r_cloud = _run_cli("validate", "--dot-cloud", str(app_file), "--json")
    msgs_cloud = [i["message"] for i in json.loads(r_cloud.stdout)["issues"]]
    assert any("[dot-cloud]" in m and "connection" in m for m in msgs_cloud), msgs_cloud
    assert any("[dot-cloud]" in m and "save_df" in m for m in msgs_cloud), msgs_cloud


def test_dot_app_run_single_on_demand_and_action_queries():
    # Single on-demand query with --filter
    r1 = _run_cli(
        "run",
        str(EXAMPLES_DIR / "02_sql_duckdb_analytics.app"),
        "--query",
        "region_detail",
        "--filter",
        "region=EMEA",
        "--rows",
        "3",
        "--json",
    )
    assert r1.returncode == 0, r1.stderr
    p1 = json.loads(r1.stdout)
    assert p1["ok"] is True
    assert p1["datasets"]["region_detail"]["row_count"] > 0

    # Action query on App 3
    r2 = _run_cli(
        "run",
        str(EXAMPLES_DIR / "03_interactive_python_simulator.app"),
        "--query",
        "save_scenario",
        "--filter",
        "monthly_growth=10",
        "--json",
    )
    assert r2.returncode == 0, r2.stderr
    p2 = json.loads(r2.stdout)
    assert "Scenario snapshot captured (session preview):" in (p2["datasets"]["save_scenario"].get("message") or "")


def test_dot_app_skills_and_init_with_skill_and_doctor_malloy_secrets(tmp_path: Path):
    proj = tmp_path / "agent_proj"
    proj.mkdir()
    r_sk = _run_cli("skills", str(proj), "--claude")
    assert r_sk.returncode == 0, r_sk.stderr
    assert (proj / ".agents" / "skills" / "dot-app" / "SKILL.md").is_file()
    assert (proj / ".claude" / "skills" / "dot-app" / "SKILL.md").is_file()

    # init --with-skill
    ws2 = tmp_path / "init_sk"
    r_init = _run_cli("init", str(ws2), "--with-skill")
    assert r_init.returncode == 0, r_init.stderr
    assert (ws2 / ".agents" / "skills" / "dot-app" / "SKILL.md").is_file()

    # doctor catches missing {"env": "..."} secret in malloy-config.json
    mal_ws = tmp_path / "mal_secret_ws"
    (mal_ws / "malloy").mkdir(parents=True)
    (mal_ws / "connections.yaml").write_text(
        "connections:\n  m:\n    type: malloy\n    model_dir: malloy\n",
        encoding="utf-8",
    )
    (mal_ws / "malloy" / "malloy-config.json").write_text(
        '{"connections":{"pg":{"is":"postgres","connectionString":{"env":"MISSING_PG_SECRET_XYZ"}}}}\n',
        encoding="utf-8",
    )
    r_doc = _run_cli("doctor", str(mal_ws), "--json")
    report = json.loads(r_doc.stdout)
    conn_check = next(c for c in report["checks"] if c["name"] == "conn:m")
    assert conn_check["status"] == "warn"
    assert "MISSING_PG_SECRET_XYZ" in conn_check["detail"]
