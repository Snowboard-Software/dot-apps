"""Adversarial security, correctness, and edge-case tests for dot-apps backend."""

from __future__ import annotations

import concurrent.futures
import json
import stat
from datetime import UTC, date, datetime
from decimal import Decimal
from pathlib import Path

import duckdb
import pandas as pd
import pytest
from fastapi.testclient import TestClient
from typer.testing import CliRunner

from dot_apps.auth import AuthConfig
from dot_apps.cli import cli
from dot_apps.connectors import ConnectionsRegistry, execute_sql
from dot_apps.params.adapters.malloy import insert_params as insert_malloy_params
from dot_apps.params.model import CanonicalParam, ParamResolutionError
from dot_apps.params.rewrite import rewrite_params
from dot_apps.parser.app_models import DatasetResult
from dot_apps.parser.json_utils import to_jsonable
from dot_apps.python_runner import run_python_query
from dot_apps.runtime import AppRuntimeEngine
from dot_apps.runtime import uploads as uploads_mod
from dot_apps.server import create_app

EXAMPLES_DIR = Path(__file__).resolve().parent.parent / "examples"


# ---------------------------------------------------------------------------
# 1. SQL & Malloy Injection Defenses
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "payload",
    [
        "' OR '1'='1",
        "EMEA'; DROP TABLE orders; --",
        "EMEA' /* comment */ UNION SELECT 1 --",
        "EMEA\\' OR 1=1 --",
        "O'Brien\\test",
    ],
)
def test_sql_injection_payloads_safely_escaped_in_duckdb(tmp_path: Path, payload: str):
    db_path = tmp_path / "sec.duckdb"
    con = duckdb.connect(str(db_path))
    con.execute("CREATE TABLE items (name VARCHAR, secret VARCHAR)")
    con.execute("INSERT INTO items VALUES ('EMEA', 's1'), ('APAC', 's2')")
    con.close()

    (tmp_path / "connections.yaml").write_text(
        "connections:\n  db:\n    type: duckdb\n    path: sec.duckdb\n    read_only: true\n    default: true\n",
        encoding="utf-8",
    )
    (tmp_path / "sqli.app").write_text(
        """<!doctype html><html><head>
        <title>SQLi</title>
        <filter name="region" type="select"/>
        <filter name="regions" type="multi-select"/>
        <query name="q_scalar" type="raw-sql" connection="db">
          SELECT name FROM items WHERE ($region IS NULL OR name = $region)
        </query>
        <query name="q_multi" type="raw-sql" connection="db">
          SELECT name FROM items WHERE ($regions IS NULL OR name IN ($regions))
        </query>
        </head><body><data-table source="q_scalar"/><data-table source="q_multi"/></body></html>""",
        encoding="utf-8",
    )
    engine = AppRuntimeEngine(tmp_path, dev_mode=True)
    events = list(engine.stream_app_runtime("sqli", param_values={"region": payload, "regions": [payload, "NOPE"]}))
    ds = {e["query_name"]: e["dataset"] for e in events if e["type"] == "dataset"}

    assert ds["q_scalar"]["status"] == "completed", ds["q_scalar"].get("error")
    assert ds["q_scalar"]["rows"] == []
    assert ds["q_multi"]["status"] == "completed", ds["q_multi"].get("error")
    assert ds["q_multi"]["rows"] == []


@pytest.mark.parametrize("dialect", ["postgres", "duckdb", "bigquery", "mysql", "snowflake", "databricks"])
def test_sql_backslash_and_quote_escaping_per_dialect(dialect: str):
    defs = {"q": CanonicalParam(type="text")}
    sql, _ = rewrite_params("SELECT * FROM t WHERE col = $q", {"q": "a\\' OR 1=1 --"}, defs, connector_type=dialect)
    # Must remain a single string literal with no unescaped quote breakout
    assert "OR 1=1" in sql
    if dialect in {"bigquery", "databricks"}:
        assert "'a\\\\\\' OR 1=1 --'" in sql
    elif dialect in {"mysql", "snowflake"}:
        assert "'a\\\\'' OR 1=1 --'" in sql
    else:
        assert "'a\\'' OR 1=1 --'" in sql


def test_sql_identifier_injection_and_options_allowlist():
    defs = {
        "dim": CanonicalParam(type="identifier", options=["region", "segment"], default="region"),
    }
    # Valid allowlisted option
    ok_sql, _ = rewrite_params("SELECT $[dim] FROM orders", {"dim": "segment"}, defs, connector_type="duckdb")
    assert '"segment"' in ok_sql

    # SQL metacharacters rejected
    with pytest.raises(ParamResolutionError):
        rewrite_params(
            "SELECT $[dim] FROM orders", {"dim": "region; DROP TABLE orders--"}, defs, connector_type="duckdb"
        )

    # Valid identifier syntax, but NOT in declared options allowlist -> rejected
    with pytest.raises(ParamResolutionError):
        rewrite_params("SELECT $[dim] FROM orders", {"dim": "secret_salary"}, defs, connector_type="duckdb")


@pytest.mark.parametrize("bad_num", [float("nan"), float("inf"), float("-inf"), "1.0e999", "-1.0e999"])
def test_sql_rejects_non_finite_floats(bad_num):
    defs = {"n": CanonicalParam(type="number")}
    with pytest.raises(ParamResolutionError):
        rewrite_params("SELECT * FROM t WHERE x >= $n", {"n": bad_num}, defs, connector_type="duckdb")


