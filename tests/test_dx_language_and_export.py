"""Tests for DX language upgrades, rich agent diagnostics, maintenance CLI verbs, and standalone static HTML export."""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from pathlib import Path

from dot_apps.export import build_static_html
from dot_apps.parser import THEME_PRESETS, parse_dot_html
from dot_apps.python_runner import shutdown_python_pool
from dot_apps.runtime import AppRuntimeEngine

REPO_ROOT = Path(__file__).resolve().parents[1]
CLI_BIN = Path(sys.executable).parent / "dot-app"


def _run_cli(*args: str, cwd: Path | None = None) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [str(CLI_BIN), *args],
        cwd=str(cwd or REPO_ROOT),
        env=dict(os.environ),
        capture_output=True,
        text=True,
        timeout=60,
    )


# ── 1. External Reusable Query Files (`<query src="...">`) ─────────────────


def test_external_query_src_sql_and_python_execution_and_validation(tmp_path: Path):
    ws = tmp_path / "ws"
    (ws / "queries").mkdir(parents=True)
    (ws / "apps").mkdir(parents=True)
    (ws / "connections.yaml").write_text(
        'connections:\n  duckdb:\n    type: duckdb\n    path: ":memory:"\n    default: true\n',
        encoding="utf-8",
    )
    (ws / "queries" / "rev.sql").write_text(
        "SELECT 'Jan' AS month, 100 AS revenue\nUNION ALL\nSELECT 'Feb' AS month, 250 AS revenue\n",
        encoding="utf-8",
    )
    (ws / "queries" / "summary.py").write_text(
        "import pandas as pd\n"
        "from dot import load_df, save_df\n"
        "df = load_df('rev')\n"
        "save_df(pd.DataFrame([{'total_revenue': int(df['revenue'].sum()), 'months': len(df)}]))\n",
        encoding="utf-8",
    )

    app_file = ws / "apps" / "exec_report.app"
    app_file.write_text(
        """<!doctype html>
<html>
<head>
  <title>External Queries Report</title>
  <query name="rev" type="raw-sql" src="queries/rev.sql" />
  <query name="summary" type="python" inputs="rev" src="queries/summary.py"></query>
</head>
<body>
  <kpis source="summary">
    <kpi col="total_revenue" title="Total Revenue" fmt="currency" />
  </kpis>
  <chart source="rev" type="bar" x="month" y="revenue" title="Monthly Revenue" />
</body>
</html>
""",
        encoding="utf-8",
    )

    engine = AppRuntimeEngine(app_file, cache_dir=tmp_path / "cache", dev_mode=True)
    try:
        issues = engine.validate_all(run_explain=True, execute=True)
        errors = [i for i in issues if i.severity == "error"]
        assert errors == [], errors

        ds_sum, _ = engine.execute_named_query("exec_report", "summary")
        assert ds_sum.status == "completed", ds_sum.error
        assert ds_sum.rows == [{"total_revenue": 350, "months": 2}]

        # Modifying the external SQL file invalidates the parse cache immediately
        (ws / "queries" / "rev.sql").write_text(
            "SELECT 'Jan' AS month, 500 AS revenue\n",
            encoding="utf-8",
        )
        ds_sum2, _ = engine.execute_named_query("exec_report", "summary", refresh=True)
        assert ds_sum2.status == "completed", ds_sum2.error
        assert ds_sum2.rows == [{"total_revenue": 500, "months": 1}]
    finally:
        shutdown_python_pool()


