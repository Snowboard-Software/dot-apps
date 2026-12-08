"""Regression tests for all 12 backend/CLI/packaging/security findings from Codex Round 3."""

from __future__ import annotations

import json
import os
import re
import stat
import sys
import types
from pathlib import Path

import duckdb
import pytest
from fastapi.testclient import TestClient
from typer.testing import CliRunner

from dot_apps.auth import AuthConfig
from dot_apps.cli import _canonicalize_cli_filters, cli
from dot_apps.connectors.config import ConnectionConfig, ConnectionsRegistry
from dot_apps.connectors.malloy_executor import synthesize_malloy_config_from_project
from dot_apps.connectors.sql_executor import execute_sql
from dot_apps.export import build_static_bundle, build_static_html
from dot_apps.lock import AppLock, AppLockEntry, compute_entry_digest, eject_locked_queries_to_source, write_app_lock
from dot_apps.migrate import _sql_read_only_violation, migrate_app_file
from dot_apps.parser import parse_dot_html
from dot_apps.parser.app_models import ColumnDef, DatasetResult
from dot_apps.parser.app_query_bodies import mask_query_bodies, query_bodies
from dot_apps.python_runner.runner import _run_cold_subprocess
from dot_apps.runtime.engine import AppRuntimeEngine
from dot_apps.runtime.memo import QueryMemoCache, make_cache_key
from dot_apps.server import create_app

REPO_ROOT = Path(__file__).resolve().parent.parent


# ---------------------------------------------------------------------------
# 1. Conditional P0 — Two-Constraint RLS Option Query Verification
# ---------------------------------------------------------------------------


def test_r3_01_two_constraint_rls_option_query_fails_closed(tmp_path: Path):
    db_path = tmp_path / "rls2.duckdb"
    con = duckdb.connect(str(db_path))
    con.execute(
        """
        CREATE TABLE partial_orders (region VARCHAR, product VARCHAR);
        INSERT INTO partial_orders VALUES
          ('EMEA', 'EU-Enterprise-Only'),
          ('EMEA', 'EU-SMB-Secret'),
          ('APAC', 'AP-Enterprise');
        CREATE TABLE scoped_orders (region VARCHAR, account_tier VARCHAR, product VARCHAR);
        INSERT INTO scoped_orders VALUES
          ('EMEA', 'enterprise', 'EU-Ent-Widget'),
          ('EMEA', 'smb', 'EU-SMB-Widget'),
          ('APAC', 'enterprise', 'AP-Ent-Widget');
        """
    )
    con.close()

    (tmp_path / "connections.yaml").write_text(
        f"connections:\n  db:\n    type: duckdb\n    path: {db_path.name}\n    read_only: true\n    default: true\n",
        encoding="utf-8",
    )

    # Case A: Two enforced filters (region + account_tier), but target table `partial_orders`
    # only has `region` — `account_tier` cannot be applied -> MUST fail closed!
    (tmp_path / "partial_scope.app").write_text(
        """<!doctype html><html><head>
        <title>Partial Two-Constraint RLS</title>
        <meta name="connection" content="db"/>
        <filter name="region" type="text" default="${attr.region}"/>
        <filter name="account_tier" type="text" default="${attr.account_tier}"/>
        <filter name="product" type="select" column="product" table="partial_orders"/>
        <query name="rows" type="raw-sql" connection="db">
          SELECT region, product, $account_tier AS tier FROM partial_orders WHERE region = $region
        </query>
        </head><body><filter-bar/><data-table source="rows"/></body></html>""",
        encoding="utf-8",
    )

    # Case B: Both enforced filters exist on `scoped_orders`
    (tmp_path / "full_scope.app").write_text(
        """<!doctype html><html><head>
        <title>Full Two-Constraint RLS</title>
        <meta name="connection" content="db"/>
        <filter name="region" type="text" default="${attr.region}"/>
        <filter name="account_tier" type="text" default="${attr.account_tier}"/>
        <filter name="product" type="select" column="product" table="scoped_orders"/>
        <query name="rows" type="raw-sql" connection="db">
          SELECT product FROM scoped_orders WHERE region = $region AND account_tier = $account_tier
        </query>
        </head><body><filter-bar/><data-table source="rows"/></body></html>""",
        encoding="utf-8",
    )

    engine = AppRuntimeEngine(tmp_path, dev_mode=False)
    client = TestClient(create_app(engine, auth_config=AuthConfig(mode="proxy", require_auth=True)))
    headers = {
        "X-Forwarded-Email": "alice@acme.com",
        "X-Forwarded-Attr-Region": "EMEA",
        "X-Forwarded-Attr-Account-Tier": "enterprise",
    }

    # Case A: Only 1 of 2 enforced constraints applied -> MUST fail closed with ERR-RLS-OPTION-SCOPE and rows=[]
    resp_partial = client.post("/api/apps/partial_scope/runtime", json={"params": {}}, headers=headers)
    assert resp_partial.status_code == 200
    opts_partial = resp_partial.json()["datasets"]["_opts_product"]
    assert opts_partial["status"] == "failed"
    assert opts_partial["rows"] == []
    assert "ERR-RLS-OPTION-SCOPE" in (opts_partial["error"] or "")
    assert "account_tier" in (opts_partial["error"] or "")

    # Case B: Both constraints apply and resolve -> returns ONLY EMEA + enterprise product
    resp_full = client.post("/api/apps/full_scope/runtime", json={"params": {}}, headers=headers)
    assert resp_full.status_code == 200
    opts_full = resp_full.json()["datasets"]["_opts_product"]
    assert opts_full["status"] == "completed"
    assert [r["product"] for r in opts_full["rows"]] == ["EU-Ent-Widget"]

    # Case C: Both constraints apply in SQL, but 1 of 2 is unresolved/empty -> MUST fail closed!
    loaded = engine.load_app(
        "full_scope",
        viewer={"email": "alice@acme.com", "attributes": {"region": "EMEA", "account_tier": "enterprise"}},
    )
    cleared_tier = {
        k: (p.model_copy(update={"default": ""}) if k == "account_tier" else p)
        for k, p in loaded.document.config.params.items()
    }
    loaded.document = loaded.document.model_copy(
        update={"config": loaded.document.config.model_copy(update={"params": cleared_tier})}
    )
    opts_q = next(q for q in loaded.document.queries if q.name == "_opts_product")
    res_unres = engine._execute_query(loaded, opts_q, {}, {}, explain_only=False)
    assert res_unres.status == "failed"
    assert res_unres.rows == []
    assert "ERR-RLS-OPTION-SCOPE" in (res_unres.error or "")
    assert "account_tier" in (res_unres.error or "")


