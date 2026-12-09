---
name: dot-app
description: Author and validate standalone, zero-LLM .app interactive data apps (SQL, Malloy, Python/Plotly, native charts, pivot/hierarchy tables, KPI sparklines, filters, view transforms, and click-filtering).
---

# Dot Apps (`.app`) Authoring Skill

Author single-file declarative HTML `.app` dashboards backed by literal SQL, Malloy, or Python — **zero LLM tokens at runtime**.

## Fast Author → Verify Loop

```bash
dot-app validate --execute --smoke-filters .   # 1-command check: syntax, bindings, live row previews, Plotly traces & non-null filters
dot-app run sales.app --filter region=EMEA --json   # Inspect full query JSON when needed
dot-app dev . --open                           # Local server with hot reload
```

> `dot-app validate --execute --smoke-filters .` already executes every non-action query, prints row counts, sample KPI values, and Plotly trace counts, and tests every data filter with a real non-null value. Once it prints `OK` with the expected headline numbers, you do not need custom Python scripts or `curl` to verify queries.

---

## Minimal File Structure

```html
<!doctype html>
<html lang="en">
<head>
  <title>Executive Revenue</title>
  <meta name="connection" content="warehouse"/>
  <theme preset="executive"/>

  <!-- Data filters: omitting default= auto-renders an "All" option and binds $name to NULL -->
  <filter name="region" type="select" table="orders" column="region" label="Region" placeholder="All"/>
  <filter name="segment" type="select" table="orders" column="segment" label="Segment" placeholder="All"/>
  <filter name="product" type="select" table="orders" column="product" label="Product" placeholder="All"/>

  <!-- View controls (scope="view"): instant client-side chart transforms, 0 backend queries -->
  <filter name="basis" type="segmented" scope="view" options="Raw,Rebase 100,% change" default="Raw" label="Basis"/>
  <filter name="smooth" type="slider" scope="view" min="1" max="6" step="1" default="1" label="Smooth (mo)"/>
  <filter name="scale" type="segmented" scope="view" options="Linear,Log" default="Linear" label="Scale" disabled-when="basis!=Raw"/>

  <query name="headline" type="raw-sql">
    SELECT
      SUM(revenue) AS total_revenue,
      SUM(revenue - cost) / NULLIF(SUM(revenue), 0) AS gross_margin,
      COUNT(*) FILTER (WHERE status = 'won') AS won_deals,
      AVG(revenue) AS avg_deal_size
    FROM orders
    WHERE ($region IS NULL OR region = $region)
      AND ($segment IS NULL OR segment = $segment)
      AND ($product IS NULL OR product = $product)
  </query>
</head>
<body class="space-y-4 p-4">
  <filter-bar filters="region,segment,product"/>
  <kpis source="headline">
    <kpi col="total_revenue" title="Total Revenue" fmt="currency" currency="USD"/>
    <kpi col="gross_margin" title="Gross Margin" fmt="percent-ratio"/>
    <kpi col="won_deals" title="Won Deals" fmt="integer"/>
    <kpi col="avg_deal_size" title="Avg Deal Size" fmt="currency" currency="USD"/>
  </kpis>
  <row>
    <control for="basis"/><control for="smooth"/><control for="scale"/>
  </row>
  <chart source="monthly" type="line" x="order_month" y="revenue,target" dash-series="target"
         view-normalize="basis" view-smooth="smooth" view-scale="scale"
         title="Monthly Revenue vs. Target" fmt="currency" currency="USD"/>
</body>
</html>
```

---

## Core Authoring Reference

### 1. `<filter>` & SQL Parameter Guards (Contract A)
- **Auto `"All"` behavior:** Leaving `default=` unset on `select` / `multi-select` / `searchable-multi-select` automatically includes an unset `"All"` option in `<filter-bar/>` and binds `$name` to `NULL`.
- **Dynamic options:** Use `table="orders" column="region"` (or `options="A,B,C"` or `options-query="q"`).
- **Required SQL NULL guards** (never filter on a `DATE_TRUNC` alias — filter the raw date column before `GROUP BY`):
  - `select`, `segmented`, `toggle`: `($p IS NULL OR col = $p)`
  - `multi-select`, `searchable-multi-select`, `pills`: `($p IS NULL OR col IN $p)`
  - `number`, `slider`, `date`: `($p IS NULL OR col >= $p)`
  - `date-range`, `relative-date`: `($p IS NULL OR col >= $p) AND ($p_end IS NULL OR col < $p_end)`
  - `text`: `($p IS NULL OR col ILIKE '%' || $p || '%')`
  - `tree`: `WHERE $p` (expands to predicate or `TRUE`)

