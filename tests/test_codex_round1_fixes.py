"""Regression tests for all 19 Codex Round 1 findings + 3 Dot Cloud interop fixes."""

from __future__ import annotations

import base64
import json
import sqlite3
from pathlib import Path

import duckdb
from fastapi.testclient import TestClient
from typer.testing import CliRunner

from dot_apps.auth import AuthConfig
from dot_apps.cli import cli
from dot_apps.connectors.config import ConnectionsRegistry
from dot_apps.connectors.malloy_executor import (
    _collect_malloy_files,
    synthesize_malloy_config_from_project,
)
from dot_apps.export import build_static_bundle, build_static_html
from dot_apps.lock import AppLock, AppLockEntry, compute_entry_digest, eject_locked_queries_to_source, write_app_lock
from dot_apps.migrate import migrate_app_file
from dot_apps.parser import parse_dot_html
from dot_apps.python_runner.runner import _build_bwrap_cmd
from dot_apps.runtime.engine import AppRuntimeEngine
from dot_apps.server import create_app

REPO_ROOT = Path(__file__).resolve().parent.parent
EXAMPLES_DIR = REPO_ROOT / "examples"


# ---------------------------------------------------------------------------
# #1 (P0) Enforced Viewer RLS Scope (queries + dropdown option sources)
# ---------------------------------------------------------------------------


def test_01_viewer_rls_enforced_across_endpoints_and_dropdown_options(tmp_path: Path):
    db_path = tmp_path / "tenants.duckdb"
    con = duckdb.connect(str(db_path))
    con.execute(
        """
        CREATE TABLE sales (region VARCHAR, product VARCHAR, owner_email VARCHAR, tier VARCHAR, amount DOUBLE);
        INSERT INTO sales VALUES
          ('EMEA', 'EU-Widget', 'alice@acme.com', 'gold', 100),
          ('EMEA', 'EU-Gadget', 'alice@acme.com', 'gold', 200),
          ('APAC', 'AP-Rocket', 'bob@acme.com',   'gold', 300),
          ('NA',   'US-Laser',  'carol@acme.com', 'gold', 400);
        """
    )
    con.close()

    (tmp_path / "connections.yaml").write_text(
        f"connections:\n  db:\n    type: duckdb\n    path: {db_path.name}\n    read_only: true\n    default: true\n",
        encoding="utf-8",
    )
    (tmp_path / "rls_tenant.app").write_text(
        """<!doctype html><html><head>
        <title>Tenant RLS</title>
        <meta name="connection" content="db"/>
        <filter name="region" type="select" column="region" table="sales" default="${attr.region}"/>
        <filter name="email" type="text" column="owner_email" table="sales" default="${user_email}"/>
        <filter name="product" type="select" column="product" table="sales"/>
        <filter name="opt_region" type="select" default="${attr.region}" editable="true"/>
        <filter name="pinned_tier" type="text" column="tier" table="sales" default="gold" locked="true"/>

        <query name="sales_rows" type="raw-sql" connection="db">
          SELECT region, product, $email AS viewer_email, $opt_region AS opt_region, $pinned_tier AS tier
          FROM sales
          WHERE region = $region
            AND ($product IS NULL OR product = $product)
          ORDER BY product
        </query>
        <query name="audit_action" type="python" trigger="action" uses="region,email,pinned_tier">
from dot import params, save_df, set_message
save_df([{"region": params.get("region"), "email": params.get("email"), "tier": params.get("pinned_tier")}])
set_message(f"audited {params.get('region')}")
        </query>
        </head><body>
          <filter-bar/>
          <data-table source="sales_rows"/>
        </body></html>""",
        encoding="utf-8",
    )

    engine = AppRuntimeEngine(tmp_path, dev_mode=False, default_ttl_s=300)
    client = TestClient(create_app(engine, auth_config=AuthConfig(mode="proxy", require_auth=True)))

    alice_hdrs = {"X-Forwarded-Email": "alice@acme.com", "X-Forwarded-Attr-Region": "EMEA"}
    bob_hdrs = {"X-Forwarded-Email": "bob@acme.com", "X-Forwarded-Attr-Region": "APAC"}

    # 1. /runtime: Alice attempts to override region -> APAC, email -> bob, locked tier -> platinum, editable opt_region -> NA
    r = client.post(
        "/api/apps/rls_tenant/runtime",
        json={"params": {"region": "APAC", "email": "bob@acme.com", "pinned_tier": "platinum", "opt_region": "NA"}},
        headers=alice_hdrs,
    )
    assert r.status_code == 200
    ds = r.json()["datasets"]
    rows = ds["sales_rows"]["rows"]
    assert [row["region"] for row in rows] == ["EMEA", "EMEA"]
    assert all(row["viewer_email"] == "alice@acme.com" for row in rows)
    assert all(row["tier"] == "gold" for row in rows)
    # Explicit editable="true" CAN be overridden
    assert all(row["opt_region"] == "NA" for row in rows)

    # Synthesized dropdown `_opts_product` MUST be scoped to Alice's enforced region (EMEA only, never AP-Rocket or US-Laser!)
    alice_products = [row["product"] for row in ds["_opts_product"]["rows"]]
    assert alice_products == ["EU-Gadget", "EU-Widget"]
    assert [row["region"] for row in ds["_opts_region"]["rows"]] == ["EMEA"]

    # Bob sees ONLY APAC products in `_opts_product` even when attempting to pass region=EMEA
    r_bob = client.post(
        "/api/apps/rls_tenant/runtime",
        json={"params": {"region": "EMEA"}},
        headers=bob_hdrs,
    )
    assert r_bob.status_code == 200
    bob_ds = r_bob.json()["datasets"]
    assert [row["product"] for row in bob_ds["_opts_product"]["rows"]] == ["AP-Rocket"]
    assert [row["region"] for row in bob_ds["sales_rows"]["rows"]] == ["APAC"]

    # 2. /runtime/stream enforces scope identically
    with client.stream(
        "POST",
        "/api/apps/rls_tenant/runtime/stream",
        json={"params": {"region": "APAC", "email": "evil@acme.com"}},
        headers=alice_hdrs,
    ) as resp:
        assert resp.status_code == 200
        stream_ds = {}
        for line in resp.iter_lines():
            if line.startswith("data: "):
                ev = json.loads(line[6:])
                if ev.get("type") == "dataset":
                    stream_ds[ev["query_name"]] = ev["dataset"]
    assert [row["region"] for row in stream_ds["sales_rows"]["rows"]] == ["EMEA", "EMEA"]
    assert [row["product"] for row in stream_ds["_opts_product"]["rows"]] == ["EU-Gadget", "EU-Widget"]

    # 3. /actions/{name} enforces scope identically
    r_act = client.post(
        "/api/apps/rls_tenant/actions/audit_action",
        json={"params": {"region": "APAC", "email": "bob@acme.com", "pinned_tier": "hacked"}},
        headers=alice_hdrs,
    )
    assert r_act.status_code == 200
    assert r_act.json()["dataset"]["rows"] == [{"region": "EMEA", "email": "alice@acme.com", "tier": "gold"}]