# ---------------------------------------------------------------------------
# 2. P1 — `lock eject` Preserves Effective Connection & File Mode
# ---------------------------------------------------------------------------


def test_r3_02_lock_eject_preserves_effective_connection_and_file_mode(tmp_path: Path):
    default_db = tmp_path / "default.duckdb"
    actual_db = tmp_path / "actual.duckdb"
    for db_p, val in ((default_db, 7), (actual_db, 42)):
        con = duckdb.connect(str(db_p))
        con.execute(f"CREATE TABLE totals (rev INTEGER); INSERT INTO totals VALUES ({val});")
        con.close()

    (tmp_path / "connections.yaml").write_text(
        (
            "connections:\n"
            "  default_db:\n"
            "    type: duckdb\n"
            f"    path: {default_db.name}\n"
            "    default: true\n"
            "  actual:\n"
            "    type: duckdb\n"
            f"    path: {actual_db.name}\n"
        ),
        encoding="utf-8",
    )

    app_file = tmp_path / "revenue.app"
    app_file.write_text(
        """<!doctype html><html><head>
  <title>Locked Revenue</title>
  <query name="rev_q" type="sql" lead-table="totals">Total revenue</query>
</head><body><data-table source="rev_q"/></body></html>
""",
        encoding="utf-8",
    )
    os.chmod(app_file, 0o644)

    compiled_sql = "SELECT rev FROM totals"
    lock = AppLock(
        queries=[
            AppLockEntry(
                name="rev_q",
                kind="sql_request",
                connector_type="duckdb",
                connection="actual",
                lead_table="totals",
                request="Total revenue",
                compiled=compiled_sql,
                digest=compute_entry_digest(compiled_sql),
                source="server",
            )
        ]
    )
    lock_file = write_app_lock(app_file, lock)

    runner = CliRunner()

    # Before ejection: `dot-app run` returns 42 from `actual`
    before_run = runner.invoke(cli, ["run", str(app_file), "--json"])
    assert before_run.exit_code == 0, before_run.output
    before_data = json.loads(before_run.output)
    assert before_data["datasets"]["rev_q"]["preview_rows"] == [{"rev": 42}]

    # Eject with --remove-lock
    eject_res = runner.invoke(cli, ["lock", "eject", str(app_file), "--remove-lock"])
    assert eject_res.exit_code == 0, eject_res.output
    assert not lock_file.exists()

    # File permissions preserved (0o644, NOT degraded to 0o600)
    assert stat.S_IMODE(app_file.stat().st_mode) == 0o644

    # Ejected tag carries connection="actual"
    ejected_src = app_file.read_text(encoding="utf-8")
    assert 'connection="actual"' in ejected_src

    # After ejection: `dot-app run` STILL returns 42 (never silently switches to 7!)
    after_run = runner.invoke(cli, ["run", str(app_file), "--json"])
    assert after_run.exit_code == 0, after_run.output
    after_data = json.loads(after_run.output)
    assert after_data["datasets"]["rev_q"]["preview_rows"] == [{"rev": 42}]

    # Also verify `connection_id` field on AppLockEntry works identically
    lock_cid = AppLock(
        queries=[
            AppLockEntry(
                name="rev_q",
                kind="sql_request",
                connector_type="duckdb",
                connection_id="actual",
                compiled=compiled_sql,
                digest=compute_entry_digest(compiled_sql),
            )
        ]
    )
    reg = ConnectionsRegistry.load(tmp_path)
    out_src, ejected_names = eject_locked_queries_to_source(
        '<query name="rev_q" type="sql" lead-table="totals">Total revenue</query>',
        lock_cid,
        registry=reg,
    )
    assert ejected_names == ["rev_q"]
    assert 'connection="actual"' in out_src