### 2. Client-Side View Controls (`scope="view"`) & Cross-Filtering (`click-filter`)
- **View transforms** (bind by filter `name`, no `$` prefix):
  - `view-normalize="basis"` (`options="Raw,Rebase 100,% change"`)
  - `view-smooth="smooth"` (`type="slider" min="1" max="6" step="1" default="1"`)
  - `view-scale="scale"` (`options="Linear,Log"`; add `disabled-when="basis!=Raw"`)
  - `view-window="window"` (`options="1M,3M,6M,YTD,1Y,All"`), `view-series="series"`, `view-columns="metric"` (tables).
- **Zero-JS cross-filtering:** Add `click-filter="product"` (or `click-filter="filter_name:source_col"`) to any `<chart>` (`bar`, `bar-h`, `line`, `heatmap`, `pie`, `treemap`) or `<data-table>`. Clicking a bar/slice/heatmap cell/row toggles `<filter name="product">` (which must be declared in `<head>`). On `heatmap`, pass `click-filter="product:product"` when `product` is on `x` or `y` so the exact column is unambiguous.

### 3. `<chart>` Families & Bindings
Always set explicit `source`, `type`, and column bindings matching exact query aliases (`fmt="currency|integer|decimal|percent-ratio|percent-unit"`):
- `line` / `area`: `x="month" y="revenue"` or multi-metric `y="revenue,target" dash-series="target"` or `series="region"` (`stacked="true"`).
- `bar` / `bar-h`: `x="month" y="revenue" series="product" mode="stacked"` (or `mode="grouped"`, `mode="stacked-100"`), `sort="desc"`.
- `combo`: `x="month" y="revenue" y2="margin"`.
- `heatmap`: `x="product" y="region" value="gross_margin" fmt="percent-ratio"` (put the column you want on columns in `x` and rows in `y`).
- `treemap`: `path="region,product" value="revenue"` (optional `color-col="gross_margin"`).
- `pie` (`donut="true"`): `x="region" y="revenue"`.
- `scatter` / `bubble` / `waterfall` / `funnel` / `gauge`: see `charts.md`.
- `plotly`: `<chart source="py_fig_query" type="plotly" height="360"/>` pointing to a Python query that calls `save_figure(fig)`.

### 4. `<kpis>`, `<data-table>`, `<tabs>`, and Narrative `<md>`
- **KPIs:** `<kpis source="headline">` + `<kpi col="..." title="..." fmt="currency|percent-ratio|integer|decimal" currency="USD" suffix="x" spark-source="monthly" spark-x="order_month" spark-y="revenue" spark-compare="target"/>`. Keep `spark-x` raw ISO dates (`DATE_TRUNC('month', order_date)::DATE`).
- **Tables, hierarchies & pivots:**
  - Flat table: `<data-table source="regional" title="Regional Scorecard"><column col="region" label="Region"/><column col="revenue" label="Revenue" fmt="currency" currency="USD"/><column col="gross_margin" label="Gross Margin" fmt="percent-ratio"/></data-table>`
  - Collapsible hierarchy: `<data-table source="hier" group-by="region,segment,product" title="Performance Hierarchy">` with `<column col="revenue" agg="sum" fmt="currency"/>`, `<column col="gross_margin" formula="sum(gross_profit) / sum(revenue)" fmt="percent-ratio"/>`, or `<column col="vs_target" formula="(sum(revenue) - sum(target_revenue)) / sum(target_revenue)" fmt="percent-ratio"/>`. *(Table formulas take 1-arg functions only and guard division-by-zero automatically — do NOT use 2-arg `nullif(...)`.)*
  - Pivot table: `<data-table source="qtr" group-by="region" pivot="quarter" value="revenue" fmt="currency" title="Quarterly Pivot"/>` (or `<tabs default-tab="hierarchy"><tab id="hierarchy" label="Hierarchy">...</tab><tab id="pivot" label="Quarterly Pivot">...</tab></tabs>`).
