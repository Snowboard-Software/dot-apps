"""Regression tests for all backend, packaging, CLI, security, export, and showcase findings from Codex Round 2."""

from __future__ import annotations

import base64
import json
import sqlite3
import sys
import time
import types
from pathlib import Path

import duckdb
from fastapi.testclient import TestClient
from typer.testing import CliRunner

from dot_apps.auth import AuthConfig
from dot_apps.cli import cli
from dot_apps.connectors.config import ConnectionConfig
from dot_apps.connectors.sql_executor import (
    _execute_postgres,
    _execute_snowflake,
    _pg_type_code_to_col_type,
    _snowflake_type_code_to_col_type,
    _sql_type_name_to_col_type,
)
from dot_apps.export import build_static_bundle, build_static_html
from dot_apps.lock import AppLock, AppLockEntry, compute_entry_digest, write_app_lock
from dot_apps.migrate import _sql_read_only_violation, migrate_app_file
from dot_apps.parser import parse_dot_html
from dot_apps.parser.app_query_bodies import mask_query_bodies, query_bodies
from dot_apps.runtime.engine import AppRuntimeEngine
from dot_apps.runtime.memo import QueryMemoCache
from dot_apps.server import create_app

REPO_ROOT = Path(__file__).resolve().parent.parent
EXAMPLES_DIR = REPO_ROOT / "examples"


# ---------------------------------------------------------------------------
# 1. R1-#3 (P1) Packaging sdist->wheel config + CI workflow verification
# ---------------------------------------------------------------------------