# ---------------------------------------------------------------------------
# 3. P1 — Malloy Auto-Bridge Explicit `connection_name` & Ambiguity Check
# ---------------------------------------------------------------------------


def test_r3_03_malloy_auto_bridge_connection_name_and_ambiguity_check(tmp_path: Path):
    default_db = tmp_path / "default.duckdb"
    actual_db = tmp_path / "actual.duckdb"
    for db_p, val in ((default_db, 7), (actual_db, 42)):
        con = duckdb.connect(str(db_p))
        con.execute(f"CREATE TABLE totals (rev INTEGER); INSERT INTO totals VALUES ({val});")
        con.close()

    (tmp_path / "connections.yaml").write_text(
        (
            "connections:\n"
            "  default_db:\n"
            "    type: duckdb\n"
            f"    path: {default_db.name}\n"
            "    default: true\n"
            "  actual:\n"
            "    type: duckdb\n"
            f"    path: {actual_db.name}\n"
        ),
        encoding="utf-8",
    )

    malloy_dir = tmp_path / "malloy"
    malloy_dir.mkdir()
    (malloy_dir / "model.malloy").write_text(
        "source: totals is actual.table('totals') extend {\n  measure: total_rev is rev.sum()\n}\n",
        encoding="utf-8",
    )

    # Case A: Unmapped cloud `warehouse_connection_id` + matching `connection_name: "actual"` -> resolves to `actual` (42)
    (malloy_dir / "project.json").write_text(
        json.dumps({"warehouse_connection_id": "cloud-uuid-999", "connection_name": "actual"}),
        encoding="utf-8",
    )
    app_file = tmp_path / "m.app"
    app_file.write_text(
        """<!doctype html><html><head>
  <title>Malloy Bridge</title>
  <meta name="model" content="malloy/model.malloy"/>
  <query name="q" type="malloy">run: totals -> { aggregate: total_rev }</query>
</head><body><data-table source="q"/></body></html>
""",
        encoding="utf-8",
    )

    runner = CliRunner()
    doc_ok = runner.invoke(cli, ["doctor", str(tmp_path), "--json"])
    assert doc_ok.exit_code == 0, doc_ok.output
    doc_payload = json.loads(doc_ok.output)
    assert any("actual" in c["detail"] for c in doc_payload["checks"] if "malloy" in c["name"])

    run_ok = runner.invoke(cli, ["run", str(app_file), "--json"])
    assert run_ok.exit_code == 0, run_ok.output
    run_data = json.loads(run_ok.output)
    assert run_data["datasets"]["q"]["preview_rows"] == [{"total_rev": 42}]

    # Case B: Neither identifier matches AND multiple local SQL connections exist -> MUST fail clearly!
    (malloy_dir / "project.json").write_text(
        json.dumps({"warehouse_connection_id": "cloud-uuid-999", "connection_name": "nonexistent_wh"}),
        encoding="utf-8",
    )
    reg = ConnectionsRegistry.load(tmp_path)
    with pytest.raises(ValueError, match="Multiple local SQL connections exist"):
        synthesize_malloy_config_from_project(malloy_dir, tmp_path, registry=reg)

    doc_fail = runner.invoke(cli, ["doctor", str(tmp_path), "--json"])
    assert doc_fail.exit_code == 1
    assert "Multiple local SQL connections exist" in doc_fail.output

    run_fail = runner.invoke(cli, ["run", str(app_file), "--json"])
    assert run_fail.exit_code == 1
    assert "Multiple local SQL connections exist" in run_fail.output


# ---------------------------------------------------------------------------
# 4. P1 — Canonicalize Exported Section Filter Keys
# ---------------------------------------------------------------------------