- **Narrative `<md>` & conditional `<if>`:**
  - `<md>` supports live formatted pipes `{{headline.total_revenue | currency_compact}}`, `{{headline.gross_margin | percent_ratio}}`, `{{headline.won_deals | integer}}` (pipes: `currency`, `currency_whole`, `currency_compact`, `percent`, `percent_ratio`, `integer`, `number`, `compact`, `decimal:2`, `date`, `raw`).
  - `<if source="summary" when="net_impact < 0"><alert type="warning" title="...">...</alert></if>` evaluates `col op number` (`>=`, `<=`, `!=`, `==`, `>`, `<`) directly on the first row of `source` — no separate empty-row query needed.

### 5. Sandboxed Python, File Uploads & Write-Back Actions (`<query type="python">`)
- Declare `uses="p1,p2"` for filters read via `params` (including `type="toggle"` booleans and `type="file"` uploads) and `inputs="q1"` for upstream SQL/Python queries read via `load_df("q1")`.
- SDK imports: `from dot import app_dir, params, load_df, load_file_df, save_df, save_figure, set_message`.
- **File uploads:** `<filter name="overrides_csv" type="file" accept=".csv" label="Overrides CSV"/>` → `overrides = load_file_df("overrides_csv")` (returns an empty `pd.DataFrame()` when no file is uploaded).
- **Toggles:** `<filter name="volume_cap" type="toggle" default="true" label="Volume Cap"/>` → `bool(params.get("volume_cap", True))`.
- **Action buttons & workspace files:** `<query name="log_scenario" type="python" trigger="action" inputs="summary" uses="segment,price_change">` + `<button action="log_scenario">Log Scenario</button>`. Because Python workers run in an isolated temp cwd, always resolve workspace paths via `app_dir() / "scenario_log.json"` and call `set_message("Logged scenario.")`. Test actions via `dot-app run app.app --query log_scenario`.
- Always handle empty DataFrames and call `save_df(df)`, `save_figure(fig)`, or `set_message(msg)`:

```html
<filter name="starting_arr" type="slider" min="500" max="5000" step="100" default="1500" label="Starting ARR ($k)"/>
<filter name="growth" type="slider" min="0" max="20" step="0.5" default="8" label="Monthly Growth (%)"/>
<filter name="horizon" type="segmented" options="12,24,36" default="24" label="Horizon (mo)"/>

<query name="projection" type="python" uses="starting_arr,growth,horizon">
import pandas as pd
from dot import params, save_df

arr = float(params.get("starting_arr", 1500)) * 1000.0
g = float(params.get("growth", 8.0)) / 100.0
months = int(params.get("horizon", 24))
rows = [{"month": f"M{m:02d}", "arr": round(arr * ((1 + g) ** m), 2)} for m in range(1, months + 1)]
save_df(pd.DataFrame(rows))
</query>

<query name="fan_chart" type="python" inputs="projection">
import plotly.graph_objects as go
from dot import load_df, save_figure

df = load_df("projection")
fig = go.Figure()
if not df.empty:
    fig.add_trace(go.Scatter(x=df["month"], y=df["arr"], mode="lines+markers", name="Projected ARR"))
fig.update_layout(margin=dict(l=40, r=20, t=20, b=40), hovermode="x unified")
save_figure(fig)
</query>
```

### 6. Layout & Theme
- `<theme preset="editorial|executive|vivid|stark|mono"/>` (or overrides `color="#245A8D" base="stone" space="3" radius="0.5" card-style="bordered"`).
- `<grid cols="2">` (any card takes `span="2"`), `<row>`, `<tabs>` / `<tab>`, `<if source="q" when="count > 0">`, `<alert type="info|warning|success|error">`, `<button action="q">`.
- Standard Tailwind 3 utilities work directly on HTML elements.

---

## Topic References (Read Only When Needed)
- [`charts.md`](./charts.md) — Annotations (`<ref-line>`, `<ref-band>`), facets, confidence intervals, gauges, waterfall/funnel/scatter.
- [`tables.md`](./tables.md) — Advanced formulas (`total()`, `parent()`, `rank()`), progress bars, conditional tones, links.
- [`controls.md`](./controls.md) — `<section scope="filters">`, `type="tree"`, `relative-date` presets, `click-filter` details.
- [`malloy.md`](./malloy.md) — `<query type="malloy">`, `malloy-config.json`, Malloy `$param` idioms.
- [`python-and-interactive.md`](./python-and-interactive.md) — `<filter type="file">`, `load_file_df()`, `trigger="action"`, `set_message()`.
- [`scripts.md`](./scripts.md) — Custom `<script>`, `dot.data()`, `dot.tooltip()`, `dot.query()`, `dot.store`.