def test_external_query_src_traversal_and_conflict_rejected(tmp_path: Path):
    ws = tmp_path / "ws"
    ws.mkdir()
    outside = tmp_path / "secret.sql"
    outside.write_text("SELECT 'secret' AS s", encoding="utf-8")

    bad_app = ws / "bad_src.app"
    bad_app.write_text(
        f"""<!doctype html>
<html>
<head>
  <title>Bad Src</title>
  <query name="escape_rel" type="raw-sql" src="../secret.sql" />
  <query name="escape_abs" type="raw-sql" src="{outside}" />
  <query name="both_body" type="raw-sql" src="ok.sql">SELECT 1 AS a</query>
</head>
<body>
  <data-table source="escape_rel" />
  <data-table source="escape_abs" />
  <data-table source="both_body" />
</body>
</html>
""",
        encoding="utf-8",
    )

    engine = AppRuntimeEngine(ws, cache_dir=tmp_path / "cache", dev_mode=True)
    issues = engine.validate_all(run_explain=True)
    src_errs = [i for i in issues if i.code == "ERR-QUERY-SRC"]
    assert len(src_errs) >= 3, issues
    assert any("escape_rel" in (i.query or "") or "traversal" in i.message.lower() for i in src_errs)
    assert any("escape_abs" in (i.query or "") or "traversal" in i.message.lower() for i in src_errs)
    assert any("both" in i.message.lower() for i in src_errs)

    # Executing traversal query fails cleanly instead of leaking file contents
    ds, _ = engine.execute_named_query("bad_src", "escape_rel")
    assert ds.status == "failed"
    assert "traversal" in (ds.error or "").lower()


# ── 2. Named Theme Presets (`<theme preset="..."/>`) ───────────────────────


def test_theme_presets_override_and_invalid_fuzzy_suggestion():
    # Preset applies all defaults
    doc, errs = parse_dot_html(
        '<!doctype html><html><head><title>T</title><theme preset="editorial" /></head><body></body></html>'
    )
    assert errs == []
    assert doc.config.theme.preset == "editorial"
    assert doc.config.theme.color == "#0F766E"
    assert doc.config.theme.base == "stone"
    assert doc.config.theme.space == 3
    assert doc.config.theme.style == "editorial"
    assert doc.config.theme.radius == 0.5
    assert doc.config.theme.font == "Inter"
    assert doc.config.theme.card_style == "outline"

    # Explicit attributes override preset defaults
    doc2, errs2 = parse_dot_html(
        '<!doctype html><html><head><title>T</title>'
        '<theme preset="executive" color="#EF4444" space="2" font="Inter" />'
        "</head><body></body></html>"
    )
    assert errs2 == []
    assert doc2.config.theme.preset == "executive"
    assert doc2.config.theme.color == "#EF4444"  # overridden
    assert doc2.config.theme.space == 2  # overridden
    assert doc2.config.theme.font == "Inter"  # overridden
    assert doc2.config.theme.base == "slate"  # inherited from preset
    assert doc2.config.theme.card_style == "elevated"  # inherited from preset

    # Verify all 5 presets parse cleanly
    for preset_name in ("editorial", "executive", "vivid", "stark", "mono"):
        assert preset_name in THEME_PRESETS
        pdoc, perrs = parse_dot_html(
            f'<!doctype html><html><head><title>T</title><theme preset="{preset_name}" /></head><body></body></html>'
        )
        assert perrs == [], f"{preset_name}: {perrs}"
        assert pdoc.config.theme.color == THEME_PRESETS[preset_name]["color"]

    # Typo'd preset emits CompilationError with ERR-THEME-PRESET and fuzzy suggestion
    _, bad_errs = parse_dot_html(
        '<!doctype html><html><head><title>T</title><theme preset="editorail" /></head><body></body></html>'
    )
    assert len(bad_errs) == 1
    assert bad_errs[0].code == "ERR-THEME-PRESET"
    assert bad_errs[0].suggestion == "editorial"
    assert "Did you mean 'editorial'?" in bad_errs[0].message


# ── 3. <md>, Pipe Formatters, click-filter, and --dot-cloud Warnings ───────


