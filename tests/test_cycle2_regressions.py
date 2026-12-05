"""Cycle 2 regression tests covering Python worker hardening, exact tracebacks, DuckDB locks, Malloy memo invalidation, and CLI hygiene."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import duckdb
import pandas as pd

from dot_apps.connectors import ConnectionsRegistry, close_sql_pools, execute_sql
from dot_apps.python_runner import run_python_query, shutdown_python_pool
from dot_apps.runtime import AppRuntimeEngine

REPO_ROOT = Path(__file__).resolve().parents[1]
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


def test_python_exact_body_line_number_and_source_line_with_blank_lines(tmp_path: Path):
    app_file = tmp_path / "py_err.app"
    # Line 1: <!doctype html>
    # Line 2: <html>
    # Line 3: <head>
    # Line 4:   <title>Err</title>
    # Line 5:   <query name="py_fail" type="python">
    # Line 6: (blank)
    # Line 7: (blank)
    # Line 8:     x = 10
    # Line 9:     y = 0
    # Line 10:    z = x / y
    # Line 11:  </query>
    app_file.write_text(
        "<!doctype html>\n"
        "<html>\n"
        "<head>\n"
        "  <title>Err</title>\n"
        '  <query name="py_fail" type="python">\n'
        "\n"
        "\n"
        "    x = 10\n"
        "    y = 0\n"
        "    z = x / y\n"
        "  </query>\n"
        "</head>\n"
        '<body><data-table source="py_fail" /></body>\n'
        "</html>\n",
        encoding="utf-8",
    )
    engine = AppRuntimeEngine(app_file, cache_dir=tmp_path / "cache", dev_mode=True)
    try:
        ds, _ = engine.execute_named_query("py_err", "py_fail")
        assert ds.status == "failed"
        err = ds.error or ""
        assert 'py_err.app::<query py_fail>", line 10' in err, f"expected exact line 10, got:\n{err}"
        assert "z = x / y" in err, f"expected source line in traceback, got:\n{err}"
    finally:
        shutdown_python_pool()


def test_python_worker_restores_env_sys_path_and_handles_mixed_object_and_crash():
    try:
        # 1. Mutate os.environ and sys.path in run 1 -> must NOT leak to run 2
        r1 = run_python_query(
            code=(
                "import os, sys, pandas as pd\n"
                "from dot import save_df\n"
                "os.environ['LEAKED_ENV_KEY'] = 'leaked'\n"
                "sys.path.insert(0, '/tmp/leaked_sys_path')\n"
                "save_df(pd.DataFrame({'ok': [1]}))\n"
            ),
            query_name="mutator",
            inputs={},
            params={},
            viewer={"attributes": {"tenant": "acme"}},
            mode="subprocess",
        )
        assert r1.ok, r1.error

        r2 = run_python_query(
            code=(
                "import os, sys, pandas as pd\n"
                "from dot import save_df\n"
                "save_df(pd.DataFrame([{\n"
                "  'env_leaked': 'LEAKED_ENV_KEY' in os.environ,\n"
                "  'path_leaked': '/tmp/leaked_sys_path' in sys.path,\n"
                "}]))\n"
            ),
            query_name="reader",
            inputs={},
            params={},
            viewer={"attributes": {"tenant": "acme"}},
            mode="subprocess",
        )
        assert r2.ok, r2.error
        assert r2.df is not None
        assert bool(r2.df.iloc[0]["env_leaked"]) is False
        assert bool(r2.df.iloc[0]["path_leaked"]) is False

        # 2. Mixed-type object column (int + str + None + float) passes cleanly via JSON fallback
        mixed_df = pd.DataFrame({"mix": [1, "two", None, 4.5]})
        r_mix = run_python_query(
            code=(
                "from dot import load_df, save_df\n"
                "df = load_df('upstream')\n"
                "save_df({'n': [len(df)], 'second': [str(df.iloc[1]['mix'])]})\n"
            ),
            query_name="mixed_consumer",
            inputs={"upstream": mixed_df},
            params={},
            mode="subprocess",
        )
        assert r_mix.ok, r_mix.error
        assert r_mix.df is not None
        assert int(r_mix.df.iloc[0]["n"]) == 4
        assert str(r_mix.df.iloc[0]["second"]) == "two"

        # 3. Hard worker crash reports 'crashed', NOT 'timed out'
        r_crash = run_python_query(
            code="import os\nos._exit(42)\n",
            query_name="crash_q",
            inputs={},
            params={},
            mode="subprocess",
            timeout_s=10,
        )
        assert not r_crash.ok
        err = (r_crash.error or "").lower()
        assert "crashed" in err, r_crash.error
        assert "timed out" not in err, r_crash.error
    finally:
        shutdown_python_pool()


def test_duckdb_ro_and_rw_on_same_file_do_not_collide(tmp_path: Path):
    db_file = tmp_path / "shared.duckdb"
    con = duckdb.connect(str(db_file))
    con.execute("CREATE TABLE items AS SELECT 1 AS id, 'alpha' AS name")
    con.close()

    (tmp_path / "connections.yaml").write_text(
        "connections:\n"
        "  ro_db:\n"
        "    type: duckdb\n"
        "    path: shared.duckdb\n"
        "    read_only: true\n"
        "  rw_db:\n"
        "    type: duckdb\n"
        "    path: shared.duckdb\n"
        "    read_only: false\n",
        encoding="utf-8",
    )
    reg = ConnectionsRegistry.load(tmp_path)
    try:
        _, rows_ro, _, _ = execute_sql(reg.get("ro_db"), "SELECT COUNT(*) AS n FROM items", reg)
        assert rows_ro == [{"n": 1}]
        # Switching to RW on the same file must succeed without DuckDB config collision
        _, rows_rw, _, _ = execute_sql(reg.get("rw_db"), "SELECT COUNT(*) AS n FROM items", reg)
        assert rows_rw == [{"n": 1}]
        # And switching back to RO succeeds cleanly too
        _, rows_ro2, _, _ = execute_sql(reg.get("ro_db"), "SELECT COUNT(*) AS n FROM items", reg)
        assert rows_ro2 == [{"n": 1}]
    finally:
        close_sql_pools()


def test_malloy_production_memo_invalidates_on_model_edit(tmp_path: Path):
    (tmp_path / "malloy").mkdir()
    (tmp_path / "malloy" / "malloy-config.json").write_text(
        '{"connections":{"duckdb":{"is":"duckdb","workingDirectory":"."}}}\n',
        encoding="utf-8",
    )
    model_file = tmp_path / "malloy" / "m.malloy"
    model_file.write_text(
        "source: t is duckdb.sql('SELECT 10 AS v') extend { measure: total is v.sum() }\n",
        encoding="utf-8",
    )
    (tmp_path / "app.app").write_text(
        '<!doctype html><html><head><title>M</title><meta name="model" content="malloy/m.malloy"/>'
        '<meta name="refresh" content="1h"/>'
        '<query name="q" type="malloy">run: t -> { aggregate: total }</query>'
        '</head><body><data-table source="q"/></body></html>',
        encoding="utf-8",
    )
    engine = AppRuntimeEngine(tmp_path, cache_dir=tmp_path / "cache", default_ttl_s=3600, dev_mode=False)
    try:
        ds1, _ = engine.execute_named_query("app", "q")
        assert ds1.status == "completed", ds1.error
        assert ds1.rows == [{"total": 10}]

        # Edit the .malloy model on disk -> production memo MUST return new value (25), not cached 10!
        model_file.write_text(
            "source: t is duckdb.sql('SELECT 25 AS v') extend { measure: total is v.sum() }\n",
            encoding="utf-8",
        )
        ds2, _ = engine.execute_named_query("app", "q")
        assert ds2.status == "completed", ds2.error
        assert ds2.rows == [{"total": 25}]
    finally:
        engine.malloy_engine.stop()


def test_validate_catches_bare_kpi_heatmap_and_markers_column_typos(tmp_path: Path):
    app_file = tmp_path / "extra_cards.app"
    app_file.write_text(
        """<!doctype html>
