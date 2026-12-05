"""Regression tests for all 13 backend/auth/multi-worker/security/packaging/export findings from Codex Round 4."""

from __future__ import annotations

import base64
import json
import sqlite3
import subprocess
import sys
import time
import types
from pathlib import Path
from typing import Any

import duckdb
import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect
from typer.testing import CliRunner

from dot_apps.auth import AuthConfig, viewer_owner_key
from dot_apps.cli import cli
from dot_apps.connectors.config import ConnectionConfig, ConnectionsRegistry
from dot_apps.connectors.sql_executor import execute_sql
from dot_apps.export import _resolve_asset_to_data_uri, build_static_bundle, build_static_html
from dot_apps.migrate import migrate_app_file
from dot_apps.params.adapters.malloy import insert_params as insert_malloy_params
from dot_apps.params.model import CanonicalParam, ParamResolutionError
from dot_apps.params.rewrite import rewrite_params
from dot_apps.parser import parse_dot_html
from dot_apps.parser.app_models import ColumnDef, DatasetResult, DotParam
from dot_apps.parser.app_query_bodies import mask_query_bodies, query_bodies
from dot_apps.python_runner.runner import (
    _open_confined_regular_file,
    _viewer_isolation_key,
    run_python_query,
)
from dot_apps.runtime import uploads as uploads_mod
from dot_apps.runtime.engine import (
    AppRuntimeEngine,
    _sibling_chart_artifact_paths,
    resolve_confined_asset_root,
    validate_chart_artifact_file,
)
from dot_apps.runtime.memo import QueryMemoCache, make_cache_key
from dot_apps.runtime.uploads import UploadStore
from dot_apps.server import create_app

REPO_ROOT = Path(__file__).resolve().parent.parent


# ---------------------------------------------------------------------------
# 1. P1 — Mandatory RLS values matching literal "All" & fail-closed binding
# ---------------------------------------------------------------------------


def test_r4_01_mandatory_rls_preserves_literal_all_and_fails_closed(tmp_path: Path):
    # Direct SQL binder: enforced "All" stays literal 'All', non-enforced "All" becomes NULL
    defs = {
        "region": DotParam(name="region", type="select", default="EMEA", enforced=True),
        "tier": DotParam(name="tier", type="select", default="All", enforced=True),
        "opt": DotParam(name="opt", type="select", default="All", enforced=False),
    }
    sql = (
        "SELECT * FROM t WHERE ($region IS NULL OR region = $region) "
        "AND ($tier IS NULL OR tier = $tier) AND ($opt IS NULL OR opt = $opt)"
    )
    rendered, binds = rewrite_params(
        sql, {"region": "EMEA", "tier": "All", "opt": "All"}, defs, connector_type="duckdb"
    )
    assert binds == ["EMEA", "All"]
    assert "'All'" in rendered
    assert "tier = 'All'" in rendered
    assert "opt = " not in rendered  # non-enforced "All" collapsed to no-filter TRUE

    # Lowercase "all" and multi-select containing "All" also preserved verbatim when enforced
    multi_defs = {
        "tiers": DotParam(name="tiers", type="multi_select", default=["EMEA", "All"], enforced=True),
        "code": DotParam(name="code", type="text", default="all", filterable=False, required=True),
    }
    rendered_m, binds_m = rewrite_params(
        "SELECT * FROM t WHERE tier IN $tiers AND code = $code",
        {"tiers": ["EMEA", "All"], "code": "all"},
        multi_defs,
        connector_type="duckdb",
    )
    assert "'All'" in rendered_m
    assert "'all'" in rendered_m
    assert "All" in binds_m
    assert "all" in binds_m

    # Direct Malloy binder: enforced "All" evaluates ($tier is null) -> false and binds 'All'
    malloy_tpl = "run: t -> { where: ($region is null or region ? $region) and ($tier is null or tier ? $tier) and ($opt is null or opt ? $opt) }"
    m_rendered, m_binds = insert_malloy_params(malloy_tpl, defs, {"region": "EMEA", "tier": "All", "opt": "All"})
    assert "region ? 'EMEA'" in m_rendered
    assert "false or tier ? 'All'" in m_rendered
    assert "true or opt ?" in m_rendered
    assert m_binds == ["EMEA", "All"]

    # Enforced param normalizing to None / empty MUST fail closed in both SQL & Malloy binders
    with pytest.raises(ParamResolutionError, match="ERR-RLS-SCOPE"):
        rewrite_params(
            "SELECT * FROM t WHERE ($tier IS NULL OR tier = $tier)", {"tier": ""}, defs, connector_type="duckdb"
        )
    with pytest.raises(ParamResolutionError, match="ERR-RLS-SCOPE"):
        rewrite_params(
            "SELECT * FROM t WHERE ($tier IS NULL OR tier = $tier)", {"tier": None}, defs, connector_type="duckdb"
        )
    with pytest.raises(ParamResolutionError, match="ERR-RLS-SCOPE"):
        insert_malloy_params("run: t -> { where: ($tier is null or tier ? $tier) }", defs, {"tier": ""})

    # End-to-end live DuckDB runtime: enforced region="EMEA" + tier="All" must NOT leak other tiers
    db_path = tmp_path / "rls_all.duckdb"
    con = duckdb.connect(str(db_path))
    con.execute(
        """
        CREATE TABLE accounts (region VARCHAR, tier VARCHAR, secret VARCHAR);
        INSERT INTO accounts VALUES
          ('EMEA', 'All', 'emea-all-tier-ok'),
          ('EMEA', 'Enterprise', 'emea-enterprise-secret'),
          ('US', 'All', 'us-all-secret');
        """
    )
    con.close()
    (tmp_path / "connections.yaml").write_text(
        f"connections:\n  db:\n    type: duckdb\n    path: {db_path.name}\n    read_only: true\n    default: true\n",
        encoding="utf-8",
    )
    (tmp_path / "rls_all.app").write_text(
        """<!doctype html><html><head>
        <title>RLS All Literal</title>
        <meta name="connection" content="db"/>
        <filter name="region" type="select" default="${attr.region}"/>
        <filter name="tier" type="select" default="${attr.tier}"/>
        <query name="rows" type="raw-sql" connection="db">
          SELECT secret FROM accounts
          WHERE ($region IS NULL OR region = $region)
            AND ($tier IS NULL OR tier = $tier)
        </query>
        </head><body><data-table source="rows"/></body></html>""",
        encoding="utf-8",
    )
    engine = AppRuntimeEngine(tmp_path, dev_mode=False)
    viewer = {"email": "alice@acme.com", "attributes": {"region": "EMEA", "tier": "All"}}
    ds, _ = engine.execute_named_query("rls_all", "rows", viewer=viewer)
    assert ds.status == "completed", ds.error
    assert [r["secret"] for r in ds.rows] == ["emea-all-tier-ok"]