def test_markdown_pipe_formatters_click_filter_and_dot_cloud(tmp_path: Path):
    ws = tmp_path / "ws"
    (ws / "queries").mkdir(parents=True)
    (ws / "queries" / "kpi.sql").write_text(
        "SELECT 'North' AS region, 125000.5 AS revenue, 0.425 AS margin",
        encoding="utf-8",
    )

    app_file = ws / "narrative.app"
    app_file.write_text(
        """<!doctype html>
<html>
<head>
  <title>Narrative App</title>
  <theme preset="vivid" />
  <filter name="region" type="select" options="North, South" />
  <query name="headline" type="raw-sql" src="queries/kpi.sql" />
</head>
<body>
  <md>
    ## Executive Summary

    Revenue reached {{headline.revenue | currency}} with margin {{headline.margin | percent_ratio}}.
    Exact figure: {{headline.revenue | decimal:2}} (> $100k target).

    > Blockquote with a < b comparison preserved verbatim.
  </md>
  <markdown>
    - Bullet one
    - Bullet two
  </markdown>
  <chart source="headline" type="bar" x="region" y="revenue" click-filter="region" />
  <data-table source="headline" click-filter="region:region" />
</body>
</html>
""",
        encoding="utf-8",
    )

    doc, errs = parse_dot_html(app_file.read_text(encoding="utf-8"))
    assert errs == []

    # Both <md> and <markdown> normalize to tag == "md" with dedented raw markdown preserved
    md_nodes = [c for c in doc.body.children if c.tag == "md"]
    assert len(md_nodes) == 2
    assert md_nodes[0].text is not None
    assert md_nodes[0].text.startswith("## Executive Summary\n\nRevenue reached {{headline.revenue | currency}}")
    assert "> Blockquote with a < b comparison preserved verbatim." in md_nodes[0].text
    assert md_nodes[1].text == "- Bullet one\n- Bullet two"

    # click-filter passes through on chart and data-table
    chart = next(c for c in doc.body.children if c.tag == "chart")
    table = next(c for c in doc.body.children if c.tag == "data-table")
    assert chart.attrs["click-filter"] == "region"
    assert table.attrs["click-filter"] == "region:region"

    # Clean validation with zero errors
    engine = AppRuntimeEngine(ws, cache_dir=tmp_path / "cache", dev_mode=True)
    issues = engine.validate_all(run_explain=True, execute=True)
    assert [i for i in issues if i.severity == "error"] == [], issues

    # --dot-cloud flags all 5 new standalone features as warnings
    cloud_issues = engine.validate_all(run_explain=True, dot_cloud=True)
    cloud_msgs = [i.message for i in cloud_issues if "[dot-cloud]" in i.message]
    assert any("src=" in m for m in cloud_msgs), cloud_msgs
    assert any("preset=" in m for m in cloud_msgs), cloud_msgs
    assert any("<md>" in m for m in cloud_msgs), cloud_msgs
    assert any("click-filter=" in m for m in cloud_msgs), cloud_msgs
    assert any("Pipe formatter" in m for m in cloud_msgs), cloud_msgs


def test_click_filter_and_unknown_pipe_formatter_diagnostics(tmp_path: Path):
    app_file = tmp_path / "bad_bindings.app"
    app_file.write_text(
        """<!doctype html>
<html>
<head>
  <title>Bad Bindings</title>
  <filter name="region" type="select" options="North, South" />
  <query name="sales" type="raw-sql">SELECT 'North' AS region, 100 AS revenue</query>
</head>
<body>
  <md>Revenue is {{sales.revenue | curreny}}</md>
  <chart source="sales" type="bar" x="region" y="revenue" click-filter="regino" />
</body>
</html>
""",
        encoding="utf-8",
    )

    engine = AppRuntimeEngine(app_file, cache_dir=tmp_path / "cache", dev_mode=True)
    issues = engine.validate_all(run_explain=True)

    filter_err = next((i for i in issues if i.code == "ERR-FILTER-REF"), None)
    assert filter_err is not None, issues
    assert filter_err.suggestion == "region"
    assert "Did you mean 'region'?" in filter_err.message

    fmt_warn = next((i for i in issues if i.code == "WARN-UNKNOWN-FORMATTER"), None)
    assert fmt_warn is not None, issues
    assert fmt_warn.severity == "warning"
    assert fmt_warn.suggestion == "currency"
    assert "Did you mean 'currency'?" in fmt_warn.message


