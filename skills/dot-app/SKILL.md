---
name: dot-app
description: Author and validate standalone, zero-LLM .app interactive data apps (literal SQL, Malloy semantic models, Python transforms & Plotly figures, native charts, hierarchical/pivot tables, KPI sparklines, filters, and actions) for local or self-hosted dot-apps deployments.
---

# Dot Apps (`.app`) Authoring Skill

Build interactive BI dashboards, data apps, what-if simulators, and analytical tools as single `.app` HTML files executed locally or self-hosted with `dot-apps` — **zero LLM tokens required**.

## Quickstart & Local Workflow

```bash
# Try the built-in 6-app showcase gallery immediately (no clone needed)
dot-app hello
dot-app examples [slug] --dir ./my-workspace

# Migrate legacy Dot Cloud <chart request="..."> apps to declarative zero-LLM charts
dot-app migrate ./my-workspace/legacy.app --dry-run
dot-app migrate ./my-workspace/legacy.app --write --artifacts-dir ./artifacts

# Install this skill into any project for Claude Code, Codex, Cursor, or Antigravity
dot-app skills ./my-workspace

# Scaffold a starter workspace (sql | malloy | python; --with-skill adds .agents/skills/dot-app; --ci adds GitHub Actions)
dot-app init ./my-workspace --template sql --with-skill
dot-app init ci ./my-workspace

# Check Python, Node/malloy-engine, connections.yaml, malloy-config.json & secrets
dot-app doctor ./my-workspace

# Start local dev server with instant hot-reload on .app, .malloy, .sql, .py, and data edits
dot-app dev ./my-workspace --open

# Execute an app or a single query from the terminal (browserless agent loop)
dot-app run ./my-workspace/sales.app --rows 5
dot-app run ./my-workspace/sales.app --query monthly_revenue --filter region=EMEA --json

# Validate syntax, bindings, SQL/Malloy schemas, lockfiles & Python AST
# --execute runs the DAG and flags missing columns (with fuzzy suggestions), empty queries & all-NULL series
dot-app validate ./my-workspace
dot-app validate --execute ./my-workspace
dot-app validate --dot-cloud ./my-workspace   # lint portability for Dot Cloud

# Day-2 maintenance: trace column/measure impact across apps & search across a workspace
dot-app impact revenue ./my-workspace
dot-app search margin ./my-workspace

# Inspect, re-bless, or eject .app.lock files (Dot Cloud ↔ self-hosted bridge)
dot-app lock status ./my-workspace
dot-app lock bless ./my-workspace/report.app --sync-request
dot-app lock eject ./my-workspace/report.app --remove-lock

# Export a self-contained offline HTML report, JSON snapshot, or headless PDF
dot-app export ./my-workspace/sales.app -o report.html --filter region=EMEA
dot-app export ./my-workspace/sales.app -o report.pdf --filter region=EMEA

# Serve in production
dot-app serve ./my-workspace --host 0.0.0.0 --port 8501 --python-env PUBLIC_API_BASE
```

### Project Layout

Keep `connections.yaml`, `models/`, and `.app` files inside the served root so relative paths stay self-contained when running `dot-app dev .` or `dot-app validate .`:

```text
my-workspace/
├── connections.yaml          # Warehouse & DuckDB connections for raw-sql & malloy queries
├── data/
│   └── sales.duckdb          # Local DuckDB database (optional)
├── models/
│   ├── malloy-config.json    # Connection config for .malloy semantic models
│   └── sales.malloy          # Shared Malloy sources, joins, dimensions & measures
├── sales.app                 # Declarative dashboard (SQL / Malloy / Python)
└── what_if.app               # Interactive Python simulator + Plotly charts
```

> If you organize `.app` files inside an `apps/` subdirectory with a sibling `models/` directory, `../models/sales.malloy` also works when `connections.yaml` sets `model_dir: models` or you run `dot-app dev .` / `dot-app validate .` from the workspace root.

### `connections.yaml`

Configure SQL connections for `<query type="raw-sql">` (supports `${ENV_VAR}` interpolation):

```yaml
connections:
  warehouse:
    type: duckdb
    path: ./data/sales.duckdb
    read_only: true
    default: true

  pg_prod:
    type: postgres
    dsn: ${DATABASE_URL}

  bq_analytics:
    type: bigquery
    project: my-gcp-project
    credentials_path: ${GOOGLE_APPLICATION_CREDENTIALS}

  sf_prod:
    type: snowflake
    account: ${SNOWFLAKE_ACCOUNT}
    user: ${SNOWFLAKE_USER}
    password: ${SNOWFLAKE_PASSWORD}
    warehouse: ANALYTICS_WH
    database: PROD
    schema: PUBLIC

  ch_events:
    type: clickhouse
    host: ${CLICKHOUSE_HOST}
    port: 8443
    user: ${CLICKHOUSE_USER}
    password: ${CLICKHOUSE_PASSWORD}
    database: events
```

