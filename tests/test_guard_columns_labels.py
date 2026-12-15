"""A comparison that only names a row is not a filter on another column.

A weekly card asked to label a partial first week with the period's start compiled
`CASE WHEN DATE_TRUNC('week', created_date) < $period_start THEN $period_start ELSE
DATE_TRUNC('week', created_date) END AS week` beside its guard on `created_date`, and the
filter-column check rejected it as filtering the week bucket: 6 of 10 compiles of the
request failed the build. A CASE that feeds an aggregate, or yields a constant or another
column, can still decide which rows count, and is still judged as a guard.
"""

from __future__ import annotations

import pytest

from dot_apps.params.guard_columns import check_guards

PARAMS = [
    {"name": "period_start", "type": "date", "column": "created_date"},
    {"name": "period_end", "type": "date", "column": "created_date"},
]
COLUMNS = ["created_date", "close_date", "amount"]
FROM = "FROM sample_analytics.pipeline_events"
WHERE = (
    "WHERE ($period_start IS NULL OR created_date >= $period_start) "
    "AND ($period_end IS NULL OR created_date < $period_end)"
)
WEEK = "DATE_TRUNC('week', created_date)"


def _failing(template: str, params=PARAMS) -> dict[str, str]:
    verdicts = check_guards(template, params, "snowflake", COLUMNS, lead_table="sample_analytics.pipeline_events")
    assert verdicts is not None
    return {v.filter: v.reason for v in verdicts if v.status == "fail"}


LABELS = {
    # The compiles the check rejected, as the model wrote them.
    "case": (
        f"SELECT CASE WHEN $period_start IS NOT NULL AND {WEEK}::DATE < $period_start::DATE THEN $period_start::DATE "
        f"ELSE {WEEK}::DATE END AS week, SUM(amount) AS pipeline_created {FROM} {WHERE} GROUP BY 1 ORDER BY week"
    ),
    "case_over_cte": (
        f"WITH scoped AS (SELECT created_date, amount {FROM} {WHERE}) "
        f"SELECT CASE WHEN {WEEK}::DATE < $period_start THEN $period_start ELSE {WEEK}::DATE END AS week, "
        "SUM(amount) AS pipeline_created FROM scoped GROUP BY 1 ORDER BY week"
    ),
    "iff": (
        f"SELECT IFF({WEEK} < $period_start, $period_start, {WEEK}) AS week, SUM(amount) AS pipeline_created "
        f"{FROM} {WHERE} GROUP BY 1"
    ),
    # The same clamp as GREATEST already passed: it compares nothing.
    "greatest": (
        f"SELECT GREATEST({WEEK}::DATE, $period_start::DATE) AS week, SUM(amount) AS pipeline_created "
        f"{FROM} {WHERE} GROUP BY 1"
    ),
}


@pytest.mark.parametrize("shape", sorted(LABELS))
def test_a_label_beside_the_declared_guard_passes(shape):
    assert _failing(LABELS[shape]) == {}


def test_a_label_on_a_date_range_passes():
    params = [{"name": "period", "type": "date_range", "column": "created_date"}]
    template = (
        f"SELECT CASE WHEN {WEEK} < $period THEN $period ELSE {WEEK} END AS week, SUM(amount) AS pipeline_created "
        f"{FROM} WHERE ($period IS NULL OR created_date >= $period) AND ($period_end IS NULL OR created_date < "
        "$period_end) GROUP BY 1"
    )
    assert _failing(template, params) == {}


GUARDS = {
    # No guard on created_date decides the rows: the label is all the start filter does.
    "no_declared_guard": (
        f"SELECT CASE WHEN {WEEK} < $period_start THEN $period_start ELSE {WEEK} END AS week, SUM(amount) AS p "
        f"{FROM} WHERE ($period_end IS NULL OR created_date < $period_end) GROUP BY 1"
    ),
    # A month bucket inside the SUM drops the first partial month's rows the WHERE admits.
    "inside_an_aggregate": (
        f"SELECT SUM(CASE WHEN DATE_TRUNC('month', created_date) >= $period_start THEN amount ELSE 0 END) AS p "
        f"{FROM} {WHERE}"
    ),
    # The same, in two steps: a measure as a result.
    "a_measure_result": (
        "WITH scoped AS (SELECT CASE WHEN DATE_TRUNC('month', created_date) >= $period_start THEN amount ELSE 0 END"
        f" AS a {FROM} {WHERE}) SELECT SUM(a) AS p FROM scoped"
    ),
    # A 1/0 flag a later SUM weighs rows by.
    "a_constant_result": (
        "WITH scoped AS (SELECT amount, CASE WHEN DATE_TRUNC('month', created_date) >= $period_start THEN 1 ELSE 0 "
        f"END AS in_period {FROM} {WHERE}) SELECT SUM(amount * in_period) AS p FROM scoped"
    ),
    # A label filtered on later is a guard on the bucket there.
    "a_label_filtered_later": (
        f"WITH scoped AS (SELECT amount, CASE WHEN {WEEK} < $period_start THEN $period_start ELSE {WEEK} END AS week "
        f"{FROM} {WHERE}) SELECT week, SUM(amount) AS p FROM scoped WHERE week >= $period_start GROUP BY 1"
    ),
}


@pytest.mark.parametrize("shape", sorted(GUARDS))
def test_a_case_that_can_decide_which_rows_count_still_fails(shape):
    assert _failing(GUARDS[shape]) == {"period_start": "transform"}
