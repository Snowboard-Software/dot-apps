"""Comprehensive end-to-end backend tests for dot-apps."""

from __future__ import annotations

import json
import os
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from dot_apps.auth import AuthConfig
from dot_apps.lock import compute_entry_digest
from dot_apps.parser import parse_dot_html
from dot_apps.python_runner import run_python_query
from dot_apps.runtime import AppRuntimeEngine
from dot_apps.server import create_app

EXAMPLES_DIR = Path(__file__).resolve().parent.parent / "examples"


def test_parse_literal_malloy_and_interactive_tags():
    src = """<!doctype html>
<html><head>
  <title>Test App</title>
  <meta name="model" content="malloy/sales.malloy">
  <filter name="upload" type="file" accept=".csv" label="Upload"/>
  <filter name="rate" type="slider" min="0" max="10" default="5"/>
  <query name="m1" type="malloy">
    run: orders -> { aggregate: c is count() }
  </query>
  <query name="act" type="python" trigger="action" uses="rate">
    from dot import set_message
    set_message("done")
  </query>
</head><body>
  <filter-bar/>
  <chart source="m1" type="plotly"/>
  <button action="act">Run</button>
</body></html>"""
    doc, errs = parse_dot_html(src)
    assert errs == []
    assert doc.default_model == "malloy/sales.malloy"
    assert doc.config.params["upload"].type == "file"
    assert doc.config.params["upload"].accept == ".csv"
    q_by_name = {q.name: q for q in doc.queries}
    assert q_by_name["m1"].kind == "malloy"
    assert q_by_name["m1"].model == "malloy/sales.malloy"
    assert q_by_name["act"].on_demand is True
    assert q_by_name["act"].trigger == "action"


def test_parse_dot_cloud_nl_malloy_preserves_request_kind():
    src = """<!doctype html>
<html><head>
  <title>Cloud App</title>
  <query name="nl_m" type="malloy" lead-table="malloy.sl.orders">
    Total revenue by region.
  </query>
</head><body>
  <data-table source="nl_m"/>
</body></html>"""
    doc, errs = parse_dot_html(src)
    assert errs == []
    assert doc.queries[0].kind == "sql_request"


def test_python_runner_strips_warehouse_secrets(monkeypatch):
    monkeypatch.setenv("SNOWFLAKE_PASSWORD", "super-secret-sf-pw")
    monkeypatch.setenv("DATABASE_URL", "postgres://user:secret@host/db")
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", "aws-top-secret")

    code = """
import os
import pandas as pd
from dot import params, save_df

leaked = {k: os.environ.get(k) for k in ("SNOWFLAKE_PASSWORD", "DATABASE_URL", "AWS_SECRET_ACCESS_KEY")}
save_df(pd.DataFrame([{"leaked_any": any(leaked.values()), "rate": params["rate"]}]))
"""
    res = run_python_query(
        code=code,
        query_name="check_env",
        inputs={},
        params={"rate": 7.5},
        mode="subprocess",
    )
    assert res.ok, res.error
    assert res.df is not None
    assert bool(res.df["leaked_any"].iloc[0]) is False
    assert float(res.df["rate"].iloc[0]) == 7.5


def test_python_runner_disabled_mode():
    res = run_python_query(
        code="from dot import save_df; save_df([{'a': 1}])",
        query_name="q",
        inputs={},
        params={},
        mode="disabled",
    )
    assert not res.ok
    assert "disabled" in (res.error or "").lower()


def test_duckdb_sql_and_filter_option_synthesis():
    engine = AppRuntimeEngine(EXAMPLES_DIR, dev_mode=True)
    events = list(engine.stream_app_runtime("02_sql_duckdb_analytics", param_values={"region": ["EMEA"]}))
    datasets = {e["query_name"]: e["dataset"] for e in events if e["type"] == "dataset"}

    assert datasets["summary"]["status"] == "completed", datasets["summary"].get("error")
    assert datasets["summary"]["row_count"] == 1
    assert datasets["summary"]["rows"][0]["total_revenue"] > 0

    # Catalog-free synthesized dropdown options for region & product
    assert "_opts_region" in datasets
    regions = [r["region"] for r in datasets["_opts_region"]["rows"]]
    assert set(regions) == {"APAC", "EMEA", "LATAM", "North America"}

    # On-demand query should not run during initial stream, only via execute_named_query
    assert "region_detail" not in datasets
    detail_ds, _ = engine.execute_named_query("02_sql_duckdb_analytics", "region_detail", param_values={"region": ["APAC"]})
    assert detail_ds.status == "completed"
    assert all(r["region"] == "APAC" for r in detail_ds.rows)