Set a file-level default connection in `<head>` with `<meta name="connection" content="warehouse"/>` (and default Malloy model with `<meta name="model" content="models/sales.malloy"/>`).

---

## Choose Capabilities by the Business Question

Start with the smallest native composition that answers the question. Standard interactions (tooltips, legend toggling, zoom, sorting, table search, CSV/clipboard export) are built in — no `<script>` needed.

| What the reader wants to know | Building blocks | Reference |
|---|---|---|
| Where do we stand, vs last period or a goal? | `<kpis>` / `<kpi>` with `spark-source`, `spark-compare`, `delta-col`, `target` | below & `charts.md` |
| What changed, and what drove it? | `<chart>` bar, grouped/stacked/100%, combo, waterfall | `charts.md` |
| How does it move over time? Observed vs forecast? | `<chart>` line/area, `dash-series`, `interval="band\|error"`, `<ref-line>`, `<ref-band>` | `charts.md` |
| How does a portfolio fit together? | `<chart type="treemap">` or `<chart type="pie" donut="true">` | `charts.md` |
| Which cohorts retain users? Where are concentrations? | `<chart type="heatmap">` or pivoted `<data-table color-by="scale">` | `charts.md` & `tables.md` |
| How do measures relate across many rows? | `<chart type="scatter\|bubble">` with `density="auto\|bins"`, `facet=` | `charts.md` |
| Which exact rows, grouped hierarchies, or pivots? | `<data-table>` with `group-by`, `pivot`, `<column formula=...>` | `tables.md` |
| Governed metrics & reusable joins? | `<query type="malloy" model="...">` | `malloy.md` |
| What-if sliders, CSV uploads, ML/forecasting, custom Plotly, actions? | `<query type="python">`, `<chart type="plotly">`, `<filter type="file">`, `<button action="...">` | `python-and-interactive.md` |
| Client-side display switches, filter sections, tree filters? | `scope="view"`, `view-*`, `<control for>`, `<section scope="filters">`, `type="tree"` | `controls.md` |
| Rich hover previews, multi-step chart drills, bespoke JS visuals? | `dot.tooltip()`, `dot.query()`, `dot.onData()`, `dot.store` | `scripts.md` |

---

## Complete Example App