@pytest.mark.parametrize(
    "payload",
    [
        "' | 'EMEA",
        "\\' | 'EMEA' --",
        "EMEA' }\nrun: orders -> { aggregate: count() }",
    ],
)
def test_malloy_injection_payloads_safely_escaped(payload: str):
    defs = {
        "region": CanonicalParam(type="multi_select"),
        "segment": CanonicalParam(type="select"),
    }
    rendered, _ = insert_malloy_params(
        "run: orders -> { where: ($region is null or region ? $region) where: ($segment is null or segment = $segment) aggregate: c is count() }",
        defs,
        {"region": [payload], "segment": payload},
    )
    # Execute live against examples/malloy/sales.malloy to prove Malloy compiles cleanly and returns 0 rows
    engine = AppRuntimeEngine(EXAMPLES_DIR, dev_mode=True)
    events = list(
        engine.stream_app_runtime("01_malloy_revenue", param_values={"region": [payload], "segment": payload})
    )
    ds = {e["query_name"]: e["dataset"] for e in events if e["type"] == "dataset"}
    assert ds["headline"]["status"] == "completed", ds["headline"].get("error")
    assert ds["headline"]["rows"][0]["total_revenue"] in (None, 0)
    assert "run: orders ->" in rendered


def test_malloy_control_char_and_identifier_rejected():
    defs = {
        "q": CanonicalParam(type="text"),
        "dim": CanonicalParam(type="identifier", options=["region", "product"], default="region"),
    }
    with pytest.raises(ParamResolutionError):
        insert_malloy_params("run: orders -> { where: region = $q }", defs, {"q": "bad\x00nul"})
    with pytest.raises(ParamResolutionError):
        insert_malloy_params("run: orders -> { group_by: $[dim] }", defs, {"dim": "cost"})
    with pytest.raises(ParamResolutionError):
        insert_malloy_params("run: orders -> { group_by: $[dim] }", defs, {"dim": "region; drop"})


# ---------------------------------------------------------------------------
# 2. Path Traversal & Workspace Confinement
# ---------------------------------------------------------------------------


def test_path_traversal_blocked_across_endpoints_and_symlinks(tmp_path: Path):
    ws = tmp_path / "workspace"
    ws.mkdir()
    outside = tmp_path / "secret.txt"
    outside.write_text("TOP_SECRET_DATA", encoding="utf-8")
    outside_malloy = tmp_path / "outside.malloy"
    outside_malloy.write_text("source: s is duckdb.sql('SELECT 1 AS x')", encoding="utf-8")

    assets = ws / "assets"
    assets.mkdir()
    (assets / "ok.txt").write_text("ok", encoding="utf-8")
    (assets / "evil_link.txt").symlink_to(outside)

    (ws / "demo.app").write_text(
        """<!doctype html><html><head>
        <title>Demo</title>
        <query name="d" type="data">[{"x": 1}]</query>
        </head><body><data-table source="d"/></body></html>""",
        encoding="utf-8",
    )
    (ws / "evil_model.app").write_text(
        """<!doctype html><html><head>
        <title>EvilModel</title>
        <query name="m" type="malloy" model="../outside.malloy">
          run: s -> { select: x }
        </query>
        </head><body><data-table source="m"/></body></html>""",
        encoding="utf-8",
    )
    (ws / "abs_model.app").write_text(
        f"""<!doctype html><html><head>
        <title>AbsModel</title>
        <query name="m" type="malloy" model="{outside_malloy}">
          run: s -> {{ select: x }}
        </query>
        </head><body><data-table source="m"/></body></html>""",
        encoding="utf-8",
    )
    (ws / "evil_duckdb.app").write_text(
        """<!doctype html><html><head>
        <title>EvilDuckDB</title>
        <query name="q" type="raw-sql" connection="../outside.duckdb">SELECT 1 AS x</query>
        </head><body><data-table source="q"/></body></html>""",
        encoding="utf-8",
    )

    engine = AppRuntimeEngine(ws, dev_mode=True)
    client = TestClient(create_app(engine))

    # app_id traversal rejected everywhere (URL-encoded .. reaches FastAPI route param directly)
    for method, url in [
        ("GET", "/api/apps/%2e%2e/%2e%2e/etc/passwd/shell"),
        ("POST", "/api/apps/%2e%2e/%2e%2e/etc/passwd/runtime"),
        ("POST", "/api/apps/%2e%2e/%2e%2e/etc/passwd/queries/d"),
        ("POST", "/api/apps/%2e%2e/%2e%2e/etc/passwd/actions/d"),
        ("GET", "/api/apps/%2e%2e/%2e%2e/etc/passwd/state"),
        ("GET", "/api/apps/%2e%2e/%2e%2e/etc/passwd/assets/ok.txt"),
    ]:
        r = client.request(method, url, json={"params": {}} if method == "POST" else None)
        assert r.status_code == 404, f"{method} {url} -> {r.status_code}"

    # Client-normalized traversal hitting SPA catch-all must NEVER leak filesystem files
    r_spa = client.get("/api/apps/../../etc/passwd/shell")
    assert "root:" not in r_spa.text

    # Asset symlink escape & absolute path blocked
    assert client.get("/api/apps/demo/assets/ok.txt").status_code == 200
    assert client.get("/api/apps/demo/assets/evil_link.txt").status_code == 404
    assert client.get("/api/apps/demo/assets/../secret.txt").status_code == 404
    assert client.get("/api/apps/demo/assets//etc/passwd").status_code == 404

    # Malloy model traversal blocked
    for app_name in ("evil_model", "abs_model"):
        evs = list(engine.stream_app_runtime(app_name))
        ds = {e["query_name"]: e["dataset"] for e in evs if e["type"] == "dataset"}
        assert ds["m"]["status"] == "failed"
        assert "escape" in ds["m"]["error"].lower() or "relative" in ds["m"]["error"].lower()

    # Ad-hoc DuckDB path traversal blocked
    evs_db = list(engine.stream_app_runtime("evil_duckdb"))
    ds_db = {e["query_name"]: e["dataset"] for e in evs_db if e["type"] == "dataset"}
    assert ds_db["q"]["status"] == "failed"
    assert "escape" in ds_db["q"]["error"].lower()


# ---------------------------------------------------------------------------
# 3. Secret Leakage Prevention
# ---------------------------------------------------------------------------


