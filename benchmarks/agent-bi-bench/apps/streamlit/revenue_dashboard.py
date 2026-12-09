from __future__ import annotations

from pathlib import Path
from typing import Any

import duckdb
import pandas as pd
import plotly.express as px
import plotly.graph_objects as go
import streamlit as st

DB_PATH = Path(__file__).resolve().parents[4] / "examples" / "data" / "warehouse.duckdb"
PALETTE = ["#245A8D", "#D88A2E", "#4D9693", "#8FB8D6"]

st.set_page_config(page_title="Executive Revenue Dashboard", layout="wide")


@st.cache_resource
def get_connection() -> duckdb.DuckDBPyConnection:
    return duckdb.connect(str(DB_PATH), read_only=True)


def run_query(sql: str, params: list[Any] | None = None) -> pd.DataFrame:
    cursor = get_connection().cursor()
    return cursor.execute(sql, params or []).df()


def distinct_options(column: str) -> list[str]:
    df = run_query(f"SELECT DISTINCT {column} FROM orders ORDER BY 1")
    return ["All", *df[column].tolist()]


def apply_view_transforms(df: pd.DataFrame, basis: str, smooth: int) -> pd.DataFrame:
    out = df.copy()
    for col in ("revenue", "target"):
        series = out[col].astype(float)
        if smooth > 1:
            series = series.rolling(smooth, min_periods=1).mean()
        if basis in ("Rebase 100", "% change") and len(series) > 0 and series.iloc[0] != 0:
            base = series.iloc[0]
            series = (series / base * 100.0) if basis == "Rebase 100" else ((series / base - 1.0) * 100.0)
        out[col] = series
    return out


st.title("Executive Revenue Dashboard")
st.caption("Monthly revenue vs. target, product mix, and cross-filtering gross margin analysis.")

if "product_filter" not in st.session_state:
    st.session_state.product_filter = "All"

f1, f2, f3 = st.columns(3)
region = f1.selectbox("Region", distinct_options("region"))
segment = f2.selectbox("Segment", distinct_options("segment"))
product = f3.selectbox("Product", distinct_options("product"), key="product_filter")

region_val = None if region == "All" else region
segment_val = None if segment == "All" else segment
product_val = None if product == "All" else product

where = """
WHERE (? IS NULL OR region = ?)
  AND (? IS NULL OR segment = ?)
  AND (? IS NULL OR product = ?)
"""
sql_params = [region_val, region_val, segment_val, segment_val, product_val, product_val]

headline = run_query(
    f"""
    SELECT
      ROUND(SUM(revenue), 0) AS total_revenue,
      (SUM(revenue) - SUM(cost)) / NULLIF(SUM(revenue), 0) AS gross_margin,
      SUM(won_deals) AS won_deals,
      ROUND(SUM(revenue) / NULLIF(SUM(won_deals), 0), 2) AS avg_deal_size
    FROM orders
    {where}
    """,
    sql_params,
).iloc[0]

monthly = run_query(
    f"""
    SELECT
      strftime(DATE_TRUNC('month', order_date), '%Y-%m-%d') AS order_month,
      ROUND(SUM(revenue), 0) AS revenue,
      ROUND(SUM(target_revenue), 0) AS target
    FROM orders
    {where}
    GROUP BY 1
    ORDER BY 1 ASC
    """,
    sql_params,
)

by_product = run_query(
    f"""
    SELECT
      strftime(DATE_TRUNC('month', order_date), '%Y-%m-%d') AS order_month,
      product,
      ROUND(SUM(revenue), 0) AS revenue
    FROM orders
    {where}
    GROUP BY 1, 2
    ORDER BY 1 ASC, 2 ASC
    """,
    sql_params,
)

heatmap_df = run_query(
    f"""
    SELECT
      region,
      product,
      ROUND(SUM(revenue - cost) / NULLIF(SUM(revenue), 0) * 100, 1) AS margin_pct
    FROM orders
    {where}
    GROUP BY 1, 2
    ORDER BY 1, 2
    """,
    sql_params,
)

k1, k2, k3, k4 = st.columns(4)
k1.metric("Total Revenue", f"${headline['total_revenue']:,.0f}")
k2.metric("Gross Margin", f"{headline['gross_margin'] * 100:.1f}%")
k3.metric("Won Deals", f"{int(headline['won_deals']):,}")
k4.metric("Avg Deal Size", f"${headline['avg_deal_size']:,.2f}")

v1, v2, v3 = st.columns([2, 2, 1])
basis = v1.segmented_control("Basis", ["Raw", "Rebase 100", "% change"], default="Raw") or "Raw"
smooth = v2.slider("Smooth (mo)", min_value=1, max_value=6, value=1, step=1)
scale = v3.segmented_control("Scale", ["Linear", "Log"], default="Linear", disabled=basis != "Raw") or "Linear"

view_monthly = apply_view_transforms(monthly, basis, smooth)

line_fig = go.Figure()
line_fig.add_trace(
    go.Scatter(x=view_monthly["order_month"], y=view_monthly["revenue"], name="Revenue", line={"color": PALETTE[0]})
)
line_fig.add_trace(
    go.Scatter(
        x=view_monthly["order_month"],
        y=view_monthly["target"],
        name="Target",
        line={"color": PALETTE[1], "dash": "dash"},
    )
)
y_fmt = "$,.0f" if basis == "Raw" else (".1f" if basis == "Rebase 100" else "+.1f")
line_fig.update_layout(
    title="Monthly Revenue vs. Target",
    yaxis_type="log" if (basis == "Raw" and scale == "Log") else "linear",
    yaxis_tickformat=y_fmt,
    height=360,
    margin={"l": 20, "r": 20, "t": 44, "b": 20},
)

bar_fig = px.bar(
    by_product,
    x="order_month",
    y="revenue",
    color="product",
    barmode="stack",
    color_discrete_sequence=PALETTE,
    title="Monthly Revenue by Product",
)
bar_fig.update_layout(yaxis_tickformat="$,.0f", height=360, margin={"l": 20, "r": 20, "t": 44, "b": 20})

c1, c2 = st.columns(2)
c1.plotly_chart(line_fig, use_container_width=True)
c2.plotly_chart(bar_fig, use_container_width=True)

pivot = heatmap_df.pivot(index="region", columns="product", values="margin_pct")
heat_fig = px.imshow(
    pivot,
    text_auto=".1f",
    color_continuous_scale="Blues",
    aspect="auto",
    title="Gross Margin % by Region & Product (click a cell to cross-filter)",
)
heat_fig.update_layout(height=320, margin={"l": 20, "r": 20, "t": 44, "b": 20})

selection = st.plotly_chart(heat_fig, use_container_width=True, on_select="rerun", key="margin_heatmap")
selected_points = selection.get("selection", {}).get("points", []) if isinstance(selection, dict) else []
if selected_points:
    clicked_product = selected_points[0].get("x")
    if isinstance(clicked_product, str) and clicked_product != st.session_state.product_filter:
        st.session_state.product_filter = clicked_product
        st.rerun()
