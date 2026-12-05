"""Tests for the Streamlit-grade craft wave: self-healing SQLite, telemetry waterfall, cache clear, hello --eject, init --template python, and example polish."""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

from fastapi.testclient import TestClient

from dot_apps.auth import AuthConfig
from dot_apps.python_runner import shutdown_python_pool
from dot_apps.runtime import AppRuntimeEngine
from dot_apps.server import create_app

REPO_ROOT = Path(__file__).resolve().parents[1]
EXAMPLES_DIR = REPO_ROOT / "examples"
CLI_BIN = Path(sys.executable).parent / "dot-app"


def _run_cli(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [str(CLI_BIN), *args],
        cwd=str(REPO_ROOT),
        env=dict(os.environ),
        capture_output=True,
        text=True,
        timeout=60,
    )


def test_state_store_self_heals_if_cache_dir_removed(tmp_path: Path):
    cache_dir = tmp_path / "cache"
    engine = AppRuntimeEngine(EXAMPLES_DIR, cache_dir=cache_dir, dev_mode=True)
    app = create_app(engine, auth_config=AuthConfig(mode="none"))
    with TestClient(app) as client:
        r1 = client.get("/api/apps/02_sql_duckdb_analytics/state")
        assert r1.status_code == 200
        # Simulate external cleanup of cache dir while server is live
        shutil.rmtree(cache_dir)
        assert not cache_dir.exists()
        # Next GET and POST must self-heal with HTTP 200 (never HTTP 500!)
        r2 = client.get("/api/apps/02_sql_duckdb_analytics/state")
        assert r2.status_code == 200
        assert r2.json() == {"state": {}}
        r3 = client.post("/api/apps/02_sql_duckdb_analytics/state", json={"key": "k", "value": 123})
        assert r3.status_code == 200
        assert r3.json()["state"] == {"k": 123}


def test_telemetry_waterfall_served_from_python_stdout_and_cache_clear(tmp_path: Path):
    app_file = tmp_path / "tele.app"
    app_file.write_text(
        """<!doctype html>
<html>
<head>
  <title>Telemetry</title>
  <meta name="refresh" content="10m" />
  <query name="sql_q" type="raw-sql">SELECT 1 AS a</query>
  <query name="py_q" type="python" inputs="sql_q">
from dot import load_df, save_df
print("hello from python inspector")
save_df(load_df("sql_q"))
  </query>
</head>
<body><data-table source="py_q" /></body>
</html>
""",
        encoding="utf-8",
    )

    # Dev mode: emits query_start offsets + python stdout
    dev_engine = AppRuntimeEngine(app_file, cache_dir=tmp_path / "dev_c", dev_mode=True)
    try:
        events = list(dev_engine.stream_app_runtime("tele"))
        starts = [e for e in events if e["type"] == "query_start"]
        assert {s["query_name"] for s in starts} == {"sql_q", "py_q"}
        ds_by_name = {e["query_name"]: e["dataset"] for e in events if e["type"] == "dataset"}
        assert ds_by_name["sql_q"]["served_from"] == "executed"
        assert isinstance(ds_by_name["sql_q"]["started_offset_ms"], int)
        assert "hello from python inspector" in (ds_by_name["py_q"].get("stdout") or "")
    finally:
        shutdown_python_pool()

    # Prod mode: memo hits report served_from == 'memo', stdout omitted, POST /api/cache/clear resets cache
    prod_engine = AppRuntimeEngine(app_file, cache_dir=tmp_path / "prod_c", default_ttl_s=600, dev_mode=False)
    prod_app = create_app(prod_engine, auth_config=AuthConfig(mode="none"))
    with TestClient(prod_app) as client:
        r1 = client.post("/api/apps/tele/runtime", json={"params": {}})
        assert r1.status_code == 200
        d1 = r1.json()["datasets"]
        assert d1["sql_q"]["served_from"] == "executed"
        assert d1["py_q"].get("stdout") is None  # dev-only

        r2 = client.post("/api/apps/tele/runtime", json={"params": {}})
        assert r2.status_code == 200
        assert r2.json()["datasets"]["sql_q"]["served_from"] == "memo"

        r_clr = client.post("/api/cache/clear")
        assert r_clr.status_code == 200
        assert r_clr.json()["ok"] is True

        r3 = client.post("/api/apps/tele/runtime", json={"params": {}})
        assert r3.status_code == 200
        assert r3.json()["datasets"]["sql_q"]["served_from"] == "executed"


def test_app3_csv_upload_synthesizes_net_mrr_added(tmp_path: Path):
    engine = AppRuntimeEngine(EXAMPLES_DIR, cache_dir=tmp_path / "cache", dev_mode=True)
    try:
        rec = engine.uploads.save("plan.csv", b"month,arr\nM01,1200000\nM02,1320000\n", owner_key="anonymous")
        ds, _ = engine.execute_named_query(
            "03_interactive_python_simulator",
            "forecast_table",
            param_values={"uploaded_plan": rec.upload_id},
        )
        assert ds.status == "completed", ds.error
        col_names = {c.name for c in ds.columns}
        assert {"month", "arr", "low", "high", "net_mrr_added"}.issubset(col_names)
        assert ds.rows[1]["net_mrr_added"] == 10000.0
    finally:
        shutdown_python_pool()


def test_cli_hello_eject_and_init_python_template(tmp_path: Path):
    ejected = tmp_path / "gallery"
    r_ej = _run_cli("hello", "--eject", str(ejected))
    assert r_ej.returncode == 0, r_ej.stderr
    assert (ejected / "01_malloy_revenue.app").is_file()
    assert (ejected / "03_interactive_python_simulator.app").is_file()
    assert (ejected / "connections.yaml").is_file()

    r_val_ej = _run_cli("validate", str(ejected))
    assert r_val_ej.returncode == 0, r_val_ej.stderr + r_val_ej.stdout

    py_dir = tmp_path / "starter_py"
    r_init = _run_cli("init", str(py_dir), "--template", "python")
    assert r_init.returncode == 0, r_init.stderr
    assert (py_dir / "01_overview.app").is_file()
    r_val_py = _run_cli("validate", str(py_dir))
    assert r_val_py.returncode == 0, r_val_py.stderr + r_val_py.stdout
