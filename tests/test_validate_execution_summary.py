"""Tests for `dot-app validate --execute` execution summaries and `--smoke-filters`."""

from __future__ import annotations

import json
from pathlib import Path

import duckdb
from typer.testing import CliRunner

from dot_apps.cli import cli

runner = CliRunner()


def _make_duckdb(path: Path) -> None:
    con = duckdb.connect(str(path))
    con.execute(
        """
        CREATE TABLE orders (
            region VARCHAR,
            revenue DOUBLE,
            cost DOUBLE
        );
        INSERT INTO orders VALUES
            ('EMEA', 200.0, 50.0),
            ('APAC', 300.0, 90.0);
        """
    )
    con.close()


def test_validate_execute_prints_summary_and_smoke_filters_pass(tmp_path: Path) -> None:
    db_path = tmp_path / "sales.duckdb"
    _make_duckdb(db_path)
    (tmp_path / "connections.yaml").write_text(
        f"connections:\n  warehouse:\n    type: duckdb\n    path: {db_path}\n    read_only: true\n    default: true\n",
        encoding="utf-8",
    )
    (tmp_path / "dash.app").write_text(
        """<!doctype html>
<html>
<head>
  <title>Sales</title>
  <meta name="connection" content="warehouse"/>
  <filter name="region" type="select" table="orders" column="region" label="Region"/>
  <query name="headline" type="raw-sql">
    SELECT SUM(revenue) AS total_revenue, SUM(revenue - cost) / NULLIF(SUM(revenue), 0) AS margin
    FROM orders
    WHERE ($region IS NULL OR region = $region)
  </query>
  <query name="py_fig" type="python" uses="region">
import plotly.graph_objects as go
from dot import params, save_figure
fig = go.Figure(data=[go.Bar(x=["A", "B"], y=[1, 2])])
fig.update_layout(title=str(params.get("region") or "All"))
save_figure(fig)
  </query>
</head>
<body>
  <filter-bar/>
  <kpis source="headline">
    <kpi col="total_revenue" title="Revenue" fmt="currency"/>
    <kpi col="margin" title="Margin" fmt="percent-ratio"/>
  </kpis>
  <chart source="py_fig" type="plotly" title="Figure"/>
</body>
</html>
""",
        encoding="utf-8",
    )

    res = runner.invoke(cli, ["validate", "--execute", "--smoke-filters", str(tmp_path)])
    assert res.exit_code == 0, res.output
    assert "OK: validated 1 app(s) with 0 errors" in res.output
    assert "headline: 1 row(s)" in res.output
    assert "total_revenue=500.0" in res.output
    assert "py_fig: plotly figure (1 trace(s))" in res.output
    assert "smoke-filters (region=" in res.output
    assert "2/2 queries OK" in res.output

    res_json = runner.invoke(cli, ["validate", "--execute", "--smoke-filters", "--json", str(tmp_path)])
    assert res_json.exit_code == 0, res_json.output
    data = json.loads(res_json.output)
    assert data["ok"] is True
    summary = data["execution_summary"]["dash.app"]
    by_q = {q["query"]: q for q in summary["queries"]}
    assert by_q["headline"]["row_count"] == 1
    assert by_q["headline"]["sample_row"]["total_revenue"] == 500.0
    assert by_q["py_fig"]["plotly_traces"] == 1
    assert summary["smoke_filters"]["queries_ok"] == 2
    assert summary["smoke_filters"]["queries_total"] == 2


def test_validate_smoke_filters_catches_non_null_filter_runtime_bug(tmp_path: Path) -> None:
    db_path = tmp_path / "sales.duckdb"
    _make_duckdb(db_path)
    (tmp_path / "connections.yaml").write_text(
        f"connections:\n  warehouse:\n    type: duckdb\n    path: {db_path}\n    read_only: true\n    default: true\n",
        encoding="utf-8",
    )
    # Unfiltered (region=None) succeeds, but setting region="APAC" triggers a Python runtime error
    (tmp_path / "broken_filter.app").write_text(
        """<!doctype html>
<html>
<head>
  <title>Broken Filter</title>
  <meta name="connection" content="warehouse"/>
  <filter name="region" type="select" options="EMEA,APAC" label="Region"/>
  <query name="py_calc" type="python" uses="region">
import pandas as pd
from dot import params, save_df
reg = params.get("region")
if reg is not None:
    raise RuntimeError(f"Unexpected region handling bug for {reg}")
save_df(pd.DataFrame([{"metric": 100.0}]))
  </query>
</head>
<body>
  <filter-bar/>
  <kpis source="py_calc">
    <kpi col="metric" title="Metric" fmt="decimal"/>
  </kpis>
</body>
</html>
""",
        encoding="utf-8",
    )

    # Without --smoke-filters, unfiltered execute passes
    ok_res = runner.invoke(cli, ["validate", "--execute", str(tmp_path)])
    assert ok_res.exit_code == 0, ok_res.output

    # With --smoke-filters, ERR-FILTER-SMOKE catches the non-null filter failure
    fail_res = runner.invoke(cli, ["validate", "--execute", "--smoke-filters", "--json", str(tmp_path)])
    assert fail_res.exit_code == 1, fail_res.output
    data = json.loads(fail_res.output)
    assert data["ok"] is False
    assert any(i["code"] == "ERR-FILTER-SMOKE" for i in data["issues"])


def test_python_action_can_write_to_app_dir(tmp_path: Path) -> None:
    (tmp_path / "action_log.app").write_text(
        """<!doctype html>
<html>
<head>
  <title>Action Log</title>
  <query name="log_scenario" type="python" trigger="action">
import json
from dot import app_dir, set_message

log_file = app_dir() / "scenario_log.json"
log_file.write_text(json.dumps([{"ok": True}]), encoding="utf-8")
set_message(f"Wrote {log_file.name}")
  </query>
</head>
<body>
  <button action="log_scenario">Log Scenario</button>
</body>
</html>
""",
        encoding="utf-8",
    )

    res = runner.invoke(cli, ["run", str(tmp_path / "action_log.app"), "--query", "log_scenario", "--json"])
    assert res.exit_code == 0, res.output
    data = json.loads(res.output)
    assert data["ok"] is True
    log_file = tmp_path / "scenario_log.json"
    assert log_file.is_file()
    assert json.loads(log_file.read_text(encoding="utf-8")) == [{"ok": True}]
