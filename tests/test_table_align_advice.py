"""A <data-table> column of words set right by align="right" is named, with the fix.

The table sets words left and figures right by itself (`alignOf` in
packages/components/src/components/table/tableModel.js), so a name or an email goes right
only when the markup says align="right". An editing agent asked to change how numbers read
has been seen to write it on such columns, and a reader takes the result for a regression.
`table_rows_advice` now says so in one sentence, from the rows the build returned. It is
advice: the app parses and builds as before, and the table still draws what the markup says.
"""

from __future__ import annotations

from pathlib import Path

from dot_apps.connectors.sql_executor import DEFAULT_MAX_ROWS
from dot_apps.parser.app_table_spec import table_rows_advice
from dot_apps.runtime import AppRuntimeEngine

QUERY = """<query name="customers" type="raw-sql">
SELECT * FROM (VALUES
  ('Ada Lovelace', 'ada@example.com', 'EMEA', 1200.5, '1,200', '1,200 USD', 'n/a', '01067', '+491701234567',
   DATE '2026-05-04', 'Q1 2026', '14:30', 'PT6H7M', TRUE, NULL),
  ('Alan Turing', 'alan1912@example.com', 'EMEA', 980.0, '980', '980 USD', '75.5', '10115', '+441632960961',
   DATE '2026-06-01', 'Q2 2026', '09:05', 'PT1H', FALSE, NULL)
) AS t(name, email, region, revenue, revenue_text, revenue_label, margin_text, postcode, phone, signed_up,
       quarter, call_at, handle_time, active, notes)
</query>"""


def _advice(tmp_path: Path, table: str, query: str = QUERY) -> list[str]:
    """Build a one-table app on DuckDB and return the advice its rows give."""
    app = tmp_path / "customers.app"
    app.write_text(
        f"<!doctype html><html><head><title>Customers</title>{query}</head><body>{table}</body></html>",
        encoding="utf-8",
    )
    engine = AppRuntimeEngine(app, cache_dir=tmp_path / "cache", dev_mode=True)
    loaded = engine.load_app("customers")
    assert loaded.parse_errors == []  # advice only: align="right" never fails the build
    dataset, _ = engine.execute_named_query("customers", "customers")
    assert dataset.status == "completed", dataset.error
    node = next(child for child in loaded.document.body.children if child.tag == "data-table")
    types = {column.name: column.type for column in dataset.columns}
    return table_rows_advice(node, types, dataset.rows, dataset.row_count, DEFAULT_MAX_ROWS, dataset.truncated)


def test_words_set_right_are_named_with_the_fix(tmp_path: Path):
    # One email carries a digit: a column is still words when at least half its values are.
    advice = _advice(
        tmp_path,
        """<data-table source="customers" title="Customers">
          <column col="name" align="right"/>
          <column col="email" align="right"/>
          <column col="revenue" fmt="currency" align="right"/>
        </data-table>""",
    )
    assert advice == [
        'Table \'Customers\' sets text right with align="right" on name ("Ada Lovelace") and email '
        '("ada@example.com"): the table sets text left and figures right by itself, so remove align="right"'
    ]


def test_figures_codes_dates_and_other_aligns_are_left_alone(tmp_path: Path):
    # Each of these is either set right by the table already (numbers, numbers written as text,
    # ISO durations, a count), or not words (a code of digits, a phone number, a date, a time of
    # day, a flag, a column the build saw blank), or figures and dates the table sets left that
    # align="right" is there for (beside an "n/a", with a currency code, with a quarter name),
    # or not set right at all.
    advice = _advice(
        tmp_path,
        """<data-table source="customers" title="Customers" group-by="region">
          <column col="revenue" align="right"/>
          <column col="revenue_text" align="right"/>
          <column col="revenue_label" align="right"/>
          <column col="margin_text" align="right"/>
          <column col="handle_time" align="right"/>
          <column name="customers" col="name" agg="count" align="right"/>
          <column col="postcode" align="right"/>
          <column col="phone" align="right"/>
          <column col="signed_up" align="right"/>
          <column col="quarter" align="right"/>
          <column col="call_at" align="right"/>
          <column col="active" align="right"/>
          <column col="notes" align="right"/>
          <column col="email" align="center"/>
          <column name="contact" col="name" align="left"/>
        </data-table>""",
    )
    assert advice == []


def test_sparse_figures_beside_a_repeated_placeholder_are_left_alone(tmp_path: Path):
    # Most rows hold "n/a", but most distinct values are figures the table sets left, so
    # align="right" is what puts them right.
    query = """<query name="customers" type="raw-sql">
SELECT * FROM (VALUES
  ('n/a', 'PT6H7M'), ('1,200 USD', 'n/a'), ('n/a', 'n/a'), ('980 USD', 'n/a'), ('n/a', 'n/a')
) AS t(discount, wait_time)
</query>"""
    advice = _advice(
        tmp_path,
        """<data-table source="customers" title="Customers">
          <column col="discount" align="right"/>
          <column col="wait_time" align="right"/>
        </data-table>""",
        query,
    )
    assert advice == []
