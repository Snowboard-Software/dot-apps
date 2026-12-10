"""Upstream parity tests ensuring Snowboard-Software/dot can import dot-apps cleanly."""

from __future__ import annotations

import json
import random
import re
import tomllib
from datetime import UTC, date, datetime, time
from decimal import Decimal
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
import plotly.graph_objects as go
import pytest
from bs4 import BeautifulSoup
from plotly.utils import PlotlyJSONEncoder

from dot_apps.connectors.sql_executor import rows_from_cursor_result
from dot_apps.params.adapters import cube as cube_adapter
from dot_apps.params.guard_columns import check_guards
from dot_apps.params.model import CanonicalParam
from dot_apps.params.rewrite import rewrite_params
from dot_apps.parser.app_models import ArtifactResult, DatasetResult, DotParam
from dot_apps.parser.app_owner import (
    _OWNER_META_NAMES,
    claimed_owner,
    normalize_owner,
    owner_from_meta_tags,
    owner_meta_tags,
)
from dot_apps.parser.app_parser import parse_dot_html, query_consumers
from dot_apps.parser.app_signatures import (
    _legacy_params_schema,
    compile_param_inputs,
    params_schema_from_dict,
    query_signature,
)
from dot_apps.parser.app_viewer_scope import (
    document_with_viewer_defaults,
    params_without_viewer_defaults,
    resolve_viewer_defaults,
)
from dot_apps.parser.json_utils import to_jsonable

REPO_ROOT = Path(__file__).resolve().parents[1]


# ── 1. pyproject.toml pandas floor ───────────────────────────────────


