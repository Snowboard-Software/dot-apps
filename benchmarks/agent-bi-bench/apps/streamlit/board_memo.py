from __future__ import annotations

from pathlib import Path
from typing import Any

import duckdb
import pandas as pd
import plotly.express as px
import streamlit as st

DB_PATH = Path(__file__).resolve().parents[4] / "examples" / "data" / "warehouse.duckdb"

st.set_page_config(page_title="Executive Board Memo", layout="wide")


@st.cache_resource
def get_connection() -> duckdb.DuckDBPyConnection:
    return duckdb.connect(str(DB_PATH), read_only=True)


def run_query(sql: str, params: list[Any] | None = None) -> pd.DataFrame:
    cursor = get_connection().cursor()
    return cursor.execute(sql, params or []).df()


def fmt_compact_usd(value: float) -> str:
    if abs(value) >= 1_000_000:
        return f"${value / 1_000_000:.2f}M"
    if abs(value) >= 1_000:
        return f"${value / 1_000:.1f}K"
    return f"${value:,.0f}"


def distinct_options(column: str) -> list[str]:
    df = run_query(f"SELECT DISTINCT {column} FROM orders ORDER BY 1")
    return ["All", *df[column].tolist()]


st.caption("QUARTERLY BOARD BRIEFING")
st.title("Executive Revenue & Margin Memo")

if "segment_filter" not in st.session_state:
    st.session_state.segment_filter = "All"

f1, f2 = st.columns(2)
region = f1.selectbox("Region", distinct_options("region"))
segment = f2.selectbox("Segment", distinct_options("segment"), key="segment_filter")

region_val = None if region == "All" else region
segment_val = None if segment == "All" else segment

where = """
WHERE (? IS NULL OR region = ?)
  AND (? IS NULL OR segment = ?)
"""
sql_params = [region_val, region_val, segment_val, segment_val]

headline = run_query(
    f"""
    SELECT
      ROUND(SUM(revenue), 0) AS total_revenue,
      ROUND(SUM(target_revenue), 0) AS total_target,
      (SUM(revenue) - SUM(cost)) / NULLIF(SUM(revenue), 0) AS gross_margin,
      SUM(revenue) / NULLIF(SUM(target_revenue), 0) AS plan_attainment,
      SUM(won_deals) AS won_deals,
      ROUND(SUM(revenue) / NULLIF(SUM(won_deals), 0), 2) AS avg_deal_size
    FROM orders
    {where}
    """,
    sql_params,
).iloc[0]

cohort = run_query(
    f"""
    SELECT
      strftime(order_date, '%Y') || '-Q' || CAST(quarter(order_date) AS VARCHAR) AS quarter,
      segment,
      ROUND(SUM(revenue - cost) / NULLIF(SUM(revenue), 0) * 100, 1) AS margin_pct
    FROM orders
    {where}
    GROUP BY 1, 2
    ORDER BY 1 ASC, 2 ASC
    """,
    sql_params,
)

summary = run_query(
    f"""
    SELECT
      segment,
      region,
      ROUND(SUM(revenue), 0) AS revenue,
      ROUND(SUM(target_revenue), 0) AS target_revenue,
      ROUND(SUM(revenue - cost) / NULLIF(SUM(revenue), 0) * 100, 1) AS gross_margin_pct,
      SUM(won_deals) AS won_deals
    FROM orders
    {where}
    GROUP BY 1, 2
    ORDER BY revenue DESC
    """,
    sql_params,
)

st.markdown(
    f"""
## Executive Summary

Across the selected portfolio, booked revenue reached **{fmt_compact_usd(headline["total_revenue"])}** across
**{int(headline["won_deals"]):,}** closed-won deals, delivering an average deal size of
**${headline["avg_deal_size"]:,.0f}** and a blended gross margin of **{headline["gross_margin"] * 100:.1f}%**.

Commercial teams achieved **{headline["plan_attainment"] * 100:.1f}%** of cumulative target revenue
(**{fmt_compact_usd(headline["total_target"])}**). Select a region or segment above, or click a cell in the
margin matrix below, to recalculate every inline citation in place.
"""
)

k1, k2, k3, k4 = st.columns(4)
k1.metric("Booked Revenue", f"${headline['total_revenue']:,.0f}")
k2.metric("Gross Margin", f"{headline['gross_margin'] * 100:.1f}%")
k3.metric("Plan Attainment", f"{headline['plan_attainment'] * 100:.1f}%")
k4.metric("Avg Deal Size", f"${headline['avg_deal_size']:,.2f}")

pivot = cohort.pivot(index="segment", columns="quarter", values="margin_pct")
heat_fig = px.imshow(
    pivot,
    text_auto=".1f",
    color_continuous_scale="Blues",
    aspect="auto",
    title="Quarterly Gross Margin % by Segment",
)
heat_fig.update_layout(height=320, margin={"l": 20, "r": 20, "t": 44, "b": 20})

selection = st.plotly_chart(heat_fig, use_container_width=True, on_select="rerun", key="cohort_heatmap")
selected_points = selection.get("selection", {}).get("points", []) if isinstance(selection, dict) else []
if selected_points:
    clicked_segment = selected_points[0].get("y")
    if isinstance(clicked_segment, str) and clicked_segment != st.session_state.segment_filter:
        st.session_state.segment_filter = clicked_segment
        st.rerun()

st.subheader("Segment & Region Scorecard")
st.dataframe(
    summary,
    use_container_width=True,
    hide_index=True,
    column_config={
        "segment": "Segment",
        "region": "Region",
        "revenue": st.column_config.NumberColumn("Revenue", format="$%,.0f"),
        "target_revenue": st.column_config.NumberColumn("Target", format="$%,.0f"),
        "gross_margin_pct": st.column_config.NumberColumn("Gross Margin", format="%.1f%%"),
        "won_deals": st.column_config.NumberColumn("Won Deals", format="%,d"),
    },
)