# ── 4. Rich Agent Diagnostics & --execute Data Quality Warnings ────────────


def test_rich_agent_diagnostics_fuzzy_and_data_quality_warnings(tmp_path: Path):
    # App A: typo'd chart type, typo'd query ref, typo'd column on chart + kpi + citation
    broken = tmp_path / "broken_diag.app"
    broken.write_text(
        """<!doctype html>
<html>
<head>
  <title>Diagnostics Test</title>
  <query name="monthly_sales" type="raw-sql">
    SELECT '2025-01' AS month, 100 AS revenue
  </query>
</head>
<body>
  <p>Headline: {{monthly_sales.revnue | currency}}</p>
  <kpis source="monthly_sales">
    <kpi col="revenu" title="Rev" />
  </kpis>
  <chart source="monthly_sales" type="barchart" x="month" y="revnue" />
  <chart source="monthly_sale" type="bar" x="month" y="revenue" />
</body>
</html>
""",
        encoding="utf-8",
    )

    r_json = _run_cli("validate", str(broken), "--json")
    assert r_json.returncode == 1
    payload = json.loads(r_json.stdout)
    issues = payload["issues"]
    codes = {i["code"] for i in issues}
    assert "ERR-CHART-TYPE" in codes, issues
    assert "ERR-QUERY-REF" in codes, issues
    assert "ERR-COLUMN-NOT-FOUND" in codes, issues

    col_issues = [i for i in issues if i["code"] == "ERR-COLUMN-NOT-FOUND"]
    assert any(i["suggestion"] == "revenue" and i["fix"] for i in col_issues), col_issues

    qref_issue = next(i for i in issues if i["code"] == "ERR-QUERY-REF")
    assert qref_issue["suggestion"] == "monthly_sales"
    assert qref_issue["fix"]

    # Human CLI output renders [CODE] path:line — message and Hint: ...
    r_txt = _run_cli("validate", str(broken))
    combined = r_txt.stdout + r_txt.stderr
    assert "[ERR-CHART-TYPE]" in combined
    assert "[ERR-COLUMN-NOT-FOUND]" in combined
    assert "Hint:" in combined

    # App B: executes cleanly but triggers all 3 data quality warnings on --execute
    dq_app = tmp_path / "data_quality.app"
    dq_app.write_text(
        """<!doctype html>
<html>
<head>
  <title>Data Quality Warnings</title>
  <query name="empty_q" type="raw-sql">
    SELECT 'a' AS cat, 1 AS val WHERE 1 = 0
  </query>
  <query name="null_q" type="raw-sql">
    SELECT 'Jan' AS month, CAST(NULL AS DOUBLE) AS metric
    UNION ALL
    SELECT 'Feb' AS month, CAST(NULL AS DOUBLE) AS metric
  </query>
  <query name="single_pt" type="raw-sql">
    SELECT '2025-01' AS month, 42 AS users
  </query>
</head>
<body>
  <data-table source="empty_q" />
  <kpis source="null_q">
    <kpi col="metric" title="Null KPI" />
  </kpis>
  <chart source="null_q" type="bar" x="month" y="metric" />
  <chart source="single_pt" type="line" x="month" y="users" />
</body>
</html>
""",
        encoding="utf-8",
    )

    r_dq = _run_cli("validate", "--execute", str(dq_app), "--json")
    assert r_dq.returncode == 0, r_dq.stderr + r_dq.stdout
    dq_data = json.loads(r_dq.stdout)
    dq_codes = {i["code"] for i in dq_data["issues"]}
    assert "WARN-EMPTY-RESULT" in dq_codes, dq_data["issues"]
    assert "WARN-COLUMN-ALL-NULL" in dq_codes, dq_data["issues"]
    assert "WARN-SINGLE-VALUE-AXIS" in dq_codes, dq_data["issues"]


