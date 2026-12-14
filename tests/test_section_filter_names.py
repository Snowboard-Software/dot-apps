"""A filter inside `<section scope="filters">` answers to its own name from outside the app.

The parser declares such a filter under `"{section}.{name}"`, while its markup, its SQL (`$name`)
and a caller name it `name`. A host that binds each section's `$name` from the declared key (as
Dot Cloud does) used to drop a value sent as `name` and run that section at the filter's default,
without a word. `resolve_param_values` now reads the own name as the declared key, by the same
rule the app page's link reader uses (`linkNames` in packages/components/src/utils/appParamUrl.js,
tests in packages/components/tests/appParamUrl.spec.js).
"""

from __future__ import annotations

from dot_apps.params.rewrite import resolve_param_values, to_declared_keys, unbound_value_notes
from dot_apps.parser import parse_dot_html

PNL = """<!doctype html><html><head><title>P&amp;L</title></head><body>
<section id="financials" scope="filters">
  <filter name="currency" type="select" options="USD,EUR" default="USD"/>
  <filter name="entity" type="multi-select" options="North,South"/>
  <query name="totals" type="raw-sql" connection="duckdb">
    SELECT $currency AS unit WHERE ($entity IS NULL OR 'North' IN $entity)
  </query>
  <data-table source="totals"/>
</section>
</body></html>"""

REGIONS = """<!doctype html><html><head><title>Regions</title>
<filter name="scope" type="select" options="All,Mine"/>
</head><body>
<section id="north" scope="filters">
  <filter name="entity" type="select" options="North,South"/>
  <filter name="scope" type="select" options="All,Mine"/>
  <query name="north_rows" type="raw-sql" connection="duckdb">SELECT $entity AS e, $scope AS s</query>
  <data-table source="north_rows"/>
</section>
<section id="south" scope="filters">
  <filter name="entity" type="select" options="North,South"/>
  <query name="south_rows" type="raw-sql" connection="duckdb">SELECT $entity AS e</query>
  <data-table source="south_rows"/>
</section>
</body></html>"""


def _params(source: str) -> dict:
    doc, errors = parse_dot_html(source)
    assert not errors, errors
    return doc.config.params


def test_a_section_filter_binds_when_named_as_its_sql_names_it():
    params = _params(PNL)
    assert set(params) == {"financials.currency", "financials.entity"}

    resolved = resolve_param_values(params, {"currency": "EUR", "entity": ["North"]})
    assert resolved["financials.currency"] == "EUR"
    assert resolved["financials.entity"] == ["North"]
    assert "currency" not in resolved
    # The declared key reads the same, and nothing sent keeps the default.
    assert resolve_param_values(params, {"financials.currency": "EUR"})["financials.currency"] == "EUR"
    assert resolve_param_values(params, None)["financials.currency"] == "USD"


def test_a_name_several_sections_declare_sets_each_and_the_declared_key_wins():
    params = _params(REGIONS)
    assert to_declared_keys(params, {"entity": "North"}) == {"north.entity": "North", "south.entity": "North"}
    assert to_declared_keys(params, {"entity": "North", "south.entity": "South"}) == {
        "north.entity": "North",
        "south.entity": "South",
    }


def test_a_file_level_filter_keeps_its_name_and_the_notes_say_what_it_did_not_set():
    params = _params(REGIONS)
    assert to_declared_keys(params, {"scope": "Mine"}) == {"scope": "Mine"}
    assert unbound_value_notes(params, {"scope": "Mine"}) == [
        "'scope' set the file-level filter only. Send 'north.scope' for the section's own."
    ]
    assert unbound_value_notes(params, {"scope": "Mine", "north.scope": "All"}) == []


def test_the_rule_never_borrows_a_key_the_page_or_another_filters_link_carries():
    """The app page reads links by this rule, so a name it cannot read in a link is not taken by
    the API either: a page key, another filter's range key, two names that share a link key, and a
    name whose filters take a list in one section and a single value in another."""
    defs = {
        "financials.currency": {"type": "select", "name": "currency", "section": "financials"},
        "date_start": {"type": "select", "name": "date_start"},
        "report.date": {"type": "date_range", "name": "date", "section": "report"},
        "range": {"type": "date_range", "name": "range"},
        "report.range_end": {"type": "select", "name": "range_end", "section": "report"},
        "model.version": {"type": "select", "name": "version", "section": "model"},
        "many.entity": {"type": "multi_select", "name": "entity", "section": "many"},
        "one.entity": {"type": "select", "name": "entity", "section": "one"},
    }
    values = {
        "currency": "EUR",
        "date": {"start": "2026-01-01"},
        "range_end": "2026-02-01",
        "version": "v2",
        "entity": "North",
        "curency": "EUR",
    }
    assert to_declared_keys(defs, values) == {
        "financials.currency": "EUR",
        "date": {"start": "2026-01-01"},
        "range_end": "2026-02-01",
        "version": "v2",
        "entity": "North",
        "curency": "EUR",
    }
    assert unbound_value_notes(defs, values) == [
        "'date' set nothing: the app page or another filter uses that name. Send 'report.date'.",
        "'range_end' set nothing: the app page or another filter uses that name. Send 'report.range_end'.",
        "'version' set nothing: the app page or another filter uses that name. Send 'model.version'.",
        "'entity' set nothing: its filters take different kinds of value. Send 'many.entity', 'one.entity'.",
        "'curency' is not a filter of this app, so it set nothing.",
    ]