```html
<!doctype html>
<html lang="en">
<head>
  <title>Orders Overview</title>
  <meta name="connection" content="warehouse"/>
  <theme color="#C94A1F" base="stone" space="3" radius="0.5" font="Inter"/>

  <filter name="period" type="relative-date" default="this_year" label="Period"/>
  <filter name="statuses" type="multi-select" table="orders" column="status"
          label="Statuses" placeholder="All statuses"/>

  <query name="totals" type="raw-sql">
    SELECT
      COUNT(*) AS order_count,
      SUM(revenue) AS revenue,
      AVG(revenue) AS avg_order_value,
      (SUM(revenue) - SUM(cost)) / NULLIF(SUM(revenue), 0) AS gross_margin_pct
    FROM orders
    WHERE ($period IS NULL OR created_at >= $period)
      AND ($period_end IS NULL OR created_at < $period_end)
      AND ($statuses IS NULL OR status IN $statuses)
  </query>

  <!-- One monthly query feeds every KPI sparkline. -->
  <query name="monthly" type="raw-sql">
    SELECT
      DATE_TRUNC('month', created_at)::DATE AS month,
      COUNT(*) AS order_count,
      SUM(revenue) AS revenue,
      AVG(revenue) AS avg_order_value,
      (SUM(revenue) - SUM(cost)) / NULLIF(SUM(revenue), 0) AS gross_margin_pct
    FROM orders
    WHERE ($period IS NULL OR created_at >= $period)
      AND ($period_end IS NULL OR created_at < $period_end)
      AND ($statuses IS NULL OR status IN $statuses)
    GROUP BY 1
    ORDER BY 1
  </query>

  <query name="by_category" type="raw-sql">
    SELECT
      DATE_TRUNC('month', created_at)::DATE AS month,
      category,
      SUM(revenue) AS revenue
    FROM orders
    WHERE ($period IS NULL OR created_at >= $period)
      AND ($period_end IS NULL OR created_at < $period_end)
      AND ($statuses IS NULL OR status IN $statuses)
    GROUP BY 1, 2
    ORDER BY 1, 2
  </query>

  <query name="top_customers" type="raw-sql">
    SELECT customer_name, SUM(revenue) AS revenue
    FROM orders
    WHERE ($period IS NULL OR created_at >= $period)
      AND ($period_end IS NULL OR created_at < $period_end)
      AND ($statuses IS NULL OR status IN $statuses)
    GROUP BY 1
    ORDER BY revenue DESC
    LIMIT 10
  </query>

  <query name="recent_orders" type="raw-sql">
    SELECT
      CAST(created_at AS DATE) AS order_date,
      order_id,
      customer_name,
      status,
      ROUND(revenue) AS revenue
    FROM orders
    WHERE ($period IS NULL OR created_at >= $period)
      AND ($period_end IS NULL OR created_at < $period_end)
      AND ($statuses IS NULL OR status IN $statuses)
    ORDER BY created_at DESC
    LIMIT 200
  </query>
</head>
<body class="space-y-4 p-4">
  <header class="space-y-1">
    <h1 class="text-2xl font-semibold">Orders</h1>
    <p class="text-sm text-gray-500">Gross revenue, before refunds.</p>
  </header>

  <filter-bar/>

  <kpis source="totals">
    <kpi col="order_count" title="Orders" fmt="integer"
         spark-source="monthly" spark-x="month" spark-y="order_count"/>
    <kpi col="revenue" title="Revenue" fmt="currency" currency="USD"
         spark-source="monthly" spark-x="month" spark-y="revenue"/>
    <kpi col="avg_order_value" title="Avg order" fmt="currency" currency="USD"
         spark-source="monthly" spark-x="month" spark-y="avg_order_value"/>
    <kpi col="gross_margin_pct" title="Margin" fmt="percent-ratio"
         spark-source="monthly" spark-x="month" spark-y="gross_margin_pct"/>
  </kpis>

  <grid cols="2">
    <chart source="by_category" type="bar" x="month" y="revenue" series="category"
           mode="stacked" title="Revenue by category" fmt="currency" currency="USD"/>
    <chart source="top_customers" type="bar-h" x="customer_name" y="revenue"
           sort="desc" title="Top customers" fmt="currency" currency="USD"/>
  </grid>

  <data-table source="recent_orders" title="Recent orders" subtitle="Latest 200 in the period"/>
</body>
</html>
```

---

## File Structure

An `.app` file is standard HTML with declarative tags:

1. **`<head>` — declarations**:
   - `<title>`: App title shown in navigation and browser tab.
   - `<meta name="connection" content="...">`: Default SQL connection from `connections.yaml`.
   - `<meta name="model" content="...">`: Default `.malloy` file path (relative to the `.app` file).
   - `<meta name="auto-cross-filter" content="false">`: Optional opt-out from dropdown cross-filtering.
   - `<theme>`: Visual theme (`preset="editorial|executive|vivid|stark|mono"`, plus overrides `color`, `base`, `space`, `style`, `radius`, `font`, `card-style`, `title-size`).
   - `<filter>`: App-wide filter or view control declarations.
   - `<query>`: Data queries (`raw-sql`, `malloy`, `python`, `data`). Supports reusable external files via `src="queries/revenue.sql"` (or `.py` / `.malloy`), hot-reloaded automatically.
   - `<style>`, `<link rel="stylesheet">`, `<script src>`: Custom CSS and libraries.
2. **`<body>` — layout**:
   - Built-in primitives: `<filter-bar/>`, `<control for="..."/>`, `<kpis>` / `<kpi>`, `<chart>` (supports zero-JS `click-filter="region"` or `click-filter="region:col"`), `<data-table>` (also supports `click-filter`), `<md>` / `<markdown>` (narrative prose with live `{{query.col | currency}}` formatted citations), `<grid>`, `<row>`, `<tabs>` / `<tab>`, `<section scope="filters">`, `<if>`, `<alert>`, `<button action="...">`.
   - Inline citations support format pipes: `{{q.rev | currency}}`, `currency_whole`, `currency_compact`, `percent`, `percent_ratio`, `integer`, `number`, `compact`, `decimal:2`, `date`, `raw`.
   - Standard HTML + Tailwind 3 utilities + `<style>` + `<script>`.
   - Author CSS is scoped to the app; use theme tokens with `hsl(...)`, e.g. `hsl(var(--primary))`, `hsl(var(--card))`, `hsl(var(--foreground))`.

---

## `<query>`: Executable Data Layer

In standalone `dot-apps`, every query is **deterministic and literal** — no LLM compiles prose.