def test_r3_04_exported_section_filter_canonicalizes_keys_and_rejects_ambiguity(tmp_path: Path):
    app_file = tmp_path / "scope.app"
    app_file.write_text(
        """<!doctype html><html><head>
  <title>Section Filter Export</title>
</head><body>
  <section id="country-explorer" scope="filters">
    <filter name="country" type="select" label="Country" options="Paris,Berlin"/>
    <query name="cities" type="raw-sql" connection="duckdb">
      SELECT city FROM (VALUES ('Paris'), ('Berlin')) AS t(city)
      WHERE ($country IS NULL OR city = $country)
    </query>
    <filter-bar/>
    <data-table source="cities"/>
  </section>
</body></html>
""",
        encoding="utf-8",
    )

    out_html = tmp_path / "report.html"
    runner = CliRunner()
    res = runner.invoke(cli, ["export", str(app_file), "--filter", "country=Paris", "-o", str(out_html)])
    assert res.exit_code == 0, res.output

    html_text = out_html.read_text(encoding="utf-8")
    m = re.search(r"window\.__DOT_APP_STATIC_BUNDLE__\s*=\s*(\{.*?\});</script>", html_text, re.DOTALL)
    assert m is not None
    bundle = json.loads(m.group(1))
    # Both execution AND serialized bundle use the canonical qualified key `country-explorer.country`!
    assert bundle["paramValues"] == {"country-explorer.country": "Paris"}
    assert bundle["datasets"]["cities"]["rows"] == [{"city": "Paris"}]

    # Ambiguous bare filter across two sections must error cleanly
    ambig_app = tmp_path / "ambig.app"
    ambig_app.write_text(
        """<!doctype html><html><head><title>Ambiguous</title></head><body>
  <section id="sec-a" scope="filters">
    <filter name="country" type="select" options="Paris,Berlin"/>
    <query name="qa" type="raw-sql" connection="duckdb">SELECT $country AS c</query>
  </section>
  <section id="sec-b" scope="filters">
    <filter name="country" type="select" options="Paris,Berlin"/>
    <query name="qb" type="raw-sql" connection="duckdb">SELECT $country AS c</query>
  </section>
</body></html>
""",
        encoding="utf-8",
    )
    ambig_doc, _ = parse_dot_html(ambig_app.read_text(encoding="utf-8"))
    _, errs = _canonicalize_cli_filters(ambig_doc, {"country": "Paris"})
    assert any("Ambiguous filter 'country'" in e for e in errs), errs

    res_ambig = runner.invoke(
        cli, ["export", str(ambig_app), "--filter", "country=Paris", "-o", str(tmp_path / "ambig.html")]
    )
    assert res_ambig.exit_code == 1
    assert "Ambiguous filter 'country'" in res_ambig.output


# ---------------------------------------------------------------------------
# 5. P1 — Migration Chart Artifact Binding, Validation & Containment
# ---------------------------------------------------------------------------


def test_r3_05_migration_chart_artifact_validation_binding_and_containment(tmp_path: Path):
    valid_fig = {"data": [{"type": "choropleth", "locations": ["FRA"], "z": [1]}], "layout": {"title": "Map"}}

    # Case A: Card has id="chart-panel", source="rows", sibling rows.chart.json -> binds & copies to chart-panel.chart.json
    case_a = tmp_path / "case_a"
    case_a.mkdir()
    app_a = case_a / "geo.app"
    app_a.write_text(
        """<!doctype html><html><head><title>Geo</title>
  <query name="rows" type="data">[{"iso3": "FRA", "val": 1}]</query>
</head><body>
  <chart id="chart-panel" source="rows" type="map" request="World map"/>
</body></html>
""",
        encoding="utf-8",
    )
    assets_a = case_a / "geo.assets"
    assets_a.mkdir()
    (assets_a / "rows.chart.json").write_text(json.dumps(valid_fig), encoding="utf-8")

    mig_a = migrate_app_file(app_a, write=True, validate=True)
    assert mig_a.written is True
    assert (assets_a / "chart-panel.chart.json").is_file()
    assert "request=" not in app_a.read_text(encoding="utf-8")
    assert mig_a.validation_errors == []

    engine_a = AppRuntimeEngine(app_a, dev_mode=True)
    events_a = list(engine_a.stream_app_runtime("geo"))
    arts_a = {e["card_id"]: e["artifact"] for e in events_a if e["type"] == "artifact"}
    assert "chart-panel" in arts_a
    assert arts_a["chart-panel"]["output"]["data"][0]["type"] == "choropleth"

    # Case B: Malformed sibling artifact -> migrate refuses & preserves request=; validate emits ERR-INVALID-ARTIFACT; export fails nonzero!
    case_b = tmp_path / "case_b"
    case_b.mkdir()
    app_b = case_b / "bad_art.app"
    app_b.write_text(
        """<!doctype html><html><head><title>Bad Artifact</title>
  <query name="rows" type="data">[{"iso3": "FRA", "val": 1}]</query>
</head><body>
  <chart id="chart-panel" source="rows" type="map" request="World map"/>
</body></html>
""",
        encoding="utf-8",
    )
    assets_b = case_b / "bad_art.assets"
    assets_b.mkdir()
    (assets_b / "chart-panel.chart.json").write_text('{"not_plotly": true}', encoding="utf-8")

    mig_b = migrate_app_file(app_b, write=True, validate=True)
    assert 'request="World map"' in app_b.read_text(encoding="utf-8")
    assert mig_b.migrated_charts[0].skipped_reason is not None

    engine_b = AppRuntimeEngine(app_b, dev_mode=True)
    issues_b = engine_b.validate_all(run_explain=True, execute=False)
    assert any(i.code == "ERR-INVALID-ARTIFACT" and i.severity == "error" for i in issues_b), issues_b

    runner = CliRunner()
    exp_b = runner.invoke(cli, ["export", str(app_b), "-o", str(case_b / "out.html")])
    assert exp_b.exit_code == 1
    assert "ERR-INVALID-ARTIFACT" in exp_b.output

    # Case C: Path traversal in authored `id="../escape"` -> refused, request preserved, nothing written outside .assets!
    case_c = tmp_path / "case_c"
    case_c.mkdir()
    art_dir = case_c / "ext_arts"
    art_dir.mkdir()
    (art_dir / "rows.chart.json").write_text(json.dumps(valid_fig), encoding="utf-8")
    app_c = case_c / "trav.app"
    app_c.write_text(
        """<!doctype html><html><head><title>Traversal</title>
  <query name="rows" type="data">[{"iso3": "FRA", "val": 1}]</query>
</head><body>
  <chart id="../escape" source="rows" type="map" request="World map"/>
</body></html>
""",
        encoding="utf-8",
    )
    mig_c = migrate_app_file(app_c, write=True, artifacts_dir=art_dir, validate=False)
    assert 'request="World map"' in app_c.read_text(encoding="utf-8")
    assert not (case_c / "escape.chart.json").exists()
    assert mig_c.copied_artifacts == []
    assert "unsafe" in (mig_c.migrated_charts[0].skipped_reason or "").lower()


