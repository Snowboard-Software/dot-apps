# Python Queries, Plotly, File Uploads & Actions

`<query type="python">` runs Python 3 in an isolated runner (`subprocess` or `bwrap`) with `pandas`, `pyarrow`, and `plotly` ready to go. Use it for:
- What-if sliders, scenario modeling, and financial simulations
- Joining or transforming upstream SQL/Malloy queries (`inputs="q1,q2"`)
- Parsing viewer-uploaded CSV / Parquet / Excel files (`<filter type="file">`)
- Custom Plotly figures (`save_figure(fig)` + `<chart type="plotly">`)
- Explicit button-triggered actions (`trigger="action"` + `<button action="...">`)

---

## The `dot` Python API

Inside `<query type="python">`, import helpers from `dot`:

```python
from dot import (
    params,
    viewer,
    load_df,
    save_df,
    save_figure,
    load_file,
    load_file_df,
    set_message,
)
```

| Helper | Signature & Behavior |
|---|---|
| `params` | `dict[str, Any]` of current filter values (typed: `int`/`float` for numbers/sliders, `list[str]` for multi-select, `bool` for toggle, `str`/date for dates, `None` when unset). |
| `viewer` | `dict[str, Any]` describing the signed-in viewer (`email`, `groups`, `attributes`) when auth or dev RLS env vars are configured; `{}` when anonymous. |
| `load_df(name)` | Returns a `pandas.DataFrame` from an upstream query listed in `inputs="..."`. |
| `save_df(df, name=None)` | Publishes a `pandas.DataFrame` (or list of dicts) as this query's tabular result (consumed by `<kpis>`, `<chart>`, `<data-table>`, `{{q.col}}`, or downstream Python queries). |
| `save_figure(fig, name=None)` | Publishes a Plotly `Figure` (or `dict` with `data`/`layout`) rendered by `<chart type="plotly" source="..."/>`. |
| `load_file(param_name)` | Returns a local `pathlib.Path` (or `None` if no file uploaded) for a `<filter name="..." type="file">`. |
| `load_file_df(param_name)` | Convenience helper that reads an uploaded CSV, Parquet, JSON, or Excel `<filter type="file">` directly into a `pandas.DataFrame` (returns an empty DataFrame when unset). |
| `set_message(message)` | Attaches a user-facing status/confirmation message rendered as a toast in the UI (especially for `trigger="action"` button queries). |

### Critical Attributes on `<query type="python">`

- **`uses="p1,p2"`**: List every `<filter>` name this Python query reads from `params` so the runtime knows to re-execute it when those controls change.
- **`inputs="q1,q2"`**: List every upstream `<query>` name loaded via `load_df(...)` so the DAG executes them first.
- **`trigger="action"`**: Do not run automatically on page load or filter changes; run only when a `<button action="query_name">` is clicked. Use `set_message("...")` to surface confirmation feedback as a toast (do not interpolate `{{action_query.col}}` in body HTML).

### Always Guard Empty DataFrames

Upstream filtered queries can legitimately return zero rows. Always check `df.empty` (or `len(df)`) before indexing `.iloc[-1]`, merging, or referencing columns, and call `save_df(pd.DataFrame(...))` with explicit expected columns so cards render a clean empty state instead of a traceback.

---

## Example 1: Interactive What-If Simulator + `<chart type="plotly">`

