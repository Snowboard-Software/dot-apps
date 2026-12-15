"""Regression tests for Codex Round 5 backend, packaging, and docs fixes."""

from __future__ import annotations

import base64
import importlib
import json
import multiprocessing
import os
import re
import sqlite3
import subprocess
import sys
import time
import tomllib
import types
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from typer.testing import CliRunner

from dot_apps.auth import AuthConfig, _has_stable_oidc_principal, viewer_owner_key
from dot_apps.cli import cli as cli_app
from dot_apps.export import _inline_markdown_assets, build_static_html
from dot_apps.migrate import migrate_app_file
from dot_apps.python_runner.runner import _open_confined_regular_file, run_python_query
from dot_apps.runtime.engine import (
    SUPPORTED_PLOTLY_TRACE_TYPES,
    AppRuntimeEngine,
    validate_plotly_figure,
)
from dot_apps.runtime.memo import QueryMemoCache
from dot_apps.server import create_app

REPO_ROOT = Path(__file__).resolve().parent.parent


def _install_fake_oidc_oauth(monkeypatch: pytest.MonkeyPatch, token_queue: list[dict[str, Any]]) -> None:
    """Install a lightweight fake Authlib Starlette OAuth client into sys.modules."""
    try:
        importlib.import_module("itsdangerous")
    except ImportError:
        import hashlib
        import hmac

        fake_exc = types.ModuleType("itsdangerous.exc")

        class BadSignature(Exception):
            pass

        class BadTimeSignature(BadSignature):
            pass

        fake_exc.__dict__.update(BadSignature=BadSignature, BadTimeSignature=BadTimeSignature)

        class _TimestampSigner:
            def __init__(self, secret_key: str | bytes):
                self._key = secret_key.encode("utf-8") if isinstance(secret_key, str) else secret_key

            def sign(self, value: bytes | str) -> bytes:
                raw = value.encode("utf-8") if isinstance(value, str) else value
                sig = hmac.new(self._key, raw, hashlib.sha256).hexdigest().encode("ascii")
                return raw + b"." + sig

            def unsign(self, signed_value: bytes | str, max_age: int | None = None) -> bytes:
                raw = signed_value.encode("utf-8") if isinstance(signed_value, str) else signed_value
                if b"." not in raw:
                    raise BadSignature("missing sig")
                val, sig = raw.rsplit(b".", 1)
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


def _memo_upgrade_worker(db_path_str: str, barrier: Any, result_queue: Any) -> None:
    """Spawned child worker that opens a legacy memo.db simultaneously with peer processes."""
    try:
        barrier.wait(timeout=15.0)
        QueryMemoCache(Path(db_path_str))
        result_queue.put((True, None))
    except Exception as exc:  # pragma: no cover - captured in assertion on failure
        result_queue.put((False, f"{type(exc).__name__}: {exc}"))


# ---------------------------------------------------------------------------
# 1. P1 — OIDC opaque iss/sub preservation & mandatory iss+sub principal
# ---------------------------------------------------------------------------