def test_secret_redaction_in_query_errors_and_python_env(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("MALLOY_ENGINE_TOKEN", "tok-super-secret-999")
    monkeypatch.setenv("DOT_APPS_SESSION_SECRET", "sess-super-secret-888")
    monkeypatch.setenv("PG_CONNECTION_STRING", "postgresql://admin:PgSecretPass123!@127.0.0.1:1/db")

    (tmp_path / "connections.yaml").write_text(
        """connections:
  pg_secret:
    type: postgres
    dsn: ${PG_CONNECTION_STRING}
    password: ExtraPassword456!
""",
        encoding="utf-8",
    )
    reg = ConnectionsRegistry.load(tmp_path)
    redacted = reg.redact_secrets(
        "Connection failed to postgresql://admin:PgSecretPass123!@127.0.0.1:1/db with ExtraPassword456! and tok-super-secret-999"
    )
    assert "PgSecretPass123!" not in redacted
    assert "ExtraPassword456!" not in redacted
    assert "tok-super-secret-999" not in redacted
    assert "<redacted>" in redacted

    # Python subprocess must not receive any of these env vars
    res = run_python_query(
        code=(
            "import os\nfrom dot import save_df\n"
            "keys = ['MALLOY_ENGINE_TOKEN', 'DOT_APPS_SESSION_SECRET', 'PG_CONNECTION_STRING']\n"
            "save_df([{'leaked': any(os.environ.get(k) for k in keys)}])\n"
        ),
        query_name="check",
        inputs={},
        params={},
        mode="subprocess",
    )
    assert res.ok
    assert res.df is not None
    assert bool(res.df["leaked"].iloc[0]) is False


# ---------------------------------------------------------------------------
# 4. RLS, Auth Modes, Section-Scoped Defaults, & Cache Isolation
# ---------------------------------------------------------------------------


def test_rls_empty_attribute_fails_closed_and_custom_header_no_spoof(tmp_path: Path):
    (tmp_path / "rls.app").write_text(
        """<!doctype html><html><head>
        <title>RLS</title>
        <filter name="my_region" type="select" default="${attr.region}"/>
        <query name="q" type="raw-sql" connection="duckdb">
          SELECT $my_region AS region
        </query>
        </head><body><data-table source="q"/></body></html>""",
        encoding="utf-8",
    )
    engine = AppRuntimeEngine(tmp_path, dev_mode=False, default_ttl_s=300)
    client = TestClient(create_app(engine, auth_config=AuthConfig(mode="proxy", require_auth=True)))

    # Empty or whitespace attr header MUST fail closed with 403 (never become NULL -> all rows)
    for bad_val in ("", "   ", " , "):
        r = client.post(
            "/api/apps/rls/runtime",
            json={"params": {}},
            headers={"X-Forwarded-Email": "alice@acme.com", "X-Forwarded-Attr-Region": bad_val},
        )
        assert r.status_code == 403, f"Expected 403 for attr={bad_val!r}, got {r.status_code}"

    # execute_named_query also enforces 403 on missing/empty attr
    r_named = client.post(
        "/api/apps/rls/queries/q",
        json={"params": {}},
        headers={"X-Forwarded-Email": "alice@acme.com", "X-Forwarded-Attr-Region": "  "},
    )
    assert r_named.status_code == 403

    # Custom email header must NOT accept fallback Cf-Access-Authenticated-User-Email
    custom_client = TestClient(
        create_app(engine, auth_config=AuthConfig(mode="proxy", email_header="X-Corp-User", require_auth=True))
    )
    assert (
        custom_client.get(
            "/api/apps",
            headers={"Cf-Access-Authenticated-User-Email": "spoof@evil.com"},
        ).status_code
        == 401
    )
    assert (
        custom_client.get(
            "/api/apps",
            headers={"X-Corp-User": "real@corp.com"},
        ).status_code
        == 200
    )


def test_python_memo_cache_isolated_per_viewer_even_without_rls_tokens(tmp_path: Path):
    """A <query type='python'> reads dot.viewer without ${user_email} filters -> must NEVER leak across viewers."""
    (tmp_path / "py_viewer.app").write_text(
        """<!doctype html><html><head>
        <title>Py Viewer</title>
        <meta name="refresh" content="5m">
        <query name="whoami" type="python">
from dot import viewer, save_df
save_df([{"email": viewer.get("email"), "region": (viewer.get("attributes") or {}).get("region")}])
        </query>
        </head><body><data-table source="whoami"/></body></html>""",
        encoding="utf-8",
    )
    engine = AppRuntimeEngine(tmp_path, dev_mode=False, default_ttl_s=300)
    client = TestClient(create_app(engine, auth_config=AuthConfig(mode="proxy", require_auth=True)))

    r_alice = client.post(
        "/api/apps/py_viewer/runtime",
        json={"params": {}},
        headers={"X-Forwarded-Email": "alice@acme.com", "X-Forwarded-Attr-Region": "EMEA"},
    )
    assert r_alice.status_code == 200
    assert r_alice.json()["datasets"]["whoami"]["rows"] == [{"email": "alice@acme.com", "region": "EMEA"}]

    # Viewer B must NOT hit Alice's cached Python output
    r_bob = client.post(
        "/api/apps/py_viewer/runtime",
        json={"params": {}},
        headers={"X-Forwarded-Email": "bob@acme.com", "X-Forwarded-Attr-Region": "APAC"},
    )
    assert r_bob.status_code == 200
    assert r_bob.json()["datasets"]["whoami"]["rows"] == [{"email": "bob@acme.com", "region": "APAC"}]

    # Same user whose attribute changed must NOT hit stale attribute cache
    r_alice_apac = client.post(
        "/api/apps/py_viewer/runtime",
        json={"params": {}},
        headers={"X-Forwarded-Email": "alice@acme.com", "X-Forwarded-Attr-Region": "APAC"},
    )
    assert r_alice_apac.status_code == 200
    assert r_alice_apac.json()["datasets"]["whoami"]["rows"] == [{"email": "alice@acme.com", "region": "APAC"}]


def test_section_scoped_viewer_defaults_not_clobbered_by_file_filter(tmp_path: Path):
    (tmp_path / "sec_rls.app").write_text(
        """<!doctype html><html><head>
        <title>Section RLS</title>
        <filter name="region" type="select" default="ALL_FILE"/>
        <query name="q_file" type="raw-sql" connection="duckdb">SELECT $region AS region</query>
        </head><body>
          <data-table source="q_file"/>
          <section id="sec_a" scope="filters">
            <filter name="region" type="select" default="${attr.region}"/>
            <query name="q_sec" type="raw-sql" connection="duckdb">SELECT $region AS region</query>
            <data-table source="q_sec"/>
          </section>
          <section id="sec_b" scope="filters">
            <filter name="region" type="select" default="${attr.region}" editable="true"/>
            <query name="q_sec_editable" type="raw-sql" connection="duckdb">SELECT $region AS region</query>
            <data-table source="q_sec_editable"/>
          </section>
        </body></html>""",
        encoding="utf-8",
    )
    engine = AppRuntimeEngine(tmp_path, dev_mode=False, default_ttl_s=300)
    client = TestClient(create_app(engine, auth_config=AuthConfig(mode="proxy", require_auth=True)))

    # Sending file-level `region: APAC` must NOT clobber section viewer defaults (`EMEA`)
    resp = client.post(
        "/api/apps/sec_rls/runtime",
        json={"params": {"region": "APAC"}},
        headers={"X-Forwarded-Email": "alice@acme.com", "X-Forwarded-Attr-Region": "EMEA"},
    )
    assert resp.status_code == 200
    ds = resp.json()["datasets"]
    assert ds["q_file"]["rows"] == [{"region": "APAC"}]
    assert ds["q_sec"]["rows"] == [{"region": "EMEA"}]
    assert ds["q_sec_editable"]["rows"] == [{"region": "EMEA"}]

    # Viewer-bound filter without editable="true" is server-enforced: `sec_a.region` override is ignored!
    resp2 = client.post(
        "/api/apps/sec_rls/queries/q_sec",
        json={"params": {"region": "APAC", "sec_a.region": "LATAM"}},
        headers={"X-Forwarded-Email": "alice@acme.com", "X-Forwarded-Attr-Region": "EMEA"},
    )
    assert resp2.status_code == 200
    assert resp2.json()["dataset"]["rows"] == [{"region": "EMEA"}]

    # Explicit editable="true" allows qualified section override
    resp3 = client.post(
        "/api/apps/sec_rls/queries/q_sec_editable",
        json={"params": {"region": "APAC", "sec_b.region": "LATAM"}},
        headers={"X-Forwarded-Email": "alice@acme.com", "X-Forwarded-Attr-Region": "EMEA"},
    )
    assert resp3.status_code == 200
    assert resp3.json()["dataset"]["rows"] == [{"region": "LATAM"}]


def test_state_store_isolation_anonymous_vs_authenticated(tmp_path: Path):
    (tmp_path / "demo.app").write_text(
        """<!doctype html><html><head><title>D</title>
        <query name="d" type="data">[{"x": 1}]</query>
        </head><body><data-table source="d"/></body></html>""",
        encoding="utf-8",
    )
    engine = AppRuntimeEngine(tmp_path, dev_mode=True)
    # Proxy with require_auth=False lets us test anonymous vs literal email="anonymous" vs real users
    client = TestClient(create_app(engine, auth_config=AuthConfig(mode="proxy", require_auth=False)))

    assert client.post("/api/apps/demo/state", json={"key": "k", "value": "anon_val"}).status_code == 200
    assert (
        client.post(
            "/api/apps/demo/state",
            json={"key": "k", "value": "spoof_anon_email"},
            headers={"X-Forwarded-Email": "anonymous"},
        ).status_code
        == 200
    )
    assert (
        client.post(
            "/api/apps/demo/state",
            json={"key": "k", "value": "alice_val"},
            headers={"X-Forwarded-Email": "alice@acme.com"},
        ).status_code
        == 200
    )

    # All three namespaces stay completely isolated
    assert client.get("/api/apps/demo/state").json()["state"] == {"k": "anon_val"}
    assert client.get("/api/apps/demo/state", headers={"X-Forwarded-Email": "anonymous"}).json()["state"] == {
        "k": "spoof_anon_email"
    }
    assert client.get("/api/apps/demo/state", headers={"X-Forwarded-Email": "alice@acme.com"}).json()["state"] == {
        "k": "alice_val"
    }
    assert client.get("/api/apps/demo/state", headers={"X-Forwarded-Email": "bob@acme.com"}).json()["state"] == {}


# ---------------------------------------------------------------------------
# 5. Uploads: RLS, Viewer Isolation, Size Limit, Filename Sanitization
# ---------------------------------------------------------------------------


def test_uploads_rls_isolation_size_and_filename_sanitization(tmp_path: Path, monkeypatch):
    (tmp_path / "up.app").write_text(
        """<!doctype html><html><head>
        <title>Upload RLS</title>
        <filter name="my_region" type="select" default="${attr.region}"/>
        <filter name="plan" type="file" accept=".csv"/>
        <query name="read_up" type="python" uses="plan">
from dot import load_file_df, save_df
df = load_file_df("plan")
save_df(df if not df.empty else [{"empty": True}])
        </query>
        </head><body><data-table source="read_up"/></body></html>""",
        encoding="utf-8",
    )
    engine = AppRuntimeEngine(tmp_path, dev_mode=True)
    client = TestClient(create_app(engine, auth_config=AuthConfig(mode="proxy", require_auth=True)))

    # Missing RLS attr on upload -> 403 (NOT 500!)
    r_403 = client.post(
        "/api/apps/up/uploads",
        files={"file": ("a.csv", b"col\n1\n", "text/csv")},
        headers={"X-Forwarded-Email": "alice@acme.com"},
    )
    assert r_403.status_code == 403

    # Authenticated Viewer A uploads with malicious Windows backslash filename
    r_up = client.post(
        "/api/apps/up/uploads",
        files={"file": ("..\\..\\evil\\plan.csv", b"col\nsecret_alice\n", "text/csv")},
        headers={"X-Forwarded-Email": "alice@acme.com", "X-Forwarded-Attr-Region": "EMEA"},
    )
    assert r_up.status_code == 200
    info = r_up.json()
    assert info["filename"] == "plan.csv"
    uid = info["upload_id"]

    # Viewer A can read their own upload
    r_a = client.post(
        "/api/apps/up/runtime",
        json={"params": {"plan": uid}},
        headers={"X-Forwarded-Email": "alice@acme.com", "X-Forwarded-Attr-Region": "EMEA"},
    )
    assert r_a.status_code == 200
    assert r_a.json()["datasets"]["read_up"]["rows"] == [{"col": "secret_alice"}]

    # Viewer B submitting Viewer A's upload_id MUST fail explicitly (ERR-UPLOAD-NOT-FOUND) and never read Viewer A's file
    r_b = client.post(
        "/api/apps/up/runtime",
        json={"params": {"plan": uid}},
        headers={"X-Forwarded-Email": "bob@acme.com", "X-Forwarded-Attr-Region": "APAC"},
    )
    assert r_b.status_code == 200
    ds_b = r_b.json()["datasets"]["read_up"]
    assert ds_b["status"] == "failed"
    assert ds_b["rows"] == []
    assert "ERR-UPLOAD-NOT-FOUND" in (ds_b["error"] or "")

    # Oversized upload rejected with 413
    monkeypatch.setattr(uploads_mod, "MAX_UPLOAD_BYTES", 32)
    monkeypatch.setattr("dot_apps.server.MAX_UPLOAD_BYTES", 32)
    r_big = client.post(
        "/api/apps/up/uploads",
        files={"file": ("big.csv", b"x" * 64, "text/csv")},
        headers={"X-Forwarded-Email": "alice@acme.com", "X-Forwarded-Attr-Region": "EMEA"},
    )
    assert r_big.status_code == 413

    # Unsafe extension & dot-dot filename sanitized safely
    rec = engine.uploads.save("..", b"a", owner_key="anonymous")
    assert rec.filename == "upload.csv"
    assert rec.path.suffix == ".csv"
    rec2 = engine.uploads.save("weird.bad!ext", b"a", owner_key="anonymous")
    assert rec2.path.suffix == ".dat"


# ---------------------------------------------------------------------------
# 6. Nested app_id Routing + Nested Malloy Model Lookup
# ---------------------------------------------------------------------------


def test_nested_app_id_all_routes_and_workspace_malloy(tmp_path: Path):
    # Copy minimal Malloy model & CSV into workspace root
    (tmp_path / "data").mkdir()
    (tmp_path / "data" / "orders.csv").write_text("region,revenue\nEMEA,100.0\nAPAC,200.0\n", encoding="utf-8")
    (tmp_path / "malloy").mkdir()
    (tmp_path / "malloy" / "malloy-config.json").write_text(
        json.dumps({"connections": {"duckdb": {"is": "duckdb", "workingDirectory": "."}}}),
        encoding="utf-8",
    )
    (tmp_path / "malloy" / "sales.malloy").write_text(
        "source: orders is duckdb.table('../data/orders.csv') extend { measure: total_rev is revenue.sum() }\n",
        encoding="utf-8",
    )

    nested = tmp_path / "sales" / "q4"
    nested.mkdir(parents=True)
    (nested / "assets" / "assets").mkdir(parents=True)
    (nested / "assets" / "logo.txt").write_text("root-asset", encoding="utf-8")
    (nested / "assets" / "assets" / "tricky.txt").write_text("nested-assets-dir", encoding="utf-8")
    (nested / "revenue.app").write_text(
        """<!doctype html><html><head>
        <title>Q4 Revenue</title>
        <meta name="model" content="malloy/sales.malloy">
        <query name="rev" type="malloy">
          run: orders -> { aggregate: total_rev }
        </query>
        <query name="act" type="python" trigger="action">
from dot import set_message
set_message("nested-action-ok")
        </query>
        </head><body><data-table source="rev"/></body></html>""",
        encoding="utf-8",
    )

    engine = AppRuntimeEngine(tmp_path, dev_mode=True)
    client = TestClient(create_app(engine))

    assert [a["id"] for a in client.get("/api/apps").json()["apps"]] == ["sales/q4/revenue"]
    assert client.get("/api/apps/sales/q4/revenue/shell").status_code == 200

    rt = client.post("/api/apps/sales/q4/revenue/runtime", json={"params": {}})
    assert rt.status_code == 200
    assert rt.json()["datasets"]["rev"]["status"] == "completed", rt.json()["datasets"]["rev"].get("error")
    assert rt.json()["datasets"]["rev"]["rows"] == [{"total_rev": 300}]

    with client.stream("POST", "/api/apps/sales/q4/revenue/runtime/stream", json={"params": {}}) as s:
        assert s.status_code == 200
        evs = [json.loads(line[6:]) for line in s.iter_lines() if line.startswith("data: ")]
        assert any(e["type"] == "dataset" and e["query_name"] == "rev" for e in evs)
        assert evs[-1]["type"] == "done"

    q_resp = client.post("/api/apps/sales/q4/revenue/queries/rev", json={"params": {}})
    assert q_resp.status_code == 200
    assert q_resp.json()["dataset"]["rows"] == [{"total_rev": 300}]

    a_resp = client.post("/api/apps/sales/q4/revenue/actions/act", json={"params": {}})
    assert a_resp.status_code == 200
    assert a_resp.json()["message"] == "nested-action-ok"

    u_resp = client.post("/api/apps/sales/q4/revenue/uploads", files={"file": ("x.csv", b"a\n1\n", "text/csv")})
    assert u_resp.status_code == 200

    assert client.post("/api/apps/sales/q4/revenue/state", json={"key": "k", "value": 9}).status_code == 200
    assert client.get("/api/apps/sales/q4/revenue/state").json()["state"] == {"k": 9}

    assert client.get("/api/apps/sales/q4/revenue/assets/logo.txt").text == "root-asset"
    assert client.get("/api/apps/sales/q4/revenue/assets/assets/tricky.txt").text == "nested-assets-dir"


# ---------------------------------------------------------------------------
# 7. Empty Datasets, Special Types (NaN/Inf/Decimal/NaT/NA), & Plotly JSON
# ---------------------------------------------------------------------------


def test_empty_datasets_and_special_serialization_and_plotly_arrays(tmp_path: Path):
    # Unit checks for to_jsonable and DatasetResult
    assert to_jsonable(pd.NaT) is None
    assert to_jsonable(pd.NA) is None
    assert to_jsonable(float("nan")) is None
    assert to_jsonable(float("inf")) is None
    assert to_jsonable(float("-inf")) is None
    assert to_jsonable(Decimal("12.50")) == 12.5
    assert to_jsonable(Decimal("NaN")) is None
    assert to_jsonable(date(2026, 1, 2)) == "2026-01-02"
    assert to_jsonable(datetime(2026, 1, 2, 3, 4, tzinfo=UTC)) == "2026-01-02T03:04:00+00:00"

    ds_inf = DatasetResult(query_name="t", status="completed", rows=[{"a": float("inf"), "b": float("nan")}])
    assert ds_inf.rows == [{"a": None, "b": None}]

    (tmp_path / "types.app").write_text(
        """<!doctype html><html><head>
        <title>Types</title>
        <query name="empty_sql" type="raw-sql" connection="duckdb">
          SELECT 1 AS id, 'x' AS label WHERE 1 = 0
        </query>
        <query name="py_from_empty" type="python" inputs="empty_sql">
import pandas as pd
from dot import load_df, save_df
df = load_df("empty_sql")
save_df(pd.DataFrame([{"upstream_rows": len(df), "cols": ",".join(df.columns)}]))
        </query>
        <query name="special_py" type="python">
import pandas as pd
import numpy as np
from decimal import Decimal
from datetime import date, datetime
import plotly.graph_objects as go
from dot import save_df, save_figure

df = pd.DataFrame({
    "month": ["M01", "M02", "M03"],
    "val": [1.5, float("nan"), float("inf")],
    "dec": [Decimal("10.25"), Decimal("20.50"), None],
    "dt": [pd.Timestamp("2026-01-01"), pd.NaT, pd.Timestamp("2026-03-01")],
    "nullable_int": pd.array([1, pd.NA, 3], dtype="Int64"),
})
save_df(df)
fig = go.Figure(go.Scatter(x=df["month"], y=df["val"], name="Series"))
save_figure(fig)
        </query>
        </head><body>
          <data-table source="empty_sql"/>
          <data-table source="py_from_empty"/>
          <chart id="spec_chart" source="special_py" type="plotly"/>
        </body></html>""",
        encoding="utf-8",
    )

    engine = AppRuntimeEngine(tmp_path, dev_mode=True)
    client = TestClient(create_app(engine))

    # SSE stream must emit strictly valid JSON (no NaN / Infinity tokens)
    with client.stream("POST", "/api/apps/types/runtime/stream", json={"params": {}}) as resp:
        assert resp.status_code == 200
        raw_lines = [line[6:] for line in resp.iter_lines() if line.startswith("data: ")]
        events = [
            json.loads(line, parse_constant=lambda c: (_ for _ in ()).throw(ValueError(f"Invalid JSON {c}")))
            for line in raw_lines
        ]

    ds = {e["query_name"]: e["dataset"] for e in events if e["type"] == "dataset"}
    arts = {e["card_id"]: e["artifact"] for e in events if e["type"] == "artifact"}

    assert ds["empty_sql"]["status"] == "completed"
    assert ds["empty_sql"]["row_count"] == 0
    assert [c["name"] for c in ds["empty_sql"]["columns"]] == ["id", "label"]

    assert ds["py_from_empty"]["status"] == "completed"
    assert ds["py_from_empty"]["rows"] == [{"upstream_rows": 0, "cols": "id,label"}]

    assert ds["special_py"]["status"] == "completed", ds["special_py"].get("error")
    rows = ds["special_py"]["rows"]
    assert rows[1]["val"] is None
    assert rows[2]["val"] is None
    assert rows[1]["dt"] is None
    assert rows[1]["nullable_int"] is None

    # Plotly trace x and y MUST be plain JSON lists (not stringified ndarray or bdata dict!)
    trace = arts["spec_chart"]["output"]["data"][0]
    assert trace["x"] == ["M01", "M02", "M03"]
    assert trace["y"] == [1.5, None, None]


# ---------------------------------------------------------------------------
# 8. DAG Partial Failures, Cycles, Missing Inputs/Connections, & Failed-Never-Cached
# ---------------------------------------------------------------------------


def test_partial_dag_failure_and_failed_query_never_cached(tmp_path: Path):
    db_path = tmp_path / "flip.duckdb"
    con = duckdb.connect(str(db_path))
    con.execute("CREATE TABLE healthy (v INT); INSERT INTO healthy VALUES (7)")
    con.close()

    (tmp_path / "connections.yaml").write_text(
        "connections:\n  db:\n    type: duckdb\n    path: flip.duckdb\n    default: true\n",
        encoding="utf-8",
    )
    (tmp_path / "dag.app").write_text(
        """<!doctype html><html><head>
        <title>DAG</title>
        <meta name="refresh" content="5m">
        <query name="ok_sibling" type="raw-sql" connection="db">SELECT v FROM healthy</query>
        <query name="flaky_upstream" type="raw-sql" connection="db">SELECT v FROM sometimes_table</query>
        <query name="downstream" type="python" inputs="flaky_upstream">
from dot import load_df, save_df
save_df(load_df("flaky_upstream"))
        </query>
        </head><body>
          <data-table source="ok_sibling"/>
          <data-table source="downstream"/>
        </body></html>""",
        encoding="utf-8",
    )

    engine = AppRuntimeEngine(tmp_path, dev_mode=False, default_ttl_s=300)
    # Run 1: upstream fails -> downstream fails cleanly, sibling succeeds, stream finishes with done
    ev1 = list(engine.stream_app_runtime("dag"))
    ds1 = {e["query_name"]: e["dataset"] for e in ev1 if e["type"] == "dataset"}
    assert ev1[-1]["type"] == "done"
    assert ev1[-1]["failed_count"] == 2
    assert ds1["ok_sibling"]["status"] == "completed"
    assert ds1["flaky_upstream"]["status"] == "failed"
    assert ds1["downstream"]["status"] == "failed"
    assert "flaky_upstream" in ds1["downstream"]["error"]

    # Now create the missing table -> Run 2 without refresh=True MUST succeed (failure was NOT cached!)
    con = duckdb.connect(str(db_path))
    con.execute("CREATE TABLE sometimes_table (v INT); INSERT INTO sometimes_table VALUES (99)")
    con.close()

    ev2 = list(engine.stream_app_runtime("dag"))
    ds2 = {e["query_name"]: e["dataset"] for e in ev2 if e["type"] == "dataset"}
    assert ds2["flaky_upstream"]["status"] == "completed", ds2["flaky_upstream"].get("error")
    assert ds2["flaky_upstream"]["rows"] == [{"v": 99}]
    assert ds2["downstream"]["status"] == "completed"
    assert ds2["downstream"]["rows"] == [{"v": 99}]


def test_cyclic_inputs_missing_inputs_and_missing_connection(tmp_path: Path):
    (tmp_path / "cyclic.app").write_text(
        """<!doctype html><html><head>
        <title>Cyclic</title>
        <query name="a" type="python" inputs="b">
from dot import save_df
save_df([{"x": 1}])
        </query>
        <query name="b" type="python" inputs="a">
from dot import save_df
save_df([{"x": 2}])
        </query>
        <query name="missing_in" type="python" inputs="does_not_exist">
from dot import save_df
save_df([{"x": 3}])
        </query>
        <query name="bad_conn" type="raw-sql" connection="nonexistent_conn">
          SELECT 1 AS x
        </query>
        </head><body>
          <data-table source="a"/>
          <data-table source="b"/>
          <data-table source="missing_in"/>
          <data-table source="bad_conn"/>
        </body></html>""",
        encoding="utf-8",
    )
    engine = AppRuntimeEngine(tmp_path, dev_mode=True)
    events = list(engine.stream_app_runtime("cyclic"))
    ds = {e["query_name"]: e["dataset"] for e in events if e["type"] == "dataset"}

    # Cyclic nodes MUST be emitted as failed (never silently dropped)
    assert ds["a"]["status"] == "failed"
    assert "cyclic" in ds["a"]["error"].lower()
    assert ds["b"]["status"] == "failed"
    assert "cyclic" in ds["b"]["error"].lower()
    assert ds["missing_in"]["status"] == "failed"
    assert "does_not_exist" in ds["missing_in"]["error"]
    assert ds["bad_conn"]["status"] == "failed"
    assert "nonexistent_conn" in ds["bad_conn"]["error"]

    # execute_named_query on cyclic node must NOT raise KeyError
    res_a, _ = engine.execute_named_query("cyclic", "a")
    assert res_a.status == "failed"
    assert "cyclic" in (res_a.error or "").lower()


# ---------------------------------------------------------------------------
# 9. CLI: validate, export, and DOT_APPS_AUTH env var in serve
# ---------------------------------------------------------------------------


def test_cli_validate_export_and_serve_auth_env(tmp_path: Path, monkeypatch):
    runner = CliRunner()

    # 1. validate examples -> exit 0 + valid JSON
    res_ok = runner.invoke(cli, ["validate", str(EXAMPLES_DIR), "--json"])
    assert res_ok.exit_code == 0, res_ok.output
    payload = json.loads(res_ok.output)
    assert payload["ok"] is True
    assert payload["apps_checked"] >= 4

    # 2. validate broken app -> exit 1 + JSON issues
    bad_dir = tmp_path / "bad_apps"
    bad_dir.mkdir()
    (bad_dir / "broken.app").write_text(
        """<!doctype html><html><head>
        <title>Broken</title>
        <query name="q" type="raw-sql" connection="duckdb">SELECT * FROM definitely_missing_table</query>
        </head><body><data-table source="q"/></body></html>""",
        encoding="utf-8",
    )
    res_bad = runner.invoke(cli, ["validate", str(bad_dir), "--json"])
    assert res_bad.exit_code == 1
    bad_payload = json.loads(res_bad.output)
    assert bad_payload["ok"] is False
    assert len(bad_payload["issues"]) >= 1

    # 3. validate nonexistent path -> exit 1
    res_missing = runner.invoke(cli, ["validate", str(tmp_path / "nope"), "--json"])
    assert res_missing.exit_code == 1

    # 4. validate RLS app with ${attr.region} -> exit 0 (uses params_without_viewer_defaults)
    rls_dir = tmp_path / "rls_valid"
    rls_dir.mkdir()
    (rls_dir / "rls_ok.app").write_text(
        """<!doctype html><html><head>
        <title>RLS Valid</title>
        <filter name="my_region" type="select" default="${attr.region}"/>
        <query name="q" type="raw-sql" connection="duckdb">
          SELECT 1 AS x WHERE ($my_region IS NULL OR 'EMEA' = $my_region)
        </query>
        </head><body><data-table source="q"/></body></html>""",
        encoding="utf-8",
    )
    res_rls = runner.invoke(cli, ["validate", str(rls_dir), "--json"])
    assert res_rls.exit_code == 0, res_rls.output

    # 5. export -o nested/out.json creates parent dirs and writes strict JSON
    out_json = tmp_path / "exports" / "snapshot.json"
    res_exp = runner.invoke(
        cli,
        ["export", str(EXAMPLES_DIR / "02_sql_duckdb_analytics.app"), "-o", str(out_json), "-f", "region=EMEA"],
    )
    assert res_exp.exit_code == 0, res_exp.output
    snap = json.loads(out_json.read_text(encoding="utf-8"))
    assert snap["id"] == "02_sql_duckdb_analytics"
    assert snap["datasets"]["summary"]["status"] == "completed"

    # 6. export missing file -> exit 1
    res_exp_bad = runner.invoke(cli, ["export", str(tmp_path / "missing.app"), "-o", str(tmp_path / "x.json")])
    assert res_exp_bad.exit_code == 1

    # 7. serve honors DOT_APPS_AUTH env var (regression test for Docker auth bypass bug!)
    captured_apps = []

    def _fake_uvicorn_run(app, **kwargs):
        captured_apps.append(app)

    monkeypatch.setenv("DOT_APPS_AUTH", "proxy")
    monkeypatch.setattr("uvicorn.run", _fake_uvicorn_run)
    res_serve = runner.invoke(cli, ["serve", str(rls_dir)])
    assert res_serve.exit_code == 0, res_serve.output
    assert len(captured_apps) == 1
    c = TestClient(captured_apps[0])
    assert c.get("/api/apps").status_code == 401


# ---------------------------------------------------------------------------
# 10. Connections, DuckDB Concurrency, Read-Only Workspace, Malloy Errors, Malformed Lock
# ---------------------------------------------------------------------------


def test_connections_env_interpolation_fallback_and_duckdb_concurrency(tmp_path: Path, monkeypatch):
    # Missing connections.yaml -> falls back to in-memory DuckDB
    empty_dir = tmp_path / "no_cfg"
    empty_dir.mkdir()
    reg_default = ConnectionsRegistry.load(empty_dir)
    assert reg_default.get().type == "duckdb"
    assert reg_default.get().path == ":memory:"

    # Explicit missing --connections raises FileNotFoundError
    with pytest.raises(FileNotFoundError):
        ConnectionsRegistry.load(empty_dir, config_path=empty_dir / "missing.yaml")

    # Env interpolation: ${VAR:-default} falls back when unset OR empty string ""
    monkeypatch.setenv("TEST_HOST", "")
    monkeypatch.delenv("TEST_UNSET", raising=False)
    monkeypatch.setenv("TEST_SET", "real-host")
    cfg_dir = tmp_path / "cfg"
    cfg_dir.mkdir()
    (cfg_dir / "connections.yaml").write_text(
        """connections:
  db:
    type: postgres
    host: ${TEST_HOST:-fallback-empty}
    user: ${TEST_UNSET:-fallback-unset}
    database: ${TEST_SET:-ignored}
""",
        encoding="utf-8",
    )
    reg = ConnectionsRegistry.load(cfg_dir)
    db = reg.get("db")
    assert db.host == "fallback-empty"
    assert db.user == "fallback-unset"
    assert db.database == "real-host"

    # Concurrent DuckDB reads across 16 threads
    db_file = tmp_path / "concurrent.duckdb"
    con = duckdb.connect(str(db_file))
    con.execute("CREATE TABLE nums AS SELECT range AS n FROM range(500)")
    con.close()
    (tmp_path / "connections.yaml").write_text(
        "connections:\n  wh:\n    type: duckdb\n    path: concurrent.duckdb\n    read_only: true\n",
        encoding="utf-8",
    )
    reg_c = ConnectionsRegistry.load(tmp_path)
    conn_c = reg_c.get("wh")

    def _query():
        _cols, rows, count, _ = execute_sql(conn_c, "SELECT SUM(n) AS s FROM nums", reg_c)
        assert count == 1
        return rows[0]["s"]

    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        results = [f.result() for f in [pool.submit(_query) for _ in range(16)]]
    assert all(r == 124750 for r in results)


def test_readonly_workspace_falls_back_to_writable_cache(tmp_path: Path):
    ro_dir = tmp_path / "ro_apps"
    ro_dir.mkdir()
    (ro_dir / "hello.app").write_text(
        """<!doctype html><html><head><title>RO</title>
        <query name="d" type="data">[{"x": 1}]</query>
        </head><body><data-table source="d"/></body></html>""",
        encoding="utf-8",
    )
    # Remove write permissions on ro_dir (simulating Docker `:ro` volume mount)
    ro_dir.chmod(stat.S_IRUSR | stat.S_IXUSR)
    try:
        engine = AppRuntimeEngine(ro_dir, dev_mode=False)
        client = TestClient(create_app(engine))
        assert client.get("/healthz").status_code == 200
        assert client.post("/api/apps/hello/runtime", json={"params": {}}).status_code == 200
        assert client.post("/api/apps/hello/state", json={"key": "k", "value": "v"}).status_code == 200
        assert client.get("/api/apps/hello/state").json()["state"] == {"k": "v"}
    finally:
        ro_dir.chmod(stat.S_IRWXU)


def test_malloy_syntax_error_and_malformed_lockfile(tmp_path: Path):
    (tmp_path / "bad_malloy.app").write_text(
        """<!doctype html><html><head>
        <title>Bad Malloy</title>
        <query name="broken_m" type="malloy">
          run: nonexistent_source -> { group_by: %%% invalid syntax
        </query>
        </head><body><data-table source="broken_m"/></body></html>""",
        encoding="utf-8",
    )
    (tmp_path / "bad_lock.app").write_text(
        """<!doctype html><html><head>
        <title>Bad Lock</title>
        <query name="q" type="sql" lead-table="orders">Total</query>
        </head><body><data-table source="q"/></body></html>""",
        encoding="utf-8",
    )
    (tmp_path / "bad_lock.app.lock").write_text("::: [unclosed yaml\n", encoding="utf-8")

    engine = AppRuntimeEngine(tmp_path, dev_mode=True)

    evs_m = list(engine.stream_app_runtime("bad_malloy"))
    ds_m = {e["query_name"]: e["dataset"] for e in evs_m if e["type"] == "dataset"}
    assert ds_m["broken_m"]["status"] == "failed"
    assert ds_m["broken_m"]["error"]

    evs_l = list(engine.stream_app_runtime("bad_lock"))
    ds_l = {e["query_name"]: e["dataset"] for e in evs_l if e["type"] == "dataset"}
    assert ds_l["q"]["status"] == "failed"
    assert "lock" in ds_l["q"]["error"].lower()
