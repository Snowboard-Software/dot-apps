"""Tests for rich gallery metadata, 6 showcase apps, sibling *.chart.json loading, dot-app migrate, and dot-app examples."""

from __future__ import annotations

import json
import shutil
from pathlib import Path

from fastapi.testclient import TestClient
from typer.testing import CliRunner

from dot_apps.cli import cli
from dot_apps.runtime import AppRuntimeEngine
from dot_apps.server import create_app

REPO_ROOT = Path(__file__).resolve().parent.parent
EXAMPLES_DIR = REPO_ROOT / "examples"

WELCOME_TO_DOT_APPS_SOURCE = """<!doctype html>
<html lang="en">
<head>
  <title>Sample Executive Dashboard</title>

  <theme color="#D4A843"/>

  <filter name="period" type="select"
          options="Last 30 days, Last 90 days, Last 12 months, Year to date"
          default="Last 12 months" label="Period"/>
  <filter name="category" type="multi-select"
          options="ramen, snacks, drinks, sides, desserts"
          label="Category"/>

  <query name="kpis" type="data">
  [{
    "total_revenue": 2437891,
    "active_users": 18420,
    "conversion_rate": 3.24,
    "avg_order_value": 94.52
  }]
  </query>

  <query name="monthly_revenue" type="data">
  [
    {"month": "Jan", "ramen": 98000,  "snacks": 42000, "drinks": 28000},
    {"month": "Feb", "ramen": 108000, "snacks": 46000, "drinks": 31000},
    {"month": "Mar", "ramen": 82000,  "snacks": 35000, "drinks": 25000},
    {"month": "Apr", "ramen": 124000, "snacks": 52000, "drinks": 34000}
  ]
  </query>

  <query name="user_growth" type="data">
  [
    {"month": "Jul", "new_users": 1200, "returning_users": 850},
    {"month": "Aug", "new_users": 1450, "returning_users": 920},
    {"month": "Sep", "new_users": 1680, "returning_users": 1050}
  ]
  </query>

  <query name="revenue_by_category" type="data">
  [
    {"category": "Ramen", "revenue": 1420000},
    {"category": "Snacks", "revenue": 485000},
    {"category": "Drinks", "revenue": 312000},
    {"category": "Sides", "revenue": 148000},
    {"category": "Desserts", "revenue": 72891}
  ]
  </query>

  <query name="traffic_sources" type="data">
  [
    {"source": "Direct", "visitors": 42000, "conversions": 1890},
    {"source": "Organic Search", "visitors": 28000, "conversions": 980},
    {"source": "Referral", "visitors": 15000, "conversions": 675},
    {"source": "Social Media", "visitors": 10000, "conversions": 320},
    {"source": "Email", "visitors": 5000, "conversions": 350}
  ]
  </query>

  <query name="products" type="data">
  [
    {"Product": "Tonkotsu Classic", "Orders": 4281, "Revenue": 384720, "Growth": "18.2%", "Status": "Active"},
    {"Product": "Spicy Miso Deluxe", "Orders": 3847, "Revenue": 327180, "Growth": "14.7%", "Status": "Active"}
  ]
  </query>

  <query name="regional" type="data">
  [
    {"city": "Berlin", "revenue": 520000, "orders": 5400, "aov": 96.30, "growth": 15.2},
    {"city": "Munich", "revenue": 410000, "orders": 4100, "aov": 100.00, "growth": 12.8}
  ]
  </query>
</head>
<body>
  <div style="display:flex;align-items:center;gap:10px;margin-bottom:2px;">
    <h1 style="margin:0;">Executive Dashboard</h1>
  </div>
  <filter-bar class="mb-6"></filter-bar>

  <kpis source="kpis" cols="4" class="mb-6">
    <kpi col="total_revenue" title="Total Revenue" fmt="currency" color="green"/>
    <kpi col="active_users" title="Active Users" fmt="integer" color="blue"/>
    <kpi col="conversion_rate" title="Conversion Rate" fmt="percent" color="violet"/>
    <kpi col="avg_order_value" title="Avg Order Value" fmt="currency" color="amber"/>
  </kpis>

  <tabs default-tab="overview">
    <tab label="Overview" id="overview">
      <grid cols="2">
        <chart source="monthly_revenue" type="bar" title="Monthly Revenue" color="amber" request="Stacked bar chart of monthly revenue by category. Month on x-axis, stack ramen, snacks, drinks. Format y-axis as currency."></chart>
        <chart source="user_growth" type="line" title="User Growth" color="blue" request="Line chart showing new_users and returning_users over months. Two lines, one for each metric."></chart>
      </grid>
    </tab>
    <tab label="Products" id="products-tab">
      <data-table source="products" title="Top Products"></data-table>
    </tab>
    <tab label="Distribution" id="distribution">
      <grid cols="2">
        <chart source="revenue_by_category" type="pie" title="Revenue by Category" request="Pie chart of revenue by category. Show percentages on the chart."></chart>
        <chart source="traffic_sources" type="bar" title="Traffic Sources" request="Horizontal bar chart with source on y-axis and visitors on x-axis. Sort by visitors descending."></chart>
      </grid>
    </tab>
    <tab label="Regional" id="regional-tab">
      <data-table source="regional" title="Performance by City"></data-table>
    </tab>
  </tabs>
</body>
</html>
"""


