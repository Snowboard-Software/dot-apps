"""Cycle 1 comprehensive verification suite for runtime, parser, server, Malloy, Python pool, and CLI."""

from __future__ import annotations

import os
import subprocess
import sys
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from dot_apps.auth import AuthConfig
from dot_apps.parser import parse_dot_html
from dot_apps.python_runner import run_python_query, shutdown_python_pool
from dot_apps.runtime import AppRuntimeEngine
from dot_apps.runtime.uploads import UploadStore
from dot_apps.server import create_app

REPO_ROOT = Path(__file__).resolve().parents[1]
EXAMPLES_DIR = REPO_ROOT / "examples"
CLI_BIN = Path(sys.executable).parent / "dot-app"


def _run_cli(
    *args: str, cwd: Path | None = None, env: dict[str, str] | None = None
) -> subprocess.CompletedProcess[str]:
    merged_env = {**os.environ, **(env or {})}
    return subprocess.run(
        [str(CLI_BIN), *args],
        cwd=str(cwd or REPO_ROOT),
        env=merged_env,
        capture_output=True,
        text=True,
        timeout=60,
    )


# ── 1. Warm Python Worker Pool & Traceback Mapping ────────────────────────


def test_python_warm_pool_speed_isolation_and_tracebacks():
    try:
        # Run 1: warm up + mutate global state & sys.modules
        r1 = run_python_query(
            code=(
                "import types, sys\n"
                "import pandas as pd\n"
                "from dot import params, save_df\n"
                "LEAKED_GLOBAL = 999\n"
                "sys.modules['_fake_leaked_mod'] = types.ModuleType('_fake_leaked_mod')\n"
                "save_df(pd.DataFrame({'v': [params['x']]}))\n"
            ),
            query_name="q1",
            inputs={},
            params={"x": 42},
            viewer={"email": "alice@example.com"},
            mode="subprocess",
        )
        assert r1.ok, r1.error
        assert r1.df is not None
        assert r1.df.iloc[0]["v"] == 42

        # Run 2: fast warm execution + verify NO global or module leakage
        t0 = time.perf_counter()
        r2 = run_python_query(
            code=(
                "import sys\n"
                "import pandas as pd\n"
                "from dot import params, save_df\n"
                "assert 'LEAKED_GLOBAL' not in globals(), 'global leaked!'\n"
                "assert '_fake_leaked_mod' not in sys.modules, 'module leaked!'\n"
                "save_df(pd.DataFrame({'v': [params['x'] + 1]}))\n"
            ),
            query_name="q2",
            inputs={},
            params={"x": 42},
            viewer={"email": "alice@example.com"},
            mode="subprocess",
        )
        warm_ms = (time.perf_counter() - t0) * 1000
        assert r2.ok, r2.error
        assert r2.df is not None
        assert r2.df.iloc[0]["v"] == 43
        assert warm_ms < 500, f"expected warm worker run < 500ms, got {warm_ms:.1f}ms"

        # Traceback reports exact .app source file and line number
        r_err = run_python_query(
            code="a = 1\nb = 2\nc = 1 / 0\n",
            query_name="boom",
            inputs={},
            params={},
            viewer={"email": "alice@example.com"},
            mode="subprocess",
            source_file="sim.app",
            start_line=20,
        )
        assert not r_err.ok
        assert "sim.app::<query boom>" in (r_err.error or "")
        assert "line 22" in (r_err.error or "")

        # Hard timeout kills worker and subsequent run respawns cleanly
        r_timeout = run_python_query(
            code="import time\ntime.sleep(5)\n",
            query_name="slow",
            inputs={},
            params={},
            viewer={"email": "alice@example.com"},
            mode="subprocess",
            timeout_s=1,
        )
        assert not r_timeout.ok
        assert "timed out" in (r_timeout.error or "").lower()

        r_after = run_python_query(
            code="import pandas as pd\nfrom dot import save_df\nsave_df(pd.DataFrame({'ok': [1]}))\n",
            query_name="recover",
            inputs={},
            params={},
            viewer={"email": "alice@example.com"},
            mode="subprocess",
        )
        assert r_after.ok, r_after.error
        assert r_after.df is not None
        assert int(r_after.df.iloc[0]["ok"]) == 1
    finally:
        shutdown_python_pool()


