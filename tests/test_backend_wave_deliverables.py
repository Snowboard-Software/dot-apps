"""Tests for workspace static export, _defaults.app inheritance, Malloy fallback, /source API, and snowflake-sdk fix."""

from __future__ import annotations

import asyncio
import json
import re
import shutil
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import pytest
import yaml
from fastapi.testclient import TestClient
from typer.testing import CliRunner

from dot_apps.auth import AuthConfig
from dot_apps.cli import cli
from dot_apps.connectors import is_malloy_engine_available
from dot_apps.export import build_static_bundle, export_workspace
from dot_apps.lock import AppLock, AppLockEntry, compute_entry_digest, write_app_lock
from dot_apps.runtime import AppRuntimeEngine, discover_apps
from dot_apps.server import _ReloadHub, _watch_workspace, create_app

REPO_ROOT = Path(__file__).resolve().parent.parent
EXAMPLES_DIR = REPO_ROOT / "examples"


def _extract_bundle_from_html(html_text: str) -> dict[str, Any]:
    m = re.search(r"window\.__DOT_APP_STATIC_BUNDLE__\s*=\s*(\{.*?\});\s*</script>", html_text, re.DOTALL)
    assert m is not None, "Expected embedded window.__DOT_APP_STATIC_BUNDLE__ JSON in HTML"
    parsed = json.loads(m.group(1))
    assert isinstance(parsed, dict)
    return parsed


# ── 1. Workspace static site export + single-app backwards compatibility ─────