def test_gallery_api_metadata_across_all_six_examples(tmp_path: Path) -> None:
    engine = AppRuntimeEngine(EXAMPLES_DIR, cache_dir=tmp_path / "cache", dev_mode=True)
    try:
        client = TestClient(create_app(engine))
        resp = client.get("/api/apps")
        assert resp.status_code == 200
        apps = {a["id"]: a for a in resp.json()["apps"]}
        assert set(apps.keys()) == {
            "01_malloy_revenue",
            "02_sql_duckdb_analytics",
            "03_interactive_python_simulator",
            "04_locked_dot_cloud",
            "05_executive_board_memo",
            "06_launch_control_slideshow",
        }

        expected_categories = {
            "01_malloy_revenue": "BI & Semantic",
            "02_sql_duckdb_analytics": "SQL & Exploration",
            "03_interactive_python_simulator": "Python & Simulation",
            "04_locked_dot_cloud": "Dot Cloud Lockfile",
            "05_executive_board_memo": "Narrative & Memo",
            "06_launch_control_slideshow": "Interactive Deck",
        }
        for app_id, expected_cat in expected_categories.items():
            item = apps[app_id]
            # Existing fields remain intact
            assert item["rel_path"].endswith(".app")
            assert item["error_count"] == 0
            assert isinstance(item["mtime"], float)
            # Enriched gallery fields
            assert item["category"] == expected_cat
            assert len(item["description"]) >= 20
            assert isinstance(item["theme_color"], str)
            assert item["theme_color"].startswith("#")
            assert isinstance(item["query_kinds"], list)
            assert len(item["query_kinds"]) >= 1
            assert item["query_count"] >= 1
            assert item["chart_count"] >= 1

        assert apps["01_malloy_revenue"]["query_kinds"] == ["malloy"]
        assert apps["02_sql_duckdb_analytics"]["query_kinds"] == ["raw-sql"]
        assert apps["03_interactive_python_simulator"]["query_kinds"] == ["python"]
        assert apps["03_interactive_python_simulator"]["has_plotly"] is True
        assert apps["03_interactive_python_simulator"]["has_markdown"] is False
        assert apps["04_locked_dot_cloud"]["has_lock"] is True
        assert apps["04_locked_dot_cloud"]["query_kinds"] == ["sql_request"]
        assert apps["05_executive_board_memo"]["has_markdown"] is True
        assert apps["05_executive_board_memo"]["has_plotly"] is False
        assert apps["05_executive_board_memo"]["theme_color"] == "#1D4ED8"
        assert apps["06_launch_control_slideshow"]["has_markdown"] is True
        assert apps["06_launch_control_slideshow"]["query_kinds"] == ["python", "raw-sql"]
        assert apps["06_launch_control_slideshow"]["theme_color"] == "#7C3AED"
    finally:
        engine.malloy_engine.stop()