# ---------------------------------------------------------------------------
# 6. P1 — Prose Request Query Apostrophes & Same-Line Trailing `--` Comments
# ---------------------------------------------------------------------------


def test_r3_06_prose_request_apostrophes_and_same_line_sql_comments(tmp_path: Path):
    # Two request queries on ONE line with apostrophes
    prose_src = (
        "<!doctype html><html><head><title>Prose</title>"
        '<query name="a" type="sql" lead-table="orders">Today\'s sales</query>'
        '<query name="b" type="sql" lead-table="orders">Yesterday\'s sales</query>'
        '<query name="c" type="malloy" lead-table="orders">Customer\'s churn</query>'
        '<query name="d" type="dbt-sl" lead-table="orders">Q4\'s margin</query>'
        '</head><body><data-table source="a"/></body></html>'
    )
    doc, errs = parse_dot_html(prose_src)
    assert errs == [], errs
    by_name = {q.name: q for q in doc.queries}
    assert set(by_name.keys()) == {"a", "b", "c", "d"}
    assert by_name["a"].body == "Today's sales"
    assert by_name["b"].body == "Yesterday's sales"
    assert by_name["c"].body == "Customer's churn"
    assert by_name["d"].body == "Q4's margin"
    masked, mask = mask_query_bodies(prose_src)
    assert mask.restore(masked) == prose_src

    # Literal SQL query ending with a same-line `-- reporting note` before `</query>`
    comment_src = (
        "<!doctype html><html><head><title>Comment</title>"
        '<query name="q1" type="raw-sql" connection="duckdb">SELECT 1 AS n -- reporting note</query>'
        '<query name="q2" type="raw-sql" connection="duckdb">SELECT 2 AS n -- second note</query>'
        '</head><body><data-table source="q1"/></body></html>'
    )
    doc_c, errs_c = parse_dot_html(comment_src)
    assert errs_c == [], errs_c
    assert len(doc_c.queries) == 2
    assert doc_c.queries[0].body == "SELECT 1 AS n -- reporting note"
    assert doc_c.queries[1].body == "SELECT 2 AS n -- second note"
    assert len(query_bodies(comment_src)) == 2

    # Execute in DuckDB to verify clean runtime
    app_p = tmp_path / "comment.app"
    app_p.write_text(comment_src, encoding="utf-8")
    engine = AppRuntimeEngine(app_p, dev_mode=True)
    ds = {e["query_name"]: e["dataset"] for e in engine.stream_app_runtime("comment") if e["type"] == "dataset"}
    assert ds["q1"]["status"] == "completed"
    assert ds["q1"]["rows"] == [{"n": 1}]
    assert ds["q2"]["status"] == "completed"
    assert ds["q2"]["rows"] == [{"n": 2}]


# ---------------------------------------------------------------------------
# 7. P1 — Migration Read-Only Sampling & Statement-Leading Keyword Guard
# ---------------------------------------------------------------------------