def test_workspace_static_export_cli_and_schema(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DOT_APPS_DISABLE_MALLOY_ENGINE", "1")
    out_dir = tmp_path / "site"
    runner = CliRunner()
    res = runner.invoke(
        cli,
        ["export", str(EXAMPLES_DIR), "-o", str(out_dir), "--title", "Showcase Gallery"],
    )
    assert res.exit_code == 0, res.output
    index_path = out_dir / "index.html"
    assert index_path.is_file()
    assert (out_dir / ".nojekyll").is_file()

    bundle = _extract_bundle_from_html(index_path.read_text(encoding="utf-8"))
    assert bundle["version"] == 2
    assert bundle["mode"] == "gallery"
    assert bundle["config"]["title"] == "Showcase Gallery"
    assert bundle["config"]["dev"] is False
    assert bundle["config"]["static"] is True
    assert isinstance(bundle["config"]["exported_at"], str)
    assert len(bundle["config"]["exported_at"]) > 10

    # Compare metadata list against /api/apps
    engine = AppRuntimeEngine(EXAMPLES_DIR, cache_dir=tmp_path / "cache", dev_mode=False)
    try:
        client = TestClient(create_app(engine, auth_config=AuthConfig(mode="none")))
        api_apps = client.get("/api/apps").json()["apps"]
        assert [a["id"] for a in bundle["apps"]] == [a["id"] for a in api_apps]
        assert len(bundle["apps"]) == 6
        assert set(bundle["apps"][0].keys()) == set(api_apps[0].keys())
    finally:
        engine.malloy_engine.stop()

    apps_data = bundle["apps_data"]
    assert set(apps_data.keys()) == {a["id"] for a in bundle["apps"]}
    for app_id, entry in apps_data.items():
        assert set(entry.keys()) == {"shell", "datasets", "artifacts", "source", "compiled_sql"}
        assert entry["shell"]["id"] == app_id
        assert isinstance(entry["source"], str)
        assert "<html" in entry["source"].lower()
        for qname, ds in entry["datasets"].items():
            assert ds["status"] == "completed", f"{app_id}:{qname} failed: {ds.get('error')}"

    assert apps_data["01_malloy_revenue"]["compiled_sql"] is not None
    assert "SUM(revenue)" in apps_data["01_malloy_revenue"]["compiled_sql"]
    assert apps_data["04_locked_dot_cloud"]["compiled_sql"] is not None
    assert apps_data["03_interactive_python_simulator"]["compiled_sql"] is None


def test_single_app_export_backwards_compatible_with_source_and_sql(tmp_path: Path) -> None:
    out_html = tmp_path / "single.html"
    runner = CliRunner()
    res = runner.invoke(
        cli,
        ["export", str(EXAMPLES_DIR / "02_sql_duckdb_analytics.app"), "-o", str(out_html)],
    )
    assert res.exit_code == 0, res.output
    assert out_html.is_file()

    bundle = _extract_bundle_from_html(out_html.read_text(encoding="utf-8"))
    # Backwards-compatible v1 single-app keys
    assert bundle["appId"] == "02_sql_duckdb_analytics"
    assert bundle["title"] == "DuckDB SQL Explorer"
    assert "shell" in bundle
    assert "datasets" in bundle
    assert "artifacts" in bundle
    assert "paramValues" in bundle
    # New source + compiled_sql keys
    assert isinstance(bundle["source"], str)
    assert "DuckDB SQL Explorer" in bundle["source"]
    assert isinstance(bundle["compiled_sql"], str)
    assert "SELECT" in bundle["compiled_sql"].upper()


def test_pages_workflow_exists_and_exports_examples() -> None:
    wf_path = REPO_ROOT / ".github" / "workflows" / "pages.yml"
    assert wf_path.is_file()
    raw = wf_path.read_text(encoding="utf-8")
    parsed = yaml.safe_load(raw)
    assert isinstance(parsed, dict)
    on_block = parsed.get("on") or parsed.get(True)
    assert isinstance(on_block, dict)
    assert "workflow_dispatch" in on_block
    assert "dot-app export ./examples -o ./_site" in raw


# ── 2. Shared workspace defaults (`_defaults.app`) ───────────────────────────


def test_workspace_defaults_discovery_merging_validation_and_export(tmp_path: Path) -> None:
    (tmp_path / "_defaults.app").write_text(
        """<!doctype html>
<html>
<head>
  <theme color="#0F766E" base="slate" radius="0.6" space="2" font="IBM Plex Serif" card-style="bordered"/>
  <filter name="region" type="select" label="Region" options="NA,EU,APAC" default="NA"/>
  <filter name="unused_shared" type="select" label="Shared Unused" options="A,B" default="A"/>
</head>
<body></body>
</html>
""",
        encoding="utf-8",
    )
    (tmp_path / "_helper.app").write_text(
        "<!doctype html><html><head><title>Hidden</title></head><body></body></html>",
        encoding="utf-8",
    )
    (tmp_path / "sales.app").write_text(
        """<!doctype html>
<html>
<head>
  <title>Sales Overview</title>
  <theme color="#DC2626"/>
  <filter name="product" type="select" options="Core,Pro" default="Core"/>
  <query name="items" type="raw-sql">
    SELECT $region AS region, $product AS product, 42 AS amount
  </query>
</head>
<body>
  <filter-bar filters="region,product"/>
  <data-table source="items"/>
</body>
</html>
""",
        encoding="utf-8",
    )
    # Subfolder with its own nearest `_defaults.app` overriding root `_defaults.app`
    sub = tmp_path / "finance"
    sub.mkdir()
    (sub / "_defaults.app").write_text(
        """<!doctype html>
<html>
<head>
  <theme color="#1D4ED8" base="zinc"/>
  <filter name="region" type="select" options="EMEA,AMER" default="EMEA"/>
</head>
<body></body>
</html>
""",
        encoding="utf-8",
    )
    (sub / "budget.app").write_text(
        """<!doctype html>
<html>
<head>
  <title>Budget</title>
  <query name="q" type="raw-sql">
    SELECT $region AS region, 100 AS total
  </query>
</head>
<body>
  <filter-bar filters="region"/>
  <data-table source="q"/>
</body>
</html>
""",
        encoding="utf-8",
    )

    # 1. `_defaults.app` and `_helper.app` are excluded from discovery
    discovered = discover_apps(tmp_path)
    discovered_ids = [e.app_id for e in discovered]
    assert discovered_ids == ["finance/budget", "sales"]

    engine = AppRuntimeEngine(tmp_path, cache_dir=tmp_path / ".cache", dev_mode=True)
    try:
        listed_ids = [e.app_id for e in engine.list_apps()]
        assert listed_ids == ["finance/budget", "sales"]

        # Direct access to `_defaults` fails with 404
        client = TestClient(create_app(engine, auth_config=AuthConfig(mode="none")))
        assert client.get("/api/apps/_defaults/shell").status_code == 404
        assert client.get("/api/apps/_defaults/source").status_code == 404
        assert client.get("/api/apps/_helper/shell").status_code == 404
        assert client.get("/api/apps/finance/_defaults/shell").status_code == 404

        # 2. Theme merge: app overrides color, inherits base/radius/space/font/card_style
        sales = engine.load_app("sales")
        assert sales.parse_errors == []
        assert sales.document.config.theme.color == "#DC2626"
        assert sales.document.config.theme.base == "slate"
        assert sales.document.config.theme.radius == 0.6
        assert sales.document.config.theme.space == 2
        assert sales.document.config.theme.font == "IBM Plex Serif"
        assert sales.document.config.theme.card_style == "bordered"

        # Filter merge: inherited filters prepended before app's own filters
        param_keys = list(sales.document.config.params.keys())
        assert param_keys == ["region", "unused_shared", "product"]
        assert sales.document.config.params["region"].default == "NA"
        assert sales.document.config.params["region"].inherited is True
        assert sales.document.config.params["unused_shared"].inherited is True
        assert sales.document.config.params["product"].inherited is False

        # Nearest `_defaults.app` in subfolder takes precedence for `finance/budget`
        budget = engine.load_app("finance/budget")
        assert budget.parse_errors == []
        assert budget.document.config.theme.color == "#1D4ED8"
        assert budget.document.config.theme.base == "zinc"
        assert budget.document.config.params["region"].default == "EMEA"

        # 3. Unused inherited filters do NOT trigger unused-filter warnings!
        issues = engine.validate_all(run_explain=True, execute=True)
        assert issues == [], f"Expected 0 issues (including no unused inherited filter warnings), got: {issues}"

        # 4. Cache invalidates automatically when `_defaults.app` changes
        (tmp_path / "_defaults.app").write_text(
            """<!doctype html>
<html>
<head>
  <theme color="#0F766E" base="neutral" radius="0.25"/>
  <filter name="region" type="select" options="NA,EU,APAC" default="APAC"/>
</head>
<body></body>
</html>
""",
            encoding="utf-8",
        )
        sales_reloaded = engine.load_app("sales")
        assert sales_reloaded.document.config.theme.base == "neutral"
        assert sales_reloaded.document.config.theme.radius == 0.25
        assert sales_reloaded.document.config.params["region"].default == "APAC"

        # 5. Workspace static export skips `_defaults.app` and preserves merged theme/filters
        out_dir = tmp_path / "exported_site"
        index_path, bundle = export_workspace(tmp_path, out_dir, engine=engine)
        assert index_path.is_file()
        assert [a["id"] for a in bundle["apps"]] == ["finance/budget", "sales"]
        sales_doc = bundle["apps_data"]["sales"]["shell"]["document"]
        assert sales_doc["config"]["theme"]["color"] == "#DC2626"
        assert sales_doc["config"]["theme"]["base"] == "neutral"
        assert "region" in sales_doc["config"]["params"]
    finally:
        engine.malloy_engine.stop()


def test_workspace_defaults_app_filter_overrides_default_filter_by_name(tmp_path: Path) -> None:
    (tmp_path / "_defaults.app").write_text(
        """<!doctype html>
<html><head>
  <filter name="region" type="select" options="NA,EU" default="NA"/>
</head><body></body></html>
""",
        encoding="utf-8",
    )
    (tmp_path / "override.app").write_text(
        """<!doctype html>
<html><head>
  <title>Override</title>
  <filter name="region" type="select" options="APAC,LATAM" default="APAC"/>
  <query name="q" type="raw-sql">SELECT $region AS r</query>
</head><body><data-table source="q"/></body></html>
""",
        encoding="utf-8",
    )
    engine = AppRuntimeEngine(tmp_path, cache_dir=tmp_path / ".cache")
    try:
        loaded = engine.load_app("override")
        assert loaded.document.config.params["region"].default == "APAC"
        assert loaded.document.config.params["region"].inherited is False
        ds, _ = engine.execute_named_query("override", "q")
        assert ds.status == "completed"
        assert ds.rows == [{"r": "APAC"}]
    finally:
        engine.malloy_engine.stop()


def test_workspace_defaults_skips_unused_table_backed_filter_options(tmp_path: Path) -> None:
    """Table-backed shared filters in `_defaults.app` must not synthesize `_opts_*` queries on unrelated apps."""
    import duckdb

    orders_db = tmp_path / "orders.duckdb"
    other_db = tmp_path / "other.duckdb"
    with duckdb.connect(str(orders_db)) as con:
        con.execute("CREATE TABLE orders (region VARCHAR, amount DOUBLE)")
        con.execute("INSERT INTO orders VALUES ('NA', 100), ('EU', 200), ('APAC', 300)")
    with duckdb.connect(str(other_db)) as con:
        con.execute("CREATE TABLE metrics (metric VARCHAR, val INT)")
        con.execute("INSERT INTO metrics VALUES ('uptime', 99)")

    (tmp_path / "connections.yaml").write_text(
        f"""connections:
  warehouse:
    type: duckdb
    path: "{orders_db.as_posix()}"
    default: true
  other_db:
    type: duckdb
    path: "{other_db.as_posix()}"
""",
        encoding="utf-8",
    )
    (tmp_path / "_defaults.app").write_text(
        """<!doctype html>
<html><head>
  <meta name="connection" content="warehouse"/>
  <filter name="region" type="multi-select" label="Region" table="orders" column="region"/>
</head><body></body></html>
""",
        encoding="utf-8",
    )
    # App 1: uses the shared `region` filter (should synthesize `_opts_region` on `warehouse`)
    (tmp_path / "orders_app.app").write_text(
        """<!doctype html>
<html><head>
  <title>Orders</title>
  <query name="totals" type="raw-sql">
    SELECT region, SUM(amount) AS total
    FROM orders
    WHERE ($region IS NULL OR region IN $region)
    GROUP BY 1
  </query>
</head><body>
  <filter-bar filters="region"/>
  <data-table source="totals"/>
</body></html>
""",
        encoding="utf-8",
    )
    # App 2: unrelated inline-data app (never references `region`)
    (tmp_path / "inline_app.app").write_text(
        """<!doctype html>
<html><head>
  <title>Inline Data</title>
  <query name="items" type="data">[{"k": "a", "v": 1}]</query>
</head><body><data-table source="items"/></body></html>
""",
        encoding="utf-8",
    )
    # App 3: unrelated Python-only app with bare `<filter-bar/>` (never references `region`)
    (tmp_path / "python_app.app").write_text(
        """<!doctype html>
<html><head>
  <title>Python Sim</title>
  <filter name="mult" type="number" default="2"/>
  <query name="calc" type="python" uses="mult">
import pandas as pd
from dot import params, save_df
save_df(pd.DataFrame([{"res": int(params["mult"]) * 10}]))
  </query>
</head><body><filter-bar/><data-table source="calc"/></body></html>
""",
        encoding="utf-8",
    )
    # App 4: unrelated different-database app (`other_db` has no `orders` table)
    (tmp_path / "other_db_app.app").write_text(
        """<!doctype html>
<html><head>
  <title>Other DB</title>
  <meta name="connection" content="other_db"/>
  <query name="m" type="raw-sql">SELECT metric, val FROM metrics</query>
</head><body><data-table source="m"/></body></html>
""",
        encoding="utf-8",
    )
    # App 5: locked app referencing `$region` only in its `.app.lock` compiled SQL
    locked_fp = tmp_path / "locked_orders.app"
    locked_fp.write_text(
        """<!doctype html>
<html><head>
  <title>Locked Orders</title>
  <query name="locked_totals" type="sql" lead-table="orders">Total amount by region</query>
</head><body><data-table source="locked_totals"/></body></html>
""",
        encoding="utf-8",
    )
    locked_sql = (
        "SELECT region, SUM(amount) AS total FROM orders WHERE ($region IS NULL OR region IN $region) GROUP BY 1"
    )
    write_app_lock(
        locked_fp,
        AppLock(
            queries=[
                AppLockEntry(
                    name="locked_totals",
                    kind="sql_request",
                    connector_type="duckdb",
                    connection="warehouse",
                    lead_table="orders",
                    request="Total amount by region",
                    compiled=locked_sql,
                    digest=compute_entry_digest(locked_sql),
                )
            ]
        ),
    )

    engine = AppRuntimeEngine(tmp_path, cache_dir=tmp_path / ".cache")
    try:
        orders_loaded = engine.load_app("orders_app")
        assert any(q.name == "_opts_region" for q in orders_loaded.document.queries)
        assert orders_loaded.document.config.params["region"].options_query == "_opts_region"

        locked_loaded = engine.load_app("locked_orders")
        assert any(q.name == "_opts_region" for q in locked_loaded.document.queries)
        assert locked_loaded.document.config.params["region"].options_query == "_opts_region"

        for unrelated_id in ("inline_app", "python_app", "other_db_app"):
            loaded = engine.load_app(unrelated_id)
            assert not any(q.name == "_opts_region" for q in loaded.document.queries), unrelated_id
            assert loaded.document.config.params["region"].options_query is None, unrelated_id
            for ev in engine.stream_app_runtime(unrelated_id):
                if ev["type"] == "dataset":
                    assert ev["dataset"]["status"] == "completed", f"{unrelated_id}:{ev['query_name']} failed: {ev}"

        issues = engine.validate_all(run_explain=True, execute=True)
        assert issues == [], f"Expected 0 validation issues, got: {issues}"

        out_dir = tmp_path / "site"
        index_path, bundle = export_workspace(tmp_path, out_dir, engine=engine)
        assert index_path.is_file()
        assert set(bundle["apps_data"].keys()) == {
            "inline_app",
            "locked_orders",
            "orders_app",
            "other_db_app",
            "python_app",
        }
        assert "_opts_region" in bundle["apps_data"]["orders_app"]["datasets"]
        assert "_opts_region" not in bundle["apps_data"]["other_db_app"]["datasets"]
    finally:
        engine.malloy_engine.stop()


def test_workspace_defaults_meta_inheritance_and_overrides(tmp_path: Path) -> None:
    """`<meta>` defaults in `_defaults.app` inherit before `_extract_queries()` and allow per-app overrides."""
    (tmp_path / "_defaults.app").write_text(
        """<!doctype html>
<html><head>
  <meta name="connection" content="warehouse"/>
  <meta name="model" content="malloy/sales.malloy"/>
  <meta name="lead-table" content="orders"/>
  <meta name="refresh" content="15m"/>
  <meta name="auto-cross-filter" content="false"/>
  <meta name="owner" content="data-team"/>
</head><body></body></html>
""",
        encoding="utf-8",
    )
    (tmp_path / "inherits_all.app").write_text(
        """<!doctype html>
<html><head>
  <title>Inherits Meta</title>
  <query name="sql_q" type="raw-sql">SELECT 1 AS v</query>
  <query name="malloy_q" type="malloy">run: orders -> { aggregate: c is count() }</query>
  <query name="nl_q" type="sql">Total revenue</query>
</head><body>
  <data-table source="sql_q"/>
  <data-table source="malloy_q"/>
  <data-table source="nl_q"/>
</body></html>
""",
        encoding="utf-8",
    )
    (tmp_path / "overrides_meta.app").write_text(
        """<!doctype html>
<html><head>
  <title>Overrides Meta</title>
  <meta name="connection" content="analytics"/>
  <meta name="model" content="malloy/custom.malloy"/>
  <meta name="lead-table" content="custom_orders"/>
  <meta name="refresh" content="1h"/>
  <meta name="auto-cross-filter" content="true"/>
  <meta name="owner" content="finance"/>
  <query name="sql_q" type="raw-sql">SELECT 1 AS v</query>
  <query name="malloy_q" type="malloy">run: orders -> { aggregate: c is count() }</query>
  <query name="nl_q" type="sql">Total revenue</query>
</head><body>
  <data-table source="sql_q"/>
  <data-table source="malloy_q"/>
  <data-table source="nl_q"/>
</body></html>
""",
        encoding="utf-8",
    )

    engine = AppRuntimeEngine(tmp_path, cache_dir=tmp_path / ".cache")
    try:
        inh = engine.load_app("inherits_all")
        assert inh.parse_errors == []
        assert inh.document.default_connection == "warehouse"
        assert inh.document.default_model == "malloy/sales.malloy"
        assert inh.document.default_lead_table == "orders"
        assert inh.document.refresh == "15m"
        assert inh.document.owner == "data-team"
        assert inh.document.config.auto_cross_filter is False
        by_name = {q.name: q for q in inh.document.queries}
        assert by_name["sql_q"].connection == "warehouse"
        assert by_name["sql_q"].lead_table == "orders"
        assert by_name["malloy_q"].connection == "warehouse"
        assert by_name["malloy_q"].model == "malloy/sales.malloy"
        assert by_name["nl_q"].lead_table == "orders"

        ovr = engine.load_app("overrides_meta")
        assert ovr.parse_errors == []
        assert ovr.document.default_connection == "analytics"
        assert ovr.document.default_model == "malloy/custom.malloy"
        assert ovr.document.default_lead_table == "custom_orders"
        assert ovr.document.refresh == "1h"
        assert ovr.document.owner == "finance"
        assert ovr.document.config.auto_cross_filter is True
        ovr_by_name = {q.name: q for q in ovr.document.queries}
        assert ovr_by_name["sql_q"].connection == "analytics"
        assert ovr_by_name["malloy_q"].model == "malloy/custom.malloy"
        assert ovr_by_name["nl_q"].lead_table == "custom_orders"
    finally:
        engine.malloy_engine.stop()


def test_pyproject_wheel_force_include_has_malloy_fallback_lock() -> None:
    import tomllib

    pyproject = tomllib.loads((REPO_ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    force_include = pyproject["tool"]["hatch"]["build"]["targets"]["wheel"]["force-include"]
    assert force_include.get("examples/01_malloy_revenue.app.lock") == "dot_apps/_examples/01_malloy_revenue.app.lock"
    assert (EXAMPLES_DIR / "01_malloy_revenue.app.lock").is_file()


# ── 3. Zero-Node Malloy graceful lockfile fallback vs Live Malloy ────────────


def test_malloy_live_and_no_node_fallback_parity(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # A. Live Malloy execution when malloy-engine IS available
    monkeypatch.delenv("DOT_APPS_DISABLE_MALLOY_ENGINE", raising=False)
    assert is_malloy_engine_available() is True

    live_engine = AppRuntimeEngine(EXAMPLES_DIR, cache_dir=tmp_path / "live_cache", dev_mode=True)
    try:
        live_datasets: dict[str, dict[str, Any]] = {}
        for ev in live_engine.stream_app_runtime(
            "01_malloy_revenue",
            param_values={"region": ["North America"], "segment": "Enterprise", "period": "2025-01-01..2025-06-30"},
        ):
            if ev["type"] == "dataset":
                live_datasets[ev["query_name"]] = ev["dataset"]
    finally:
        live_engine.malloy_engine.stop()

    assert len(live_datasets) == 7
    for qname, ds in live_datasets.items():
        assert ds["status"] == "completed", f"Live Malloy {qname} failed: {ds.get('error')}"
        assert ds["query_language"] == "malloy"

    # B. No-Node fallback execution via DOT_APPS_DISABLE_MALLOY_ENGINE=1
    monkeypatch.setenv("DOT_APPS_DISABLE_MALLOY_ENGINE", "1")
    assert is_malloy_engine_available() is False

    fb_engine = AppRuntimeEngine(EXAMPLES_DIR, cache_dir=tmp_path / "fb_cache", dev_mode=True)
    try:
        fb_datasets: dict[str, dict[str, Any]] = {}
        for ev in fb_engine.stream_app_runtime(
            "01_malloy_revenue",
            param_values={"region": ["North America"], "segment": "Enterprise", "period": "2025-01-01..2025-06-30"},
        ):
            if ev["type"] == "dataset":
                fb_datasets[ev["query_name"]] = ev["dataset"]

        # Verify ALL 6 showcase apps succeed with zero errors when Malloy engine is unavailable
        for entry in fb_engine.list_apps():
            for ev in fb_engine.stream_app_runtime(entry.app_id):
                if ev["type"] == "dataset":
                    assert ev["dataset"]["status"] == "completed", (
                        f"{entry.app_id}:{ev['query_name']} failed in no-Node mode: {ev['dataset'].get('error')}"
                    )
    finally:
        fb_engine.malloy_engine.stop()

    assert set(fb_datasets.keys()) == set(live_datasets.keys())
    for qname in live_datasets:
        live_ds = live_datasets[qname]
        fb_ds = fb_datasets[qname]
        assert fb_ds["status"] == "completed"
        assert fb_ds["query_language"] == "sql"
        assert fb_ds["row_count"] == live_ds["row_count"]
        assert [c["name"] for c in fb_ds["columns"]] == [c["name"] for c in live_ds["columns"]]

    assert fb_datasets["headline"]["rows"][0]["total_revenue"] == pytest.approx(
        live_datasets["headline"]["rows"][0]["total_revenue"]
    )
    assert fb_datasets["headline"]["rows"][0]["gross_margin"] == pytest.approx(
        live_datasets["headline"]["rows"][0]["gross_margin"]
    )


def test_malloy_fallback_rejects_tampered_lock_digest(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DOT_APPS_DISABLE_MALLOY_ENGINE", "1")
    app_fp = tmp_path / "m.app"
    app_fp.write_text(
        """<!doctype html>
<html><head>
  <title>Malloy Tampered</title>
  <query name="q" type="malloy">run: orders -> { aggregate: c is count() }</query>
</head><body><data-table source="q"/></body></html>
""",
        encoding="utf-8",
    )
    sql = "SELECT 1 AS c"
    write_app_lock(
        app_fp,
        AppLock(
            queries=[
                AppLockEntry(
                    name="q",
                    kind="malloy_fallback",
                    connector_type="duckdb",
                    compiled=sql,
                    digest="0000000000000000",  # bad digest
                )
            ]
        ),
    )
    engine = AppRuntimeEngine(tmp_path, cache_dir=tmp_path / ".cache")
    try:
        ds, _ = engine.execute_named_query("m", "q")
        assert ds.status == "failed"
        assert ds.error
        assert "DOT_APPS_DISABLE_MALLOY_ENGINE" in ds.error

        # Now bless the digest -> fallback executes cleanly!
        write_app_lock(
            app_fp,
            AppLock(
                queries=[
                    AppLockEntry(
                        name="q",
                        kind="malloy_fallback",
                        connector_type="duckdb",
                        compiled=sql,
                        digest=compute_entry_digest(sql),
                    )
                ]
            ),
        )
        ds_ok, _ = engine.execute_named_query("m", "q", refresh=True)
        assert ds_ok.status == "completed"
        assert ds_ok.rows == [{"c": 1}]
    finally:
        engine.malloy_engine.stop()


# ── 4. Read-only /api/apps/{app_id:path}/source endpoint ─────────────────────


def test_api_app_source_endpoint_and_security(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    secret_pw = "SUPER_SECRET_DB_PASSWORD_XYZ"
    monkeypatch.setenv("TEST_DB_SECRET", secret_pw)
    (tmp_path / "connections.yaml").write_text(
        """connections:
  warehouse:
    type: duckdb
    path: ":memory:"
    default: true
    password: "${TEST_DB_SECRET}"
""",
        encoding="utf-8",
    )
    (tmp_path / "sql_app.app").write_text(
        """<!doctype html>
<html><head>
  <title>SQL App</title>
  <query name="q1" type="raw-sql">SELECT 1 AS val</query>
</head><body><data-table source="q1"/></body></html>
""",
        encoding="utf-8",
    )
    (tmp_path / "py_only.app").write_text(
        """<!doctype html>
<html><head>
  <title>Py Only</title>
  <query name="p1" type="python">
import pandas as pd
save_df(pd.DataFrame([{"x": 1}]))
  </query>
</head><body><data-table source="p1"/></body></html>
""",
        encoding="utf-8",
    )
    (tmp_path / "rls.app").write_text(
        """<!doctype html>
<html><head>
  <title>RLS App</title>
  <filter name="tenant" type="text" default="${attr.tenant_id}"/>
  <query name="q" type="raw-sql">SELECT $tenant AS t</query>
</head><body><data-table source="q"/></body></html>
""",
        encoding="utf-8",
    )

    # A. Proxy auth enforced identically to /shell
    engine = AppRuntimeEngine(tmp_path, cache_dir=tmp_path / ".cache")
    try:
        proxy_client = TestClient(create_app(engine, auth_config=AuthConfig.from_env("proxy")))
        assert proxy_client.get("/api/apps/sql_app/source").status_code == 401

        ok_resp = proxy_client.get("/api/apps/sql_app/source", headers={"X-Forwarded-Email": "alice@example.com"})
        assert ok_resp.status_code == 200
        body = ok_resp.json()
        assert body["app_id"] == "sql_app"
        assert body["filename"] == "sql_app.app"
        assert "<title>SQL App</title>" in body["source"]
        assert body["lock_filename"] is None
        assert body["compiled_sql"] is not None
        assert "SELECT 1 AS val" in body["compiled_sql"]
        assert secret_pw not in json.dumps(body)

        # Python-only app returns compiled_sql=None
        py_resp = proxy_client.get("/api/apps/py_only/source", headers={"X-Forwarded-Email": "alice@example.com"})
        assert py_resp.status_code == 200
        assert py_resp.json()["compiled_sql"] is None
        assert py_resp.json()["lock_filename"] is None

        # Viewer RLS missing required attribute -> 403 (same as /shell)
        rls_resp = proxy_client.get("/api/apps/rls/source", headers={"X-Forwarded-Email": "alice@example.com"})
        assert rls_resp.status_code == 403

        # Path traversal blocked -> 404
        assert (
            proxy_client.get("/api/apps/..%2Fconnections/source", headers={"X-Forwarded-Email": "a@b.com"}).status_code
            == 404
        )
        assert proxy_client.get("/api/apps/missing/source", headers={"X-Forwarded-Email": "a@b.com"}).status_code == 404
    finally:
        engine.malloy_engine.stop()

    # B. Locked example app returns lock_filename + formatted SQL
    ex_engine = AppRuntimeEngine(EXAMPLES_DIR, cache_dir=tmp_path / ".ex_cache")
    try:
        ex_client = TestClient(create_app(ex_engine, auth_config=AuthConfig(mode="none")))
        locked_resp = ex_client.get("/api/apps/04_locked_dot_cloud/source")
        assert locked_resp.status_code == 200
        locked_data = locked_resp.json()
        assert locked_data["app_id"] == "04_locked_dot_cloud"
        assert locked_data["filename"] == "04_locked_dot_cloud.app"
        assert locked_data["lock_filename"] == "04_locked_dot_cloud.app.lock"
        assert "SELECT region, SUM(revenue)" in locked_data["compiled_sql"]

        # Single-app bundle also includes source & compiled_sql
        loaded = ex_engine.load_app("04_locked_dot_cloud")
        bundle = build_static_bundle(loaded, datasets={}, artifacts={}, workspace_root=ex_engine.workspace_root)
        assert bundle["source"] == loaded.source
        assert bundle["compiled_sql"] is not None
        assert "SELECT region" in bundle["compiled_sql"]
    finally:
        ex_engine.malloy_engine.stop()


# ── 5. Dependabot alert #5 (`snowflake-sdk >= 3.3.0`) ────────────────────────


def test_malloy_engine_snowflake_sdk_version() -> None:
    pkg_json = json.loads((REPO_ROOT / "packages" / "malloy-engine" / "package.json").read_text(encoding="utf-8"))
    assert "snowflake-sdk" in pkg_json.get("overrides", {})

    lock_json = json.loads((REPO_ROOT / "packages" / "malloy-engine" / "package-lock.json").read_text(encoding="utf-8"))
    pkg_entry = lock_json["packages"]["node_modules/snowflake-sdk"]
    version_parts = tuple(int(p) for p in pkg_entry["version"].split(".")[:3])
    assert version_parts >= (3, 3, 0), f"Expected snowflake-sdk >= 3.3.0, got {pkg_entry['version']}"


def test_malloy_fallback_when_node_binary_missing(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("DOT_APPS_DISABLE_MALLOY_ENGINE", raising=False)
    monkeypatch.delenv("MALLOY_ENGINE_URL", raising=False)
    monkeypatch.setattr(shutil, "which", lambda _cmd: None)
    assert is_malloy_engine_available() is False

    engine = AppRuntimeEngine(EXAMPLES_DIR, cache_dir=tmp_path / ".cache", dev_mode=True)
    try:
        ds, _ = engine.execute_named_query("01_malloy_revenue", "headline")
        assert ds.status == "completed"
        assert ds.query_language == "sql"
        assert ds.row_count == 1
        assert ds.rows[0]["total_revenue"] > 0
    finally:
        engine.malloy_engine.stop()


def test_defaults_app_triggers_dev_hot_reload(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    defaults_fp = tmp_path / "_defaults.app"
    defaults_fp.write_text(
        '<!doctype html><html><head><theme color="#0F766E"/></head><body></body></html>',
        encoding="utf-8",
    )
    (tmp_path / "app.app").write_text(
        '<!doctype html><html><head><title>A</title><query name="q" type="raw-sql">SELECT 1 AS x</query></head>'
        '<body><data-table source="q"/></body></html>',
        encoding="utf-8",
    )
    engine = AppRuntimeEngine(tmp_path, cache_dir=tmp_path / ".cache", dev_mode=True)
    try:
        assert engine.load_app("app").document.config.theme.color == "#0F766E"

        # Simulate watchfiles reporting a modification to `_defaults.app`
        import watchfiles

        async def _fake_awatch(*_paths: Any) -> AsyncIterator[set[tuple[Any, str]]]:
            defaults_fp.write_text(
                '<!doctype html><html><head><theme color="#1D4ED8"/></head><body></body></html>',
                encoding="utf-8",
            )
            yield {(watchfiles.Change.modified, str(defaults_fp))}

        monkeypatch.setattr(watchfiles, "awatch", _fake_awatch)

        broadcasts: list[dict[str, Any]] = []

        class _FakeHub(_ReloadHub):
            async def broadcast(self, payload: dict[str, Any]) -> None:
                broadcasts.append(payload)

        asyncio.run(_watch_workspace(engine, _FakeHub()))
        assert broadcasts == [{"type": "reload", "files": ["_defaults.app"]}]
        assert engine.load_app("app").document.config.theme.color == "#1D4ED8"
    finally:
        engine.malloy_engine.stop()