def test_gallery_category_fallback_inference(tmp_path: Path) -> None:
    (tmp_path / "sql_only.app").write_text(
        """<!doctype html><html><head><title>SQL Only</title>
        <query name="q" type="raw-sql">SELECT 1 AS n</query></head>
        <body><kpi source="q" col="n" title="N"/></body></html>""",
        encoding="utf-8",
    )
    (tmp_path / "py_only.app").write_text(
        """<!doctype html><html><head><title>Py Only</title>
        <query name="q" type="python">
import pandas as pd
from dot import save_df
save_df(pd.DataFrame([{"n": 1}]))
        </query></head>
        <body><kpi source="q" col="n" title="N"/></body></html>""",
        encoding="utf-8",
    )
    (tmp_path / "locked_only.app").write_text(
        """<!doctype html><html><head><title>Locked</title>
        <query name="q" type="sql" lead-table="orders">Total revenue</query></head>
        <body><kpi source="q" col="n" title="N"/></body></html>""",
        encoding="utf-8",
    )
    (tmp_path / "locked_only.app.lock").write_text("queries: []\n", encoding="utf-8")

    engine = AppRuntimeEngine(tmp_path, cache_dir=tmp_path / "cache", dev_mode=True)
    entries = {e.app_id: e for e in engine.list_apps()}
    assert entries["sql_only"].category == "SQL & Exploration"
    assert entries["sql_only"].description == ""
    assert entries["py_only"].category == "Python & Simulation"
    assert entries["locked_only"].category == "Dot Cloud Lockfile"


def test_validate_execute_all_six_examples_zero_errors(tmp_path: Path) -> None:
    runner = CliRunner()
    res = runner.invoke(cli, ["validate", "--execute", "--json", str(EXAMPLES_DIR)])
    assert res.exit_code == 0, res.output
    data = json.loads(res.output)
    assert data["ok"] is True
    assert data["apps_checked"] == 6
    assert data["error_count"] == 0

    # Also verify action query on 06_launch_control_slideshow returns confirmation message
    engine = AppRuntimeEngine(EXAMPLES_DIR, cache_dir=tmp_path / "cache", dev_mode=True)
    try:
        ds, _arts = engine.execute_named_query("06_launch_control_slideshow", "record_signoff")
        assert ds.status == "completed"
        assert ds.message
        assert "Session sign-off preview recorded" in ds.message
    finally:
        engine.malloy_engine.stop()