def test_r3_07_migration_read_only_sampling_and_statement_leading_guard(tmp_path: Path, monkeypatch):
    # Statement-leading keyword guard allows scalar `replace(...)` and CTEs, blocks mutations
    assert _sql_read_only_violation("SELECT replace('Q_4', '_', '') AS quarter") is None
    assert (
        _sql_read_only_violation("WITH cleaned AS (SELECT replace(q, '_', '') AS q FROM t) SELECT * FROM cleaned")
        is None
    )
    assert _sql_read_only_violation("SELECT update_date, delete_flag FROM events") is None
    assert _sql_read_only_violation("WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d") is not None
    assert _sql_read_only_violation("REPLACE INTO t VALUES (1)") is not None
    assert _sql_read_only_violation("INSERT INTO t VALUES (1)") is not None
    assert _sql_read_only_violation("SELECT 1; DROP TABLE t") is not None

    # End-to-end migrate on `SELECT replace('Q_4', '_', '')` succeeds instead of falsely skipping
    app_file = tmp_path / "rep.app"
    app_file.write_text(
        """<!doctype html><html><head><title>Replace Func</title>
  <query name="q_rep" type="raw-sql" connection="duckdb">
    SELECT replace('Q_4', '_', '') AS quarter, 100 AS revenue
  </query>
</head><body>
  <chart source="q_rep" type="bar" request="Bar chart of revenue by quarter"/>
</body></html>
""",
        encoding="utf-8",
    )
    mig = migrate_app_file(app_file, write=True, sample_live=True)
    assert mig.migrated_charts[0].skipped_reason is None
    assert mig.migrated_charts[0].added_attrs.get("x") == "quarter"
    assert mig.migrated_charts[0].added_attrs.get("y") == "revenue"

    # PostgreSQL `execute_sql(..., read_only=True)` enforces read-only transaction + rollback
    executed_stmts: list[str] = []
    rolled_back = {"count": 0}

    class _FakeCursor:
        description = (("val", 23),)

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def execute(self, sql_stmt):
            executed_stmts.append(sql_stmt)

        def fetchmany(self, _n):
            return [(42,)]

    class _FakePGConn:
        autocommit = False

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def cursor(self):
            return _FakeCursor()

        def rollback(self):
            rolled_back["count"] += 1

    fake_psycopg = types.ModuleType("psycopg")
    fake_psycopg.__dict__["connect"] = lambda *a, **kw: _FakePGConn()
    monkeypatch.setitem(sys.modules, "psycopg", fake_psycopg)

    reg = ConnectionsRegistry(connections={}, config_dir=tmp_path, workspace_root=tmp_path)
    pg_cfg = ConnectionConfig(name="pg", type="postgres", dsn="postgresql://u:p@localhost/db")
    cols, rows, _, _ = execute_sql(pg_cfg, "SELECT 42 AS val", reg, read_only=True)
    assert cols[0].name == "val"
    assert rows == [{"val": 42}]
    assert executed_stmts[0] == "BEGIN TRANSACTION READ ONLY"
    assert executed_stmts[1] == "SET standard_conforming_strings = on"
    assert executed_stmts[2] == "SELECT 42 AS val"
    assert rolled_back["count"] == 1

    # Drivers that cannot enforce read-only reject live sampling cleanly
    for unsupported_type in ("bigquery", "snowflake", "clickhouse"):
        cfg = ConnectionConfig(name="wh", type=unsupported_type)
        with pytest.raises(RuntimeError, match="cannot enforce read-only"):
            execute_sql(cfg, "SELECT 1", reg, explain_only=False, read_only=True)


# ---------------------------------------------------------------------------
# 8. P2 — Cross-Worker SQLite Memo Invalidation
# ---------------------------------------------------------------------------


