"""Tests for standalone Cube adapter rendering and PEP 561 typing marker."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

import dot_apps
from dot_apps.params.adapters.cube import marker_places, render
from dot_apps.params.model import CanonicalParam, ParamResolutionError
from dot_apps.params.rewrite import rewrite_params


def _params() -> dict[str, CanonicalParam]:
    return {
        "measure": CanonicalParam(name="measure", type="identifier", default="orders.count"),
        "period": CanonicalParam(name="period", type="relative_date", default="last_30_days"),
        "status": CanonicalParam(name="status", type="multi_select", default=None),
    }


def test_cube_render_returns_unreferenced_text_unchanged():
    raw = "cube_query(measures=['orders.count'])"
    rendered, bound = render(raw, _params(), {})
    assert rendered == raw
    assert bound == []


def test_cube_render_binds_identifiers_dates_and_filters():
    template = json.dumps(
        {
            "measures": ["$[measure]"],
            "dimensions": ["orders.status"],
            "timeDimensions": [{"dimension": "orders.createdAt", "dateRange": "$period", "granularity": "month"}],
            "filters": [
                {"member": "orders.status", "operator": "equals", "values": ["$status"]},
            ],
        }
    )
    rendered, bound = render(
        template,
        _params(),
        {"measure": "orders.revenue", "period": "last_7_days", "status": ["paid", "shipped"]},
    )
    body = json.loads(rendered)
    assert body["measures"] == ["orders.revenue"]
    assert body["timeDimensions"][0]["dateRange"] == "last 7 days"
    assert body["filters"] == [{"member": "orders.status", "operator": "equals", "values": ["paid", "shipped"]}]
    assert bound == ["last 7 days", ["paid", "shipped"]]


def test_cube_render_unwraps_query_envelope_and_drops_null_filter():
    template = json.dumps(
        {
            "query": {
                "measures": ["$[measure]"],
                "filters": [
                    {"member": "orders.status", "operator": "equals", "values": ["$status"]},
                ],
            }
        }
    )
    rendered, bound = render(template, _params(), {"status": None})
    body = json.loads(rendered)
    assert body == {"measures": ["orders.count"], "filters": []}
    assert bound == []


@pytest.mark.parametrize(
    "bad_template",
    [
        "not json $status",
        '["$status"]',
        '{"query": "$status"}',
    ],
)
def test_cube_render_rejects_invalid_or_non_object_json(bad_template):
    with pytest.raises(ParamResolutionError):
        render(bad_template, _params(), {"status": "paid"})


def test_pep561_py_typed_marker_present():
    pkg_dir = Path(dot_apps.__file__).resolve().parent
    assert (pkg_dir / "py.typed").is_file()


def test_cube_render_and_marker_places_support_snake_case_date_range():
    template_obj = {
        "measures": ["orders.count"],
        "timeDimensions": [{"dimension": "orders.createdAt", "date_range": "$period", "granularity": "month"}],
    }
    assert marker_places(template_obj) == [("period", "dateRange", "orders.createdAt")]

    rendered, bound = rewrite_params(
        json.dumps(template_obj),
        {"period": "last_7_days"},
        _params(),
        connector_type="cubejs",
    )
    body = json.loads(rendered)
    assert body["timeDimensions"][0]["dateRange"] == "last 7 days"
    assert "date_range" not in body["timeDimensions"][0]
    assert bound == ["last 7 days"]

    rendered_null, bound_null = rewrite_params(
        json.dumps(template_obj),
        {"period": None},
        _params(),
        connector_type="cubejs",
    )
    body_null = json.loads(rendered_null)
    assert "dateRange" not in body_null["timeDimensions"][0]
    assert "date_range" not in body_null["timeDimensions"][0]
    assert bound_null == []


@pytest.mark.parametrize(
    "values_field",
    [
        "$json(status)",
        ["$json(status)"],
        ["paid", "$json(status)"],
    ],
)
def test_cube_render_rejects_json_marker_bare_and_in_list(values_field):
    template = json.dumps(
        {
            "measures": ["orders.count"],
            "filters": [{"member": "orders.status", "operator": "equals", "values": values_field}],
        }
    )
    with pytest.raises(ParamResolutionError, match=r"\$json"):
        rewrite_params(template, {"status": ["paid"]}, _params(), connector_type="cubejs")


def test_cube_render_end_only_pre_1900_date_range_never_inverts_bounds():
    params = {
        **_params(),
        "window": CanonicalParam(name="window", type="date_range", default=None),
    }
    template = json.dumps(
        {
            "measures": ["orders.count"],
            "timeDimensions": [{"dimension": "orders.createdAt", "dateRange": "$window"}],
        }
    )
    rendered_old, bound_old = rewrite_params(
        template,
        {"window": {"start": None, "end": "1899-12-31"}},
        params,
        connector_type="cubejs",
    )
    start_old, end_old = json.loads(rendered_old)["timeDimensions"][0]["dateRange"]
    assert start_old == "0001-01-01"
    assert end_old == "1899-12-31"
    assert start_old <= end_old
    assert bound_old == [["0001-01-01", "1899-12-31"]]

    # Standard >= 1900 end-only range preserves 1900-01-01 lower bound
    rendered_modern, _ = rewrite_params(
        template,
        {"window": {"start": None, "end": "2024-06-30"}},
        params,
        connector_type="cubejs",
    )
    assert json.loads(rendered_modern)["timeDimensions"][0]["dateRange"] == ["1900-01-01", "2024-06-30"]