# ---------------------------------------------------------------------------
# #2 & #3 (P1) Docker build & Release/CI Workflows
# ---------------------------------------------------------------------------


def test_02_dockerfile_copies_all_wheel_inputs_and_builds_static_viewer():
    dockerfile = (REPO_ROOT / "Dockerfile").read_text(encoding="utf-8")
    pkg_json = json.loads((REPO_ROOT / "packages" / "components" / "package.json").read_text(encoding="utf-8"))
    assert "bun install --frozen-lockfile" in dockerfile
    assert "bun run build" in dockerfile
    assert "vite.static.config.js" in pkg_json["scripts"]["build"]
    # Final stage must copy examples/, skills/, and llms.txt BEFORE installing `.`
    install_idx = dockerfile.index("uv pip install")
    assert dockerfile.index("COPY examples ./examples") < install_idx
    assert dockerfile.index("COPY skills ./skills") < install_idx
    assert dockerfile.index("llms.txt") < install_idx


def test_03_release_and_ci_workflows_build_and_verify_standalone_viewer():
    release_yml = (REPO_ROOT / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8")
    ci_yml = (REPO_ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")

    assert release_yml.index("bun run build\n") < release_yml.index("bun run build:static")
    assert "dot_apps/static/standalone/static-viewer.js" in release_yml
    assert "dot_apps/static/standalone/static-viewer.css" in release_yml
    assert ci_yml.index("bun run build\n") < ci_yml.index("bun run build:static")


# ---------------------------------------------------------------------------
# #4 (P1) Bubblewrap Minimal Mounts
# ---------------------------------------------------------------------------


def test_04_bwrap_minimal_mounts_excludes_root_home_and_workspace(tmp_path: Path, monkeypatch):
    fake_home = tmp_path / "fake_home"
    fake_home.mkdir()
    monkeypatch.setenv("HOME", str(fake_home))
    work_dir = tmp_path / "run_work"
    work_dir.mkdir()
    script = work_dir / "query.py"

    cmd = _build_bwrap_cmd("/usr/bin/bwrap", work_dir, script)
    assert "--unshare-all" in cmd
    assert "--die-with-parent" in cmd
    assert "--tmpfs" in cmd
    assert "/tmp" in cmd
    assert "--proc" in cmd
    assert "/proc" in cmd
    assert "--dev" in cmd
    assert "/dev" in cmd

    # Collect all bind pairs
    binds: list[tuple[str, str, str]] = []
    i = 0
    while i < len(cmd):
        if cmd[i] in {"--ro-bind", "--ro-bind-try", "--bind"}:
            binds.append((cmd[i], cmd[i + 1], cmd[i + 2]))
            i += 3
        else:
            i += 1

    # NEVER mount `/` or `$HOME` or tmp_path (workspace)
    bound_sources = {src for _, src, _ in binds}
    assert "/" not in bound_sources
    assert str(fake_home.resolve()) not in bound_sources
    assert str(tmp_path.resolve()) not in bound_sources
    assert ("--bind", str(work_dir), str(work_dir)) in binds


# ---------------------------------------------------------------------------
# #5 (P1) Never Auto-Execute trigger="action" via inputs=
# ---------------------------------------------------------------------------


def test_05_action_query_never_auto_executes_via_inputs(tmp_path: Path):
    marker = tmp_path / "action_ran.txt"
    (tmp_path / "action_dep.app").write_text(
        f"""<!doctype html><html><head>
        <title>Action Dep</title>
        <query name="record_event" type="python" trigger="action">
from pathlib import Path
from dot import save_df, set_message
Path({str(marker)!r}).write_text("RAN")
save_df([{{"marker": 1}}])
set_message("recorded")
        </query>
        <query name="overview" type="python" inputs="record_event">
from dot import load_df, save_df
save_df(load_df("record_event"))
        </query>
        <query name="deep_leaf" type="python" inputs="overview">
from dot import load_df, save_df
save_df(load_df("overview"))
        </query>
        </head><body><data-table source="deep_leaf"/></body></html>""",
        encoding="utf-8",
    )

    engine = AppRuntimeEngine(tmp_path, dev_mode=True)

    # Static validation flags ERR-ACTION-DEPENDENCY
    issues = engine.validate_all(run_explain=False, execute=False)
    codes = {(i.query, i.code) for i in issues if i.severity == "error"}
    assert ("overview", "ERR-ACTION-DEPENDENCY") in codes
    assert ("deep_leaf", "ERR-ACTION-DEPENDENCY") in codes

    # Automatic runtime execution MUST NOT execute record_event
    events = list(engine.stream_app_runtime("action_dep"))
    ds_map = {e["query_name"]: e["dataset"] for e in events if e["type"] == "dataset"}
    assert "record_event" not in ds_map
    assert not marker.exists()
    assert ds_map["overview"]["status"] == "failed"
    assert "ERR-ACTION-DEPENDENCY" in (ds_map["overview"]["error"] or "")
    assert ds_map["deep_leaf"]["status"] == "failed"
    assert "ERR-ACTION-DEPENDENCY" in (ds_map["deep_leaf"]["error"] or "")

    # Explicit action invocation DOES run record_event
    ds_act, _ = engine.execute_named_query("action_dep", "record_event")
    assert ds_act.status == "completed"
    assert marker.exists()


# ---------------------------------------------------------------------------
# #6 (P1) migrate --dry-run must NOT execute live queries or action queries
# ---------------------------------------------------------------------------


def test_06_migrate_dry_run_never_executes_live_or_action_queries(tmp_path: Path, monkeypatch):
    app_path = tmp_path / "legacy_action.app"
    app_path.write_text(
        """<!doctype html><html><head>
        <title>Legacy Action</title>
        <query name="mutating_act" type="raw-sql" connection="duckdb" trigger="action">
          SELECT 'A' AS cat, 10 AS events
        </query>
        <query name="py_src" type="python">
from dot import save_df
save_df([{"month": "2025-01", "revenue": 100}, {"month": "2025-02", "revenue": 150}])
        </query>
        <query name="sql_src" type="raw-sql" connection="duckdb">
          SELECT 'NA' AS region, 42::INTEGER AS revenue
        </query>
        </head><body>
          <chart source="mutating_act" type="bar" request="bar chart of events by cat"/>
          <chart source="py_src" type="line" request="line chart of revenue by month"/>
          <chart source="sql_src" type="bar" request="bar chart of revenue by region"/>
        </body></html>""",
        encoding="utf-8",
    )

    calls: list[tuple[str, bool]] = []
    orig_exec = AppRuntimeEngine._execute_query

    def _spy(self, loaded, query, param_values, datasets, **kwargs):
        calls.append((query.name, bool(kwargs.get("explain_only", False))))
        return orig_exec(self, loaded, query, param_values, datasets, **kwargs)

    monkeypatch.setattr(AppRuntimeEngine, "_execute_query", _spy)

    # Default dry-run: NEVER executes explain_only=False and NEVER executes trigger="action"
    res = migrate_app_file(app_path, write=False)
    assert all(explain_only is True for _, explain_only in calls), f"Live query executed during dry-run: {calls}"
    assert all(qname != "mutating_act" for qname, _ in calls)

    by_src = {c.source: c for c in res.migrated_charts}
    # SQL chart inferred purely via schema-only DESCRIBE!
    assert by_src["sql_src"].skipped_reason is None
    assert by_src["sql_src"].added_attrs["x"] == "region"
    assert by_src["sql_src"].added_attrs["y"] == "revenue"
    # Action query skipped with clear message
    assert by_src["mutating_act"].skipped_reason
    assert "action" in by_src["mutating_act"].skipped_reason.lower()
    # Python query tells user to pass --sample-live
    assert by_src["py_src"].skipped_reason
    assert "--sample-live" in by_src["py_src"].skipped_reason

    # Explicit sample_live=True samples py_src, STILL skips trigger="action"
    calls.clear()
    res_live = migrate_app_file(app_path, write=False, sample_live=True)
    assert all(qname != "mutating_act" for qname, _ in calls)
    by_src_live = {c.source: c for c in res_live.migrated_charts}
    assert by_src_live["py_src"].skipped_reason is None
    assert by_src_live["py_src"].added_attrs["x"] == "month"
    assert by_src_live["py_src"].added_attrs["y"] == "revenue"


# ---------------------------------------------------------------------------
# #7 (P1) Truncated Upstream Data in Python Queries
# ---------------------------------------------------------------------------


def test_07_python_query_fails_on_truncated_upstream_unless_opted_in(tmp_path: Path):
    (tmp_path / "trunc.app").write_text(
        """<!doctype html><html><head>
        <title>Truncated Guard</title>
        <query name="big" type="raw-sql" connection="duckdb">
          SELECT i FROM range(20001) t(i)
        </query>
        <query name="unsafe_count" type="python" inputs="big">
from dot import load_df, save_df
import pandas as pd
df = load_df("big")
save_df(pd.DataFrame([{"cnt": len(df)}]))
        </query>
        <query name="opted_in_count" type="python" inputs="big" allow-truncated="true">
from dot import load_df, save_df
import pandas as pd
df = load_df("big")
save_df(pd.DataFrame([{"cnt": len(df)}]))
        </query>
        </head><body><data-table source="opted_in_count"/></body></html>""",
        encoding="utf-8",
    )
    engine = AppRuntimeEngine(tmp_path, dev_mode=True)
    events = list(engine.stream_app_runtime("trunc"))
    ds = {e["query_name"]: e["dataset"] for e in events if e["type"] == "dataset"}

    assert ds["big"]["truncated"] is True
    assert ds["unsafe_count"]["status"] == "failed"
    assert "ERR-TRUNCATED-INPUT" in (ds["unsafe_count"]["error"] or "")

    assert ds["opted_in_count"]["status"] == "completed"
    assert ds["opted_in_count"]["truncated"] is True
    assert ds["opted_in_count"]["incomplete_inputs"] == ["big"]
    assert ds["opted_in_count"]["rows"] == [{"cnt": 20000}]
    # Also verifies #14: Python integer count is typed as "number", not "text"
    assert ds["opted_in_count"]["columns"] == [{"name": "cnt", "type": "number"}]


# ---------------------------------------------------------------------------
# #8 (P1) Lock Ejection Safety
# ---------------------------------------------------------------------------


def test_08_lock_eject_preserves_literal_queries_strips_request_and_validates(tmp_path: Path):
    compiled_sql = "SELECT region, SUM(revenue) AS rev FROM orders GROUP BY 1"
    lock = AppLock(
        queries=[
            AppLockEntry(
                name="regional_summary",
                kind="sql_request",
                compiled=compiled_sql,
                digest=compute_entry_digest(compiled_sql),
            ),
            AppLockEntry(
                name="req_attr_query",
                kind="sql_request",
                compiled="SELECT 42 AS total",
                digest=compute_entry_digest("SELECT 42 AS total"),
            ),
        ]
    )

    # Case 1: Literal query sharing the same name MUST NOT be overwritten
    literal_src = """<!doctype html><html><head><title>L</title>
    <query name="regional_summary" type="raw-sql">SELECT 123 AS count_now</query>
    </head><body><data-table source="regional_summary"/></body></html>"""
    out1, ejected1 = eject_locked_queries_to_source(literal_src, lock)
    assert ejected1 == []
    assert "SELECT 123 AS count_now" in out1

    # Case 2: Request-form query using `request="..."` attribute (both paired and self-closing) strips `request=`
    req_attr_src = """<!doctype html><html><head><title>R</title>
    <query name="regional_summary" type="sql" lead-table="orders" request="show revenue by region"></query>
    <query name="req_attr_query" type="sql" lead-table="orders" request="show total"/>
    </head><body><data-table source="regional_summary"/></body></html>"""
    out2, ejected2 = eject_locked_queries_to_source(req_attr_src, lock)
    assert set(ejected2) == {"regional_summary", "req_attr_query"}
    assert "request=" not in out2
    doc2, errs2 = parse_dot_html(out2)
    assert errs2 == []
    by_name = {q.name: q for q in doc2.queries}
    assert by_name["regional_summary"].kind == "sql"
    assert "SUM(revenue)" in by_name["regional_summary"].body
    assert by_name["req_attr_query"].kind == "sql"
    assert "SELECT 42 AS total" in by_name["req_attr_query"].body

    # Case 3: CLI `lock eject --remove-lock` atomically writes file and removes lock
    app_file = tmp_path / "eject_me.app"
    app_file.write_text(req_attr_src, encoding="utf-8")
    lp = write_app_lock(app_file, lock)
    assert lp.exists()
    runner = CliRunner()
    res = runner.invoke(cli, ["lock", "eject", str(app_file), "--remove-lock"])
    assert res.exit_code == 0, res.output
    assert not lp.exists()
    assert "request=" not in app_file.read_text(encoding="utf-8")


# ---------------------------------------------------------------------------
# #9 (P1) `run` & `export` Fail on Parse Errors
# ---------------------------------------------------------------------------


def test_09_run_and_export_fail_on_parse_errors(tmp_path: Path):
    broken = tmp_path / "broken.app"
    broken.write_text(
        """<!doctype html><html><head><title>Broken</title>
        <query name="broken" type="raw-sq1">SELECT 1</query>
        </head><body><data-table source="broken"/></body></html>""",
        encoding="utf-8",
    )
    runner = CliRunner()

    r_run = runner.invoke(cli, ["run", str(broken), "--json"])
    assert r_run.exit_code == 1
    payload = json.loads(r_run.output)
    assert payload["ok"] is False
    assert len(payload["parse_errors"]) >= 1

    out_json = tmp_path / "out.json"
    r_exp = runner.invoke(cli, ["export", str(broken), "-o", str(out_json)])
    assert r_exp.exit_code == 1
    assert not out_json.exists()

    # With --allow-partial, export succeeds and records parse_errors in artifact
    r_exp_partial = runner.invoke(cli, ["export", str(broken), "-o", str(out_json), "--allow-partial"])
    assert r_exp_partial.exit_code == 0, r_exp_partial.output
    snap = json.loads(out_json.read_text(encoding="utf-8"))
    assert len(snap["parse_errors"]) >= 1


# ---------------------------------------------------------------------------
# #10 (P1) Reject Misspelled `--filter` in `run` & `export`
# ---------------------------------------------------------------------------


def test_10_run_and_export_reject_misspelled_filters(tmp_path: Path):
    runner = CliRunner()
    app_file = EXAMPLES_DIR / "02_sql_duckdb_analytics.app"

    r_run = runner.invoke(cli, ["run", str(app_file), "--query", "summary", "--filter", "regoin=EMEA", "--json"])
    assert r_run.exit_code == 1
    data = json.loads(r_run.output)
    assert data["ok"] is False
    assert "Did you mean 'region'?" in data["error"]

    out_json = tmp_path / "bad_filter.json"
    r_exp = runner.invoke(cli, ["export", str(app_file), "--filter", "regoin=EMEA", "-o", str(out_json)])
    assert r_exp.exit_code == 1
    assert "Did you mean 'region'?" in r_exp.output
    assert not out_json.exists()


# ---------------------------------------------------------------------------
# #11 (P1) `dot-app examples <slug>` Collision Protection
# ---------------------------------------------------------------------------


def test_11_examples_copy_collision_protection(tmp_path: Path):
    runner = CliRunner()
    dest = tmp_path / "dest"

    # First copy succeeds
    r1 = runner.invoke(cli, ["examples", "05_executive_board_memo", "--dir", str(dest), "--json"])
    assert r1.exit_code == 0, r1.output
    d1 = json.loads(r1.output)
    assert d1["ok"] is True
    assert "05_executive_board_memo.app" in d1["copied_files"]

    # Re-running with byte-identical files succeeds cleanly and skips them
    r2 = runner.invoke(cli, ["examples", "05_executive_board_memo", "--dir", str(dest), "--json"])
    assert r2.exit_code == 0, r2.output
    d2 = json.loads(r2.output)
    assert d2["ok"] is True
    assert d2["copied_files"] == []
    assert "05_executive_board_memo.app" in d2["skipped_identical"]

    # Local edits to app & query files MUST NOT be overwritten without --force
    app_dst = dest / "05_executive_board_memo.app"
    sql_dst = dest / "queries" / "segment_quarter_matrix.sql"
    app_dst.write_text("<!-- local user edit -->", encoding="utf-8")
    sql_dst.write_text("-- local sql edit", encoding="utf-8")

    r3 = runner.invoke(cli, ["examples", "05_executive_board_memo", "--dir", str(dest), "--json"])
    assert r3.exit_code == 1
    d3 = json.loads(r3.output)
    assert d3["ok"] is False
    assert "05_executive_board_memo.app" in d3["conflicts"]
    assert "queries/segment_quarter_matrix.sql" in d3["conflicts"]
    assert app_dst.read_text(encoding="utf-8") == "<!-- local user edit -->"
    assert sql_dst.read_text(encoding="utf-8") == "-- local sql edit"

    # With --force, differing files are overwritten cleanly
    r4 = runner.invoke(cli, ["examples", "05_executive_board_memo", "--dir", str(dest), "--force", "--json"])
    assert r4.exit_code == 0, r4.output
    assert "<!-- local user edit -->" not in app_dst.read_text(encoding="utf-8")
    assert "-- local sql edit" not in sql_dst.read_text(encoding="utf-8")


# ---------------------------------------------------------------------------
# #12 (P2) Forced refresh=True Updates Memo Cache
# ---------------------------------------------------------------------------


def test_12_refresh_true_updates_memo_cache(tmp_path: Path):
    (tmp_path / "rand.app").write_text(
        """<!doctype html><html><head>
        <title>Rand</title>
        <meta name="refresh" content="5m"/>
        <query name="r" type="raw-sql" connection="duckdb">SELECT random() AS n</query>
        </head><body><data-table source="r"/></body></html>""",
        encoding="utf-8",
    )
    engine = AppRuntimeEngine(tmp_path, dev_mode=False, default_ttl_s=300)

    def _run(refresh: bool):
        evs = list(engine.stream_app_runtime("rand", refresh=refresh))
        return next(e["dataset"] for e in evs if e["type"] == "dataset" and e["query_name"] == "r")

    d1 = _run(refresh=False)
    assert d1["served_from"] == "executed"
    v1 = d1["rows"][0]["n"]

    d2 = _run(refresh=True)
    assert d2["served_from"] == "executed"
    v2 = d2["rows"][0]["n"]
    assert v2 != v1

    # Subsequent refresh=False MUST serve v2 from memo, NEVER revert to v1!
    d3 = _run(refresh=False)
    assert d3["served_from"] == "memo"
    assert d3["rows"][0]["n"] == v2


# ---------------------------------------------------------------------------
# #13 (P2) App-Scoped Cache Clear + Legacy SQLite Migration
# ---------------------------------------------------------------------------


def test_13_app_scoped_cache_clear_and_sqlite_migration(tmp_path: Path):
    for name in ("app_a", "app_b"):
        (tmp_path / f"{name}.app").write_text(
            f"""<!doctype html><html><head>
            <title>{name}</title>
            <meta name="refresh" content="5m"/>
            <query name="q" type="raw-sql" connection="duckdb">SELECT '{name}' AS src, random() AS r</query>
            </head><body><data-table source="q"/></body></html>""",
            encoding="utf-8",
        )

    # Pre-create a legacy memo.sqlite WITHOUT the `app_id` column AND with a populated row to verify
    # migration clears unassignable legacy rows so app-scoped clear can never miss stale pre-upgrade entries.
    import time

    from dot_apps.runtime.memo import make_cache_key

    cache_dir = tmp_path / ".dot-apps-cache"
    cache_dir.mkdir()
    legacy_db = cache_dir / "memo.sqlite"
    con = sqlite3.connect(legacy_db)
    con.execute(
        "CREATE TABLE query_memo (cache_key TEXT PRIMARY KEY, created_ts REAL NOT NULL, computed_at TEXT NOT NULL, payload TEXT NOT NULL)"
    )
    legacy_key = make_cache_key(
        {
            "app": "app_a",
            "q": "q",
            "kind": "sql",
            "conn": "duckdb",
            "sql": "SELECT 'app_a' AS src, random() AS r",
            "viewer": "",
        }
    )
    legacy_payload = json.dumps(
        {
            "query_name": "q",
            "status": "completed",
            "columns": [{"name": "src", "type": "text"}, {"name": "r", "type": "number"}],
            "rows": [{"src": "app_a", "r": -999.0}],
            "row_count": 1,
            "row_limit": 20000,
            "truncated": False,
        }
    )
    con.execute(
        "INSERT INTO query_memo (cache_key, created_ts, computed_at, payload) VALUES (?, ?, ?, ?)",
        (legacy_key, time.time(), "2026-01-01T00:00:00+00:00", legacy_payload),
    )
    con.commit()
    con.close()

    engine = AppRuntimeEngine(tmp_path, cache_dir=cache_dir, dev_mode=False, default_ttl_s=300)
    client = TestClient(create_app(engine))

    # Legacy unassignable row MUST have been evicted during migration (never returned with r == -999.0)
    first_a = client.post("/api/apps/app_a/runtime", json={"params": {}}).json()["datasets"]["q"]
    assert first_a["served_from"] == "executed"
    assert first_a["rows"][0]["r"] != -999.0
    assert (
        client.post("/api/apps/app_b/runtime", json={"params": {}}).json()["datasets"]["q"]["served_from"] == "executed"
    )
    assert client.post("/api/apps/app_a/runtime", json={"params": {}}).json()["datasets"]["q"]["served_from"] == "memo"
    assert client.post("/api/apps/app_b/runtime", json={"params": {}}).json()["datasets"]["q"]["served_from"] == "memo"

    # Clear ONLY app_a
    r_clear = client.post("/api/apps/app_a/cache/clear")
    assert r_clear.status_code == 200

    # app_a re-executes; app_b remains warm in memo!
    assert (
        client.post("/api/apps/app_a/runtime", json={"params": {}}).json()["datasets"]["q"]["served_from"] == "executed"
    )
    assert client.post("/api/apps/app_b/runtime", json={"params": {}}).json()["datasets"]["q"]["served_from"] == "memo"


# ---------------------------------------------------------------------------
# #14 (P2) Duplicate SQL Columns & Typed Empty/All-Null Schemas
# ---------------------------------------------------------------------------


def test_14_duplicate_sql_columns_rejected_and_empty_all_null_schemas_typed(tmp_path: Path):
    (tmp_path / "schemas.app").write_text(
        """<!doctype html><html><head><title>Schemas</title>
        <query name="dup_cols" type="raw-sql" connection="duckdb">
          SELECT 10 AS amount, 20 AS amount
        </query>
        <query name="empty_typed" type="raw-sql" connection="duckdb">
          SELECT 1::INTEGER AS n, 2.5::DOUBLE AS f, true AS flag, DATE '2025-01-01' AS dt, 'x' AS lbl
          WHERE false
        </query>
        <query name="all_null_typed" type="raw-sql" connection="duckdb">
          SELECT CAST(NULL AS INTEGER) AS n, CAST(NULL AS BOOLEAN) AS flag, CAST(NULL AS DATE) AS dt
        </query>
        <query name="py_empty_typed" type="python">
import pandas as pd
from dot import save_df
df = pd.DataFrame({
    "n": pd.Series([], dtype="int64"),
    "f": pd.Series([], dtype="float64"),
    "flag": pd.Series([], dtype="bool"),
    "dt": pd.Series([], dtype="datetime64[ns]"),
    "s": pd.Series([], dtype="object"),
})
save_df(df)
        </query>
        </head><body><data-table source="empty_typed"/></body></html>""",
        encoding="utf-8",
    )
    engine = AppRuntimeEngine(tmp_path, dev_mode=True)
    events = list(engine.stream_app_runtime("schemas"))
    ds = {e["query_name"]: e["dataset"] for e in events if e["type"] == "dataset"}

    # Duplicate columns rejected cleanly instead of silently clobbering
    assert ds["dup_cols"]["status"] == "failed"
    assert "duplicate column" in (ds["dup_cols"]["error"] or "").lower()

    # Empty SQL result preserves exact column types
    assert ds["empty_typed"]["status"] == "completed"
    assert ds["empty_typed"]["row_count"] == 0
    assert {c["name"]: c["type"] for c in ds["empty_typed"]["columns"]} == {
        "n": "number",
        "f": "number",
        "flag": "boolean",
        "dt": "date",
        "lbl": "text",
    }

    # All-null SQL result preserves exact column types
    assert ds["all_null_typed"]["status"] == "completed"
    assert {c["name"]: c["type"] for c in ds["all_null_typed"]["columns"]} == {
        "n": "number",
        "flag": "boolean",
        "dt": "date",
    }

    # Empty typed Python DataFrame preserves pandas dtypes
    assert ds["py_empty_typed"]["status"] == "completed"
    assert {c["name"]: c["type"] for c in ds["py_empty_typed"]["columns"]} == {
        "n": "number",
        "f": "number",
        "flag": "boolean",
        "dt": "date",
        "s": "text",
    }


# ---------------------------------------------------------------------------
# #15 (P2) migrate.py Hydrates External `src=` Queries & Surfaces Diagnostics
# ---------------------------------------------------------------------------


def test_15_migrate_hydrates_external_src_queries_and_surfaces_diagnostics(tmp_path: Path):
    qdir = tmp_path / "queries"
    qdir.mkdir()
    (qdir / "seg.sql").write_text(
        "SELECT 'Enterprise' AS segment, 125000::DOUBLE AS revenue",
        encoding="utf-8",
    )
    app_path = tmp_path / "ext_migrate.app"
    app_path.write_text(
        """<!doctype html><html><head><title>Ext</title>
        <query name="seg_q" type="raw-sql" connection="duckdb" src="queries/seg.sql"/>
        <query name="missing_q" type="raw-sql" connection="duckdb" src="queries/nope.sql"/>
        </head><body>
          <chart source="seg_q" type="bar" request="bar chart of revenue by segment"/>
          <chart source="missing_q" type="bar" request="bar chart of revenue by segment"/>
        </body></html>""",
        encoding="utf-8",
    )

    res = migrate_app_file(app_path, write=False)
    by_src = {c.source: c for c in res.migrated_charts}
    assert by_src["seg_q"].skipped_reason is None
    assert by_src["seg_q"].added_attrs["x"] == "segment"
    assert by_src["seg_q"].added_attrs["y"] == "revenue"
    # Missing external file surfaces the real underlying diagnostic
    assert by_src["missing_q"].skipped_reason is not None
    assert "nope.sql" in by_src["missing_q"].skipped_reason


# ---------------------------------------------------------------------------
# #16 (P2) `SELECT '<body>'` False "Unclosed `<query>`"
# ---------------------------------------------------------------------------


def test_16_sql_and_python_html_string_literals_not_flagged_unclosed():
    valid_src = """<!doctype html><html><head><title>HTML Strings</title>
    <query name="q_sql" type="raw-sql" connection="duckdb">
      -- <body> comment
      SELECT '<body>' AS html_tag, "</head>" AS head_tag, '<query name="fake">' AS q_tag
    </query>
    <query name="q_py" type="python">
from dot import save_df
tpl = '''<body></head><query>'''
save_df([{"html": "<body>ok</body>", "tpl": tpl}])
    </query>
    </head><body><data-table source="q_sql"/></body></html>"""
    doc, errs = parse_dot_html(valid_src)
    assert errs == []
    assert len(doc.queries) == 2

    # Genuinely unclosed <query> MUST still be caught
    unclosed_src = """<!doctype html><html><head><title>Bad</title>
    <query name="q1" type="raw-sql">
      SELECT 1
    <query name="q2" type="raw-sql">
      SELECT 2
    </query>
    </head><body></body></html>"""
    _doc2, errs2 = parse_dot_html(unclosed_src)
    assert any("Unclosed <query>" in e.message for e in errs2)


# ---------------------------------------------------------------------------
# #17 (P2) `dot-app search` Includes External `src=` Path
# ---------------------------------------------------------------------------


def test_17_search_includes_external_src_path():
    runner = CliRunner()
    r_txt = runner.invoke(cli, ["search", "rev /", str(EXAMPLES_DIR)])
    assert r_txt.exit_code == 0, r_txt.output
    assert "[query] scripts/readiness_score.py:" in r_txt.output

    r_json = runner.invoke(cli, ["search", "rev /", str(EXAMPLES_DIR), "--json"])
    assert r_json.exit_code == 0, r_json.output
    data = json.loads(r_json.output)
    ext_matches = [
        m for r in data["results"] for m in r["matches"] if m.get("source_path") == "scripts/readiness_score.py"
    ]
    assert len(ext_matches) >= 1


# ---------------------------------------------------------------------------
# #18 (P2) `dot-app doctor` Malloy Config Path Resolution
# ---------------------------------------------------------------------------


def test_18_doctor_resolves_malloy_config_path_and_fails_missing_explicit(tmp_path: Path):
    runner = CliRunner()
    # Shipped examples: must report real `malloy/malloy-config.json`, NOT implicit DuckDB
    r_ok = runner.invoke(cli, ["doctor", str(EXAMPLES_DIR), "--json"])
    assert r_ok.exit_code == 0, r_ok.output
    checks = {c["name"]: c for c in json.loads(r_ok.output)["checks"]}
    assert checks["conn:malloy_local"]["status"] == "ok"
    assert "malloy/malloy-config.json" in checks["conn:malloy_local"]["detail"]
    assert "implicit" not in checks["conn:malloy_local"]["detail"].lower()

    # Explicitly configured missing config_file MUST fail loudly and report checked path
    (tmp_path / "malloy").mkdir()
    (tmp_path / "connections.yaml").write_text(
        "connections:\n  m:\n    type: malloy\n    model_dir: malloy\n    config_file: malloy/missing.json\n",
        encoding="utf-8",
    )
    r_fail = runner.invoke(cli, ["doctor", str(tmp_path), "--json"])
    assert r_fail.exit_code == 1
    fail_checks = {c["name"]: c for c in json.loads(r_fail.output)["checks"]}
    assert fail_checks["conn:m"]["status"] == "fail"
    assert "malloy/missing.json" in fail_checks["conn:m"]["detail"]


# ---------------------------------------------------------------------------
# #19 (P2) Launch Readiness Slider Zero Bug
# ---------------------------------------------------------------------------


def test_19_launch_readiness_slider_zero_int_float_and_str():
    engine = AppRuntimeEngine(EXAMPLES_DIR, dev_mode=True)

    ds_zero_int, _ = engine.execute_named_query(
        "06_launch_control_slideshow", "readiness", param_values={"readiness_buffer": 0}
    )
    ds_zero_float, _ = engine.execute_named_query(
        "06_launch_control_slideshow", "readiness", param_values={"readiness_buffer": 0.0}
    )
    ds_zero_str, _ = engine.execute_named_query(
        "06_launch_control_slideshow", "readiness", param_values={"readiness_buffer": "0"}
    )
    ds_five, _ = engine.execute_named_query(
        "06_launch_control_slideshow", "readiness", param_values={"readiness_buffer": 5}
    )

    s_int = ds_zero_int.rows[0]["readiness_score"]
    s_float = ds_zero_float.rows[0]["readiness_score"]
    s_str = ds_zero_str.rows[0]["readiness_score"]
    s_five = ds_five.rows[0]["readiness_score"]
    assert s_int == s_float == s_str
    assert s_int > s_five

    # Sign-off action must also report QA buffer 0% (not 5%)
    act_zero, _ = engine.execute_named_query(
        "06_launch_control_slideshow", "record_signoff", param_values={"readiness_buffer": 0}
    )
    assert act_zero.status == "completed"
    assert "QA buffer 0%" in (act_zero.message or "")


# ---------------------------------------------------------------------------
# #21 Dot Cloud Interop: Synthesize malloy-config.json from malloy/project.json
# ---------------------------------------------------------------------------


def test_21_malloy_synthesizes_config_from_project_json(tmp_path: Path):
    mdir = tmp_path / "malloy"
    mdir.mkdir()
    (mdir / "project.json").write_text(
        json.dumps({"warehouse_connection_id": "prod_wh", "name": "acme_semantic"}),
        encoding="utf-8",
    )
    (mdir / "sales.malloy").write_text("source: orders is duckdb.table('orders.csv')\n", encoding="utf-8")
    (tmp_path / "connections.yaml").write_text(
        """connections:
  prod_wh:
    type: duckdb
    path: data/wh.duckdb
    default: true
  malloy_cloud:
    type: malloy
    model_dir: malloy
""",
        encoding="utf-8",
    )

    registry = ConnectionsRegistry.load(tmp_path)
    synth, mapped = synthesize_malloy_config_from_project(mdir, tmp_path, registry=registry)
    assert mapped == "prod_wh"
    assert synth is not None
    assert "duckdb" in synth["connections"]
    assert "prod_wh" in synth["connections"]
    assert synth["connections"]["prod_wh"]["is"] == "duckdb"
    assert synth["connections"]["prod_wh"]["databasePath"].endswith("data/wh.duckdb")

    # _collect_malloy_files injects the synthesized config automatically
    files, entry, _ = _collect_malloy_files(
        tmp_path, "malloy/sales.malloy", registry.get("malloy_cloud"), workspace_root=tmp_path, registry=registry
    )
    assert entry == "sales.malloy"
    parsed_cfg = json.loads(files["malloy-config.json"])
    assert "prod_wh" in parsed_cfg["connections"]

    # `dot-app doctor` reports ok synthesized config (not warning)
    # Create dummy duckdb file so SQL check passes
    (tmp_path / "data").mkdir()
    duckdb.connect(str(tmp_path / "data" / "wh.duckdb")).close()
    runner = CliRunner()
    r_doc = runner.invoke(cli, ["doctor", str(tmp_path), "--json"])
    assert r_doc.exit_code == 0, r_doc.output
    checks = {c["name"]: c for c in json.loads(r_doc.output)["checks"]}
    assert checks["conn:malloy_cloud"]["status"] == "ok"
    assert "synthesized from malloy/project.json" in checks["conn:malloy_cloud"]["detail"]


# ---------------------------------------------------------------------------
# #22 Dot Cloud Interop: 4 Missing `--dot-cloud` Lint Checks
# ---------------------------------------------------------------------------


def test_22_dot_cloud_lint_catches_four_missing_checks(tmp_path: Path):
    assets_dir = tmp_path / "cloud_check.assets"
    assets_dir.mkdir()
    (assets_dir / "hero_map.chart.json").write_text('{"data": [], "layout": {}}', encoding="utf-8")

    (tmp_path / "cloud_check.app").write_text(
        """<!doctype html><html><head><title>Cloud Check</title>
        <query name="m" type="raw-malloy" model="sales.malloy">
          run: orders -> { aggregate: c is count() }
        </query>
        <query name="py_q" type="python">
from dot import params, viewer, save_df
save_df([{"x": params.get("a"), "u": viewer.get("email")}], "py_q")
        </query>
        </head><body><data-table source="py_q"/></body></html>""",
        encoding="utf-8",
    )

    engine = AppRuntimeEngine(tmp_path, dev_mode=True)
    issues = engine.validate_all(run_explain=False, execute=False, dot_cloud=True)
    msgs = [i.message for i in issues]

    assert any('type="raw-malloy"' in m for m in msgs), msgs
    assert any("from dot import params" in m for m in msgs), msgs
    assert any("from dot import viewer" in m for m in msgs), msgs
    assert any("list/dict literal directly to `save_df" in m for m in msgs), msgs
    assert any("hero_map.chart.json" in m for m in msgs), msgs


# ---------------------------------------------------------------------------
# #23 Dot Cloud Interop: Inline `assets/...` Images as `data:` URIs in Export
# ---------------------------------------------------------------------------


def test_23_static_html_export_inlines_assets_as_data_uris(tmp_path: Path):
    png_bytes = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDRfake"
    expected_b64 = base64.b64encode(png_bytes).decode("ascii")

    assets_dir = tmp_path / "report.assets"
    assets_dir.mkdir()
    (assets_dir / "logo.png").write_bytes(png_bytes)
    (tmp_path / "secret.png").write_bytes(b"SECRET")

    (tmp_path / "report.app").write_text(
        """<!doctype html><html><head><title>Export Assets</title>
        <query name="d" type="data">[{"x": 1}]</query>
        </head><body>
          <img src="assets/logo.png" alt="Logo"/>
          <img src="assets/../secret.png" alt="Traversal"/>
          <md>Inline ![diagram](assets/logo.png)</md>
          <data-table source="d"/>
        </body></html>""",
        encoding="utf-8",
    )

    engine = AppRuntimeEngine(tmp_path, dev_mode=True)
    loaded = engine.load_app("report")
    bundle = build_static_bundle(loaded, datasets={}, artifacts={}, workspace_root=engine.workspace_root)

    def _walk(node):
        yield node
        for c in node.get("children") or []:
            yield from _walk(c)

    nodes = list(_walk(bundle["shell"]["document"]["body"]))
    imgs = [n for n in nodes if n.get("tag") == "img"]
    logo_img = next(n for n in imgs if n["attrs"].get("alt") == "Logo")
    trav_img = next(n for n in imgs if n["attrs"].get("alt") == "Traversal")

    assert logo_img["attrs"]["src"] == f"data:image/png;base64,{expected_b64}"
    # Traversal MUST NOT be inlined
    assert trav_img["attrs"]["src"] == "assets/../secret.png"

    md_node = next(n for n in nodes if n.get("tag") == "md")
    assert f"data:image/png;base64,{expected_b64}" in (md_node.get("text") or "")

    # End-to-end static HTML contains the inlined data URI
    html_out = build_static_html(loaded, datasets={}, artifacts={}, workspace_root=engine.workspace_root)
    assert f"data:image/png;base64,{expected_b64}" in html_out