def test_python_env_allowlist_strips_other_secrets(monkeypatch):
    monkeypatch.setenv("TOP_SECRET_DB_PASS", "super-secret-value")
    monkeypatch.setenv("ALLOWED_APP_FLAG", "visible-flag")
    try:
        r = run_python_query(
            code=(
                "import os\n"
                "import pandas as pd\n"
                "from dot import save_df\n"
                "save_df(pd.DataFrame([{\n"
                "  'secret': os.environ.get('TOP_SECRET_DB_PASS', ''),\n"
                "  'flag': os.environ.get('ALLOWED_APP_FLAG', ''),\n"
                "}]))\n"
            ),
            query_name="env_check",
            inputs={},
            params={},
            mode="subprocess",
            env_allowlist=("ALLOWED_APP_FLAG",),
        )
        assert r.ok, r.error
        assert r.df is not None
        assert r.df.iloc[0]["secret"] == ""
        assert r.df.iloc[0]["flag"] == "visible-flag"
    finally:
        shutdown_python_pool()


# ── 2. Malloy Numeric Typing & Friendly Errors ────────────────────────────


def test_malloy_numeric_sum_and_friendly_errors(tmp_path):
    from dot_apps.connectors import execute_malloy

    engine = AppRuntimeEngine(EXAMPLES_DIR, cache_dir=tmp_path / "cache", dev_mode=True)
    try:
        ds, _ = engine.execute_named_query("01_malloy_revenue", "headline")
        assert ds.status == "completed", ds.error
        assert len(ds.rows) == 1
        assert isinstance(ds.rows[0]["total_revenue"], (int, float))

        # Direct integer sum() (DuckDB HUGEINT) must coerce to int/float, NOT string!
        cols, rows, count, _, _ = execute_malloy(
            "run: orders -> { aggregate: total_deals, total_won, total_revenue }",
            search_root=EXAMPLES_DIR,
            workspace_root=EXAMPLES_DIR,
            model_path="malloy/sales.malloy",
            engine=engine.malloy_engine,
        )
        assert count == 1
        assert isinstance(rows[0]["total_deals"], (int, float)), (
            f"expected numeric total_deals, got {rows[0]['total_deals']!r}"
        )
        assert isinstance(rows[0]["total_won"], (int, float)), (
            f"expected numeric total_won, got {rows[0]['total_won']!r}"
        )
        assert any(c.name == "total_deals" and c.type == "number" for c in cols)

        # Missing model produces clean FileNotFoundError
        bad_app = tmp_path / "missing_model.app"
        bad_app.write_text(
            """<!doctype html><html><head><title>Bad Model</title>
            <meta name="model" content="malloy/does_not_exist.malloy" />
            <query name="q" type="malloy">run: orders -> { aggregate: c is count() }</query>
            </head><body><data-table source="q" /></body></html>""",
            encoding="utf-8",
        )
        eng2 = AppRuntimeEngine(bad_app, cache_dir=tmp_path / "c2", dev_mode=True)
        ds2, _ = eng2.execute_named_query("missing_model", "q")
        assert ds2.status == "failed"
        assert "not found" in (ds2.error or "").lower()
    finally:
        engine.malloy_engine.stop()


# ── 3. Parser Body Start Lines, Missing Source, Unclosed Tags ─────────────