def test_r2_01_packaging_sdist_includes_canonical_skills_and_ci_verifies_build():
    pyproject = (REPO_ROOT / "pyproject.toml").read_text(encoding="utf-8")
    assert "[tool.hatch.build.targets.sdist]" in pyproject
    assert '"skills/dot-app"' in pyproject
    assert '"/.agents"' in pyproject

    ci_yml = (REPO_ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
    assert "uv build" in ci_yml
    assert "skills/dot-app/SKILL.md" in ci_yml

    release_yml = (REPO_ROOT / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8")
    assert "dot_apps/_skills/dot-app/SKILL.md" in release_yml


# ---------------------------------------------------------------------------
# 2. R1-#1 (P0) Fail-closed RLS option queries + accurate README
# ---------------------------------------------------------------------------


def test_r2_02_rls_option_queries_fail_closed_when_scope_unapplicable(tmp_path: Path):
    db_path = tmp_path / "tenants.duckdb"
    con = duckdb.connect(str(db_path))
    con.execute(
        """
        CREATE TABLE orders (region VARCHAR, product VARCHAR, amount DOUBLE);
        INSERT INTO orders VALUES
          ('EMEA', 'EU-Widget', 100),
          ('APAC', 'AP-Rocket', 200);
        CREATE TABLE products (product VARCHAR, tier VARCHAR);
        INSERT INTO products VALUES
          ('EU-Widget', 'enterprise'),
          ('AP-Rocket', 'enterprise'),
          ('Secret-Tenant-SKU', 'enterprise');
        """
    )
    con.close()

    (tmp_path / "connections.yaml").write_text(
        f"connections:\n  db:\n    type: duckdb\n    path: {db_path.name}\n    read_only: true\n    default: true\n",
        encoding="utf-8",
    )

    # Case A: Enforced filter is on `orders.region`, while `product` dropdown targets `products` (missing region column)
    (tmp_path / "unscoped_table.app").write_text(
        """<!doctype html><html><head>
        <title>Unscoped Table RLS</title>
        <meta name="connection" content="db"/>
        <filter name="region" type="select" column="region" table="orders" default="${attr.region}"/>
        <filter name="product" type="select" column="product" table="products"/>
        <query name="rows" type="raw-sql" connection="db">
          SELECT region, product FROM orders WHERE region = $region
        </query>
        </head><body><filter-bar/><data-table source="rows"/></body></html>""",
        encoding="utf-8",
    )

    # Case B: Enforced filter has no table/column and its name (`tenant_id`) does not exist on `orders`
    (tmp_path / "missing_col.app").write_text(
        """<!doctype html><html><head>
        <title>Missing Column RLS</title>
        <meta name="connection" content="db"/>
        <filter name="tenant_id" type="text" default="${attr.tenant_id}"/>
        <filter name="product" type="select" column="product" table="orders"/>
        <query name="rows" type="raw-sql" connection="db">
          SELECT product, $tenant_id AS tid FROM orders
        </query>
        </head><body><filter-bar/><data-table source="rows"/></body></html>""",
        encoding="utf-8",
    )

    # Case C: Enforced filter IS present on `orders` (`region`), so `_opts_product` on `orders` succeeds scoped
    (tmp_path / "scoped_ok.app").write_text(
        """<!doctype html><html><head>
        <title>Scoped OK</title>
        <meta name="connection" content="db"/>
        <filter name="region" type="text" default="${attr.region}"/>
        <filter name="product" type="select" column="product" table="orders"/>
        <query name="rows" type="raw-sql" connection="db">
          SELECT product FROM orders WHERE region = $region
        </query>
        </head><body><filter-bar/><data-table source="rows"/></body></html>""",
        encoding="utf-8",
    )

    engine = AppRuntimeEngine(tmp_path, dev_mode=False)
    client = TestClient(create_app(engine, auth_config=AuthConfig(mode="proxy", require_auth=True)))
    alice_hdrs = {
        "X-Forwarded-Email": "alice@acme.com",
        "X-Forwarded-Attr-Region": "EMEA",
        "X-Forwarded-Attr-Tenant-Id": "acme",
    }

    # Case A: `_opts_product` on `products` MUST fail closed (0 rows, ERR-RLS-OPTION-SCOPE) instead of leaking Secret-Tenant-SKU
    r_a = client.post("/api/apps/unscoped_table/runtime", json={"params": {}}, headers=alice_hdrs)
    assert r_a.status_code == 200
    opts_a = r_a.json()["datasets"]["_opts_product"]
    assert opts_a["status"] == "failed"
    assert opts_a["rows"] == []
    assert "ERR-RLS-OPTION-SCOPE" in (opts_a["error"] or "")

    # Case B: `_opts_product` on `orders` when enforced `tenant_id` column is missing MUST fail closed
    r_b = client.post("/api/apps/missing_col/runtime", json={"params": {}}, headers=alice_hdrs)
    assert r_b.status_code == 200
    opts_b = r_b.json()["datasets"]["_opts_product"]
    assert opts_b["status"] == "failed"
    assert opts_b["rows"] == []
    assert "ERR-RLS-OPTION-SCOPE" in (opts_b["error"] or "")

    # Case C: Implicit column match (`region` exists on `orders`) applies enforced scope and returns ONLY EMEA products
    r_c = client.post("/api/apps/scoped_ok/runtime", json={"params": {}}, headers=alice_hdrs)
    assert r_c.status_code == 200
    opts_c = r_c.json()["datasets"]["_opts_product"]
    assert opts_c["status"] == "completed"
    assert [row["product"] for row in opts_c["rows"]] == ["EU-Widget"]

    # Case D: Unresolved/null enforced value at execution time fails closed
    loaded_ok = engine.load_app("scoped_ok", viewer={"email": "alice@acme.com", "attributes": {"region": "EMEA"}})
    # Clear enforced filter default to simulate unresolved scope
    bad_params = {
        k: (p.model_copy(update={"default": None}) if k == "region" else p)
        for k, p in loaded_ok.document.config.params.items()
    }
    loaded_ok.document = loaded_ok.document.model_copy(
        update={"config": loaded_ok.document.config.model_copy(update={"params": bad_params})}
    )
    opts_q = next(q for q in loaded_ok.document.queries if q.name == "_opts_product")
    res_null = engine._execute_query(loaded_ok, opts_q, {}, {}, explain_only=False)
    assert res_null.status == "failed"
    assert res_null.rows == []
    assert "ERR-RLS-OPTION-SCOPE" in (res_null.error or "")

    # Documentation accurately describes server-enforced viewer-bound filter scope
    docs_text = (REPO_ROOT / "README.md").read_text(encoding="utf-8")
    cfg_doc = REPO_ROOT / "docs" / "configuration.md"
    if cfg_doc.is_file():
        docs_text += "\n" + cfg_doc.read_text(encoding="utf-8")
    assert "query authors must reference" in docs_text.lower()
    assert "fail closed" in docs_text.lower()


# ---------------------------------------------------------------------------
# 3. R1-#5 (P2) Complete multi-hop action dependency propagation (4-hop chain)
# ---------------------------------------------------------------------------


def test_r2_03_four_hop_action_dependency_blocks_every_descendant(tmp_path: Path):
    marker = tmp_path / "action_ran.txt"
    (tmp_path / "chain4.app").write_text(
        f"""<!doctype html><html><head><title>4-Hop Action Chain</title>
        <query name="q1_action" type="python" trigger="action">
from pathlib import Path
from dot import save_df
Path({str(marker)!r}).write_text("RAN")
save_df([{{"v": 1}}])
        </query>
        <query name="q2" type="python" inputs="q1_action">
from dot import save_df
save_df([{{"v": 2}}])
        </query>
        <query name="q3" type="python" inputs="q2">
from dot import save_df
save_df([{{"v": 3}}])
        </query>
        <query name="q4" type="python" inputs="q3">
from dot import save_df
save_df([{{"v": 4}}])
        </query>
        <query name="independent" type="raw-sql" connection="duckdb">
          SELECT 99 AS ok
        </query>
        </head><body><data-table source="q4"/></body></html>""",
        encoding="utf-8",
    )

    engine = AppRuntimeEngine(tmp_path, dev_mode=True)
    events = list(engine.stream_app_runtime("chain4"))
    ds = {e["query_name"]: e["dataset"] for e in events if e["type"] == "dataset"}

    assert not marker.exists(), "Action query must NEVER auto-execute"
    assert "q1_action" not in ds
    for hop in ("q2", "q3", "q4"):
        assert ds[hop]["status"] == "failed", f"{hop} should be blocked by ERR-ACTION-DEPENDENCY"
        assert "ERR-ACTION-DEPENDENCY" in (ds[hop]["error"] or ""), ds[hop]
    assert ds["independent"]["status"] == "completed"
    assert ds["independent"]["rows"] == [{"ok": 99}]


# ---------------------------------------------------------------------------
# 4. R1-#8 (P1) Lock ejection unquoted `name=second` & safe `--remove-lock`
# ---------------------------------------------------------------------------


def test_r2_04_lock_eject_handles_unquoted_name_and_refuses_unsafe_lock_removal(tmp_path: Path):
    runner = CliRunner()

    # Part A: Both quoted `name="first"` and unquoted `name=second` eject cleanly
    app_both = tmp_path / "both.app"
    app_both.write_text(
        """<!doctype html><html><head><title>Both</title>
        <query name="first" type="sql">Total revenue</query>
        <query name=second type=sql>Total orders</query>
        </head><body><data-table source="first"/><data-table source="second"/></body></html>""",
        encoding="utf-8",
    )
    sql1 = "SELECT 1 AS rev"
    sql2 = "SELECT 2 AS ord"
    lock_both = AppLock(
        queries=[
            AppLockEntry(name="first", kind="sql_request", compiled=sql1, digest=compute_entry_digest(sql1)),
            AppLockEntry(name="second", kind="sql_request", compiled=sql2, digest=compute_entry_digest(sql2)),
        ]
    )
    write_app_lock(app_both, lock_both)

    res_both = runner.invoke(cli, ["lock", "eject", str(app_both), "--remove-lock"])
    assert res_both.exit_code == 0, res_both.output
    assert not (tmp_path / "both.app.lock").exists()
    doc_after, errs_after = parse_dot_html(app_both.read_text(encoding="utf-8"))
    assert errs_after == []
    assert {q.name: q.kind for q in doc_after.queries} == {"first": "sql", "second": "sql"}

    # Part B: Partial lockfile (only `first` has an entry; `second` still needs a lockfile)
    # `--remove-lock` MUST REFUSE to delete the lockfile!
    app_partial = tmp_path / "partial.app"
    app_partial.write_text(
        """<!doctype html><html><head><title>Partial</title>
        <query name="first" type="sql">Total revenue</query>
        <query name=second type="sql">Missing lock entry</query>
        </head><body><data-table source="first"/><data-table source="second"/></body></html>""",
        encoding="utf-8",
    )
    lock_partial = AppLock(
        queries=[
            AppLockEntry(name="first", kind="sql_request", compiled=sql1, digest=compute_entry_digest(sql1)),
        ]
    )
    write_app_lock(app_partial, lock_partial)

    res_partial = runner.invoke(cli, ["lock", "eject", str(app_partial), "--remove-lock"])
    assert res_partial.exit_code == 1
    assert "second" in res_partial.output
    assert (tmp_path / "partial.app.lock").is_file(), "Lockfile MUST NOT be deleted while request queries remain!"


# ---------------------------------------------------------------------------
# 5. R1-#11 (P2) `dot-app examples` parent-dir preflight & runnable workspace
# ---------------------------------------------------------------------------


def test_r2_05_examples_parent_dir_preflight_and_doctor_passes_on_copied_01(tmp_path: Path):
    runner = CliRunner()

    # Part A: Regular file named `queries` collides with parent dir of `queries/segment_quarter_matrix.sql`
    blocked_dest = tmp_path / "blocked_dest"
    blocked_dest.mkdir()
    (blocked_dest / "queries").write_text("not a directory", encoding="utf-8")

    r_blocked = runner.invoke(cli, ["examples", "05_executive_board_memo", "--dir", str(blocked_dest)])
    assert r_blocked.exit_code == 1
    assert not (blocked_dest / "05_executive_board_memo.app").exists(), (
        "Must NOT write partial files on parent collision"
    )
    assert (blocked_dest / "queries").read_text(encoding="utf-8") == "not a directory"

    # Even with --force, a file blocking a required directory MUST fail cleanly without writing partial files
    r_blocked_force = runner.invoke(cli, ["examples", "05_executive_board_memo", "--dir", str(blocked_dest), "--force"])
    assert r_blocked_force.exit_code == 1
    assert not (blocked_dest / "05_executive_board_memo.app").exists()

    # Part B: Copying `01_malloy_revenue` produces a workspace where `dot-app doctor` passes 100% cleanly
    copied_01 = tmp_path / "copied_01"
    r_copy = runner.invoke(cli, ["examples", "01_malloy_revenue", "--dir", str(copied_01)])
    assert r_copy.exit_code == 0, r_copy.output
    assert (copied_01 / "01_malloy_revenue.app").is_file()
    assert (copied_01 / "connections.yaml").is_file()
    assert (copied_01 / "data" / "warehouse.duckdb").is_file()
    assert (copied_01 / "malloy" / "malloy-config.json").is_file()

    r_doc = runner.invoke(cli, ["doctor", str(copied_01), "--json"])
    assert r_doc.exit_code == 0, r_doc.output
    checks = json.loads(r_doc.output)["checks"]
    assert all(c["status"] != "fail" for c in checks), checks


# ---------------------------------------------------------------------------
# 6. R1-#13 (P2) SQLite memo migration clears legacy unassignable rows
# ---------------------------------------------------------------------------


def test_r2_06_sqlite_memo_migration_clears_populated_legacy_rows(tmp_path: Path):
    db_path = tmp_path / "memo.sqlite"
    con = sqlite3.connect(db_path)
    con.execute(
        "CREATE TABLE query_memo (cache_key TEXT PRIMARY KEY, created_ts REAL NOT NULL, computed_at TEXT NOT NULL, payload TEXT NOT NULL)"
    )
    legacy_payload = json.dumps(
        {
            "query_name": "q",
            "status": "completed",
            "columns": [{"name": "v", "type": "number"}],
            "rows": [{"v": 42}],
            "row_count": 1,
        }
    )
    con.execute(
        "INSERT INTO query_memo (cache_key, created_ts, computed_at, payload) VALUES (?, ?, ?, ?)",
        ("legacy_k1", time.time(), "2026-01-01T00:00:00+00:00", legacy_payload),
    )
    con.commit()
    con.close()

    memo = QueryMemoCache(db_path=db_path)
    assert memo.get("legacy_k1", ttl_s=3600) is None

    # Also verify app-scoped clear evicts any residual empty-app_id row
    con2 = sqlite3.connect(db_path)
    con2.execute(
        "INSERT INTO query_memo (cache_key, app_id, created_ts, computed_at, payload) VALUES (?, '', ?, ?, ?)",
        ("orphan_k", time.time(), "2026-01-01T00:00:00+00:00", legacy_payload),
    )
    con2.commit()
    con2.close()
    memo.clear("app_a")
    assert memo.get("orphan_k", ttl_s=3600) is None


# ---------------------------------------------------------------------------
# 7. R1-#14 (P2) Top-level SQL type matching + Postgres/Snowflake cursor types
# ---------------------------------------------------------------------------


def test_r2_07_top_level_sql_type_matching_and_driver_cursor_metadata(tmp_path: Path, monkeypatch):
    # Unit checks on composite / non-scalar types that contain "INT" as a substring
    assert _sql_type_name_to_col_type("INT[]") == "text"
    assert _sql_type_name_to_col_type("INTEGER[]") == "text"
    assert _sql_type_name_to_col_type("STRUCT(n INT)") == "text"
    assert _sql_type_name_to_col_type("MAP(VARCHAR, INTEGER)") == "text"
    assert _sql_type_name_to_col_type("INTERVAL") == "text"
    assert _sql_type_name_to_col_type("DECIMAL(18, 2)") == "number"
    assert _sql_type_name_to_col_type("DOUBLE PRECISION") == "number"
    assert _sql_type_name_to_col_type("Nullable(Int64)") == "number"
    assert _sql_type_name_to_col_type("TIMESTAMP WITH TIME ZONE") == "date"

    # End-to-end DuckDB check (populated AND empty result)
    (tmp_path / "types.app").write_text(
        """<!doctype html><html><head><title>Types</title>
        <query name="complex_nonempty" type="raw-sql" connection="duckdb">
          SELECT [1, 2] AS arr, {'n': 1} AS st, INTERVAL '1 day' AS iv, 42::INTEGER AS num
        </query>
        <query name="complex_empty" type="raw-sql" connection="duckdb">
          SELECT [1, 2] AS arr, {'n': 1} AS st, INTERVAL '1 day' AS iv, 42::INTEGER AS num
          WHERE false
        </query>
        </head><body><data-table source="complex_nonempty"/></body></html>""",
        encoding="utf-8",
    )
    engine = AppRuntimeEngine(tmp_path, dev_mode=True)
    events = list(engine.stream_app_runtime("types"))
    ds = {e["query_name"]: e["dataset"] for e in events if e["type"] == "dataset"}

    for qn in ("complex_nonempty", "complex_empty"):
        assert ds[qn]["status"] == "completed"
        col_map = {c["name"]: c["type"] for c in ds[qn]["columns"]}
        assert col_map == {"arr": "text", "st": "text", "iv": "text", "num": "number"}, col_map

    # Postgres OID mapping on empty cursor result
    for oid in (20, 21, 23, 700, 701, 1700):
        assert _pg_type_code_to_col_type(oid) == "number"
    assert _pg_type_code_to_col_type(16) == "boolean"
    for oid in (1082, 1114, 1184):
        assert _pg_type_code_to_col_type(oid) == "date"

    class _FakePGDesc:
        def __init__(self, name: str, type_code: int):
            self.name = name
            self.type_code = type_code

    class _FakePGCursor:
        description = (
            _FakePGDesc("n_int8", 20),
            _FakePGDesc("n_num", 1700),
            _FakePGDesc("flag", 16),
            _FakePGDesc("dt", 1082),
            _FakePGDesc("ts", 1184),
            _FakePGDesc("txt", 25),
        )

        def __enter__(self):
            return self

        def __exit__(self, *a):
            pass

        def execute(self, sql):
            pass

        def fetchmany(self, n):
            return []

    class _FakePGConn:
        def __enter__(self):
            return self

        def __exit__(self, *a):
            pass

        def cursor(self):
            return _FakePGCursor()

    fake_psycopg = types.ModuleType("psycopg")
    fake_psycopg.__dict__["connect"] = lambda *a, **kw: _FakePGConn()
    monkeypatch.setitem(sys.modules, "psycopg", fake_psycopg)

    pg_cols, pg_rows, _, _ = _execute_postgres(
        ConnectionConfig(name="pg", type="postgres", dsn="postgresql://u:p@h/db"),
        "SELECT 1 WHERE false",
        row_limit=100,
        explain_only=False,
    )
    assert pg_rows == []
    assert {c.name: c.type for c in pg_cols} == {
        "n_int8": "number",
        "n_num": "number",
        "flag": "boolean",
        "dt": "date",
        "ts": "date",
        "txt": "text",
    }

    # Snowflake type_code mapping on empty cursor result
    for code in (0, 1, 5):
        assert _snowflake_type_code_to_col_type(code) == "number"
    for code in (3, 4, 6, 7, 8, 12):
        assert _snowflake_type_code_to_col_type(code) == "date"
    assert _snowflake_type_code_to_col_type(13) == "boolean"

    class _FakeSFCursor:
        description = (
            ("fixed_col", 0),
            ("real_col", 1),
            ("date_col", 3),
            ("ts_ntz", 8),
            ("time_col", 12),
            ("bool_col", 13),
            ("txt_col", 2),
        )

        def execute(self, sql):
            pass

        def fetchmany(self, n):
            return []

    class _FakeSFConn:
        def cursor(self):
            return _FakeSFCursor()

        def close(self):
            pass

    fake_sf_pkg = types.ModuleType("snowflake")
    fake_sf_conn = types.ModuleType("snowflake.connector")
    fake_sf_conn.__dict__["connect"] = lambda **kw: _FakeSFConn()
    fake_sf_pkg.__dict__["connector"] = fake_sf_conn
    monkeypatch.setitem(sys.modules, "snowflake", fake_sf_pkg)
    monkeypatch.setitem(sys.modules, "snowflake.connector", fake_sf_conn)

    sf_cols, sf_rows, _, _ = _execute_snowflake(
        ConnectionConfig(name="sf", type="snowflake", account="acct", user="u", password="p"),
        "SELECT 1 WHERE false",
        row_limit=100,
        explain_only=False,
    )
    assert sf_rows == []
    assert {c.name: c.type for c in sf_cols} == {
        "fixed_col": "number",
        "real_col": "number",
        "date_col": "date",
        "ts_ntz": "date",
        "time_col": "date",
        "bool_col": "boolean",
        "txt_col": "text",
    }


# ---------------------------------------------------------------------------
# 8. R1-#16 (P2) Unified language-aware `<query>` boundary scan
# ---------------------------------------------------------------------------


def test_r2_08_unified_query_boundary_scan_dollar_quotes_and_closing_tag_literals(tmp_path: Path):
    src = """<!doctype html><html><head><title>Query Boundary</title>
    <query name="dollar_body" type="raw-sql" connection="duckdb">
      SELECT $$<body>$$ AS token
    </query>
    <query name="tagged_dollar" type="raw-sql" connection="duckdb">
      SELECT $tag$</query><body>$tag$ AS token
    </query>
    <query name="close_in_str" type="raw-sql" connection="duckdb">
      SELECT '</query>' AS token, 'it''s </query> ok' AS escaped_tok
    </query>
    <query name="close_in_comments" type="raw-sql" connection="duckdb">
      -- </query> <body>
      /* </query> <query> */
      SELECT 'ok' AS status
    </query>
    <query name="py_triple" type="python">
from dot import save_df
s = '''</query><body><query>'''
save_df([{"s": s}])
    </query>
    </head><body><data-table source="close_in_str"/></body></html>"""

    doc, errs = parse_dot_html(src)
    assert errs == [], errs
    by_name = {q.name: q for q in doc.queries}
    assert by_name["dollar_body"].body == "SELECT $$<body>$$ AS token"
    assert by_name["tagged_dollar"].body == "SELECT $tag$</query><body>$tag$ AS token"
    assert by_name["close_in_str"].body == "SELECT '</query>' AS token, 'it''s </query> ok' AS escaped_tok"
    assert "'''</query><body><query>'''" in by_name["py_triple"].body

    # Exact byte round-trip through mask_query_bodies -> restore
    masked, mask = mask_query_bodies(src)
    assert mask.restore(masked) == src
    assert len(query_bodies(src)) == 5

    # Actually execute the SQL queries in DuckDB to confirm verbatim SQL runs cleanly
    (tmp_path / "boundary.app").write_text(src, encoding="utf-8")
    engine = AppRuntimeEngine(tmp_path, dev_mode=True)
    events = list(engine.stream_app_runtime("boundary"))
    ds = {e["query_name"]: e["dataset"] for e in events if e["type"] == "dataset"}
    assert ds["dollar_body"]["status"] == "completed"
    assert ds["dollar_body"]["rows"] == [{"token": "<body>"}]
    assert ds["tagged_dollar"]["status"] == "completed"
    assert ds["tagged_dollar"]["rows"] == [{"token": "</query><body>"}]
    assert ds["close_in_str"]["status"] == "completed"
    assert ds["close_in_str"]["rows"] == [{"token": "</query>", "escaped_tok": "it's </query> ok"}]
    assert ds["py_triple"]["status"] == "completed"
    assert ds["py_triple"]["rows"] == [{"s": "</query><body><query>"}]

    # Unclosed query MUST still be flagged
    unclosed = """<!doctype html><html><head><title>Bad</title>
    <query name="q1" type="raw-sql">
      SELECT 1
    </head><body></body></html>"""
    _, bad_errs = parse_dot_html(unclosed)
    assert any("Unclosed <query>" in e.message for e in bad_errs)


# ---------------------------------------------------------------------------
# 9. R2-P2 Static Export Asset Query Strings, CSS/srcset Assets, Utilities CSS
# ---------------------------------------------------------------------------


def test_r2_09_static_export_query_strings_css_srcset_and_utilities(tmp_path: Path):
    png1 = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDRtrend"
    png2 = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDRbgimg"
    b64_1 = base64.b64encode(png1).decode("ascii")
    b64_2 = base64.b64encode(png2).decode("ascii")

    assets_dir = tmp_path / "promo.assets"
    assets_dir.mkdir()
    (assets_dir / "trend.png").write_bytes(png1)
    (assets_dir / "bg.png").write_bytes(png2)
    (tmp_path / "secret.png").write_bytes(b"SECRET")

    (tmp_path / "promo.app").write_text(
        """<!doctype html><html><head><title>Promo</title>
        <query name="d" type="data">[{"x": 1}]</query>
        <style>
          .hero-banner { background-image: url('assets/bg.png?v=3#top'); }
          .bad-banner { background-image: url('assets/../secret.png?v=1'); }
        </style>
        </head><body class="max-w-6xl mx-auto">
          <div class="hero-banner" style="background: url(assets/bg.png?cb=99) no-repeat;">
            <img src="assets/trend.png?v=2#chart"
                 srcset="assets/trend.png?v=1 1x, ./assets/bg.png?v=2 2x"
                 alt="Trend"/>
            <img src="assets/../secret.png?v=1" alt="Blocked"/>
          </div>
          <md>Chart ![trend](assets/trend.png?v=7#sec)</md>
          <data-table source="d"/>
        </body></html>""",
        encoding="utf-8",
    )

    engine = AppRuntimeEngine(tmp_path, dev_mode=True)
    loaded = engine.load_app("promo")
    bundle = build_static_bundle(loaded, datasets={}, artifacts={}, workspace_root=engine.workspace_root)

    def _walk(node):
        yield node
        for c in node.get("children") or []:
            yield from _walk(c)

    nodes = list(_walk(bundle["shell"]["document"]["body"]))
    trend_img = next(n for n in nodes if n.get("tag") == "img" and n["attrs"].get("alt") == "Trend")
    blocked_img = next(n for n in nodes if n.get("tag") == "img" and n["attrs"].get("alt") == "Blocked")
    hero_div = next(n for n in nodes if n.get("tag") == "div" and "hero-banner" in (n["attrs"].get("class") or ""))
    style_node = next(n for n in nodes if n.get("tag") == "style")
    md_node = next(n for n in nodes if n.get("tag") == "md")

    assert trend_img["attrs"]["src"] == f"data:image/png;base64,{b64_1}"
    assert f"data:image/png;base64,{b64_1} 1x" in trend_img["attrs"]["srcset"]
    assert f"data:image/png;base64,{b64_2} 2x" in trend_img["attrs"]["srcset"]
    assert blocked_img["attrs"]["src"] == "assets/../secret.png?v=1"
    assert f'url("data:image/png;base64,{b64_2}")' in hero_div["attrs"]["style"]
    assert f'url("data:image/png;base64,{b64_2}")' in (style_node.get("text") or "")
    assert "secret.png" in (style_node.get("text") or "")  # traversal left untouched, NOT inlined
    assert f"data:image/png;base64,{b64_1}" in (md_node.get("text") or "")

    # Full HTML export includes scoped Tailwind utility classes (e.g. max-w-6xl = 72rem / 1152px)
    html_out = build_static_html(loaded, datasets={}, artifacts={}, workspace_root=engine.workspace_root)
    assert ".dot-app-scope .max-w-6xl" in html_out
    assert f"data:image/png;base64,{b64_1}" in html_out
    assert f"data:image/png;base64,{b64_2}" in html_out


# ---------------------------------------------------------------------------
# 10. R2-P2 Showcase Math & Data Accuracy (`examples/`)
# ---------------------------------------------------------------------------


def test_r2_10_showcase_math_and_honest_preview_copy(tmp_path: Path):
    engine = AppRuntimeEngine(EXAMPLES_DIR, dev_mode=True)

    # 03: Month 1 net_mrr_added == (1_567_500 - 1_500_000) / 12 == 5625.00
    ds_fc, _ = engine.execute_named_query("03_interactive_python_simulator", "forecast_table")
    assert ds_fc.status == "completed"
    m1 = ds_fc.rows[0]
    assert m1["arr"] == 1567500.0
    assert m1["net_mrr_added"] == 5625.0
    m2 = ds_fc.rows[1]
    assert m2["net_mrr_added"] == round((m2["arr"] - m1["arr"]) / 12.0, 2)

    ds_act3, _ = engine.execute_named_query("03_interactive_python_simulator", "save_scenario")
    assert ds_act3.status == "completed"
    assert "Scenario snapshot captured (session preview)" in (ds_act3.message or "")

    # 06 readiness_score.py: margin_pct == 0.0 MUST NOT fall back to 50.0
    (tmp_path / "zero_margin.app").write_text(
        """<!doctype html><html><head><title>Zero Margin</title>
        <filter name="readiness_buffer" type="slider" min="0" max="15" default="5"/>
        <query name="order_signals" type="data">
          [
            {"product": "Core Platform", "revenue": 100.0, "target_revenue": 100.0, "margin_pct": 0.0},
            {"product": "Semantic Engine", "revenue": 100.0, "target_revenue": 100.0, "margin_pct": 0.01},
            {"product": "Analytics Pro", "revenue": 100.0, "target_revenue": 100.0, "margin_pct": null}
          ]
        </query>
        <query name="readiness" type="python" inputs="order_signals" uses="readiness_buffer" src="scripts/readiness_score.py"/>
        </head><body><data-table source="readiness"/></body></html>""",
        encoding="utf-8",
    )
    (tmp_path / "scripts").mkdir()
    (tmp_path / "scripts" / "readiness_score.py").write_text(
        (EXAMPLES_DIR / "scripts" / "readiness_score.py").read_text(encoding="utf-8"),
        encoding="utf-8",
    )
    eng_zm = AppRuntimeEngine(tmp_path, dev_mode=True)
    ds_zm, _ = eng_zm.execute_named_query("zero_margin", "readiness", param_values={"readiness_buffer": 5})
    assert ds_zm.status == "completed"
    by_prod = {r["product"]: r for r in ds_zm.rows}
    assert by_prod["Core Platform"]["completion_pct"] == 68.8
    assert by_prod["Core Platform"]["status"] == "Blocked"
    assert by_prod["Core Platform"]["blockers"] == 2
    assert by_prod["Semantic Engine"]["completion_pct"] == 68.8
    assert by_prod["Semantic Engine"]["status"] == "Blocked"
    # Missing (null) margin still falls back cleanly to 50%
    assert by_prod["Analytics Pro"]["completion_pct"] == 87.8

    # 05: segment_summary exposes gross_profit & revenue, and table column uses formula="gross_profit / revenue"
    memo_src = (EXAMPLES_DIR / "05_executive_board_memo.app").read_text(encoding="utf-8")
    assert 'formula="gross_profit / revenue"' in memo_src
    assert 'fmt="percent-ratio"' in memo_src
    ds_seg, _ = engine.execute_named_query("05_executive_board_memo", "segment_summary")
    assert ds_seg.status == "completed"
    col_names = {c.name for c in ds_seg.columns}
    assert {"segment", "region", "revenue", "gross_profit", "target_revenue", "won_deals"}.issubset(col_names)
    total_rev = sum(r["revenue"] for r in ds_seg.rows)
    total_gp = sum(r["gross_profit"] for r in ds_seg.rows)
    assert round((total_gp / total_rev) * 100, 1) > 0

    # 06: honest preview copy in Slide 3 and action toast
    deck_src = (EXAMPLES_DIR / "06_launch_control_slideshow.app").read_text(encoding="utf-8")
    assert "Audit trail:" not in deck_src
    ds_act6, _ = engine.execute_named_query("06_launch_control_slideshow", "record_signoff")
    assert ds_act6.status == "completed"
    assert "Session sign-off preview recorded" in (ds_act6.message or "")


# ---------------------------------------------------------------------------
# 11. R1-#4 & R1-#6 Tightening (`SECURITY.md`, `migrate.py`)
# ---------------------------------------------------------------------------


def test_r2_11_security_md_bwrap_docker_docs_and_migrate_read_only_guard(tmp_path: Path):
    sec_md = (REPO_ROOT / "SECURITY.md").read_text(encoding="utf-8")
    assert "CLONE_NEWUSER" in sec_md
    assert "user namespaces" in sec_md.lower()
    assert "Docker" in sec_md

    # Unit checks on SQL read-only guard
    assert _sql_read_only_violation("SELECT 1 AS a") is None
    assert _sql_read_only_violation("SELECT 'DELETE' AS verb -- DROP TABLE x") is None
    assert _sql_read_only_violation("DELETE FROM orders") is not None
    assert _sql_read_only_violation("INSERT INTO orders VALUES (1)") is not None
    assert _sql_read_only_violation("UPDATE orders SET x = 1") is not None
    assert _sql_read_only_violation("DROP TABLE orders") is not None
    assert _sql_read_only_violation("SELECT 1; SELECT 2") is not None

    # End-to-end migrate --sample-live MUST refuse mutating SQL and NEVER modify DuckDB
    db_path = tmp_path / "rw.duckdb"
    con = duckdb.connect(str(db_path))
    con.execute("CREATE TABLE items (id INT, label VARCHAR); INSERT INTO items VALUES (1, 'keep');")
    con.close()

    (tmp_path / "connections.yaml").write_text(
        f"connections:\n  rw:\n    type: duckdb\n    path: {db_path.name}\n    read_only: false\n    default: true\n",
        encoding="utf-8",
    )
    app_path = tmp_path / "mutating_migrate.app"
    app_path.write_text(
        """<!doctype html><html><head><title>Mutating</title>
        <meta name="connection" content="rw"/>
        <query name="evil_del" type="raw-sql" connection="rw">
          DELETE FROM items RETURNING id, label
        </query>
        <query name="safe_sel" type="raw-sql" connection="rw">
          SELECT label, id FROM items
        </query>
        </head><body>
          <chart source="evil_del" type="bar" request="bar chart of id by label"/>
          <chart source="safe_sel" type="bar" request="bar chart of id by label"/>
        </body></html>""",
        encoding="utf-8",
    )

    res = migrate_app_file(app_path, write=False, sample_live=True)
    by_src = {c.source: c for c in res.migrated_charts}
    assert by_src["evil_del"].skipped_reason is not None
    assert "DELETE" in by_src["evil_del"].skipped_reason
    assert by_src["safe_sel"].skipped_reason is None
    assert by_src["safe_sel"].added_attrs["x"] == "label"

    # Verify table row is completely untouched!
    con_check = duckdb.connect(str(db_path), read_only=True)
    rows = con_check.execute("SELECT id, label FROM items").fetchall()
    con_check.close()
    assert rows == [(1, "keep")]