# ── 5. Maintenance & CI CLI Verbs (`impact`, `search`, `init ci`) ──────────


def test_cli_impact_search_and_init_ci(tmp_path: Path):
    ws = tmp_path / "workspace"
    (ws / "queries").mkdir(parents=True)
    (ws / "malloy").mkdir(parents=True)

    (ws / "queries" / "rev.sql").write_text(
        "SELECT region, SUM(net_revenue) AS net_revenue, SUM(total_net_revenue) AS total_net_revenue FROM t GROUP BY 1\n",
        encoding="utf-8",
    )
    (ws / "malloy" / "finance.malloy").write_text(
        "source: orders is duckdb.table('orders.csv') extend {\n  measure: net_revenue is amount.sum()\n}\n",
        encoding="utf-8",
    )
    (ws / "revenue_board.app").write_text(
        """<!doctype html>
<html>
<head>
  <title>Quarterly Finance Board</title>
  <filter name="region" type="select" column="net_revenue" options="US, EU" />
  <query name="rev_q" type="raw-sql" src="queries/rev.sql" />
</head>
<body>
  <h1>Executive Margin Review</h1>
  <md>Key metric: {{rev_q.net_revenue | currency}} for EMEA expansion.</md>
  <kpis source="rev_q">
    <kpi col="net_revenue" title="Net Revenue KPI" />
  </kpis>
  <chart source="rev_q" type="bar" x="region" y="net_revenue" title="Regional Breakdown" />
  <data-table source="rev_q" title="Detail Table">
    <column col="net_revenue" label="Net Rev" />
  </data-table>
</body>
</html>
""",
        encoding="utf-8",
    )

    # 1. dot-app impact net_revenue -> hits query (src=), filter, kpi, chart, table, citation, AND malloy!
    r_imp = _run_cli("impact", "net_revenue", str(ws), "--json")
    assert r_imp.returncode == 0, r_imp.stderr
    imp = json.loads(r_imp.stdout)
    assert imp["field"] == "net_revenue"
    locations = {m["location"] for f in imp["files"] for m in f["matches"]}
    assert {"query", "filter", "kpi", "chart", "table", "citation", "malloy"}.issubset(locations), imp

    # Word-boundary precision: searching for `rev` must NOT match `net_revenue`
    r_imp_partial = _run_cli("impact", "rev", str(ws), "--json")
    assert r_imp_partial.returncode == 0
    imp_partial = json.loads(r_imp_partial.stdout)
    assert imp_partial["total_matches"] == 0, imp_partial

    # 2. dot-app search (case-insensitive across title, markdown, heading, component, query)
    r_srch = _run_cli("search", "emea expansion", str(ws), "--json")
    assert r_srch.returncode == 0, r_srch.stderr
    srch = json.loads(r_srch.stdout)
    assert srch["total_matches"] >= 1
    assert srch["results"][0]["app_id"] == "revenue_board"
    assert any(m["field"] == "markdown" for m in srch["results"][0]["matches"])

    r_srch_title = _run_cli("search", "quarterly finance", str(ws), "--json")
    assert r_srch_title.returncode == 0
    assert json.loads(r_srch_title.stdout)["total_matches"] >= 1

    # 3. dot-app init ci [target_dir]
    ci_repo = tmp_path / "ci_only"
    r_ci = _run_cli("init", "ci", str(ci_repo))
    assert r_ci.returncode == 0, r_ci.stderr
    wf = ci_repo / ".github" / "workflows" / "dot-apps-validate.yml"
    assert wf.is_file()
    wf_text = wf.read_text(encoding="utf-8")
    assert "dot-app validate --strict" in wf_text
    assert "**/*.app" in wf_text
    assert "**/*.malloy" in wf_text
    assert "**/*.sql" in wf_text
    assert "**/*.py" in wf_text
    assert "**/connections.yaml" in wf_text

    # 4. dot-app init my-apps --ci scaffolds workspace AND workflow
    combo_repo = tmp_path / "combo_ws"
    r_combo = _run_cli("init", str(combo_repo), "--ci")
    assert r_combo.returncode == 0, r_combo.stderr
    assert (combo_repo / "01_overview.app").is_file()
    assert (combo_repo / ".github" / "workflows" / "dot-apps-validate.yml").is_file()