| `type=` | Body | Key attributes | When to use |
|---|---|---|---|
| `raw-sql` | Literal SQL | `connection` (or `<meta name="connection">`) | Direct DuckDB, Postgres, BigQuery, Snowflake, ClickHouse queries |
| `malloy` | Literal Malloy (`run: ...`) | `model` (or `<meta name="model">`), optional `source` | Governed metrics, joins, and nested queries via `.malloy` semantic models (`malloy.md`) |
| `python` | Python 3 script | `inputs="q1,q2"`, `uses="p1,p2"`, optional `trigger="action"` | DataFrame transforms, forecasting, CSV upload parsing, Plotly figures, write-back actions (`python-and-interactive.md`) |
| `data` | Inline JSON array | *(none)* | Small static lookups (targets, label maps, milestones, fixtures) |

Common `<query>` attributes:
- `name` *(required)*: Unique identifier referenced by `source=` on cards and `inputs=` on Python queries.
- `on-demand="true"`: Skips initial load; runs only when invoked via `dot.query(...)` or `<button action="...">`.
- `trigger="action"`: Implies `on-demand="true"`; executes only when explicitly triggered by `<button action="name">` (call `set_message(...)` in Python to show a confirmation toast).
- `uses` / `skips`: Explicitly declare which `<filter>` parameters a Python query reads (`uses="growth_rate,horizon"`).

### Literal SQL Parameter Idioms (Contract A)

In `type="raw-sql"`, **wire every filter explicitly** with `$name` using NULL-guard predicates so unset filters return all rows safely. Every `$name` is bound safely by the parameter engine (never raw string interpolation):

| Filter `type` | Required SQL idiom |
|---|---|
| `select`, `segmented`, `toggle` | `($p IS NULL OR col = $p)` |
| `multi-select`, `searchable-multi-select`, `pills` | `($p IS NULL OR col IN $p)` |
| `number`, `slider`, `date` | `($p IS NULL OR col >= $p)` |
| `date-range`, `relative-date` | `($p IS NULL OR col >= $p) AND ($p_end IS NULL OR col < $p_end)` |
| `text` | `($p IS NULL OR col ILIKE '%' \|\| $p \|\| '%')` |
| `identifier` | `$[p]` in `SELECT` / `GROUP BY` (validated identifier; requires `default=`) |
| `tree` | `WHERE $p` (expands to full predicate or `TRUE` when unset) |

Always filter on the raw date/timestamp column **before** `GROUP BY` (never filter on a `DATE_TRUNC` bucket).

### Inline Static Data (`type="data"`)

```html
<query name="quarterly_targets" type="data">
[
  {"quarter": "2026-Q1", "target": 1200000},
  {"quarter": "2026-Q2", "target": 1450000}
]
</query>
```

---

## `<kpis>` and `<kpi>`: Metric Strips & Sparklines

Bind `<kpis source="query_name">` to a single-row query; each `<kpi>` reads one column.

| Attribute | Purpose |
|---|---|
| `col`, `title` | Column name from `source`; tile heading |
| `size` | `mini` for dense 5–8 tile strips; default suits 2–4 per row |
| `fmt` | `integer`, `currency`, `percent`, `percent-ratio`, `percent-unit`, `decimal` |
| `currency` | `USD` (default), `EUR`, `GBP` (for other currencies use `fmt="decimal"` + currency in title/subtitle) |
| `value-color` | `default`, `primary`, or `muted` |
| `delta-col`, `delta-fmt`, `delta-label` | Change readout (`↑ 6.2% vs last month`); `delta-color="semantic\|inverse"` |
| `spark-source`, `spark-x`, `spark-y` | Trend line from a time-series query; `spark-label` names it in hover |
| `spark-compare`, `spark-compare-label` | Dotted comparison series on the same `spark-source` query |
| `target`, `target-label` | Numeric goal or column name; draws a target line on the sparkline or a progress track |
| `share-of`, `share-label` | Denominator column on the same row (`34% of total`) |

Best practices:
- Prefer explicit `fmt="percent-ratio"` (for `0.25` → `25%`) or `fmt="percent-unit"` (for `25` → `25%`).
- Share **one** period query across all sparklines at the same grain so the database executes one query instead of N.
- Keep `spark-x` raw ISO dates/timestamps (`2026-01-01`, `2026-01`, `2026-Q1`), never formatted strings like `"Jan 2026"`.
- Never zero-fill missing periods; let gaps render honestly.
- Anchor the KPI headline to its sparkline (latest point, cumulative sum, or series mean) and keep a strip uniform (all sparked or none).
- Never duplicate a KPI sparkline's exact series as a standalone chart below it.