def test_parser_exact_body_lines_missing_source_and_unclosed_tags():
    src = """<!doctype html>
<html>
<head>
  <title>Broken</title>
  <query name="q1" type="data">[{"x": 1, "y": 2}]</query>
</head>
<body>
  <chart type="bar" x="x" y="y" />
  <kpis source="nonexistent">
    <kpi col="a" label="A" />
    <kpi col="b" label="B" />
  </kpis>
</body>
</html>
"""
    _doc, errs = parse_dot_html(src)
    assert errs
    # Missing source= on <chart> at line 8
    chart_errs = [e for e in errs if "source" in e.message.lower() and e.element == "chart"]
    assert chart_errs
    assert chart_errs[0].start_line == 8
    # Deduplicated unknown source error on <kpis> (reported once, not 3x!)
    nonexistent_errs = [e for e in errs if "nonexistent" in e.message]
    assert len(nonexistent_errs) == 1
    assert nonexistent_errs[0].start_line == 9

    # Unclosed <query> tag in <head>
    unclosed_q = """<!doctype html>
<html>
<head>
  <title>Unclosed Query</title>
  <query name="a" type="raw-sql">SELECT 1 AS x
  <query name="b" type="raw-sql">SELECT 2 AS y</query>
</head>
<body><data-table source="a" /></body>
</html>
"""
    _doc2, errs2 = parse_dot_html(unclosed_q)
    assert any("unclosed <query>" in e.message.lower() and e.start_line == 5 for e in errs2), errs2

    # Unclosed <chart> swallowing sibling <data-table>
    unclosed_card = """<!doctype html>
<html>
<head>
  <title>Unclosed Card</title>
  <query name="q" type="data">[{"x": "a", "y": 1}]</query>
</head>
<body>
  <chart source="q" type="bar" x="x" y="y">
  <data-table source="q" />
</body>
</html>
"""
    _doc3, errs3 = parse_dot_html(unclosed_card)
    assert any("unclosed" in e.message.lower() and e.start_line == 8 for e in errs3), errs3


# ── 4. Engine Parse Cache, Dynamic DAG, and validate_all() Checks ─────────


def test_engine_validate_catches_bad_columns_unguarded_sql_and_empty_python(tmp_path):
    app_file = tmp_path / "broken_bindings.app"
    app_file.write_text(
        """<!doctype html>
<html>
<head>
  <title>Bindings Test</title>
  <filter name="region" type="select" options="NA, EU" />
  <filter name="unused_filter" type="select" options="A, B" />

  <query name="sales" type="raw-sql">
    SELECT 'NA' AS region, 100 AS revenue
    WHERE region = $region
  </query>

  <query name="py_noop" type="python" uses="region">
    x = 1 + 1
  </query>
</head>
<body>
  <chart source="sales" type="bar" x="region" y="typo_revenue" />
  <kpis source="sales">
    <kpi col="missing_kpi_col" label="Bad KPI" />
  </kpis>
  <data-table source="sales">
    <column col="missing_table_col" label="Bad Col" />
  </data-table>
</body>
</html>
""",
        encoding="utf-8",
    )
    engine = AppRuntimeEngine(app_file, cache_dir=tmp_path / "cache", dev_mode=True)
    issues = engine.validate_all(run_explain=True)
    msgs = [(i.severity, i.message) for i in issues]

    assert any(sev == "error" and "typo_revenue" in msg for sev, msg in msgs), msgs
    assert any(sev == "error" and "missing_kpi_col" in msg for sev, msg in msgs), msgs
    assert any(sev == "error" and "missing_table_col" in msg for sev, msg in msgs), msgs
    assert any(sev == "warning" and "NULL guard" in msg and "$region" in msg for sev, msg in msgs), msgs
    assert any(sev == "warning" and "save_df" in msg for sev, msg in msgs), msgs
    assert any(sev == "warning" and "unused_filter" in msg for sev, msg in msgs), msgs