def test_migrate_welcome_to_dot_apps_converts_all_four_charts(tmp_path: Path) -> None:
    app_file = tmp_path / "welcome-to-dot-apps.app"
    app_file.write_text(WELCOME_TO_DOT_APPS_SOURCE, encoding="utf-8")

    # Before migration: 4 unmigrated chart warnings
    engine_before = AppRuntimeEngine(app_file, cache_dir=tmp_path / "cache_before", dev_mode=True)
    issues_before = engine_before.validate_all(run_explain=True, execute=False)
    unmigrated_before = [i for i in issues_before if i.code == "WARN-CHART-REQUEST-UNMIGRATED"]
    assert len(unmigrated_before) == 4
    assert all("dot-app migrate" in (i.fix or "") for i in unmigrated_before)

    runner = CliRunner()

    # Dry run does not touch file and emits diff + JSON
    dry = runner.invoke(cli, ["migrate", str(app_file), "--dry-run", "--json"])
    assert dry.exit_code == 0, dry.output
    dry_payload = json.loads(dry.output)
    assert dry_payload["mode"] == "dry-run"
    assert dry_payload["results"][0]["changed"] is True
    assert dry_payload["results"][0]["written"] is False
    assert app_file.read_text(encoding="utf-8") == WELCOME_TO_DOT_APPS_SOURCE

    # Write mode migrates all 4 charts cleanly and validates with 0 errors
    written = runner.invoke(cli, ["migrate", str(app_file), "--write", "--json"])
    assert written.exit_code == 0, written.output
    payload = json.loads(written.output)
    assert payload["ok"] is True
    assert payload["mode"] == "write"
    r0 = payload["results"][0]
    assert r0["written"] is True
    assert len(r0["migrated_charts"]) == 4
    assert len(r0["validation_errors"]) == 0

    by_source = {c["source"]: c for c in r0["migrated_charts"]}
    assert by_source["monthly_revenue"]["added_attrs"]["x"] == "month"
    assert by_source["monthly_revenue"]["added_attrs"]["y"] == "ramen,snacks,drinks"
    assert by_source["monthly_revenue"]["added_attrs"]["mode"] == "stacked"
    assert by_source["monthly_revenue"]["added_attrs"]["fmt"] == "currency"

    assert by_source["user_growth"]["added_attrs"]["x"] == "month"
    assert by_source["user_growth"]["added_attrs"]["y"] == "new_users,returning_users"

    assert by_source["revenue_by_category"]["added_attrs"]["x"] == "category"
    assert by_source["revenue_by_category"]["added_attrs"]["y"] == "revenue"
    assert by_source["revenue_by_category"]["added_attrs"]["show-values"] == "true"

    assert by_source["traffic_sources"]["after_type"] == "bar-h"
    assert by_source["traffic_sources"]["added_attrs"]["x"] == "source"
    assert by_source["traffic_sources"]["added_attrs"]["y"] == "visitors"
    assert by_source["traffic_sources"]["added_attrs"]["sort"] == "desc"

    # Re-validate with --execute: 0 errors and 0 WARN-CHART-REQUEST-UNMIGRATED warnings
    engine_after = AppRuntimeEngine(app_file, cache_dir=tmp_path / "cache_after", dev_mode=True)
    issues_after = engine_after.validate_all(run_explain=True, execute=True)
    errors_after = [i for i in issues_after if i.severity == "error"]
    unmigrated_after = [i for i in issues_after if i.code == "WARN-CHART-REQUEST-UNMIGRATED"]
    assert errors_after == []
    assert unmigrated_after == []
    assert 'request="' not in app_file.read_text(encoding="utf-8")


def test_sibling_chart_json_artifact_loading_and_migrate_artifacts_dir(tmp_path: Path) -> None:
    artifacts_src = tmp_path / "exported_artifacts"
    artifacts_src.mkdir()
    sample_map_fig = {
        "data": [{"type": "choropleth", "locations": ["DEU", "FRA"], "z": [2.4, 2.1]}],
        "layout": {"title": {"text": "EU Inflation"}},
    }
    (artifacts_src / "map_inflation.chart.json").write_text(json.dumps(sample_map_fig), encoding="utf-8")

    app_file = tmp_path / "eu_macro.app"
    app_file.write_text(
        """<!doctype html>
<html lang="en">
<head>
  <title>EU Macro</title>
  <query name="inflation" type="data">
    [{"iso3": "DEU", "rate": 2.4}, {"iso3": "FRA", "rate": 2.1}]
  </query>
</head>
<body>
  <chart id="map_inflation" source="inflation" type="map" title="Inflation Map" request="Choropleth map of Europe inflation"/>
</body>
</html>
""",
        encoding="utf-8",
    )

    runner = CliRunner()
    res = runner.invoke(
        cli,
        ["migrate", str(app_file), "--artifacts-dir", str(artifacts_src), "--write", "--json"],
    )
    assert res.exit_code == 0, res.output
    data = json.loads(res.output)
    assert data["ok"] is True
    assert data["results"][0]["copied_artifacts"] == ["eu_macro.assets/map_inflation.chart.json"]
    assert (tmp_path / "eu_macro.assets" / "map_inflation.chart.json").is_file()

    # Runtime loads sibling *.chart.json into `artifacts` dict without any LLM calls
    engine = AppRuntimeEngine(app_file, cache_dir=tmp_path / "cache", dev_mode=True)
    client = TestClient(create_app(engine))
    rt = client.post("/api/apps/eu_macro/runtime", json={"params": {}})
    assert rt.status_code == 200
    body = rt.json()
    assert "map_inflation" in body["artifacts"]
    art = body["artifacts"]["map_inflation"]
    assert art["status"] == "compiled"
    assert art["kind"] == "plotly"
    assert art["output"]["data"][0]["type"] == "choropleth"

    # Validate has 0 errors and 0 unmigrated warnings
    issues = engine.validate_all(run_explain=True, execute=True)
    assert [i for i in issues if i.severity == "error"] == []
    assert [i for i in issues if i.code == "WARN-CHART-REQUEST-UNMIGRATED"] == []