# ---------------------------------------------------------------------------
# 2. P1 + P2 — OIDC Identity Isolation, Secure Cookies, Logout/Mutation CSRF, Dev WS Origin
# ---------------------------------------------------------------------------


def _install_fake_oidc_oauth(monkeypatch: pytest.MonkeyPatch, token_queue: list[dict[str, Any]]) -> None:
    """Install lightweight in-process Authlib + itsdangerous doubles so real Starlette SessionMiddleware runs."""
    import hashlib
    import hmac

    # Provide a minimal HMAC-backed `itsdangerous` when optional [oidc] extra is not installed
    if "itsdangerous" not in sys.modules:
        try:
            import itsdangerous  # noqa: F401  # ty: ignore[import-not-found]
        except ImportError:
            fake_exc = types.ModuleType("itsdangerous.exc")

            class BadSignature(Exception):
                pass

            fake_exc.__dict__["BadSignature"] = BadSignature

            class _TimestampSigner:
                def __init__(self, secret_key: str) -> None:
                    self._key = secret_key.encode("utf-8")

                def sign(self, value: bytes) -> bytes:
                    sig = hmac.new(self._key, value, hashlib.sha256).hexdigest().encode("ascii")
                    return value + b"." + sig

                def unsign(self, signed_value: bytes, max_age: int | None = None) -> bytes:
                    del max_age
                    if b"." not in signed_value:
                        raise BadSignature("missing signature")
                    val, sig = signed_value.rsplit(b".", 1)
                    expected = hmac.new(self._key, val, hashlib.sha256).hexdigest().encode("ascii")
                    if not hmac.compare_digest(sig, expected):
                        raise BadSignature("invalid signature")
                    return val

            fake_its = types.ModuleType("itsdangerous")
            fake_its.__dict__.update(TimestampSigner=_TimestampSigner, exc=fake_exc)
            monkeypatch.setitem(sys.modules, "itsdangerous", fake_its)
            monkeypatch.setitem(sys.modules, "itsdangerous.exc", fake_exc)

    class _FakeClient:
        async def authorize_redirect(self, request, redirect_uri):
            from starlette.responses import RedirectResponse

            return RedirectResponse(url=f"{redirect_uri}?code=fake")

        async def authorize_access_token(self, request):
            return token_queue.pop(0)

    class _FakeOAuth:
        def register(self, name, **kwargs):
            client = _FakeClient()
            setattr(self, name, client)
            return client

    fake_starlette_client = types.ModuleType("authlib.integrations.starlette_client")
    fake_starlette_client.__dict__["OAuth"] = _FakeOAuth
    fake_integrations = types.ModuleType("authlib.integrations")
    fake_integrations.__dict__["starlette_client"] = fake_starlette_client
    fake_authlib = types.ModuleType("authlib")
    fake_authlib.__dict__["integrations"] = fake_integrations
    monkeypatch.setitem(sys.modules, "authlib", fake_authlib)
    monkeypatch.setitem(sys.modules, "authlib.integrations", fake_integrations)
    monkeypatch.setitem(sys.modules, "authlib.integrations.starlette_client", fake_starlette_client)