def test_engine_dynamic_dag_does_not_block_on_slow_sibling(tmp_path):
    """Fast branch A -> A2 runs and completes while slow sibling B is still executing (no wave barrier!)."""
    fast_done_flag = tmp_path / "fast_done.flag"
    app_file = tmp_path / "dag.app"
    app_file.write_text(
        f"""<!doctype html>
<html>
<head>
  <title>DAG Timing</title>
  <query name="fast_root" type="data">[{{"v": 1}}]</query>
  <query name="fast_child" type="python" inputs="fast_root">
    from pathlib import Path
    from dot import load_df, save_df
    df = load_df("fast_root")
    Path({fast_done_flag.as_posix()!r}).write_text("done", encoding="utf-8")
    save_df(df)
  </query>
  <query name="slow_sibling" type="python">
    import time
    from pathlib import Path
    import pandas as pd
    from dot import save_df
    flag = Path({fast_done_flag.as_posix()!r})
    deadline = time.monotonic() + 20.0
    while not flag.exists() and time.monotonic() < deadline:
        time.sleep(0.02)
    save_df(pd.DataFrame({{"saw_fast_done": [flag.exists()]}}))
  </query>
</head>
<body>
  <data-table source="fast_child" />
  <data-table source="slow_sibling" />
</body>
</html>
""",
        encoding="utf-8",
    )
    engine = AppRuntimeEngine(app_file, cache_dir=tmp_path / "cache", dev_mode=True)
    try:
        datasets: dict[str, list[dict[str, object]]] = {}
        for ev in engine.stream_app_runtime("dag"):
            if ev["type"] == "dataset":
                datasets[ev["query_name"]] = ev["dataset"]["rows"]
        assert "fast_child" in datasets
        assert "slow_sibling" in datasets
        assert datasets["slow_sibling"] == [{"saw_fast_done": True}], (
            f"expected slow_sibling to observe fast_child completing concurrently (no wave barrier), got {datasets}"
        )
    finally:
        shutdown_python_pool()


def test_upload_store_ttl_expiry(tmp_path):
    import sqlite3

    store = UploadStore(tmp_path / "uploads", ttl_s=1)
    rec = store.save("data.csv", b"a,b\n1,2\n", owner_key="user:a")
    assert store.get(rec.upload_id, owner_key="user:a") is not None
    # Force expiry by moving persisted timestamps into the past
    with sqlite3.connect(store.db_path) as con:
        con.execute(
            "UPDATE uploads SET created_at = created_at - 10.0, expires_at = expires_at - 10.0 WHERE upload_id = ?",
            (rec.upload_id,),
        )
        con.commit()
    assert store.get(rec.upload_id, owner_key="user:a") is None
    assert not rec.path.exists()


# ── 5. Server GZip, Cache Headers, Dev-Only WS & Error Overlay Payload ────


def test_server_gzip_cache_headers_and_dev_only_ws(tmp_path):
    # Production mode: /ws/reload must NOT exist, source_lines omitted
    prod_engine = AppRuntimeEngine(EXAMPLES_DIR, cache_dir=tmp_path / "prod_cache", dev_mode=False)
    prod_app = create_app(prod_engine, auth_config=AuthConfig(mode="none"))
    with TestClient(prod_app) as client:
        # GZip on large response (app-utilities.css if present, or /api/apps/02_sql_duckdb_analytics/shell)
        r_shell = client.get("/api/apps/02_sql_duckdb_analytics/shell", headers={"Accept-Encoding": "gzip"})
        assert r_shell.status_code == 200
        assert r_shell.headers.get("content-encoding") == "gzip"
        payload = r_shell.json()
        assert "source_lines" not in payload

        # SSE stream must NOT be gzip-buffered
        r_sse = client.post(
            "/api/apps/02_sql_duckdb_analytics/runtime/stream",
            json={"params": {}},
            headers={"Accept-Encoding": "gzip"},
        )
        assert r_sse.status_code == 200
        assert "content-encoding" not in {k.lower() for k in r_sse.headers}

        # Index HTML has Cache-Control: no-cache
        r_idx = client.get("/")
        assert r_idx.status_code == 200
        assert "no-cache" in r_idx.headers.get("cache-control", "")

        # /ws/reload rejected in prod mode
        with pytest.raises(Exception), client.websocket_connect("/ws/reload"):
            pass

    # Dev mode: source_lines present & /ws/reload connects cleanly
    dev_engine = AppRuntimeEngine(EXAMPLES_DIR, cache_dir=tmp_path / "dev_cache", dev_mode=True)
    dev_app = create_app(dev_engine, auth_config=AuthConfig(mode="none"))
    with TestClient(dev_app) as client:
        r_shell = client.get("/api/apps/02_sql_duckdb_analytics/shell")
        assert r_shell.status_code == 200
        assert isinstance(r_shell.json().get("source_lines"), list)
        with client.websocket_connect("/ws/reload") as ws:
            ws.close()