<html>
<head>
  <title>Card Validation</title>
  <query name="q" type="raw-sql">SELECT 'a' AS x, 'b' AS y, 10 AS val</query>
</head>
<body>
  <kpi source="q" col="bad_kpi_col" title="Bare KPI" />
  <chart source="q" type="kpi" col="bad_chart_kpi" title="Chart KPI" />
  <chart source="q" type="heatmap" x="x" y="y" value="bad_heat_val" title="Heat" />
  <chart source="q" type="line" x="x" y="val" title="Line">
    <markers source="q" x="x" label="bad_marker_label" />
  </chart>
</body>
</html>
""",
        encoding="utf-8",
    )
    engine = AppRuntimeEngine(app_file, cache_dir=tmp_path / "cache", dev_mode=True)
    issues = engine.validate_all(run_explain=True)
    err_msgs = [i.message for i in issues if i.severity == "error"]
    assert any("bad_kpi_col" in m for m in err_msgs), err_msgs
    assert any("bad_chart_kpi" in m for m in err_msgs), err_msgs
    assert any("bad_heat_val" in m for m in err_msgs), err_msgs
    assert any("bad_marker_label" in m for m in err_msgs), err_msgs


def test_init_starter_templates_and_export_zero_cache_pollution(tmp_path: Path):
    for flag, dirname in [((), "sql_starter"), (("--malloy",), "malloy_starter")]:
        target = tmp_path / dirname
        r = _run_cli("init", str(target), *flag)
        assert r.returncode == 0, r.stderr
        text = (target / "01_overview.app").read_text(encoding="utf-8")
        assert "<kpi " in text
        assert 'title="' in text
        assert '<kpi col="total_revenue" label=' not in text
        assert 'type="area"' not in text or 'stacked="true"' in text
        assert 'mode="stacked"' not in text or 'type="bar"' in text

        # Export must not create .dot-apps-cache in target dir
        out_json = tmp_path / f"{dirname}.json"
        r_exp = _run_cli("export", str(target / "01_overview.app"), "-o", str(out_json))
        assert r_exp.returncode == 0, r_exp.stderr
        assert out_json.is_file()
        assert not (target / ".dot-apps-cache").exists(), (
            "dot-app export must not pollute workspace with .dot-apps-cache"
        )