def test_malloy_literal_execution_and_param_binding():
    engine = AppRuntimeEngine(EXAMPLES_DIR, dev_mode=True)
    all_events = list(engine.stream_app_runtime("01_malloy_revenue"))
    all_ds = {e["query_name"]: e["dataset"] for e in all_events if e["type"] == "dataset"}
    assert all_ds["headline"]["status"] == "completed", all_ds["headline"].get("error")
    total_all = all_ds["headline"]["rows"][0]["total_revenue"]
    assert total_all > 1_000_000
    assert all_ds["headline"]["warehouse_sql"]

    # Filtered Malloy execution (multi-select + select)
    filt_events = list(
        engine.stream_app_runtime(
            "01_malloy_revenue",
            param_values={"region": ["North America"], "segment": "Enterprise"},
        )
    )
    filt_ds = {e["query_name"]: e["dataset"] for e in filt_events if e["type"] == "dataset"}
    assert filt_ds["headline"]["status"] == "completed", filt_ds["headline"].get("error")
    total_filt = filt_ds["headline"]["rows"][0]["total_revenue"]
    assert 0 < total_filt < total_all

    # Catalog-free Malloy filter options synthesized cleanly
    assert "_opts_region" in all_ds
    assert all_ds["_opts_region"]["status"] == "completed"
    assert len(all_ds["_opts_region"]["rows"]) == 4