def test_r4_02a_oidc_identity_isolation_and_stable_principal(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    # Unit checks on viewer_owner_key & python worker isolation key
    v1 = {"iss": "https://idp.example.com/", "sub": "sub-alpha", "email": ""}
    v2 = {"iss": "https://idp.example.com", "sub": "sub-beta", "email": ""}
    v3 = {"iss": "https://other-idp.example.com", "sub": "sub-alpha", "email": ""}
    k1 = viewer_owner_key(v1)
    k2 = viewer_owner_key(v2)
    k3 = viewer_owner_key(v3)
    assert k1 != "anonymous"
    assert k2 != "anonymous"
    assert k1 != k2
    assert k1 != k3
    assert "https://idp.example.com/" in k1
    assert "sub-alpha" in k1
    assert "https://idp.example.com" in k2
    assert "sub-beta" in k2
    assert _viewer_isolation_key(v1) == k1
    assert _viewer_isolation_key(v2) == k2
    assert viewer_owner_key({"email": "Alice@Acme.com"}) == "user:alice@acme.com"

    # End-to-end OIDC callback with two email-less subjects + one principal-less rejection
    (tmp_path / "sim.app").write_text(
        """<!doctype html><html><head>
        <title>OIDC Isolation</title>
        <filter name="plan" type="file"/>
        <query name="q" type="python" uses="plan">
from dot import load_file_df, save_df
df = load_file_df("plan")
save_df(df)
        </query>
        </head><body><data-table source="q"/></body></html>""",
        encoding="utf-8",
    )

    tokens = [
        {"userinfo": {"iss": "https://idp.example", "sub": "user-1"}},
        {"userinfo": {"iss": "https://idp.example", "sub": "user-2"}},
        {"userinfo": {"iss": "https://idp.example"}},  # Missing both sub and email -> MUST reject!
    ]
    _install_fake_oidc_oauth(monkeypatch, tokens)
    monkeypatch.setenv("DOT_APPS_INSECURE_COOKIES", "1")

    engine = AppRuntimeEngine(tmp_path, dev_mode=False)
    auth_cfg = AuthConfig(
        mode="oidc",
        require_auth=True,
        oidc_issuer="https://idp.example",
        oidc_client_id="cid",
        oidc_client_secret="csec",
        session_secret="super-secret-session-key-1234",
    )
    app = create_app(engine, auth_config=auth_cfg)
    same_origin = {"Origin": "http://testserver"}

    # Subject 1 logs in, saves state, uploads file
    c1 = TestClient(app)
    r_cb1 = c1.get("/auth/callback", follow_redirects=False)
    assert r_cb1.status_code in {302, 307}
    assert c1.get("/api/apps").status_code == 200
    assert (
        c1.post("/api/apps/sim/state", json={"key": "secret", "value": "only-sub-1"}, headers=same_origin).status_code
        == 200
    )
    up1 = c1.post(
        "/api/apps/sim/uploads",
        files={"file": ("plan.csv", b"a,b\n1,2\n", "text/csv")},
        headers=same_origin,
    )
    assert up1.status_code == 200, up1.text
    uid1 = up1.json()["upload_id"]

    # Subject 2 logs in (same issuer, different sub, also no email) -> completely isolated!
    c2 = TestClient(app)
    r_cb2 = c2.get("/auth/callback", follow_redirects=False)
    assert r_cb2.status_code in {302, 307}
    assert c2.get("/api/apps").status_code == 200
    st2 = c2.get("/api/apps/sim/state")
    assert st2.status_code == 200
    assert st2.json()["state"] == {}

    # Subject 2 CANNOT read Subject 1's upload!
    run2 = c2.post("/api/apps/sim/runtime", json={"params": {"plan": uid1}}, headers=same_origin)
    assert run2.status_code == 200
    assert run2.json()["datasets"]["q"]["status"] == "failed"
    assert "ERR-UPLOAD-NOT-FOUND" in (run2.json()["datasets"]["q"]["error"] or "")

    # Subject 3 with neither sub nor email MUST be rejected at callback!
    c3 = TestClient(app)
    r_cb3 = c3.get("/auth/callback", follow_redirects=False)
    assert r_cb3.status_code == 401
    assert c3.get("/api/apps").status_code == 401


def test_r4_02b_oidc_secure_cookies_logout_post_csrf_and_dev_ws_origin(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    (tmp_path / "app1.app").write_text(
        """<!doctype html><html><head><title>Sec</title>
        <query name="q" type="data">[{"x": 1}]</query>
        </head><body><data-table source="q"/></body></html>""",
        encoding="utf-8",
    )

    # 1. Production OIDC defaults to Secure cookies (`https_only=True`)
    monkeypatch.delenv("DOT_APPS_INSECURE_COOKIES", raising=False)
    monkeypatch.delenv("DOT_APPS_HTTPS_ONLY", raising=False)
    tokens_prod = [{"userinfo": {"iss": "https://idp.example", "sub": "prod-user", "email": "p@example.com"}}]
    _install_fake_oidc_oauth(monkeypatch, tokens_prod)
    engine_prod = AppRuntimeEngine(tmp_path, dev_mode=False)
    auth_cfg = AuthConfig(
        mode="oidc",
        require_auth=True,
        oidc_issuer="https://idp.example",
        oidc_client_id="cid",
        oidc_client_secret="csec",
        session_secret="prod-secret-key-5678",
    )
    app_prod = create_app(engine_prod, auth_config=auth_cfg)
    c_https = TestClient(app_prod, base_url="https://app.example.com")
    r_cb = c_https.get("/auth/callback", follow_redirects=False)
    assert r_cb.status_code in {302, 307}
    set_cookie = r_cb.headers.get("set-cookie", "")
    assert "secure" in set_cookie.lower(), f"Expected Secure flag on production OIDC cookie, got: {set_cookie!r}"

    # 2. GET /auth/logout -> 405 Method Not Allowed (session stays valid)
    r_get_logout = c_https.get("/auth/logout", follow_redirects=False)
    assert r_get_logout.status_code == 405
    assert c_https.get("/api/apps").status_code == 200

    # 3. Cross-origin / headerless POST to logout or state mutation -> 403 CSRF
    assert (
        c_https.post("/auth/logout", headers={"Origin": "https://evil.example"}, follow_redirects=False).status_code
        == 403
    )
    assert c_https.post("/auth/logout", follow_redirects=False).status_code == 403
    assert (
        c_https.post(
            "/api/apps/app1/state",
            json={"key": "k", "value": "v"},
            headers={"Origin": "https://evil.example"},
        ).status_code
        == 403
    )
    assert c_https.post("/api/apps/app1/state", json={"key": "k", "value": "v"}).status_code == 403

    # 4. Same-origin POST mutation succeeds, and same-origin POST /auth/logout clears session
    assert (
        c_https.post(
            "/api/apps/app1/state",
            json={"key": "k", "value": "ok"},
            headers={"Origin": "https://app.example.com"},
        ).status_code
        == 200
    )
    r_post_logout = c_https.post(
        "/auth/logout",
        headers={"Origin": "https://app.example.com"},
        follow_redirects=False,
    )
    assert r_post_logout.status_code == 303
    assert c_https.get("/api/apps").status_code == 401

    # 5. Dev WebSocket `/ws/reload` rejects cross-origin & null Origin BEFORE accept()
    engine_dev = AppRuntimeEngine(tmp_path, dev_mode=True)
    app_dev = create_app(engine_dev, auth_config=AuthConfig(mode="none"))
    c_dev = TestClient(app_dev)
    with (
        pytest.raises(WebSocketDisconnect),
        c_dev.websocket_connect("/ws/reload", headers={"Origin": "https://evil.example"}),
    ):
        pass
    with pytest.raises(WebSocketDisconnect), c_dev.websocket_connect("/ws/reload", headers={"Origin": "null"}):
        pass
    # Loopback & same-origin connect cleanly
    with c_dev.websocket_connect("/ws/reload", headers={"Origin": "http://localhost:5173"}):
        pass
    with c_dev.websocket_connect("/ws/reload", headers={"Origin": "http://testserver"}):
        pass


# ---------------------------------------------------------------------------
# 3. P1 — Shared multi-worker upload persistence & explicit ERR-UPLOAD-NOT-FOUND
# ---------------------------------------------------------------------------


def test_r4_03_shared_multi_worker_uploads_and_missing_upload_error(tmp_path: Path):
    shared_cache = tmp_path / "shared_cache"
    sim_app = REPO_ROOT / "examples" / "03_interactive_python_simulator.app"

    worker_a = AppRuntimeEngine(sim_app, cache_dir=shared_cache, dev_mode=False)
    worker_b = AppRuntimeEngine(sim_app, cache_dir=shared_cache, dev_mode=False)
    assert (shared_cache / "uploads.db").is_file()

    alice = {"email": "alice@acme.com", "attributes": {}}
    bob = {"email": "bob@acme.com", "attributes": {}}
    alice_key = viewer_owner_key(alice)

    csv_bytes = b"month,arr\nM01,1200000\nM02,1350000\n"
    rec = worker_a.uploads.save("plan.csv", csv_bytes, owner_key=alice_key, content_type="text/csv")

    # Worker B resolves Worker A's upload consistently via shared uploads.db
    ds_a, _ = worker_a.execute_named_query(
        "03_interactive_python_simulator",
        "forecast_table",
        param_values={"uploaded_plan": rec.upload_id},
        viewer=alice,
        refresh=True,
    )
    ds_b, _ = worker_b.execute_named_query(
        "03_interactive_python_simulator",
        "forecast_table",
        param_values={"uploaded_plan": rec.upload_id},
        viewer=alice,
        refresh=True,
    )
    assert ds_a.status == "completed"
    assert ds_b.status == "completed"
    assert len(ds_a.rows) == 2
    assert len(ds_b.rows) == 2
    assert ds_a.rows[0]["arr"] == 1200000
    assert ds_b.rows[0]["arr"] == 1200000

    # Unknown upload ID MUST fail explicitly with ERR-UPLOAD-NOT-FOUND (never fall back to 24 default rows!)
    ds_missing, _ = worker_b.execute_named_query(
        "03_interactive_python_simulator",
        "forecast_table",
        param_values={"uploaded_plan": "does-not-exist-id"},
        viewer=alice,
        refresh=True,
    )
    assert ds_missing.status == "failed"
    assert "ERR-UPLOAD-NOT-FOUND" in (ds_missing.error or "")

    # Another user (Bob) supplying Alice's upload ID MUST fail with ERR-UPLOAD-NOT-FOUND
    ds_other, _ = worker_b.execute_named_query(
        "03_interactive_python_simulator",
        "forecast_table",
        param_values={"uploaded_plan": rec.upload_id},
        viewer=bob,
        refresh=True,
    )
    assert ds_other.status == "failed"
    assert "ERR-UPLOAD-NOT-FOUND" in (ds_other.error or "")

    # Expired upload returns None and fails explicitly
    short_store = UploadStore(shared_cache / "short_up", ttl_s=1, db_path=shared_cache / "short.db")
    exp_rec = short_store.save("old.csv", b"a\n1\n", owner_key=alice_key)
    # Manually backdate expires_at in SQLite to simulate expiry deterministically
    with sqlite3.connect(shared_cache / "short.db") as con:
        con.execute("UPDATE uploads SET expires_at = ? WHERE upload_id = ?", (time.time() - 10, exp_rec.upload_id))
        con.commit()
    assert short_store.get(exp_rec.upload_id, owner_key=alice_key) is None


# ---------------------------------------------------------------------------
# 4. P1 — Strict chart artifact trace validation across migrate, validate, export
# ---------------------------------------------------------------------------


def test_r4_04_strict_chart_artifact_trace_validation(tmp_path: Path):
    app_file = tmp_path / "map_app.app"
    app_src = """<!doctype html><html><head><title>Strict Chart</title>
    <query name="rows" type="data">[{"iso": "DEU", "val": 10}]</query>
    </head><body>
    <chart id="chart-panel" type="map" source="rows" request="Show Germany"/>
    </body></html>"""
    app_file.write_text(app_src, encoding="utf-8")
    assets_dir = tmp_path / "map_app.assets"
    assets_dir.mkdir()

    bad_payloads = [
        {"data": [None], "layout": {}},
        {"data": [], "layout": {}},
        {"data": ["not-a-dict"], "layout": {}},
        {"data": [{"type": ""}], "layout": {}},
        {"data": [{"type": 123}], "layout": {}},
        {"status": "compiled", "output": {"data": [None], "layout": {}}},
    ]
    for bad in bad_payloads:
        fp = assets_dir / "chart-panel.chart.json"
        fp.write_text(json.dumps(bad), encoding="utf-8")
        art, err = validate_chart_artifact_file(fp, card_id="chart-panel")
        assert art is None, f"Should have rejected {bad}"
        assert err is not None, f"Should have rejected {bad}"

    # Specifically verify the Round 4 repro `{"data": [null], "layout": {}}` across migrate, validate, and export
    (assets_dir / "chart-panel.chart.json").write_text('{"data":[null],"layout":{}}', encoding="utf-8")

    # 1. migrate MUST NOT strip `request=`
    mig = migrate_app_file(app_file, write=True, validate=False)
    assert 'request="Show Germany"' in app_file.read_text(encoding="utf-8")
    assert any(c.skipped_reason for c in mig.migrated_charts)

    # 2. validate --execute MUST report ERR-INVALID-ARTIFACT error
    engine = AppRuntimeEngine(app_file, dev_mode=False)
    issues = engine.validate_all(run_explain=True, execute=True)
    assert any(i.severity == "error" and i.code == "ERR-INVALID-ARTIFACT" for i in issues), issues

    # 3. CLI export MUST exit non-zero
    runner = CliRunner()
    exp_res = runner.invoke(cli, ["export", str(app_file), "-o", str(tmp_path / "out.html")])
    assert exp_res.exit_code != 0

    # 4. Direct build_static_bundle MUST reject malformed plotly artifact
    loaded = engine.load_app("map_app")
    with pytest.raises(ValueError, match="Malformed chart artifact"):
        build_static_bundle(
            loaded,
            datasets={},
            artifacts={"chart-panel": {"kind": "plotly", "output": {"data": [None], "layout": {}}}},
            workspace_root=tmp_path,
        )

    # 5. Valid trace passes all checks
    valid_fig = {"data": [{"type": "choropleth", "locations": ["DEU"], "z": [10]}], "layout": {}}
    (assets_dir / "chart-panel.chart.json").write_text(json.dumps(valid_fig), encoding="utf-8")
    art_ok, err_ok = validate_chart_artifact_file(assets_dir / "chart-panel.chart.json", card_id="chart-panel")
    assert art_ok is not None
    assert err_ok is None


# ---------------------------------------------------------------------------
# 5. P1 — Anchor resolved asset roots inside trusted workspace
# ---------------------------------------------------------------------------


def test_r4_05_confined_asset_root_rejects_symlinked_assets_dir(tmp_path: Path):
    ws = tmp_path / "workspace"
    outside = tmp_path / "outside_target"
    ws.mkdir()
    outside.mkdir()

    secret_img = outside / "secret.png"
    secret_img.write_bytes(b"\x89PNG\r\n\x1a\nsecret")
    valid_fig = {"data": [{"type": "bar", "x": ["A"], "y": [1]}], "layout": {}}
    (outside / "panel.chart.json").write_text(json.dumps(valid_fig), encoding="utf-8")

    # Symlink `.assets` inside workspace -> external directory outside workspace
    symlink_assets = ws / "report.assets"
    symlink_assets.symlink_to(outside, target_is_directory=True)

    app_file = ws / "report.app"
    app_file.write_text(
        """<!doctype html><html><head><title>Symlink Escape</title>
        <query name="rows" type="data">[{"x": "A", "y": 1}]</query>
        </head><body>
        <chart id="panel" type="map" source="rows" request="Map"/>
        <img src="assets/secret.png"/>
        </body></html>""",
        encoding="utf-8",
    )

    # Helper rejects symlinked root outside workspace
    assert resolve_confined_asset_root(symlink_assets, ws) is None

    # 1. Sibling artifact discovery ignores external symlinked `.assets`
    assert _sibling_chart_artifact_paths(app_file, workspace_root=ws) == {}

    # 2. Dry-run migration refuses copy plan when destination `.assets` resolves outside workspace
    art_src_dir = tmp_path / "art_src"
    art_src_dir.mkdir()
    (art_src_dir / "panel.chart.json").write_text(json.dumps(valid_fig), encoding="utf-8")
    mig = migrate_app_file(app_file, artifacts_dir=art_src_dir, write=False, validate=False)
    assert mig.copied_artifacts == []
    assert any("outside the app workspace" in (c.skipped_reason or "") for c in mig.migrated_charts)
    assert not mig.changed

    # 3. Asset HTTP endpoint returns 404 (never reads outside workspace)
    engine = AppRuntimeEngine(ws, dev_mode=False)
    client = TestClient(create_app(engine, auth_config=AuthConfig(mode="none")))
    assert client.get("/api/apps/report/assets/secret.png").status_code == 404

    # 4. Exporter refuses to embed assets from symlinked `.assets` outside workspace
    assert _resolve_asset_to_data_uri("assets/secret.png", app_file, workspace_root=ws) is None

    # 5. validate_all flags the escaped symlinked `.assets` directory as an error
    issues = engine.validate_all(run_explain=False, execute=False)
    assert any(i.severity == "error" and i.code == "ERR-INVALID-ARTIFACT" for i in issues), issues


# ---------------------------------------------------------------------------
# 6. P1 — Python worker output boundary rejects symlinks & non-regular files
# ---------------------------------------------------------------------------


def test_r4_06_python_worker_output_boundary_rejects_symlinks(tmp_path: Path):
    work_dir = tmp_path / "run"
    outputs_dir = work_dir / "outputs"
    outputs_dir.mkdir(parents=True)
    secret = work_dir / "secret.txt"
    secret.write_text("top-secret", encoding="utf-8")
    link = outputs_dir / "_message.txt"
    link.symlink_to(secret)

    # Direct helper checks
    with pytest.raises(ValueError, match="Unsafe worker output filename"):
        _open_confined_regular_file(outputs_dir, "../secret.txt", boundary_root=work_dir)
    with pytest.raises(ValueError, match="Unsafe worker output filename"):
        _open_confined_regular_file(outputs_dir, "sub/file.txt", boundary_root=work_dir)
    with pytest.raises(PermissionError, match="symlink"):
        _open_confined_regular_file(outputs_dir, "_message.txt", boundary_root=work_dir)

    # End-to-end worker creating an in-workdir symlink for `_message.txt` MUST be rejected!
    code_msg_symlink = """
import os
from pathlib import Path
Path("secret.txt").write_text("leaked-secret", encoding="utf-8")
os.symlink(str(Path("secret.txt").resolve()), "outputs/_message.txt")
"""
    res_msg = run_python_query(
        code=code_msg_symlink,
        query_name="q_msg",
        inputs={},
        params={},
        mode="subprocess",
    )
    assert res_msg.ok is False
    assert "unsafe" in (res_msg.error or "").lower() or "symlink" in (res_msg.error or "").lower()

    # End-to-end worker creating a symlink for figure output MUST be rejected!
    code_fig_symlink = """
import os, json
from pathlib import Path
Path("fake.json").write_text(json.dumps({"data": [{"x": [1]}], "layout": {}}), encoding="utf-8")
os.symlink(str(Path("fake.json").resolve()), "outputs/q_fig.figure.json")
"""
    res_fig = run_python_query(
        code=code_fig_symlink,
        query_name="q_fig",
        inputs={},
        params={},
        mode="subprocess",
    )
    assert res_fig.ok is False

    # Normal regular output still succeeds cleanly
    res_ok = run_python_query(
        code='from dot import set_message\nset_message("hello regular")',
        query_name="q_ok",
        inputs={},
        params={},
        mode="subprocess",
    )
    assert res_ok.ok is True
    assert res_ok.message == "hello regular"


# ---------------------------------------------------------------------------
# 7. P2 — Frozen uv.lock matches DuckDB <2.0 & CI enforces `uv lock --check`
# ---------------------------------------------------------------------------


def test_r4_07_uv_lock_duckdb_constraint_and_ci_check():
    lock_text = (REPO_ROOT / "uv.lock").read_text(encoding="utf-8")
    assert 'name = "duckdb"\nversion = "1.' in lock_text, "uv.lock must pin DuckDB 1.x (<2.0)"
    ci_text = (REPO_ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
    assert "uv lock --check" in ci_text

    proc = subprocess.run(["uv", "lock", "--check"], cwd=REPO_ROOT, capture_output=True, text=True)
    assert proc.returncode == 0, proc.stderr or proc.stdout


# ---------------------------------------------------------------------------
# 8. P2 — SQL comment boundary `-- daily note</query><query name="b">`
# ---------------------------------------------------------------------------


def test_r4_08_sql_comment_boundary_same_line_next_query(tmp_path: Path):
    src = (
        "<!doctype html><html><head><title>Comment Boundary</title>\n"
        '<query name="a" type="raw-sql" connection="duckdb">SELECT 1 AS a -- daily note</query>'
        '<query name="b" type="raw-sql" connection="duckdb">\n'
        "SELECT 2 AS b\n"
        "</query>\n"
        '<query name="c" type="raw-sql" connection="duckdb">SELECT 3 AS c -- inline 1</query>'
        '<query name="d" type="raw-sql" connection="duckdb">SELECT 4 AS d -- inline 2</query>\n'
        '<query name="py_a" type="python">from dot import set_message; set_message("hi") # py note</query>'
        '<query name="py_b" type="python">\nfrom dot import set_message\nset_message("bye")\n</query>\n'
        '</head><body><data-table source="a"/><data-table source="b"/></body></html>'
    )
    doc, errs = parse_dot_html(src)
    assert errs == [], errs
    by_name = {q.name: q for q in doc.queries}
    assert set(by_name.keys()) == {"a", "b", "c", "d", "py_a", "py_b"}
    assert by_name["a"].body == "SELECT 1 AS a -- daily note"
    assert by_name["b"].body == "SELECT 2 AS b"
    assert by_name["c"].body == "SELECT 3 AS c -- inline 1"
    assert by_name["d"].body == "SELECT 4 AS d -- inline 2"
    assert len(query_bodies(src)) == 6
    masked, mask = mask_query_bodies(src)
    assert mask.restore(masked) == src

    # Execute in DuckDB to confirm both queries run cleanly
    app_p = tmp_path / "comment_chain.app"
    app_p.write_text(src, encoding="utf-8")
    engine = AppRuntimeEngine(app_p, dev_mode=True)
    ds_a, _ = engine.execute_named_query("comment_chain", "a")
    ds_b, _ = engine.execute_named_query("comment_chain", "b")
    assert ds_a.status == "completed"
    assert ds_a.rows == [{"a": 1}]
    assert ds_b.status == "completed"
    assert ds_b.rows == [{"b": 2}]


# ---------------------------------------------------------------------------
# 9. P2 — Cross-worker SQLite memo coherence (row_rev + single snapshot)
# ---------------------------------------------------------------------------


def test_r4_09_cross_worker_sqlite_memo_coherence_and_migration(tmp_path: Path):
    db_path = tmp_path / "memo.sqlite"
    # Create a legacy DB without `row_rev` to test automatic schema migration
    with sqlite3.connect(db_path) as con:
        con.execute(
            """
            CREATE TABLE query_memo (
                cache_key TEXT PRIMARY KEY,
                app_id TEXT NOT NULL DEFAULT '',
                created_ts REAL NOT NULL,
                computed_at TEXT NOT NULL,
                payload TEXT NOT NULL
            )
            """
        )
        con.commit()

    cache_a = QueryMemoCache(db_path=db_path)
    cache_b = QueryMemoCache(db_path=db_path)

    # Verify row_rev column was migrated automatically
    with sqlite3.connect(db_path) as con:
        cols = {str(r[1]) for r in con.execute("PRAGMA table_info(query_memo)").fetchall()}
    assert "row_rev" in cols

    k = make_cache_key({"q": "rev"})
    ds1 = DatasetResult(
        query_name="rev", status="completed", columns=[ColumnDef(name="v", type="number")], rows=[{"v": 1}], row_count=1
    )
    ds2 = DatasetResult(
        query_name="rev", status="completed", columns=[ColumnDef(name="v", type="number")], rows=[{"v": 2}], row_count=1
    )
    ds3 = DatasetResult(
        query_name="rev", status="completed", columns=[ColumnDef(name="v", type="number")], rows=[{"v": 3}], row_count=1
    )

    # Worker A writes v1; Worker B warms L1 with v1
    cache_a.put(k, ds1, app_id="app1")
    hit_b1 = cache_b.get(k, ttl_s=300)
    assert hit_b1 is not None
    assert hit_b1.rows == [{"v": 1}]

    # Worker A refreshes (replaces key WITHOUT clear) -> row_rev bumps 1 -> 2 -> Worker B sees v2 immediately!
    cache_a.put(k, ds2, app_id="app1")
    hit_b2 = cache_b.get(k, ttl_s=300)
    assert hit_b2 is not None
    assert hit_b2.rows == [{"v": 2}]

    # Worker A clears & replaces with v3 -> Worker B sees v3 immediately!
    cache_a.clear("app1")
    cache_a.put(k, ds3, app_id="app1")
    hit_b3 = cache_b.get(k, ttl_s=300)
    assert hit_b3 is not None
    assert hit_b3.rows == [{"v": 3}]


# ---------------------------------------------------------------------------
# 10. P2 — Reference-style Markdown images inlined in static HTML export
# ---------------------------------------------------------------------------


def test_r4_10_reference_style_markdown_images_inlined_in_static_export(tmp_path: Path):
    jpg_bytes = b"\xff\xd8\xff\xe0\x00\x10JFIFfake-earth-jpg"
    expected_b64 = base64.b64encode(jpg_bytes).decode("ascii")
    assets_dir = tmp_path / "memo.assets"
    assets_dir.mkdir()
    (assets_dir / "earth.jpg").write_bytes(jpg_bytes)
    (assets_dir / "blue marble.jpg").write_bytes(jpg_bytes)

    app_file = tmp_path / "memo.app"
    app_file.write_text(
        """<!doctype html><html><head><title>Ref Images</title>
        <query name="q" type="data">[{"x": 1}]</query>
        </head><body>
        <md>
![Earth][marble]
![Angle][angle]
![Paren][paren]
![Bare][bare]

```markdown
[code-sample]: assets/earth.jpg "Do not rewrite inside code fence"
```

[marble]: assets/earth.jpg "Blue Marble"
[angle]: <assets/blue marble.jpg> 'Angle Title'
[paren]: assets/earth.jpg (Paren Title)
[bare]: ./assets/earth.jpg
        </md>
        </body></html>""",
        encoding="utf-8",
    )

    engine = AppRuntimeEngine(app_file, dev_mode=False)
    loaded = engine.load_app("memo")
    bundle = build_static_bundle(loaded, datasets={}, artifacts={}, workspace_root=tmp_path)
    md_node = next(c for c in bundle["shell"]["document"]["body"]["children"] if c.get("tag") == "md")
    md_out = md_node["text"]

    data_uri = f"data:image/jpeg;base64,{expected_b64}"
    assert f'[marble]: {data_uri} "Blue Marble"' in md_out
    assert f"[angle]: {data_uri} 'Angle Title'" in md_out
    assert f"[paren]: {data_uri} (Paren Title)" in md_out
    assert f"[bare]: {data_uri}" in md_out
    # Fenced code block must remain untouched
    assert '[code-sample]: assets/earth.jpg "Do not rewrite inside code fence"' in md_out

    html_doc = build_static_html(loaded, datasets={}, artifacts={}, workspace_root=tmp_path)
    assert data_uri in html_doc


# ---------------------------------------------------------------------------
# 11. P2 — PostgreSQL `standard_conforming_strings = on` enforcement
# ---------------------------------------------------------------------------


def test_r4_11_postgres_enforces_standard_conforming_strings_on(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    executed: list[str] = []

    class _FakeCursor:
        description = (("v", 25),)

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def execute(self, sql_stmt):
            executed.append(sql_stmt)

        def fetchmany(self, _n):
            return [(r"C:\temp",)]

    class _FakePGConn:
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def cursor(self):
            return _FakeCursor()

        def rollback(self):
            pass

    fake_psycopg = types.ModuleType("psycopg")
    fake_psycopg.__dict__["connect"] = lambda *a, **kw: _FakePGConn()
    monkeypatch.setitem(sys.modules, "psycopg", fake_psycopg)

    reg = ConnectionsRegistry(connections={}, config_dir=tmp_path, workspace_root=tmp_path)
    pg_cfg = ConnectionConfig(name="pg", type="postgres", dsn="postgresql://u:p@localhost/db")

    # Parameterized SQL literal for Postgres relies on standard_conforming_strings=on
    defs = {"path": CanonicalParam(name="path", type="text", default=r"C:\temp")}
    rendered, _ = rewrite_params("SELECT $path AS v", {"path": r"C:\temp"}, defs, connector_type="postgres")
    assert rendered == r"SELECT 'C:\temp' AS v"

    # Normal execution enforces `SET standard_conforming_strings = on` before query
    executed.clear()
    _cols, rows, _, _ = execute_sql(pg_cfg, rendered, reg, read_only=False)
    assert rows == [{"v": r"C:\temp"}]
    assert executed == ["SET standard_conforming_strings = on", rendered]

    # EXPLAIN execution also enforces `SET standard_conforming_strings = on`
    executed.clear()
    execute_sql(pg_cfg, rendered, reg, explain_only=True)
    assert executed == ["SET standard_conforming_strings = on", f"EXPLAIN {rendered}"]


# ---------------------------------------------------------------------------
# 12. P2 — Upload endpoint auth-before-parsing & streaming byte limit
# ---------------------------------------------------------------------------


def test_r4_12_upload_auth_before_parsing_and_streaming_size_limit(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    (tmp_path / "up.app").write_text(
        """<!doctype html><html><head><title>Upload Limits</title>
        <filter name="f" type="file"/>
        <query name="q" type="data">[{"x": 1}]</query>
        </head><body><data-table source="q"/></body></html>""",
        encoding="utf-8",
    )
    engine = AppRuntimeEngine(tmp_path, dev_mode=False)
    app = create_app(engine, auth_config=AuthConfig(mode="proxy", require_auth=True))
    client = TestClient(app)

    # 1. Unauthenticated upload returns 401 BEFORE multipart parser touches body!
    parser_invoked = {"count": 0}
    orig_reader = __import__("dot_apps.server", fromlist=["_read_bounded_multipart_file"])._read_bounded_multipart_file

    async def _spy_reader(request, max_bytes):
        parser_invoked["count"] += 1
        return await orig_reader(request, max_bytes)

    monkeypatch.setattr("dot_apps.server._read_bounded_multipart_file", _spy_reader)

    r_unauth = client.post(
        "/api/apps/up/uploads",
        files={"file": ("big.csv", b"x" * 1024, "text/csv")},
    )
    assert r_unauth.status_code == 401
    assert parser_invoked["count"] == 0, "Multipart parser must NEVER run before viewer authentication!"

    # 2. Enforce 16-byte cap: 32-byte payload -> HTTP 413 with Content-Length AND without Content-Length (chunked)
    monkeypatch.setattr("dot_apps.server.MAX_UPLOAD_BYTES", 16)
    monkeypatch.setattr(uploads_mod, "MAX_UPLOAD_BYTES", 16)
    auth_hdr = {"X-Forwarded-Email": "alice@acme.com"}

    r_over = client.post(
        "/api/apps/up/uploads",
        files={"file": ("over.csv", b"A" * 32, "text/csv")},
        headers=auth_hdr,
    )
    assert r_over.status_code == 413

    # Chunked streaming request WITHOUT Content-Length header exceeding cap -> HTTP 413
    boundary = "----dot-test-boundary"
    chunked_parts = [
        f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="stream.csv"\r\nContent-Type: text/csv\r\n\r\n'.encode(),
        b"0123456789",
        b"abcdefghij",  # pushes total to 20 > 16
        f"\r\n--{boundary}--\r\n".encode(),
    ]

    def _chunk_gen():
        yield from chunked_parts

    r_chunked = client.post(
        "/api/apps/up/uploads",
        content=_chunk_gen(),
        headers={
            **auth_hdr,
            "Content-Type": f"multipart/form-data; boundary={boundary}",
        },
    )
    assert r_chunked.status_code == 413

    # 3. Valid 10-byte upload within 16-byte cap succeeds with 200
    r_ok = client.post(
        "/api/apps/up/uploads",
        files={"file": ("ok.csv", b"a,b\n1,2\n", "text/csv")},
        headers=auth_hdr,
    )
    assert r_ok.status_code == 200, r_ok.text
    assert r_ok.json()["size"] == 8