def test_pyproject_pandas_floor_allows_2_1_4() -> None:
    pyproject = tomllib.loads((REPO_ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    deps: list[str] = pyproject["project"]["dependencies"]
    pandas_dep = next(d for d in deps if d.startswith("pandas"))
    assert pandas_dep == "pandas>=2.1.0"


# ── 2. app_owner unanimous claim + dot:owner ─────────────────────────


def test_owner_meta_names_and_unanimous_claims() -> None:
    assert set(_OWNER_META_NAMES) == {"owner", "dot:owner"}
    assert normalize_owner("  Alice@Corp.COM ") == "alice@corp.com"

    # Both owner and dot:owner are discovered
    html_agree = """<!doctype html><html><head>
      <meta name="owner" content="Alice@Corp.com" />
      <meta name="dot:owner" content=" alice@corp.com " />
    </head><body></body></html>"""
    soup = BeautifulSoup(html_agree, "html.parser")
    tags = owner_meta_tags(soup)
    assert len(tags) == 2
    assert owner_from_meta_tags(tags) == "alice@corp.com"
    assert claimed_owner(html_agree) == "alice@corp.com"

    # Legacy dot:owner alone works
    html_v1 = '<!doctype html><html><head><meta name="dot:owner" content="Bob@Corp.com"/></head><body></body></html>'
    assert claimed_owner(html_v1) == "bob@corp.com"

    # Conflicting owner tags must resolve to "" (never first-wins / last-wins)
    html_conflict = """<!doctype html><html><head>
      <meta name="owner" content="alice@corp.com" />
      <meta name="dot:owner" content="mallory@corp.com" />
    </head><body></body></html>"""
    assert claimed_owner(html_conflict) == ""

    # One non-empty + one empty claim is NOT unanimous -> ""
    html_mixed_empty = """<!doctype html><html><head>
      <meta name="owner" content="alice@corp.com" />
      <meta name="owner" content="" />
    </head><body></body></html>"""
    assert claimed_owner(html_mixed_empty) == ""

    # Empty claim alone -> ""
    html_empty = '<!doctype html><html><head><meta name="owner" content="  "/></head><body></body></html>'
    assert claimed_owner(html_empty) == ""

    # Meta inside a <query> body is masked and ignored
    html_in_query = """<!doctype html><html><head>
      <meta name="owner" content="alice@corp.com" />
      <query name="q" type="raw-sql">SELECT '<meta name="owner" content="evil@corp.com"/>'</query>
    </head><body></body></html>"""
    assert claimed_owner(html_in_query) == "alice@corp.com"


# ── 3. app_signatures #5977 projection + legacy=True ─────────────────


def test_query_signature_5977_projection_and_legacy_mode() -> None:
    base_params = [
        {
            "name": "region",
            "type": "multi_select",
            "column": "region_code",
            "label": "Region",
            "default": ["EMEA"],
            "options": ["EMEA", "AMER"],
        },
        {
            "name": "period",
            "type": "relative_date",
            "label": "Period",
            "default": "last_30_days",
        },
    ]
    edited_ui_params = [
        {
            "name": "period",
            "type": "relative_date",
            "label": "Date Window",
            "default": "last_90_days",
        },
        {
            "name": "region",
            "type": "multi_select",
            "column": "region_code",
            "label": "Sales Region",
            "default": ["APAC"],
            "options": ["EMEA", "AMER", "APAC"],
            "widget": "pills",
        },
    ]
    assert compile_param_inputs(base_params) == [
        {"name": "period", "type": "relative_date", "column": "period"},
        {"name": "region", "type": "multi_select", "column": "region_code"},
    ]
    assert compile_param_inputs(base_params) == compile_param_inputs(edited_ui_params)

    # New (#5977) signature ignores label/default/options/widget changes
    sig_new_a = query_signature("revenue", "conn1", "orders", base_params)
    sig_new_b = query_signature("revenue", "conn1", "orders", edited_ui_params)
    assert sig_new_a == sig_new_b

    # New signature DOES change when column or type changes
    changed_col = [{**base_params[0], "column": "country_code"}, base_params[1]]
    assert query_signature("revenue", "conn1", "orders", changed_col) != sig_new_a

    # Legacy mode hashes every field (including label/default/options)
    sig_legacy_a = query_signature("revenue", "conn1", "orders", base_params, legacy=True)
    sig_legacy_b = query_signature("revenue", "conn1", "orders", edited_ui_params, legacy=True)
    assert sig_legacy_a != sig_legacy_b
    assert sig_legacy_a != sig_new_a
    assert "Sales Region" in _legacy_params_schema(edited_ui_params)

    # OSS params_schema_from_dict backwards compatibility
    schema = params_schema_from_dict({"region": DotParam(type="select", column="region_code")})
    assert schema[0]["name"] == "region"
    assert schema[0]["column"] == "region_code"


# ── 4. DatasetResult.served_from exclude=True & to_jsonable parity ───


def test_dataset_result_served_from_excluded_from_model_dump() -> None:
    ds = DatasetResult(query_name="q", status="completed", served_from="memo")
    assert ds.served_from == "memo"
    assert "served_from" not in ds.model_dump()
    assert "served_from" not in ds.model_dump(mode="json")


def _special_plotly_values() -> list[Any]:
    return [
        np.array(["2026-W35", "2026-W36"]),
        np.arange(24).reshape(4, 6)[:, ::2],
        np.array([1.0, np.nan, np.inf, -np.inf]),
        np.ma.array([1, 2, 3], mask=[False, True, False]),
        np.int8(-7),
        np.uint64(2**63),
        np.float32(1.25),
        np.bool_(True),
        np.datetime64("2026-09-03T12:34:56"),
        np.datetime64("NaT", "ns"),
        np.array(["2026-09-03", "NaT"], dtype="datetime64[D]"),
        np.array(["2026-09-03T12:34:56.123456789", "NaT"], dtype="datetime64[ns]"),
        pd.Index(["Web", "iOS"]),
        pd.Series(pd.array([7, pd.NA], dtype="Int64")),
        pd.Categorical(["new", None, "returning"]),
        pd.Timestamp("2026-09-03T12:34:56"),
        pd.Timedelta(days=2, seconds=3),
        pd.NaT,
        pd.NA,
        Decimal("12.50"),
        date(2026, 9, 3),
        datetime(2026, 9, 3, 12, 34, 56, tzinfo=UTC),
        go.scatter.Marker(color="red"),
        "plain",
        17,
        2**80 + 1,
        -(2**80 + 1),
        2.5,
        {1: "one", 2.5: "two-point-five"},
        None,
    ]


def _fuzz_plotly_tree(rng: random.Random, depth: int = 0) -> Any:
    leaves = _special_plotly_values()
    if depth >= 4 or rng.random() < 0.45:
        return leaves[rng.randrange(len(leaves))]
    width = rng.randrange(0, 5)
    if rng.random() < 0.5:
        return [_fuzz_plotly_tree(rng, depth + 1) for _ in range(width)]
    return {f"field_{depth}_{index}": _fuzz_plotly_tree(rng, depth + 1) for index in range(width)}


def test_to_jsonable_matches_plotly_json_encoder_fuzz_and_edge_cases() -> None:
    # Direct edge cases
    assert to_jsonable(go.scatter.Marker(color="red")) == {"color": "red"}
    assert to_jsonable(np.ma.array([1, 2, 3], mask=[False, True, False])) == [1, None, 3]
    assert to_jsonable(np.ma.masked) is None
    assert to_jsonable(np.datetime64("NaT", "ns")) is None
    assert to_jsonable(np.datetime64("2026-09-03T12:34:56")) == "2026-09-03T12:34:56"
    assert to_jsonable(pd.Categorical(["new", None, "returning"])) == ["new", None, "returning"]
    assert to_jsonable(time(12, 34, 56)) == "12:34:56"
    assert to_jsonable((1, 2)) == [1, 2]
    assert sorted(to_jsonable({"a", "b"})) == ["a", "b"]

    # Arbitrary-precision ints preserved without 64-bit float coercion
    big = [2**80 + 1, -(2**80 + 1)]
    art_big = ArtifactResult(card_id="big", kind="plotly", output={"customdata": big})
    assert art_big.output["customdata"] == big
    assert all(isinstance(v, int) for v in art_big.output["customdata"])

    # Nested Plotly graph object inside Figure.to_plotly_json()
    fig = go.Figure(go.Scatter(y=[1], meta=go.scatter.Marker(color="red")))
    art_nested = ArtifactResult(card_id="nested", kind="plotly", output=fig.to_plotly_json())
    assert art_nested.output["data"][0]["meta"] == {"color": "red"}

    # 300-case deterministic fuzz parity against PlotlyJSONEncoder
    rng = random.Random(0xD07)
    for case_index in range(300):
        value = _fuzz_plotly_tree(rng)
        payload = ArtifactResult(
            card_id=f"fuzz-{case_index}",
            status="compiled",
            kind="plotly",
            output=value,
        ).model_dump(mode="json")
        reference = json.loads(json.dumps(value, cls=PlotlyJSONEncoder))
        assert payload["output"] == reference, f"semantic drift in fuzz case {case_index}"
        json.dumps(payload, allow_nan=False)


def test_unknown_plotly_value_raises_like_plotly_json_encoder() -> None:
    """A chart value with no wire format fails its card instead of shipping its repr.

    Dot's per-card isolation relies on this: the TypeError fails only that card
    while its siblings render (Dot test_unknown_plotly_value_degrades_only_its_card).
    """

    class UnknownChartValue:
        pass

    output = {"data": [{"customdata": [UnknownChartValue()]}]}
    with pytest.raises(TypeError, match="UnknownChartValue"):
        json.dumps(output, cls=PlotlyJSONEncoder)
    with pytest.raises(TypeError, match="UnknownChartValue"):
        to_jsonable(output)
    with pytest.raises(TypeError, match="UnknownChartValue"):
        ArtifactResult(card_id="c", status="compiled", kind="plotly", output=output)
    with pytest.raises(TypeError, match="UnknownChartValue"):
        to_jsonable(pd.Series([UnknownChartValue()], dtype=object))

    # Warehouse cells and event payloads opt into a str fallback explicitly.
    assert to_jsonable(output, default=str)["data"][0]["customdata"][0].startswith("<")
    _cols, rows, _n, _trunc = rows_from_cursor_result(["v"], [(UnknownChartValue(),)])
    assert rows[0]["v"].startswith("<")


# ── 5. app_viewer_scope cleared enforced + custom value_resolver ─────


def test_viewer_scope_clears_enforced_and_supports_cloud_hooks() -> None:
    doc, errors = parse_dot_html("""<!doctype html><html><head>
      <title>RLS</title>
      <filter name="me" type="select" default="${user_email}" />
      <filter name="region" type="multi-select" default="${attr.region}" />
      <query name="q" type="raw-sql">SELECT * FROM t WHERE ($me IS NULL OR email = $me)</query>
    </head><body><data-table source="q"/></body></html>""")
    assert errors == []
    assert doc.config.params["me"].enforced is True

    # Clearing viewer defaults also clears enforced so headless builds never hit ERR-RLS-SCOPE
    cleared = params_without_viewer_defaults(doc.config.params)
    assert cleared["me"].default is None
    assert cleared["me"].enforced is False
    assert cleared["region"].default is None
    assert cleared["region"].enforced is False
    sql, _ = rewrite_params(
        "SELECT * FROM t WHERE ($me IS NULL OR email = $me)",
        {"me": None},
        cleared,
        connector_type="duckdb",
    )
    assert "TRUE" in sql

    # Dict-shaped params also clear enforced
    cleared_dict = params_without_viewer_defaults(
        {"me": {"type": "text", "default": "${user_email}", "enforced": True}}
    )
    assert cleared_dict["me"]["default"] is None
    assert cleared_dict["me"]["enforced"] is False

    # Custom value_resolver + enforce_by_default=False (Dot Cloud contract)
    seen_calls: list[tuple[str, str, str, dict[str, Any] | None]] = []

    def cloud_resolver(token: str, param_type: str, org_id: str, user: dict[str, Any] | None) -> Any:
        seen_calls.append((token, param_type, org_id, user))
        if token == "user_email":
            return "cloud@getdot.ai"
        return ["EMEA", "AMER"]

    unforced_doc, _ = parse_dot_html(
        """<!doctype html><html><head>
          <title>Cloud</title>
          <filter name="me" type="select" default="${user_email}" />
          <filter name="region" type="multi-select" default="${attr.region}" />
        </head><body></body></html>""",
        enforce_viewer_defaults=False,
    )
    assert unforced_doc.config.params["me"].enforced is False

    resolved_doc = document_with_viewer_defaults(
        unforced_doc,
        "org_1",
        {"id": "u1"},
        value_resolver=cloud_resolver,
        enforce_by_default=False,
    )
    assert resolved_doc.config.params["me"].default == "cloud@getdot.ai"
    assert resolved_doc.config.params["me"].enforced is False
    assert resolved_doc.config.params["region"].default == ["EMEA", "AMER"]
    assert resolved_doc.config.params["region"].enforced is False
    assert seen_calls == [
        ("user_email", "select", "org_1", {"id": "u1"}),
        ("attr.region", "multi_select", "org_1", {"id": "u1"}),
    ]

    # Default enforce_by_default=True keeps OSS enforcement on dict params
    oss_resolved = resolve_viewer_defaults(
        {"me": {"type": "select", "default": "${user_email}"}},
        "org_1",
        {"email": "oss@example.com"},
    )
    assert oss_resolved["me"]["default"] == "oss@example.com"
    assert oss_resolved["me"]["enforced"] is True


# ── 6. app_parser Cloud kwargs & scheme-relative origin_of ───────────


def test_parse_dot_html_cloud_kwargs_and_scheme_relative_origin() -> None:
    # v1_migrator runs once when no queries were found and forwards kwargs
    v1_html = '<!doctype html><html><head><title>Legacy</title><script data-dot-query="q">SELECT 1</script></head><body></body></html>'
    migrator_calls = 0

    def fake_migrator(src: str) -> str:
        nonlocal migrator_calls
        migrator_calls += 1
        return '<!doctype html><html><head><title>Legacy</title><query name="q" type="raw-sql">SELECT 1</query></head><body></body></html>'

    doc, errs = parse_dot_html(v1_html, v1_migrator=fake_migrator, require_raw_sql_connection=True)
    assert migrator_calls == 1
    assert [q.name for q in doc.queries] == ["q"]
    assert any(e.attr == "connection" for e in errs)

    # enforce_viewer_defaults=False keeps locked=true enforced, leaves viewer tokens unforced
    rls_html = """<!doctype html><html><head>
      <filter name="me" type="select" default="${user_email}" />
      <filter name="hard" type="select" default="${attr.team}" locked="true" />
    </head><body></body></html>"""
    doc_oss, _ = parse_dot_html(rls_html)
    assert doc_oss.config.params["me"].enforced is True
    assert doc_oss.config.params["hard"].enforced is True
    doc_cloud, _ = parse_dot_html(rls_html, enforce_viewer_defaults=False)
    assert doc_cloud.config.params["me"].enforced is False
    assert doc_cloud.config.params["hard"].enforced is True

    # require_raw_sql_connection
    raw_sql_no_conn = (
        '<!doctype html><html><head><query name="q" type="raw-sql">SELECT 1</query></head><body></body></html>'
    )
    _, errs_oss = parse_dot_html(raw_sql_no_conn)
    assert errs_oss == []
    _, errs_cloud = parse_dot_html(raw_sql_no_conn, require_raw_sql_connection=True)
    assert any(e.attr == "connection" and "connection=" in e.message for e in errs_cloud)

    # malloy_is_request
    malloy_html = """<!doctype html><html><head>
      <meta name="lead-table" content="orders" />
      <query name="m" type="malloy" model="orders.malloy">run: orders -> { aggregate: c is count() }</query>
    </head><body></body></html>"""
    doc_m_oss, errs_m_oss = parse_dot_html(malloy_html)
    assert errs_m_oss == []
    assert doc_m_oss.queries[0].kind == "malloy"
    doc_m_cloud, errs_m_cloud = parse_dot_html(malloy_html, malloy_is_request=True)
    assert errs_m_cloud == []
    assert doc_m_cloud.queries[0].kind == "sql_request"
    assert doc_m_cloud.queries[0].declared_query_type == "malloy"

    # ignore_meta_connection
    meta_conn_html = """<!doctype html><html><head>
      <meta name="connection" content="warehouse_prod" />
      <meta name="lead-table" content="public.orders" />
      <query name="q1" type="raw-sql">SELECT 1</query>
      <query name="q2" type="raw-sql" connection="other_conn">SELECT 2</query>
    </head><body></body></html>"""
    doc_c_oss, _ = parse_dot_html(meta_conn_html)
    assert doc_c_oss.default_connection == "warehouse_prod"
    assert doc_c_oss.queries[0].connection == "warehouse_prod"
    doc_c_cloud, _ = parse_dot_html(meta_conn_html, ignore_meta_connection=True)
    assert doc_c_cloud.default_connection == ""
    assert doc_c_cloud.queries[0].connection is None
    assert doc_c_cloud.queries[1].connection == "other_conn"

    # reject_action_trigger
    action_html = """<!doctype html><html><head>
      <query name="approve" type="python" trigger="action">pass</query>
    </head><body></body></html>"""
    doc_a_oss, errs_a_oss = parse_dot_html(action_html)
    assert errs_a_oss == []
    assert doc_a_oss.queries[0].on_demand is True
    doc_a_cloud, errs_a_cloud = parse_dot_html(action_html, reject_action_trigger=True)
    assert doc_a_cloud.queries[0].on_demand is True
    assert any(e.attr == "trigger" for e in errs_a_cloud)

    # expand_theme_presets=False preserves arbitrary presets without expanding defaults
    theme_html = (
        '<!doctype html><html><head><theme preset="executive" color="#E8960A" style="Nova"/></head><body></body></html>'
    )
    doc_t_oss, errs_t_oss = parse_dot_html(theme_html)
    assert errs_t_oss == []
    assert doc_t_oss.config.theme.space == 4
    assert doc_t_oss.config.theme.base == "slate"
    doc_t_cloud, errs_t_cloud = parse_dot_html(theme_html, expand_theme_presets=False)
    assert errs_t_cloud == []
    assert doc_t_cloud.config.theme.preset == "executive"
    assert doc_t_cloud.config.theme.space is None
    assert doc_t_cloud.config.theme.base is None

    unknown_preset_html = '<!doctype html><html><head><theme preset="cloud_legacy"/></head><body></body></html>'
    _, errs_up_oss = parse_dot_html(unknown_preset_html)
    assert any(e.attr == "preset" for e in errs_up_oss)
    doc_up_cloud, errs_up_cloud = parse_dot_html(unknown_preset_html, expand_theme_presets=False)
    assert errs_up_cloud == []
    assert doc_up_cloud.config.theme.preset == "cloud_legacy"

    # Scheme-relative //cdn.example/x.js is treated as external CDN (not local/dynamic)
    cdn_html = """<!doctype html><html><head>
      <query name="q" type="raw-sql">SELECT 1</query>
    </head><body>
      <script src="//cdn.jsdelivr.net/npm/d3@7"></script>
      <data-table source="q" />
    </body></html>"""
    cdn_doc, _ = parse_dot_html(cdn_html)
    assert query_consumers(cdn_doc).dynamic_script_access is False

    local_html = """<!doctype html><html><head>
      <query name="q" type="raw-sql">SELECT 1</query>
    </head><body>
      <script src="/static/helper.js"></script>
      <data-table source="q" />
    </body></html>"""
    local_doc, _ = parse_dot_html(local_html)
    assert query_consumers(local_doc).dynamic_script_access is True


# ── 7. cube adapter query_normalizer / set_query_normalizer ──────────


def test_cube_adapter_query_normalizer_hooks() -> None:
    params = {
        "measure": CanonicalParam(type="identifier", default="orders.count"),
        "status": CanonicalParam(type="select", default="paid"),
    }

    def fake_parse(text: str) -> dict[str, Any]:
        # Simulate legacy wrapper text parsed into a raw dict with near-miss keys
        assert text.startswith("cube_query(")
        return {
            "measures": ["$[measure]"],
            "dimensions": ["orders.status"],
            "filters": [{"dimension": "orders.status", "operator": "equals", "values": ["$status"]}],
        }

    def fake_normalize(body: dict[str, Any]) -> dict[str, Any]:
        # Verify $[measure] was ALREADY substituted before normalization
        assert body["measures"] == ["orders.revenue"]
        normalized = dict(body)
        normalized["filters"] = [
            {"member": f["dimension"], "operator": f["operator"], "values": f["values"]} for f in body["filters"]
        ]
        return normalized

    raw = 'cube_query(measures=["$[measure]"], filters=[{"dimension": "orders.status", "values": ["$status"]}])'

    # Per-call kwargs
    rendered, bound = cube_adapter.render(
        raw,
        params,
        {"measure": "orders.revenue", "status": "shipped"},
        query_normalizer=fake_parse,
        body_normalizer=fake_normalize,
    )
    assert json.loads(rendered) == {
        "measures": ["orders.revenue"],
        "dimensions": ["orders.status"],
        "filters": [{"member": "orders.status", "operator": "equals", "values": ["shipped"]}],
    }
    assert bound == [["shipped"]]

    # Module-level registration via set_query_normalizer
    try:
        cube_adapter.set_query_normalizer(fake_parse, body_normalizer=fake_normalize)
        rendered_global, bound_global = cube_adapter.render(
            raw,
            params,
            {"measure": "orders.revenue", "status": "paid"},
        )
        assert json.loads(rendered_global)["filters"][0]["values"] == ["paid"]
        assert bound_global == [["paid"]]
    finally:
        cube_adapter.set_query_normalizer(None)


# ── 8. sqlglot 26.x / 30.x annotation compatibility ──────────────────


def test_params_modules_avoid_bare_exp_expr_annotations() -> None:
    for rel in ("python/dot_apps/params/guard_columns.py", "python/dot_apps/params/rewrite.py"):
        src = (REPO_ROOT / rel).read_text(encoding="utf-8")
        assert not re.search(r"\b_?exp\.Expr\b", src), f"bare exp.Expr reference left in {rel}"

    # Runtime smoke check
    verdicts = check_guards(
        "SELECT COUNT(*) FROM orders WHERE ($status IS NULL OR status = $status)",
        params={"status": DotParam(type="select", column="status")},
        connector_type="postgres",
        table_columns=["status", "amount"],
    )
    assert verdicts is not None
    assert len(verdicts) == 1
    assert verdicts[0].status == "ok"
