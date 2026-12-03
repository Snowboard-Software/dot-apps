<!doctype html>
<html lang="en">
<head>
  <title>ARR Growth Simulator</title>
  <meta name="category" content="Python &amp; Simulation">
  <meta name="description" content="Interactive Python financial model with live sliders, Plotly confidence bands, CSV overrides, and scenario snapshot preview.">
  <theme color="#7C3AED" base="zinc" radius="0.6" space="3" card-style="bordered"/>

  <!-- Interactive Python inputs (just like Streamlit sliders/controls, without full-script reruns) -->
  <filter name="starting_arr" type="slider" label="Starting ARR ($k)" min="500" max="5000" step="250" default="1500"/>
  <filter name="monthly_growth" type="slider" label="Growth (%)" min="1" max="15" step="0.5" default="6"/>
  <filter name="monthly_churn" type="slider" label="Churn (%)" min="0.5" max="6" step="0.5" default="1.5"/>
  <filter name="horizon_months" type="segmented" label="Horizon" options="12,24,36" default="24"/>
  <filter name="uploaded_plan" type="file" label="Custom Plan CSV" accept=".csv,.parquet"/>

  <query name="forecast_table" type="python" uses="starting_arr,monthly_growth,monthly_churn,horizon_months,uploaded_plan">
import math
import pandas as pd
from dot import params, save_df, load_file_df

start_k = float(params.get("starting_arr") or 1500)
growth = float(params.get("monthly_growth") or 6.0) / 100.0
churn = float(params.get("monthly_churn") or 1.5) / 100.0
horizon = int(float(params.get("horizon_months") or 24))

uploaded = load_file_df("uploaded_plan")
if not uploaded.empty and {"month", "arr"}.issubset(uploaded.columns):
    df = uploaded.copy()
    df["source"] = "Uploaded CSV"
    if "low" not in df.columns:
        df["low"] = (df["arr"] * 0.9).round(2)
    if "high" not in df.columns:
        df["high"] = (df["arr"] * 1.1).round(2)
    if "net_mrr_added" not in df.columns:
        df["net_mrr_added"] = (df["arr"].diff().fillna(0.0) / 12.0).round(2)
    save_df(df)
else:
    rows = []
    arr = start_k * 1000.0
    for m in range(1, horizon + 1):
        net_rate = growth - churn
        prev_arr = arr
        arr = prev_arr * (1.0 + net_rate)
        spread = 0.03 * math.sqrt(m)
        rows.append({
            "month": f"M{m:02d}",
            "month_num": m,
            "arr": round(arr, 2),
            "low": round(arr * (1.0 - spread), 2),
            "high": round(arr * (1.0 + spread), 2),
            "net_mrr_added": round((arr - prev_arr) / 12.0, 2),
        })
    save_df(pd.DataFrame(rows))
  </query>

  <query name="forecast_kpis" type="python" inputs="forecast_table" uses="starting_arr,monthly_growth,monthly_churn">
import pandas as pd
from dot import load_df, params, save_df

df = load_df("forecast_table")
start_arr = float(params.get("starting_arr") or 1500) * 1000.0
end_arr = float(df["arr"].iloc[-1]) if len(df) else start_arr
multiple = end_arr / start_arr if start_arr > 0 else 1.0
nrr_annual = ((1.0 - float(params.get("monthly_churn") or 1.5) / 100.0) ** 12) * 100.0
save_df(pd.DataFrame([{
    "ending_arr": round(end_arr, 2),
    "ending_mrr": round(end_arr / 12.0, 2),
    "growth_multiple": round(multiple, 2),
    "annual_grr": round(nrr_annual, 1),
    "months_simulated": int(len(df)),
}]))
  </query>

  <query name="fan_chart" type="python" inputs="forecast_table" uses="monthly_growth,monthly_churn">
import plotly.graph_objects as go
from dot import load_df, params, save_figure

df = load_df("forecast_table")
fig = go.Figure()
fig.add_trace(go.Scatter(
    x=df["month"], y=df["high"], mode="lines", line=dict(width=0),
    showlegend=False, hoverinfo="skip", name="Upside"
))
fig.add_trace(go.Scatter(
    x=df["month"], y=df["low"], mode="lines", line=dict(width=0),
    fill="tonexty", fillcolor="rgba(124, 58, 237, 0.22)",
    name="Confidence Band"
))
fig.add_trace(go.Scatter(
    x=df["month"], y=df["arr"], mode="lines+markers",
    line=dict(color="#7C3AED", width=3),
    name="Projected ARR"
))
fig.update_layout(
    margin=dict(l=48, r=20, t=24, b=40),
    xaxis=dict(nticks=8, tickangle=0),
    yaxis=dict(tickprefix="$", tickformat=",.0f"),
    legend=dict(orientation="h", yanchor="bottom", y=1.02, x=0),
    hovermode="x unified",
)
save_figure(fig)
  </query>

  <query name="save_scenario" type="python" trigger="action" inputs="forecast_kpis" uses="starting_arr,monthly_growth,monthly_churn,horizon_months">
from dot import load_df, params, set_message

kpis = load_df("forecast_kpis")
end_arr = float(kpis["ending_arr"].iloc[0]) if len(kpis) else 0.0
set_message(
    f"Scenario snapshot captured (session preview): ${end_arr:,.0f} ending ARR "
    f"({params.get('monthly_growth')}% growth / {params.get('monthly_churn')}% churn over {params.get('horizon_months')}m)."
)
  </query>
</head>
<body class="space-y-4 p-4">
  <header class="flex flex-wrap items-center justify-between gap-3">
    <div class="space-y-1">
      <h1 class="text-2xl font-semibold tracking-tight">ARR Growth Simulator</h1>
      <p class="text-sm opacity-75">
        Interactive Python financial model with live sliders, confidence bands, CSV overrides, and session scenario snapshot preview.
      </p>
    </div>
    <button action="save_scenario"
            class="inline-flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-violet-700">
      Log Scenario Snapshot
    </button>
  </header>

  <filter-bar/>

  <kpis source="forecast_kpis">
    <kpi col="ending_arr" title="Projected Ending ARR" fmt="currency" currency="USD"/>
    <kpi col="ending_mrr" title="Ending MRR" fmt="currency" currency="USD"/>
    <kpi col="growth_multiple" title="ARR Multiple" fmt="decimal" suffix="×"/>
    <kpi col="annual_grr" title="Implied Annual GRR" fmt="percent-unit"/>
  </kpis>

  <grid cols="2">
    <chart source="fan_chart" type="plotly" height="360"
           title="ARR Trajectory &amp; Confidence Band"
           subtitle="Simulated upside and downside range across the forecast horizon."/>
    <chart source="forecast_table" type="bar" x="month" y="net_mrr_added"
           fmt="currency" currency="USD" height="360"
           title="Monthly Net New MRR"
           subtitle="Incremental monthly recurring revenue added each period."/>
  </grid>

  <data-table source="forecast_table" title="Monthly Projection Schedule" visible-rows="24">
    <column col="month" label="Month"/>
    <column col="arr" label="Projected ARR" fmt="currency" currency="USD"/>
    <column col="low" label="Downside" fmt="currency" currency="USD"/>
    <column col="high" label="Upside" fmt="currency" currency="USD"/>
    <column col="net_mrr_added" label="Net New MRR" fmt="currency" currency="USD" bar/>
  </data-table>
</body>
</html>