def test_r3_08_cross_worker_sqlite_memo_invalidation(tmp_path: Path):
    memo_db = tmp_path / "memo.db"
    worker_a = QueryMemoCache(db_path=memo_db)
    worker_b = QueryMemoCache(db_path=memo_db)

    ds_old = DatasetResult(
        query_name="q",
        status="completed",
        columns=[ColumnDef(name="v", type="number")],
        rows=[{"v": 1}],
        row_count=1,
    )
    ds_other = DatasetResult(
        query_name="q",
        status="completed",
        columns=[ColumnDef(name="v", type="number")],
        rows=[{"v": 99}],
        row_count=1,
    )
    key1 = make_cache_key({"app": "app1", "q": "q"})
    key2 = make_cache_key({"app": "app2", "q": "q"})

    worker_a.put(key1, ds_old, app_id="app1")
    worker_a.put(key2, ds_other, app_id="app2")

    # Warm Worker B's L1 in-memory cache for both apps
    cached_1 = worker_b.get(key1, ttl_s=300)
    assert cached_1 is not None
    assert cached_1.rows == [{"v": 1}]
    cached_2 = worker_b.get(key2, ttl_s=300)
    assert cached_2 is not None
    assert cached_2.rows == [{"v": 99}]

    # Worker A clears app1 -> Worker B MUST evict app1 from L1 and miss, while app2 remains cached
    worker_a.clear(app_id="app1")
    assert worker_b.get(key1, ttl_s=300) is None
    cached_2_after = worker_b.get(key2, ttl_s=300)
    assert cached_2_after is not None
    assert cached_2_after.rows == [{"v": 99}]

    # Worker A clears globally -> Worker B MUST also invalidate app2 from L1!
    worker_a.clear()
    assert worker_b.get(key2, ttl_s=300) is None

    # End-to-end with two AppRuntimeEngine instances sharing one cache_dir
    app_p = tmp_path / "rand_app.app"
    app_p.write_text(
        """<!doctype html><html><head>
  <title>Rand</title>
  <meta name="refresh" content="5m"/>
  <query name="r" type="raw-sql" connection="duckdb">SELECT random() AS n</query>
</head><body><data-table source="r"/></body></html>
""",
        encoding="utf-8",
    )
    shared_cache = tmp_path / "shared_cache"
    eng_a = AppRuntimeEngine(app_p, cache_dir=shared_cache, dev_mode=False)
    eng_b = AppRuntimeEngine(app_p, cache_dir=shared_cache, dev_mode=False)

    val_a1 = eng_a.execute_named_query("rand_app", "r")[0].rows[0]["n"]
    val_b1 = eng_b.execute_named_query("rand_app", "r")[0].rows[0]["n"]
    assert val_a1 == val_b1

    eng_a.memo.clear("rand_app")
    val_a2 = eng_a.execute_named_query("rand_app", "r")[0].rows[0]["n"]
    val_b2 = eng_b.execute_named_query("rand_app", "r")[0].rows[0]["n"]
    assert val_a2 != val_a1
    assert val_b2 == val_a2


# ---------------------------------------------------------------------------
# 9. P2 — Offline Markdown Images with Optional Titles
# ---------------------------------------------------------------------------


def test_r3_09_offline_markdown_images_with_optional_titles(tmp_path: Path):
    assets_dir = tmp_path / "assets"
    assets_dir.mkdir()
    jpeg_bytes = b"\xff\xd8\xff\xe0FAKEJPEG"
    (assets_dir / "earth.jpg").write_bytes(jpeg_bytes)

    app_file = tmp_path / "md_img.app"
    app_file.write_text(
        """<!doctype html><html><head>
  <title>Earth</title>
  <query name="q" type="data">[{"period": "Q4"}]</query>
</head><body>
  <md>
![Earth {{q.period}}](assets/earth.jpg "Blue Marble {{q.period}}")
![Single](assets/earth.jpg 'Single Title')
![Paren](assets/earth.jpg (Paren Title))
![Angle](<assets/earth.jpg> "Angle Title")
  </md>
</body></html>
""",
        encoding="utf-8",
    )

    engine = AppRuntimeEngine(app_file, dev_mode=True)
    loaded = engine.load_app("md_img")
    bundle = build_static_bundle(loaded, datasets={}, artifacts={}, workspace_root=tmp_path)
    md_node = next(c for c in bundle["shell"]["document"]["body"]["children"] if c["tag"] == "md")
    md_out = md_node["text"]

    assert "assets/earth.jpg" not in md_out
    assert md_out.count("data:image/jpeg;base64,") == 4
    assert '"Blue Marble {{q.period}}"' in md_out
    assert "'Single Title'" in md_out
    assert "(Paren Title)" in md_out
    assert '"Angle Title"' in md_out

    html_doc = build_static_html(loaded, datasets={}, artifacts={}, workspace_root=tmp_path)
    m = re.search(r"window\.__DOT_APP_STATIC_BUNDLE__\s*=\s*(\{.*?\});</script>", html_doc, re.DOTALL)
    assert m is not None
    embedded = json.loads(m.group(1))
    assert "assets/earth.jpg" not in json.dumps(embedded["shell"])


# ---------------------------------------------------------------------------
# 10. P2 — Align Python & Node DuckDB Versions
# ---------------------------------------------------------------------------