def test_r5_01_oidc_opaque_iss_sub_preservation_and_principal_check(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    # Direct opaque identity checks: NEVER strip `sub` or rstrip("/") `iss`
    k_slash = viewer_owner_key({"iss": "https://idp.example.com/", "sub": "user-1"})
    k_no_slash = viewer_owner_key({"iss": "https://idp.example.com", "sub": "user-1"})
    assert k_slash != k_no_slash

    k_padded_sub = viewer_owner_key({"iss": "https://idp.example.com", "sub": " user-1 "})
    assert k_padded_sub != k_no_slash

    # Pipe/delimiter collision resistance
    k_pipe_a = viewer_owner_key({"iss": "https://idp.example.com|a", "sub": "b"})
    k_pipe_b = viewer_owner_key({"iss": "https://idp.example.com", "sub": "a|b"})
    assert k_pipe_a != k_pipe_b

    # OIDC session predicate requires BOTH non-empty iss and non-empty sub (never email alone)
    assert _has_stable_oidc_principal({"iss": "https://idp.example.com/", "sub": " user-1 "}) is True
    assert _has_stable_oidc_principal({"email": "alice@example.com"}) is False
    assert _has_stable_oidc_principal({"iss": "https://idp.example.com", "email": "alice@example.com"}) is False
    assert _has_stable_oidc_principal({"sub": "user-1", "email": "alice@example.com"}) is False
    assert _has_stable_oidc_principal({"iss": "", "sub": "user-1"}) is False
    assert _has_stable_oidc_principal({"iss": "https://idp.example.com", "sub": ""}) is False

    # End-to-end OIDC callback isolation & rejection
    (tmp_path / "app1.app").write_text(
        """<!doctype html><html><head><title>OIDC Opaque</title>
        <query name="q" type="data">[{"x": 1}]</query>
        </head><body><data-table source="q"/></body></html>""",
        encoding="utf-8",
    )
    tokens = [
        {"userinfo": {"iss": "https://idp.example/", "sub": "user-1"}},
        {"userinfo": {"iss": "https://idp.example", "sub": "user-1"}},
        {"userinfo": {"iss": "https://idp.example", "sub": " user-1 "}},
        {"userinfo": {"email": "only-email@example.com"}},  # Email alone -> 401
        {"userinfo": {"sub": "no-iss-user", "email": "a@example.com"}},  # Missing iss -> 401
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
        session_secret="round5-oidc-secret-key-9876",
    )
    app = create_app(engine, auth_config=auth_cfg)
    same_origin = {"Origin": "http://testserver"}

    # 1. iss WITH trailing slash
    c_slash = TestClient(app)
    assert c_slash.get("/auth/callback", follow_redirects=False).status_code in {302, 307}
    assert (
        c_slash.post("/api/apps/app1/state", json={"key": "who", "value": "slash"}, headers=same_origin).status_code
        == 200
    )

    # 2. iss WITHOUT trailing slash -> must NOT see slash user's state
    c_noslash = TestClient(app)
    assert c_noslash.get("/auth/callback", follow_redirects=False).status_code in {302, 307}
    assert c_noslash.get("/api/apps/app1/state").json()["state"] == {}
    assert (
        c_noslash.post("/api/apps/app1/state", json={"key": "who", "value": "noslash"}, headers=same_origin).status_code
        == 200
    )

    # 3. sub WITH spaces -> must NOT collide with untrimmed sub
    c_padded = TestClient(app)
    assert c_padded.get("/auth/callback", follow_redirects=False).status_code in {302, 307}
    assert c_padded.get("/api/apps/app1/state").json()["state"] == {}

    # Verify original two sessions still see their own isolated state
    assert c_slash.get("/api/apps/app1/state").json()["state"] == {"who": "slash"}
    assert c_noslash.get("/api/apps/app1/state").json()["state"] == {"who": "noslash"}

    # 4. Email-only callback MUST fail with 401
    c_email_only = TestClient(app)
    assert c_email_only.get("/auth/callback", follow_redirects=False).status_code == 401
    assert c_email_only.get("/api/apps").status_code == 401

    # 5. Sub-only (missing iss) callback MUST fail with 401
    c_no_iss = TestClient(app)
    assert c_no_iss.get("/auth/callback", follow_redirects=False).status_code == 401
    assert c_no_iss.get("/api/apps").status_code == 401


# ---------------------------------------------------------------------------
# 2. P1 — Python output collector nonblocking open rejects FIFOs immediately
# ---------------------------------------------------------------------------


@pytest.mark.skipif(not hasattr(os, "mkfifo"), reason="os.mkfifo requires POSIX")
def test_r5_02_python_output_collector_rejects_fifo_without_blocking(tmp_path: Path):
    work_dir = tmp_path / "work"
    outputs_dir = work_dir / "outputs"
    outputs_dir.mkdir(parents=True)
    fifo_path = outputs_dir / "_message.txt"
    os.mkfifo(fifo_path)

    # Direct unit test: opening a FIFO with no writer MUST fail immediately (not block!)
    t0 = time.monotonic()
    with pytest.raises(PermissionError, match="non-regular"):
        _open_confined_regular_file(outputs_dir, "_message.txt", boundary_root=work_dir)
    elapsed = time.monotonic() - t0
    assert elapsed < 1.0, f"FIFO rejection took too long ({elapsed:.2f}s)"

    # End-to-end Python query creating a FIFO in DOT_APPS_OUTPUTS_DIR with no writer
    code = """
import os
from pathlib import Path
from dot import set_message

set_message("ok")
out_dir = Path(os.environ["DOT_APPS_WORK_DIR"]) / "outputs"
msg_path = out_dir / "_message.txt"
msg_path.unlink()
os.mkfifo(msg_path)
"""
    t1 = time.monotonic()
    res = run_python_query(
        code=code,
        query_name="fifo_attack",
        inputs={},
        params={},
        timeout_s=10,
    )
    elapsed_e2e = time.monotonic() - t1
    assert not res.ok
    assert "non-regular" in (res.error or "").lower()
    assert elapsed_e2e < 5.0, f"End-to-end FIFO rejection blocked ({elapsed_e2e:.2f}s)"


# ---------------------------------------------------------------------------
# 3. P1 — Concurrent SQLite row_rev migration race (0 / 40 failures)
# ---------------------------------------------------------------------------


def test_r5_03_concurrent_memo_row_rev_migration_zero_failures(tmp_path: Path):
    ctx = multiprocessing.get_context("spawn")
    total_runs = 0
    failures: list[tuple[int, str]] = []

    for db_idx in range(10):
        db_path = tmp_path / f"legacy_memo_{db_idx}.db"
        # Create pre-migration legacy DB lacking BOTH `app_id` and `row_rev`
        con = sqlite3.connect(db_path)
        try:
            con.execute(
                """
                CREATE TABLE query_memo (
                    cache_key TEXT PRIMARY KEY,
                    created_ts REAL NOT NULL,
                    computed_at TEXT NOT NULL,
                    payload TEXT NOT NULL
                )
                """
            )
            con.execute(
                "INSERT INTO query_memo (cache_key, created_ts, computed_at, payload) VALUES (?, ?, ?, ?)",
                ("legacy-key", time.time(), "2026-01-01T00:00:00+00:00", "{}"),
            )
            con.commit()
        finally:
            con.close()

        barrier = ctx.Barrier(4)
        q = ctx.Queue()
        procs = [ctx.Process(target=_memo_upgrade_worker, args=(str(db_path), barrier, q)) for _ in range(4)]
        for p in procs:
            p.start()
        for p in procs:
            p.join(timeout=30.0)
            assert p.exitcode == 0, f"Worker exited with code {p.exitcode}"

        for _ in range(4):
            total_runs += 1
            ok, err = q.get(timeout=5.0)
            if not ok:
                failures.append((db_idx, str(err)))

        # Verify schema upgraded cleanly and unassignable legacy rows were removed
        con = sqlite3.connect(db_path)
        try:
            cols = {str(r[1]) for r in con.execute("PRAGMA table_info(query_memo)").fetchall()}
            assert {"app_id", "row_rev"}.issubset(cols)
            row_count = con.execute("SELECT COUNT(*) FROM query_memo").fetchone()[0]
            assert row_count == 0
        finally:
            con.close()

    assert total_runs == 40
    assert failures == [], f"Expected 0/40 migration failures, got {len(failures)}: {failures}"


# ---------------------------------------------------------------------------
# 4. P1 — uv.lock is tracked (not ignored by .gitignore)
# ---------------------------------------------------------------------------


def test_r5_04_uv_lock_is_not_gitignored():
    lock_file = REPO_ROOT / "uv.lock"
    assert lock_file.is_file(), "Expected uv.lock at repository root"
    proc = subprocess.run(
        ["git", "check-ignore", "uv.lock"],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
    )
    assert proc.returncode == 1, f"uv.lock must NOT be ignored by .gitignore (stdout={proc.stdout!r})"


# ---------------------------------------------------------------------------
# 5. P1 — Strict Plotly trace-type allowlist & Python save_figure validation
# ---------------------------------------------------------------------------


def test_r5_05_plotly_trace_allowlist_and_python_save_figure_validation(tmp_path: Path):
    # Confirm Python allowlist stays in exact lockstep with staticPlotlyBundle.js
    bundle_src = (REPO_ROOT / "packages" / "components" / "src" / "utils" / "staticPlotlyBundle.js").read_text(
        encoding="utf-8"
    )
    imported_mods = set(re.findall(r"import\s+\w+\s+from\s+'plotly\.js/lib/(\w+)'", bundle_src))
    imported_mods.discard("core")
    expected_types = frozenset({"scatter", *imported_mods})
    assert expected_types == SUPPORTED_PLOTLY_TRACE_TYPES

    # Unit checks on validate_plotly_figure
    assert validate_plotly_figure({"data": [{"x": [1], "y": [2]}], "layout": {}})[0] is True  # defaults to scatter
    assert (
        validate_plotly_figure({"data": [{"type": "choropleth", "locations": ["DEU"], "z": [1]}], "layout": {}})[0]
        is True
    )
    ok_typo, err_typo = validate_plotly_figure(
        {"data": [{"type": "choroplet", "locations": ["DEU"], "z": [1]}], "layout": {}}
    )
    assert ok_typo is False
    assert "choroplet" in (err_typo or "")
    ok_null, _ = validate_plotly_figure({"data": [None], "layout": {}})
    assert ok_null is False

    # Migration MUST NOT accept a sibling chart artifact with a misspelled trace type
    mig_app = tmp_path / "typo_mig.app"
    mig_app.write_text(
        """<!doctype html><html><head><title>Typo Map</title>
        <query name="q" type="data">[{"iso": "DEU", "val": 10}]</query>
        </head><body><chart id="map1" source="q" type="custom" request="Draw a Europe map"/></body></html>""",
        encoding="utf-8",
    )
    art_src = tmp_path / "artifacts_src"
    art_src.mkdir()
    (art_src / "map1.chart.json").write_text(
        json.dumps({"data": [{"type": "choroplet", "locations": ["DEU"], "z": [10]}], "layout": {}}),
        encoding="utf-8",
    )
    mig_res = migrate_app_file(mig_app, artifacts_dir=art_src, write=True)
    assert mig_res.copied_artifacts == []
    assert 'request="Draw a Europe map"' in mig_app.read_text(encoding="utf-8")

    # Python save_figure with null trace OR misspelled trace type MUST fail across validate --execute, run, serve, export
    for label, fig_expr in [
        ("null_trace", '{"data": [None], "layout": {}}'),
        ("typo_trace", '{"data": [{"type": "choroplet", "locations": ["DEU"], "z": [1]}], "layout": {}}'),
    ]:
        app_dir = tmp_path / label
        app_dir.mkdir()
        app_file = app_dir / f"{label}.app"
        app_file.write_text(
            f"""<!doctype html><html><head><title>{label}</title>
            <query name="bad_fig" type="python">
from dot import save_figure
save_figure({fig_expr})
            </query>
            </head><body><chart id="c1" source="bad_fig" type="plotly"/></body></html>""",
            encoding="utf-8",
        )
        engine = AppRuntimeEngine(app_dir, dev_mode=False)

        # 1. validate --execute
        issues = engine.validate_all(execute=True)
        errs = [i for i in issues if i.severity == "error"]
        assert any("ERR-INVALID-FIGURE" in i.message for i in errs), errs

        # 2. run (execute_named_query)
        ds, _ = engine.execute_named_query(label, "bad_fig", refresh=True)
        assert ds.status == "failed"
        assert "ERR-INVALID-FIGURE" in (ds.error or "")

        # 3. serve (/api/apps/{id}/runtime)
        client = TestClient(create_app(engine, auth_config=AuthConfig(mode="none")))
        resp = client.post(f"/api/apps/{label}/runtime", json={"refresh": True})
        assert resp.status_code == 200
        assert resp.json()["datasets"]["bad_fig"]["status"] == "failed"
        assert "ERR-INVALID-FIGURE" in (resp.json()["datasets"]["bad_fig"]["error"] or "")

        # 4. export CLI -> must fail and NOT write HTML
        out_html = app_dir / "out.html"
        cli_runner = CliRunner()
        exp_res = cli_runner.invoke(cli_app, ["export", str(app_file), "-o", str(out_html)])
        assert exp_res.exit_code != 0
        assert not out_html.exists()


# ---------------------------------------------------------------------------
# 6. P2 — Incomplete multipart uploads return 400 Bad Request
# ---------------------------------------------------------------------------


def test_r5_06_incomplete_multipart_upload_rejected(tmp_path: Path):
    (tmp_path / "up.app").write_text(
        """<!doctype html><html><head><title>Upload</title>
        <filter name="plan" type="file"/>
        <query name="q" type="data">[{"x": 1}]</query>
        </head><body><data-table source="q"/></body></html>""",
        encoding="utf-8",
    )
    engine = AppRuntimeEngine(tmp_path, dev_mode=False)
    client = TestClient(create_app(engine, auth_config=AuthConfig(mode="none")))
    headers = {"Content-Type": "multipart/form-data; boundary=BOUND"}

    # 1. Truncated mid-file (no closing boundary) -> 400
    truncated_mid = (
        b"--BOUND\r\n"
        b'Content-Disposition: form-data; name="file"; filename="plan.csv"\r\n'
        b"Content-Type: text/csv\r\n\r\n"
        b"a,b\n1,"
    )
    r_mid = client.post("/api/apps/up/uploads", content=truncated_mid, headers=headers)
    assert r_mid.status_code == 400, r_mid.text
    assert "incomplete" in r_mid.json()["detail"].lower()

    # 2. Part ended with intermediate boundary, missing closing `--BOUND--` -> 400
    truncated_no_close = (
        b"--BOUND\r\n"
        b'Content-Disposition: form-data; name="file"; filename="plan.csv"\r\n'
        b"Content-Type: text/csv\r\n\r\n"
        b"a,b\n1,2\n"
        b"\r\n--BOUND\r\n"
    )
    r_noclose = client.post("/api/apps/up/uploads", content=truncated_no_close, headers=headers)
    assert r_noclose.status_code == 400, r_noclose.text
    assert "incomplete" in r_noclose.json()["detail"].lower()

    # 3. Complete multipart without a `file` field -> 422
    wrong_field = b'--BOUND\r\nContent-Disposition: form-data; name="other"\r\n\r\nhello\r\n--BOUND--\r\n'
    r_wrong = client.post("/api/apps/up/uploads", content=wrong_field, headers=headers)
    assert r_wrong.status_code == 422, r_wrong.text

    # 4. Complete multipart upload with closing boundary -> 200
    complete_body = (
        b"--BOUND\r\n"
        b'Content-Disposition: form-data; name="file"; filename="plan.csv"\r\n'
        b"Content-Type: text/csv\r\n\r\n"
        b"a,b\n1,2\n"
        b"\r\n--BOUND--\r\n"
    )
    r_ok = client.post("/api/apps/up/uploads", content=complete_body, headers=headers)
    assert r_ok.status_code == 200, r_ok.text
    assert r_ok.json()["size"] == len(b"a,b\n1,2\n")


# ---------------------------------------------------------------------------
# 7. P2 — Multi-line & blockquote Markdown reference definitions inline offline
# ---------------------------------------------------------------------------


def test_r5_07_multiline_and_blockquote_markdown_reference_definitions(tmp_path: Path):
    assets_dir = tmp_path / "assets"
    assets_dir.mkdir()
    jpeg_bytes = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00\xff\xd9"
    (assets_dir / "earth.jpg").write_bytes(jpeg_bytes)
    expected_b64 = base64.b64encode(jpeg_bytes).decode("ascii")
    expected_uri = f"data:image/jpeg;base64,{expected_b64}"

    app_file = tmp_path / "refs.app"
    md_sample = (
        "![One][multi]\n"
        "![Two][quoted]\n"
        "![Three][quoted_multi]\n"
        "![Four][nested]\n\n"
        "[multi]:\n"
        '  assets/earth.jpg "Blue Marble"\n\n'
        '> [quoted]: assets/earth.jpg "Quoted Title"\n\n'
        "> [quoted_multi]:\n"
        '>   assets/earth.jpg "Quoted Multi"\n\n'
        "> > [nested]:\n"
        "> >   <assets/earth.jpg>\n\n"
        "```markdown\n"
        "[fenced]: assets/earth.jpg\n"
        "```\n"
    )
    inlined = _inline_markdown_assets(md_sample, app_file, workspace_root=tmp_path)
    assert f'  {expected_uri} "Blue Marble"' in inlined
    assert f'> [quoted]: {expected_uri} "Quoted Title"' in inlined
    assert f'>   {expected_uri} "Quoted Multi"' in inlined
    assert f"> >   {expected_uri}" in inlined
    # Code fence MUST remain untouched
    assert "[fenced]: assets/earth.jpg" in inlined

    # Full static HTML export embeds all 4 definitions with zero leftover assets/earth.jpg
    app_file.write_text(
        """<!doctype html><html><head><title>Ref Export</title>
        <query name="q" type="data">[{"x": 1}]</query>
        </head><body>
        <md>
![One][multi]

![Two][quoted]

[multi]:
  assets/earth.jpg "Blue Marble"

> [quoted]:
>   assets/earth.jpg "Quoted Marble"
        </md>
        </body></html>""",
        encoding="utf-8",
    )
    engine = AppRuntimeEngine(tmp_path, dev_mode=False)
    loaded = engine.load_app("refs")
    html = build_static_html(loaded, datasets={}, artifacts={}, workspace_root=tmp_path)
    assert expected_uri in html
    m = re.search(r"window\.__DOT_APP_STATIC_BUNDLE__\s*=\s*(\{.*?\});</script>", html, re.DOTALL)
    assert m is not None
    embedded = json.loads(m.group(1))
    assert "assets/earth.jpg" not in json.dumps(embedded["shell"])


# ---------------------------------------------------------------------------
# 8. P2 — README Quickstart Malloy Engine note
# ---------------------------------------------------------------------------


def test_r5_08_readme_quickstart_malloy_engine_note():
    readme = (REPO_ROOT / "README.md").read_text(encoding="utf-8")
    qs_start = readme.index("## Quickstart")
    qs_end = readme.index("---", qs_start)
    quickstart = readme[qs_start:qs_end]
    # Not on PyPI yet: the quickstart installs the wheel from the GitHub release.
    assert "pip install https://github.com/Snowboard-Software/dot-apps/releases/download/" in quickstart
    assert '<query type="malloy">' in quickstart
    assert "malloy-engine" in quickstart
    cfg_doc = (REPO_ROOT / "docs" / "configuration.md").read_text(encoding="utf-8")
    assert "packages/malloy-engine" in cfg_doc
    assert "MALLOY_ENGINE_DIR" in cfg_doc
    assert "MALLOY_ENGINE_URL" in cfg_doc


def test_r5_08_release_install_urls_match_package_versions():
    # The docs install from the GitHub release, so a version bump that leaves
    # these links behind would keep installing the previous release.
    py_version = tomllib.loads((REPO_ROOT / "pyproject.toml").read_text(encoding="utf-8"))["project"]["version"]
    npm_manifest = REPO_ROOT / "packages" / "components" / "package.json"
    npm_version = json.loads(npm_manifest.read_text(encoding="utf-8"))["version"]
    docs = [REPO_ROOT / "README.md", REPO_ROOT / "llms.txt", *sorted((REPO_ROOT / "docs").glob("*.md"))]
    repo_url = re.compile(r"https://github\.com/Snowboard-Software/dot-apps[^\s\"'`)>]*")
    pinned = []
    for doc in docs:
        for url in repo_url.findall(doc.read_text(encoding="utf-8")):
            tarball = re.search(r"getdot-app-components-(\d+\.\d+\.\d+)\.tgz", url)
            if tarball:
                assert tarball.group(1) == npm_version, f"{doc.name}: {url}"
                url = url[: tarball.start()]
            versions = set(re.findall(r"\d+\.\d+\.\d+", url))
            if versions:
                pinned.append(url)
                assert versions == {py_version}, f"{doc.name}: {url} does not install {py_version}"
    assert len(pinned) >= 5, pinned