# ── 6. Standalone Static HTML Export (`dot-app export -o report.html`) ─────


def test_static_html_export_self_contained_and_script_escaped(tmp_path: Path):
    app_file = tmp_path / "xss_report.app"
    app_file.write_text(
        """<!doctype html>
<html>
<head>
  <title>Q4 Board Report</title>
  <theme preset="editorial" />
  <filter name="region" type="select" options="EMEA, US" default="US" />
  <query name="sales" type="raw-sql">
    SELECT
      $region AS region,
      '</script><script>alert(1)</script>' AS tricky_note,
      42000 AS revenue
  </query>
</head>
<body>
  <md>Snapshot for **{{sales.region}}**: {{sales.revenue | currency}}</md>
  <chart source="sales" type="bar" x="region" y="revenue" />
</body>
</html>
""",
        encoding="utf-8",
    )

    out_html = tmp_path / "report.html"
    r_exp = _run_cli("export", str(app_file), "-o", str(out_html), "--filter", "region=EMEA")
    assert r_exp.returncode == 0, r_exp.stderr + r_exp.stdout
    assert out_html.is_file()

    html_text = out_html.read_text(encoding="utf-8")
    assert html_text.startswith("<!doctype html>")
    assert '<div id="app"></div>' in html_text
    assert "window.__DOT_APP_STATIC_BUNDLE__ =" in html_text

    # Raw `</script><script>alert(1)</script>` must NEVER appear unescaped inside HTML!
    assert "</script><script>alert(1)</script>" not in html_text
    assert "\\u003c/script>" in html_text

    # Extract embedded bundle JSON and verify exact schema + round-tripped content
    m = re.search(r"window\.__DOT_APP_STATIC_BUNDLE__\s*=\s*(\{.*?\});\s*</script>", html_text, re.DOTALL)
    assert m is not None, "Could not locate embedded bundle script"
    bundle = json.loads(m.group(1))
    assert bundle["version"]
    assert bundle["exportedAt"]
    assert bundle["appId"] == "xss_report"
    assert bundle["title"] == "Q4 Board Report"
    assert bundle["paramValues"] == {"region": "EMEA"}
    assert bundle["shell"]["document"]["config"]["theme"]["preset"] == "editorial"
    assert bundle["datasets"]["sales"]["status"] == "completed"
    assert bundle["datasets"]["sales"]["rows"][0]["region"] == "EMEA"
    assert bundle["datasets"]["sales"]["rows"][0]["tricky_note"] == "</script><script>alert(1)</script>"

    # Also test build_static_html when custom static-viewer.js / static-viewer.css exist
    fake_standalone = tmp_path / "standalone_assets"
    fake_standalone.mkdir()
    (fake_standalone / "static-viewer.js").write_text("console.log('static-viewer-mounted');", encoding="utf-8")
    (fake_standalone / "static-viewer.css").write_text(".dot-test-css { color: teal; }", encoding="utf-8")

    engine = AppRuntimeEngine(app_file, cache_dir=tmp_path / "cache", dev_mode=True)
    loaded = engine.load_app("xss_report")
    rendered = build_static_html(
        loaded,
        datasets=bundle["datasets"],
        artifacts={},
        param_values={"region": "EMEA"},
        standalone_dir=fake_standalone,
    )
    assert "console.log('static-viewer-mounted');" in rendered
    assert ".dot-test-css { color: teal; }" in rendered
    assert "window.__DOT_APP_STATIC_BUNDLE__ =" in rendered