def test_r3_10_python_duckdb_file_opens_in_malloy_engine(tmp_path: Path):
    pyproject_txt = (REPO_ROOT / "pyproject.toml").read_text(encoding="utf-8")
    assert '"duckdb>=1.1.0,<2.0"' in pyproject_txt
    major = int(duckdb.__version__.split(".", 1)[0])
    assert major == 1, f"Expected DuckDB 1.x matching Malloy Node driver, got {duckdb.__version__}"

    # Create a brand-new .duckdb file with Python duckdb and query it via BOTH Python SQL and Malloy Node engine!
    db_path = tmp_path / "interop.duckdb"
    con = duckdb.connect(str(db_path))
    con.execute("CREATE TABLE sales (region VARCHAR, rev INTEGER); INSERT INTO sales VALUES ('EMEA', 125), ('US', 75);")
    con.close()

    (tmp_path / "connections.yaml").write_text(
        f"connections:\n  wh:\n    type: duckdb\n    path: {db_path.name}\n    read_only: true\n    default: true\n",
        encoding="utf-8",
    )
    malloy_dir = tmp_path / "malloy"
    malloy_dir.mkdir()
    (malloy_dir / "project.json").write_text(json.dumps({"connection_name": "wh"}), encoding="utf-8")
    (malloy_dir / "sales.malloy").write_text(
        "source: sales is wh.table('sales') extend {\n  measure: total_rev is rev.sum()\n}\n",
        encoding="utf-8",
    )
    app_file = tmp_path / "interop.app"
    app_file.write_text(
        """<!doctype html><html><head>
  <title>DuckDB Interop</title>
  <meta name="model" content="malloy/sales.malloy"/>
  <query name="sql_q" type="raw-sql" connection="wh">SELECT SUM(rev) AS total_rev FROM sales</query>
  <query name="malloy_q" type="malloy">run: sales -> { aggregate: total_rev }</query>
</head><body><data-table source="malloy_q"/></body></html>
""",
        encoding="utf-8",
    )

    runner = CliRunner()
    res_run = runner.invoke(cli, ["run", str(app_file), "--json"])
    assert res_run.exit_code == 0, res_run.output
    data = json.loads(res_run.output)
    assert data["datasets"]["sql_q"]["preview_rows"] == [{"total_rev": 200}]
    assert data["datasets"]["malloy_q"]["preview_rows"] == [{"total_rev": 200}]

    res_doc = runner.invoke(cli, ["doctor", str(tmp_path), "--json"])
    assert res_doc.exit_code == 0, res_doc.output
    doc_data = json.loads(res_doc.output)
    ddb_check = next(c for c in doc_data["checks"] if c["name"] == "duckdb")
    assert ddb_check["status"] == "ok"


# ---------------------------------------------------------------------------
# 11. P2 — Cloud Portability Lint AST Argument Counting
# ---------------------------------------------------------------------------


def test_r3_11_cloud_portability_lint_ast_save_df_arg_counting(tmp_path: Path):
    app_file = tmp_path / "lint_savedf.app"
    app_file.write_text(
        """<!doctype html><html><head><title>SaveDF Lint</title>
  <query name="two_arg_nested" type="python">
import pandas as pd
from dot import save_df
df = pd.DataFrame([{"a": 1}, {"a": 2}])
save_df(df.head(1), "latest")
  </query>
  <query name="two_arg_kw" type="python">
import pandas as pd
from dot import save_df
df = pd.DataFrame([{"a": 1}])
save_df(df.head(1), name="latest")
  </query>
  <query name="one_arg_bad" type="python">
import pandas as pd
from dot import save_df
df = pd.DataFrame([{"a": 1}])
save_df(df.head(1))
  </query>
</head><body><data-table source="two_arg_nested"/></body></html>
""",
        encoding="utf-8",
    )
    engine = AppRuntimeEngine(app_file, dev_mode=True)
    issues = engine.validate_all(run_explain=False, execute=False, dot_cloud=True)
    save_df_warns = [i for i in issues if "1-arg `save_df(df)`" in i.message]
    assert [i.query for i in save_df_warns] == ["one_arg_bad"]


# ---------------------------------------------------------------------------
# 12. P2 — Bubblewrap `/proc` Mount Clarification
# ---------------------------------------------------------------------------


def test_r3_12_security_md_and_bwrap_proc_mount_guidance(tmp_path: Path, monkeypatch):
    sec_md = (REPO_ROOT / "SECURITY.md").read_text(encoding="utf-8")
    assert "--cap-add SYS_ADMIN" in sec_md
    assert "--security-opt apparmor=unconfined" in sec_md
    assert "/proc" in sec_md
    assert "--python-sandbox=subprocess" in sec_md

    # Verify runner surfaces actionable hint when bwrap fails mounting /proc in Docker
    class _FakeProc:
        returncode = 1
        stdout = ""
        stderr = "bwrap: Can't mount proc on /newroot/proc: Operation not permitted\n"

    monkeypatch.setattr("shutil.which", lambda name: "/usr/bin/bwrap" if name == "bwrap" else None)
    monkeypatch.setattr("subprocess.run", lambda *a, **kw: _FakeProc())
    ok, _out, _err, msg = _run_cold_subprocess(
        work_dir=tmp_path,
        code="print(42)",
        query_name="q",
        display_filename="q.py",
        line_offset=0,
        mode="bwrap",
        timeout_s=5,
        max_mem_mb=None,
        env_allowlist=(),
    )
    assert ok is False
    assert msg is not None
    assert "--cap-add SYS_ADMIN" in msg
    assert "--python-sandbox=subprocess" in msg