---

## Layout & Utility Primitives

- **`<filter-bar/>`**: Renders file-level filters (or a subset via `filters="a,b"`). Add `sticky` to pin on scroll, or `orientation="vertical"` for a sidebar.
- **`<control for="name"/>`**: Places a single declared filter anywhere in the body (`controls.md`).
- **`<grid cols="1..6">`**: Responsive grid (default 2). Any card accepts `span="2"` inside a grid.
- **`<row>`**: Wrapping flex row.
- **`<tabs default-tab="overview" lazy>`** + **`<tab id="overview" label="Overview">`**: Tabbed views.
- **`<section id="sales" scope="filters">`**: Independent filter scope (`controls.md`).
- **`<if source="q" when="count > 0">…</if>`**: Conditional block (`>`, `<`, `>=`, `<=`, `==`, `!=` on first row).
- **`<alert type="info|warning|success|error" title="...">…</alert>`**: Callout banner.
- **`<button action="query_name">Run</button>`**: Triggers a `trigger="action"` query (`python-and-interactive.md`).
- **Text interpolation**: `{{query.column}}` in body HTML renders the first-row value and updates live on filter changes (not valid inside `<script>` or `<style>`).

---

## `<theme>`: Visual Style

```html
<theme color="#0EA5E9" base="slate" space="3" radius="0.5" font="Inter" card-style="filled" title-size="sm"/>
```

| Attribute | Values | Default |
|---|---|---|
| `color` | Hex primary (e.g. `#E8960A`, `#0EA5E9`, `#22C55E`, `#8B5CF6`, `#F43F5E`, `#14B8A6`) | `#E8960A` |
| `base` | `stone`, `neutral`, `zinc`, `slate`, `gray` | `stone` |
| `space` | `1` (compact) to `5` (airy) | `3` |
| `style` | Legacy named spacing preset (`Nova`, `Vega`, `Maia`, `Lyra`, `Mira`); prefer `space="1..5"` on new apps | *(none)* |
| `radius` | `0` to `1.0` (rem) | `0.5` |
| `font` | `Inter`, `IBM Plex Serif`, `IBM Plex Mono` | `Inter` |
| `card-style` | `filled`, `bordered`, `transparent` | `filled` |
| `title-size` | `sm`, `md`, `lg` | `sm` |

Card attributes shared by `<kpi>`, `<chart>`, and `<data-table>`: `title`, `subtitle`, `color` (opt-in tint), `panes`, `span`.

---

## Validation Checklist

Before finishing any `.app` file, run:

```bash
dot-app validate ./apps/my_dashboard.app
```

Verify:
1. Every `<filter>` is rendered in a `<filter-bar/>` or `<control for="..."/>` (unless driven solely via `dot.query()` overrides).
2. Every data filter is wired into every `raw-sql` (`$name`) or `malloy` (`($name is null or col ? $name)`) query it promises to control.
3. Every chart has explicit `type`, `x`, `y` (or `path`, `value`, `col`) bindings matching exact query column aliases — or `type="plotly"` pointing to a Python `save_figure(...)` query.
4. Every Python query handles empty input DataFrames (`if df.empty: ...`).
5. Every percent format uses explicit `percent-ratio` or `percent-unit`.

---

## Topic References

Read the relevant reference before authoring specialized features:
- [`charts.md`](./charts.md) — 13+ native chart families, annotations, confidence intervals, facets, `view-*` bindings, gauges, and `type="plotly"`.
- [`tables.md`](./tables.md) — Flat tables, `group-by` hierarchies, `pivot` matrices, formulas (`total()`, `parent()`, `rank()`), links, status tones, and styling tokens.
- [`controls.md`](./controls.md) — Data filters, `scope="view"` controls, `view-*` bindings on native charts & tables, `<control for>`, `<section scope="filters">`, and `type="tree"`.
- [`malloy.md`](./malloy.md) — Literal `<query type="malloy">`, `malloy-config.json`, Malloy `$param` idioms, relative dates, and dropdown options from Malloy sources.
- [`python-and-interactive.md`](./python-and-interactive.md) — `<query type="python">`, `from dot import params, viewer, load_df, save_df, save_figure, load_file, load_file_df, set_message`, `<chart type="plotly">`, `<filter type="file">`, and `<button action="...">`.
- [`scripts.md`](./scripts.md) — `<script>` blocks, `dot.data()`, `dot.onData()`, `dot.tooltip()` hover previews & nested drills, `dot.set()`/`dot.onChange()`, and `dot.store`.