```html
<!doctype html>
<html lang="en">
<head>
  <title>ARR Growth Simulator</title>
  <theme color="#8B5CF6" base="slate"/>

  <filter name="starting_arr" type="number" default="1200000" label="Starting ARR ($)"/>
  <filter name="monthly_growth" type="slider" min="0" max="20" step="0.5"
          default="6" label="Monthly growth (%)"/>
  <filter name="monthly_churn" type="slider" min="0" max="10" step="0.25"
          default="1.5" label="Monthly churn (%)"/>
  <filter name="horizon" type="segmented" options="12,24,36" default="24" label="Months"/>

  <query name="projection" type="python"
         uses="starting_arr,monthly_growth,monthly_churn,horizon">
import pandas as pd
from dot import params, save_df

arr = float(params.get("starting_arr") or 1_200_000)
g = float(params.get("monthly_growth") or 0) / 100.0
c = float(params.get("monthly_churn") or 0) / 100.0
months = int(params.get("horizon") or 24)

rows = []
cur = arr
for m in range(1, months + 1):
    new_arr = cur * g
    churn_arr = cur * c
    cur = cur + new_arr - churn_arr
    rows.append({
        "month": m,
        "arr": round(cur, 2),
        "new_arr": round(new_arr, 2),
        "churn_arr": round(churn_arr, 2),
    })

save_df(pd.DataFrame(rows))
  </query>

  <query name="summary" type="python" inputs="projection" uses="starting_arr">
import pandas as pd
from dot import params, load_df, save_df

df = load_df("projection")
start = float(params.get("starting_arr") or 0)
if df.empty:
    save_df(pd.DataFrame([{"ending_arr": start, "net_added": 0.0, "multiple": 1.0}]))
else:
    end = float(df["arr"].iloc[-1])
    save_df(pd.DataFrame([{
        "ending_arr": end,
        "net_added": end - start,
        "multiple": end / start if start else 0.0,
    }]))
  </query>

  <query name="fan_chart" type="python" inputs="projection"
         uses="monthly_growth,monthly_churn">
import plotly.graph_objects as go
from dot import params, load_df, save_figure

df = load_df("projection")
fig = go.Figure()
if not df.empty:
    fig.add_trace(go.Scatter(
        x=df["month"], y=df["arr"], name="Base case",
        mode="lines", line=dict(width=3)
    ))
    fig.add_trace(go.Scatter(
        x=df["month"], y=df["arr"] * 1.15, name="Upside (+15%)",
        mode="lines", line=dict(dash="dot")
    ))
    fig.add_trace(go.Scatter(
        x=df["month"], y=df["arr"] * 0.85, name="Downside (-15%)",
        mode="lines", line=dict(dash="dot"), fill="tonexty",
        fillcolor="rgba(139, 92, 246, 0.12)"
    ))
fig.update_layout(
    xaxis_title="Month", yaxis_title="ARR ($)",
    margin=dict(l=20, r=20, t=20, b=20), hovermode="x unified"
)
save_figure(fig)
  </query>
</head>
<body class="space-y-4 p-4">
  <h1 class="text-2xl font-semibold">ARR Growth Simulator</h1>
  <filter-bar/>

  <kpis source="summary">
    <kpi col="ending_arr" title="Ending ARR" fmt="currency" currency="USD"/>
    <kpi col="net_added" title="Net ARR added" fmt="currency" currency="USD"/>
    <kpi col="multiple" title="Multiple" fmt="decimal"/>
  </kpis>

  <chart source="fan_chart" type="plotly" title="ARR scenario envelope" height="380"/>
  <data-table source="projection" title="Monthly schedule" visible-rows="12"/>
</body>
</html>
```

---

## Example 2: CSV / Parquet File Upload (`<filter type="file">`)

```html
<head>
  <title>CSV Explorer</title>
  <filter name="upload" type="file" accept=".csv,.parquet" label="Upload dataset"/>

  <query name="parsed" type="python" uses="upload">
import pandas as pd
from dot import load_file, save_df

path = load_file("upload")
if not path:
    save_df(pd.DataFrame(columns=["status"]))
elif str(path).endswith(".parquet"):
    save_df(pd.read_parquet(path).head(5000))
else:
    save_df(pd.read_csv(path).head(5000))
  </query>

  <query name="stats" type="python" inputs="parsed">
import pandas as pd
from dot import load_df, save_df

df = load_df("parsed")
save_df(pd.DataFrame([{
    "row_count": len(df),
    "col_count": len(df.columns),
}]))
  </query>
</head>
<body class="space-y-4 p-4">
  <h1 class="text-2xl font-semibold">CSV / Parquet Explorer</h1>
  <filter-bar/>
  <kpis source="stats">
    <kpi col="row_count" title="Rows loaded" fmt="integer"/>
    <kpi col="col_count" title="Columns" fmt="integer"/>
  </kpis>
  <data-table source="parsed" title="Preview" visible-rows="15"/>
</body>
```

---

## Example 3: Explicit Actions (`trigger="action"` + `<button action="...">`)

Use `trigger="action"` for side effects, expensive batch recomputations, or write-backs so they run **only** when the user clicks the button — never on load or filter tweak. Call `set_message(...)` to display a confirmation toast in the UI:

```html
<head>
  <filter name="scenario_name" type="text" default="Q3 Base" label="Scenario"/>
  <filter name="discount_pct" type="slider" min="0" max="30" default="10" label="Discount (%)"/>

  <query name="save_scenario" type="python" trigger="action"
         uses="scenario_name,discount_pct">
import datetime as dt
from dot import params, viewer, set_message

# Perform side effect (e.g., write to DuckDB/Postgres or call webhook)
actor = viewer.get("email") or "local user"
set_message(
    f"Saved '{params.get('scenario_name')}' ({params.get('discount_pct')}%) "
    f"by {actor} at {dt.datetime.now(dt.timezone.utc):%H:%M UTC}."
)
  </query>
</head>
<body class="space-y-4 p-4">
  <filter-bar/>
  <button action="save_scenario" class="px-4 py-2 rounded-lg bg-primary text-white text-sm font-medium">
    Save scenario
  </button>
</body>
```

> **Production security note**: Deploy with `--python-sandbox=bwrap` (Linux Bubblewrap isolation) or `--no-python` if serving untrusted `.app` files. By default `<query type="python">` runs in a stripped environment that never leaks warehouse secrets; pass `--python-env VAR_NAME` (repeatable) to explicitly allowlist safe env vars.
