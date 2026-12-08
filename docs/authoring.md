# Authoring `.app` Files

An `.app` file is a single, Git-diffable HTML document that combines live **SQL**, shared **Malloy** semantic models, and interactive **Python** (`pandas`, `pyarrow`, `plotly`) with native BI components — executed with **zero LLM tokens**.

- `<head>` declares metadata, theme, filters, and executable queries.
- `<body>` declares layout, narrative prose, KPIs, native charts, hierarchical/pivot tables, and action buttons.

---

## File Anatomy

```html
<!doctype html>
<html lang="en">
<head>
  <title>Revenue Pulse</title>
  <meta name="category" content="BI &amp; Semantic" />
  <meta name="description" content="Monthly revenue, margin, and regional breakdown." />
  <meta name="connection" content="warehouse" />
  <meta name="refresh" content="5m" />
  <theme preset="executive" />

  <filter name="region" type="multi-select" label="Region" table="orders" column="region" />
  <filter name="basis" type="segmented" scope="view" label="Basis" options="Raw,Rebase 100,% change" default="Raw" />

  <query name="headline" type="raw-sql" src="queries/headline.sql" />
  <query name="monthly" type="raw-sql">
    SELECT DATE_TRUNC('month', order_date)::DATE AS month, region, SUM(revenue) AS revenue
    FROM orders
    WHERE ($region IS NULL OR region IN $region)
    GROUP BY 1, 2 ORDER BY 1
  </query>
</head>
<body class="space-y-4 p-4">
  <filter-bar sticky />
  <md>Revenue reached **{{headline.total_revenue | currency_compact}}** ({{headline.gross_margin | percent_ratio}} margin).</md>
  <kpis source="headline">
    <kpi col="total_revenue" title="Revenue" fmt="currency" currency="USD" />
  </kpis>
  <chart source="monthly" type="area" x="month" y="revenue" series="region" stacked="true"
         click-filter="region" view-normalize="basis" fmt="currency" currency="USD" />
</body>
</html>
```

### `<head>` Metadata Tags

| Tag | Purpose |
| --- | --- |
| `<title>` | App title shown in navigation, gallery cards, and browser tab. |
| `<meta name="connection" content="warehouse"/>` | Default SQL connection from `connections.yaml` for `type="raw-sql"` queries. |
| `<meta name="model" content="malloy/sales.malloy"/>` | Default `.malloy` file path (relative to the `.app` file) for `type="malloy"` queries. |
| `<meta name="category" content="..."/>` | Optional category badge shown in the workspace gallery. |
| `<meta name="description" content="..."/>` | One-line summary shown on gallery cards. |
| `<meta name="refresh" content="5m"/>` | Default cache/freshness cadence (e.g. `5m`, `1h`). |
| `<meta name="auto-cross-filter" content="false"/>` | Opt out of automatic cross-filtering between dropdown options. |

---

## One-Line Themes (`<theme preset>`)

Style an app in one line with `<theme preset="..."/>`, and override any individual attribute as needed:

```html
<theme preset="executive" />
<theme preset="editorial" color="#C94A1F" radius="0.75" />
```

| Preset | `color` | `base` | `space` | `radius` | `font` | `card-style` |
| --- | --- | --- | --- | --- | --- | --- |
| `editorial` | `#0F766E` | `stone` | `3` | `0.5` | `Inter` | `outline` |
| `executive` | `#1D4ED8` | `slate` | `4` | `0.5` | `IBM Plex Sans` | `elevated` |
| `vivid` | `#7C3AED` | `zinc` | `3` | `0.75` | `Inter` | `outline` |
| `stark` | `#111827` | `neutral` | `2` | `0.25` | `Inter` | `flat` |
| `mono` | `#059669` | `zinc` | `2` | `0.25` | `JetBrains Mono` | `outline` |

Explicit attributes on `<theme>` (`color`, `base`, `space`, `style`, `radius`, `font`, `card-style`, `title-size`) override the preset defaults. Author `<style>` CSS is scoped to the app and can reference theme tokens via `hsl(var(--primary))`, `hsl(var(--card))`, and `hsl(var(--foreground))`.

---

## Shared Workspace Defaults (`_defaults.app`)

Drop a `_defaults.app` file into your workspace root (or any subfolder) to define shared `<theme>`, `<meta>` connection/model defaults, and common `<filter>` declarations once across a suite of dashboards:

```html
<!-- apps/_defaults.app -->
<!doctype html>
<html>
<head>
  <meta name="connection" content="warehouse" />
  <theme preset="executive" color="#0F766E" />
  <filter name="region" type="multi-select" label="Region" table="orders" column="region" />
  <filter name="period" type="relative-date" label="Period" default="this_year" />
</head>
</html>
```

How inheritance works:
- Every `.app` file in the same directory or nested subdirectories inherits `_defaults.app` declarations automatically (closest ancestor wins when nested `_defaults.app` files exist).
- Any `<theme>` attribute, `<meta>` tag, or `<filter name="...">` declared in an individual `.app` overrides the inherited default cleanly.
- `_defaults.app` is treated as a shared workspace partial and is automatically excluded from the sidebar navigation and gallery home page.

---

## Executable Queries & Reusable `src=` Files

Every `<query>` in standalone Dot Apps is deterministic and literal:

| `type=` | Body | Key attributes | Use case |
| --- | --- | --- | --- |
| `raw-sql` | Literal SQL | `connection`, `src` | DuckDB, Postgres, BigQuery, Snowflake, ClickHouse |
| `malloy` | Literal Malloy (`run: ...`) | `model`, `source`, `src` | Governed metrics, joins, and nested queries via `.malloy` |
| `python` | Python 3 script | `inputs`, `uses`, `trigger`, `src` | Transforms, simulations, CSV uploads, Plotly figures, actions |
| `data` | Inline JSON array | *(none)* | Static targets, milestones, label maps, or fixtures |

### External Query Files (`<query src>`)

Keep reusable SQL, Malloy, or Python logic in standalone files and reference them with `src=`:

```html
<query name="cohort_matrix" type="raw-sql" connection="warehouse" src="queries/segment_quarter_matrix.sql" />
<query name="readiness" type="python" inputs="milestones" uses="risk_weight" src="scripts/readiness_score.py" />
<query name="sales_pulse" type="malloy" model="malloy/sales.malloy" src="queries/sales_pulse.malloy" />
```

- External `src=` files are hot-reloaded automatically by `dot-app dev` and traced by `dot-app validate`, `dot-app impact`, and `dot-app search`.
- Paths resolve relative to the `.app` file (or workspace root) and are confined within the workspace boundary.

### Safe SQL Parameter Binding

Bind `<filter>` values in `raw-sql` using `$name` with NULL guards so unset filters return all rows safely (never string-interpolated):

| Filter `type` | Recommended SQL idiom |
| --- | --- |
| `select`, `segmented`, `toggle` | `($p IS NULL OR col = $p)` |
| `multi-select`, `searchable-multi-select`, `pills` | `($p IS NULL OR col IN $p)` |
| `number`, `slider`, `date` | `($p IS NULL OR col >= $p)` |
| `date-range`, `relative-date` | `($p IS NULL OR col >= $p) AND ($p_end IS NULL OR col < $p_end)` |
| `text` | `($p IS NULL OR col ILIKE '%' \|\| $p \|\| '%')` |
| `identifier` | `$[p]` in `SELECT` / `GROUP BY` (validated identifier; requires `default=`) |
| `tree` | `WHERE $p` (expands to predicate or `TRUE` when unset) |

---

## Narrative Markdown & Formatted Citations (`<md>`)

Write Evidence-style executive briefs and analytical memos inside `<md>` (or `<markdown>`) with live `{{query.column | format}}` citations:

```html
<md>
## Executive Summary

Booked revenue reached **{{headline.total_revenue | currency_compact}}** across
**{{headline.won_deals | integer}}** closed-won deals at a
**{{headline.gross_margin | percent_ratio}}** gross margin.
</md>
```

- **Live updates & lineage:** Citations update live whenever filters change, and clicking a rendered citation opens its query lineage modal showing the source query and underlying value.
- **Built-in format pipes:** `currency`, `currency_whole`, `currency_compact`, `percent`, `percent_ratio`, `integer`, `number`, `compact`, `decimal:2`, `date`, `raw`.

---

## Zero-JS Cross-Filtering (`click-filter`) & View Controls

### Cross-Filtering with `click-filter`

Add `click-filter` to any `<chart>` or `<data-table>` to filter the entire app on click without writing JavaScript:

```html
<!-- Uses the chart's x-axis or table's matching column to set the `region` filter -->
<chart source="cohort_matrix" type="heatmap" x="quarter" y="segment" value="margin_pct" click-filter="segment" />

<!-- Explicitly map a specific column (`product_line`) to a filter (`product`) -->
<data-table source="products" click-filter="product:product_line" />
```

Clicking the active value again clears the filter.

### Zero-Rerun Client-Side View Controls (`scope="view"`)

Declare `<filter scope="view">` controls and bind them to native charts (`view-scale`, `view-window`, `view-normalize`, `view-smooth`, `view-series`) so viewers can toggle `Raw / Rebase 100 / % change`, smoothing, or log/linear scale instantaneously in the browser with zero server roundtrips.

---

## Interactive Python API (`<query type="python">`)

Inside `<query type="python">`, import helpers from `dot`:

```python
from dot import (
    params,         # dict[str, Any] of typed active filter values
    viewer,         # {"email", "groups", "attributes"} when auth/RLS is active, else {}
    load_df,        # load_df("upstream_query") -> pandas.DataFrame
    save_df,        # save_df(df) publishes a DataFrame (or list[dict]) for cards & downstream queries
    save_figure,    # save_figure(fig) publishes a Plotly Figure for <chart type="plotly">
    load_file,      # load_file("upload_filter") -> pathlib.Path | None
    load_file_df,   # load_file_df("upload_filter") -> pandas.DataFrame (CSV/Parquet/JSON/Excel)
    set_message,    # set_message("Saved!") displays a confirmation toast (for trigger="action")
)
```

Key attributes on `<query type="python">`:
- `inputs="q1,q2"` — declares upstream SQL, Malloy, or Python queries to execute first in the DAG.
- `uses="p1,p2"` — declares which `<filter>` parameters trigger re-execution when changed.
- `trigger="action"` — skips initial load and executes only when a viewer clicks `<button action="query_name">`. Pair with `set_message(...)` for toast feedback.

Always guard against empty upstream results (`if df.empty: ...`) so filtered zero-row states render cleanly.

---

## Quiet Source & SQL Inspection in the UI

Dot Apps keeps the dashboard canvas uncluttered by design — no heavy chrome or permanent debug drawers compete with your data:

- **Title-menu inspection:** Click the quiet app title menu in the top bar to inspect the underlying `.app` source code and, for SQL or lockfile-backed apps, the compiled SQL on demand (omitted for Python-only or inline-data apps), then close it right back to the clean canvas.
- **Dev error overlay (`Copy error for AI`):** In `dot-app dev`, syntax or query errors appear in an inline line-number overlay with a one-click **Copy error for AI** button formatted with the exact file path, line number, query, and traceback.

---

## Native Components, IDE & Agent Tooling

- **Charts (`<chart>`):** 13+ native SVG/Vue chart types (`bar`, `bar-h`, `stacked-bar`, `stacked-bar-100`, `line`, `area`, `combo`, `pie`, `heatmap`, `scatter`, `bubble`, `waterfall`, `treemap`, `gauge`) plus `<chart type="plotly">`. See [skills/dot-app/charts.md](../skills/dot-app/charts.md).
- **Tables (`<data-table>`):** Flat tables, `group-by` hierarchies, `pivot` matrices, formulas (`total()`, `parent()`, `rank()`), inline bars, links, and status tones. See [skills/dot-app/tables.md](../skills/dot-app/tables.md).
- **Controls & Scripts:** Tree filters, scoped `<section scope="filters">`, `<tabs>`, `<if>`, `<alert>`, and client-side `dot.tooltip()` / `dot.query()` / `dot.store`. See [skills/dot-app/controls.md](../skills/dot-app/controls.md) and [skills/dot-app/scripts.md](../skills/dot-app/scripts.md).
- **Malloy & Python Deep Dives:** [skills/dot-app/malloy.md](../skills/dot-app/malloy.md) and [skills/dot-app/python-and-interactive.md](../skills/dot-app/python-and-interactive.md).
- **Coding-Agent Skill:** Run `dot-app skills` (or point your agent at [skills/dot-app/SKILL.md](../skills/dot-app/SKILL.md)).
- **VS Code / Cursor Extension:** Install from [vscode-extension/](../vscode-extension/) for `.app` syntax highlighting (embedded SQL, Malloy, Python, JSON, CSS, JS) and snippets.

---

**Next:** [CLI Reference](cli.md) · [Configuration & Security](configuration.md) · [Deployment & Embedding](deployment.md) · [Back to README](../README.md)