def test_interactive_python_sliders_plotly_upload_and_action():
    engine = AppRuntimeEngine(EXAMPLES_DIR, dev_mode=True)
    app = create_app(engine)
    client = TestClient(app)

    # 1. Run with slider overrides -> Plotly figure artifact generated
    resp = client.post(
        "/api/apps/03_interactive_python_simulator/runtime",
        json={"params": {"starting_arr": 2000, "monthly_growth": 10, "monthly_churn": 1, "horizon_months": "12"}},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["datasets"]["forecast_table"]["status"] == "completed"
    assert body["datasets"]["forecast_table"]["row_count"] == 12
    assert body["datasets"]["forecast_kpis"]["rows"][0]["ending_arr"] > 2_000_000
    assert "fan_chart" in body["artifacts"]
    assert body["artifacts"]["fan_chart"]["kind"] == "plotly"
    assert len(body["artifacts"]["fan_chart"]["output"]["data"]) == 3

    # 2. Upload custom CSV via `<filter type="file">` and re-run
    csv_bytes = b"month,arr,net_mrr_added\nM01,100000,5000\nM02,125000,6200\n"
    up = client.post(
        "/api/apps/03_interactive_python_simulator/uploads",
        files={"file": ("custom.csv", csv_bytes, "text/csv")},
    )
    assert up.status_code == 200
    upload_info = up.json()
    resp2 = client.post(
        "/api/apps/03_interactive_python_simulator/runtime",
        json={"params": {"uploaded_plan": upload_info["upload_id"]}},
    )
    assert resp2.status_code == 200
    rows = resp2.json()["datasets"]["forecast_table"]["rows"]
    assert len(rows) == 2
    assert rows[1]["arr"] == 125000

    # 3. Trigger action button `<button action="save_scenario">`
    act = client.post(
        "/api/apps/03_interactive_python_simulator/actions/save_scenario",
        json={"params": {"starting_arr": 2000, "monthly_growth": 8, "monthly_churn": 1, "horizon_months": "12"}},
    )
    assert act.status_code == 200
    assert act.json()["ok"] is True
    assert "Scenario snapshot captured (session preview):" in act.json()["message"]


def test_lockfile_replay_and_tamper_detection(tmp_path: Path):
    # Valid lockfile in examples runs offline with zero LLM
    engine = AppRuntimeEngine(EXAMPLES_DIR, dev_mode=True)
    events = list(engine.stream_app_runtime("04_locked_dot_cloud", param_values={"region": "EMEA"}))
    ds = {e["query_name"]: e["dataset"] for e in events if e["type"] == "dataset"}
    assert ds["regional_summary"]["status"] == "completed"
    assert len(ds["regional_summary"]["rows"]) == 1
    assert ds["regional_summary"]["rows"][0]["region"] == "EMEA"

    # Tampered lockfile digest must fail loud
    app_file = tmp_path / "tampered.app"
    app_file.write_text(
        """<html><head><title>T</title>
        <query name="q" type="sql" lead-table="orders">Total</query>
        </head><body><data-table source="q"/></body></html>""",
        encoding="utf-8",
    )
    (tmp_path / "tampered.app.lock").write_text(
        f"""queries:
  - name: q
    kind: sql_request
    compiled: "SELECT 1 AS x"
    digest: "{compute_entry_digest('SELECT 2 AS x')}"
""",
        encoding="utf-8",
    )
    t_engine = AppRuntimeEngine(tmp_path, dev_mode=True)
    t_events = list(t_engine.stream_app_runtime("tampered"))
    t_ds = {e["query_name"]: e["dataset"] for e in t_events if e["type"] == "dataset"}
    assert t_ds["q"]["status"] == "failed"
    assert "lock" in (t_ds["q"]["error"] or "").lower()


def test_proxy_auth_viewer_rls_and_memo_isolation(tmp_path: Path):
    app_file = tmp_path / "rls.app"
    app_file.write_text(
        """<!doctype html>
<html><head>
  <title>RLS App</title>
  <filter name="my_region" type="select" default="${attr.region}" label="Region"/>
  <filter name="my_email" type="text" default="${user_email}" label="Email"/>
  <query name="scoped" type="raw-sql" connection="duckdb">
    SELECT $my_region AS region, $my_email AS email
  </query>
</head><body><data-table source="scoped"/></body></html>""",
        encoding="utf-8",
    )
    engine = AppRuntimeEngine(tmp_path, dev_mode=False, default_ttl_s=300)
    app = create_app(engine, auth_config=AuthConfig(mode="proxy", require_auth=True))
    client = TestClient(app)

    # Unauthenticated -> 401
    assert client.get("/api/apps").status_code == 401

    # Viewer A (EMEA)
    r_a = client.post(
        "/api/apps/rls/runtime",
        json={"params": {}},
        headers={"X-Forwarded-Email": "alice@acme.com", "X-Forwarded-Attr-Region": "EMEA"},
    )
    assert r_a.status_code == 200
    assert r_a.json()["datasets"]["scoped"]["rows"] == [{"region": "EMEA", "email": "alice@acme.com"}]

    # Viewer B (APAC) must NEVER hit Viewer A's cached rows
    r_b = client.post(
        "/api/apps/rls/runtime",
        json={"params": {}},
        headers={"X-Forwarded-Email": "bob@acme.com", "X-Forwarded-Attr-Region": "APAC"},
    )
    assert r_b.status_code == 200
    assert r_b.json()["datasets"]["scoped"]["rows"] == [{"region": "APAC", "email": "bob@acme.com"}]


def test_sse_stream_state_store_and_asset_traversal(tmp_path: Path):
    assets_dir = tmp_path / "assets"
    assets_dir.mkdir()
    (assets_dir / "logo.txt").write_text("ok-asset", encoding="utf-8")
    (tmp_path / "secret.txt").write_text("do-not-read", encoding="utf-8")
    (tmp_path / "demo.app").write_text(
        """<html><head><title>Demo</title>
        <query name="d" type="data">[{"x": 1}]</query>
        </head><body><data-table source="d"/></body></html>""",
        encoding="utf-8",
    )

    engine = AppRuntimeEngine(tmp_path, dev_mode=True)
    app = create_app(engine)
    client = TestClient(app)

    # SSE stream emits dataset + done
    with client.stream("POST", "/api/apps/demo/runtime/stream", json={"params": {}}) as resp:
        assert resp.status_code == 200
        events = [
            json.loads(line[6:])
            for line in resp.iter_lines()
            if line.startswith("data: ")
        ]
    types = [e["type"] for e in events]
    assert "dataset" in types and types[-1] == "done"

    # dot.store persistence
    assert client.post("/api/apps/demo/state", json={"key": "pinned", "value": ["a", "b"]}).status_code == 200
    assert client.get("/api/apps/demo/state").json()["state"] == {"pinned": ["a", "b"]}

    # Safe asset serving vs path traversal blocked
    assert client.get("/api/apps/demo/assets/logo.txt").status_code == 200
    assert client.get("/api/apps/demo/assets/../secret.txt").status_code == 404


def test_validate_all_examples_passes():
    engine = AppRuntimeEngine(EXAMPLES_DIR, dev_mode=True)
    issues = engine.validate_all(run_explain=True)
    assert issues == [], f"Validation issues: {issues}"