def test_migrate_eject_lock(tmp_path: Path) -> None:
    shutil.copy2(EXAMPLES_DIR / "04_locked_dot_cloud.app", tmp_path / "locked.app")
    shutil.copy2(EXAMPLES_DIR / "04_locked_dot_cloud.app.lock", tmp_path / "locked.app.lock")
    shutil.copy2(EXAMPLES_DIR / "connections.yaml", tmp_path / "connections.yaml")
    shutil.copytree(EXAMPLES_DIR / "data", tmp_path / "data")

    runner = CliRunner()
    res = runner.invoke(cli, ["migrate", str(tmp_path / "locked.app"), "--eject-lock", "--write", "--json"])
    assert res.exit_code == 0, res.output
    payload = json.loads(res.output)
    assert payload["ok"] is True
    assert payload["results"][0]["ejected_queries"] == ["regional_summary"]
    assert 'type="raw-sql"' in (tmp_path / "locked.app").read_text(encoding="utf-8")


def test_cli_examples_list_and_copy(tmp_path: Path) -> None:
    runner = CliRunner()

    # List mode
    listed = runner.invoke(cli, ["examples", "--json"])
    assert listed.exit_code == 0, listed.output
    items = json.loads(listed.output)["examples"]
    assert len(items) == 6
    assert {i["slug"] for i in items} == {
        "01_malloy_revenue",
        "02_sql_duckdb_analytics",
        "03_interactive_python_simulator",
        "04_locked_dot_cloud",
        "05_executive_board_memo",
        "06_launch_control_slideshow",
    }

    # Copy partial slug `memo` + verify external SQL & warehouse DB copied and validate cleanly
    memo_dir = tmp_path / "memo_copy"
    copied_memo = runner.invoke(cli, ["examples", "memo", "--dir", str(memo_dir)])
    assert copied_memo.exit_code == 0, copied_memo.output
    assert (memo_dir / "05_executive_board_memo.app").is_file()
    assert (memo_dir / "queries" / "segment_quarter_matrix.sql").is_file()
    assert (memo_dir / "connections.yaml").is_file()
    assert (memo_dir / "data" / "warehouse.duckdb").is_file()

    val_memo = runner.invoke(cli, ["validate", "--execute", str(memo_dir)])
    assert val_memo.exit_code == 0, val_memo.output

    # Copy partial slug `slideshow` + verify external Python script copied and validates cleanly
    deck_dir = tmp_path / "deck_copy"
    copied_deck = runner.invoke(cli, ["examples", "slideshow", "--dir", str(deck_dir)])
    assert copied_deck.exit_code == 0, copied_deck.output
    assert (deck_dir / "06_launch_control_slideshow.app").is_file()
    assert (deck_dir / "scripts" / "readiness_score.py").is_file()
    assert (deck_dir / "data" / "warehouse.duckdb").is_file()

    val_deck = runner.invoke(cli, ["validate", "--execute", str(deck_dir)])
    assert val_deck.exit_code == 0, val_deck.output


def test_llms_txt_present_and_complete() -> None:
    llms_path = REPO_ROOT / "llms.txt"
    assert llms_path.is_file()
    text = llms_path.read_text(encoding="utf-8")
    assert "dot-app migrate" in text
    assert "dot-app examples" in text
    assert "skills/dot-app/SKILL.md" in text
    assert "raw-sql" in text
    assert "malloy" in text
    assert "python" in text