# ── 6. CLI Commands (version, fast help, init, doctor, validate, export) ──


def test_cli_version_fast_help_and_nonexistent_dev(tmp_path):
    t0 = time.perf_counter()
    r_ver = _run_cli("--version")
    dt = time.perf_counter() - t0
    assert r_ver.returncode == 0
    from dot_apps import __version__

    assert f"dot-app {__version__}" in r_ver.stdout
    assert dt < 1.5, f"dot-app --version took {dt:.2f}s (expected fast lazy CLI)"

    missing = tmp_path / "does_not_exist"
    r_dev = _run_cli("dev", str(missing))
    assert r_dev.returncode == 1
    assert not missing.exists(), "dot-app dev must not create missing target directory"


def test_cli_init_validate_doctor_and_zero_cache_pollution(tmp_path):
    # SQL starter
    sql_dir = tmp_path / "starter_sql"
    r_init = _run_cli("init", str(sql_dir))
    assert r_init.returncode == 0, r_init.stderr
    assert (sql_dir / "01_overview.app").is_file()
    assert (sql_dir / "connections.yaml").is_file()

    r_val = _run_cli("validate", str(sql_dir))
    assert r_val.returncode == 0, r_val.stderr + r_val.stdout
    assert not (sql_dir / ".dot-apps-cache").exists(), "dot-app validate must not pollute repo with .dot-apps-cache"

    # Malloy starter
    mal_dir = tmp_path / "starter_malloy"
    r_init_m = _run_cli("init", str(mal_dir), "--malloy")
    assert r_init_m.returncode == 0, r_init_m.stderr
    r_val_m = _run_cli("validate", str(mal_dir))
    assert r_val_m.returncode == 0, r_val_m.stderr + r_val_m.stdout
    assert not (mal_dir / ".dot-apps-cache").exists()

    # Empty dir fails validate unless --allow-empty
    empty_dir = tmp_path / "empty"
    empty_dir.mkdir()
    assert _run_cli("validate", str(empty_dir)).returncode == 1
    assert _run_cli("validate", str(empty_dir), "--allow-empty").returncode == 0

    # Doctor against examples
    r_doc = _run_cli("doctor", str(EXAMPLES_DIR), "--json")
    assert r_doc.returncode == 0, r_doc.stderr + r_doc.stdout
    import json

    report = json.loads(r_doc.stdout)
    assert report["ok"] is True

    # Export fails with exit 1 on broken query unless --allow-partial
    broken = tmp_path / "broken_export.app"
    broken.write_text(
        """<!doctype html><html><head><title>Bad Export</title>
        <query name="bad" type="raw-sql">SELECT * FROM nonexistent_tbl_xyz</query>
        </head><body><data-table source="bad" /></body></html>""",
        encoding="utf-8",
    )
    out_json = tmp_path / "out.json"
    assert _run_cli("export", str(broken), "-o", str(out_json)).returncode == 1
    assert not out_json.exists()
    assert _run_cli("export", str(broken), "-o", str(out_json), "--allow-partial").returncode == 0
    assert out_json.exists()
