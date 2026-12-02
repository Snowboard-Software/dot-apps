# Malloy Semantic Models in `.app` Files

Dot Apps includes a built-in Malloy execution engine (`packages/malloy-engine`) so you can author **literal `<query type="malloy">`** queries against `.malloy` semantic models — preserving reusable joins, measures, dimensions, and views with zero LLM translation.

## Setup: `malloy-config.json` & `.malloy` Models

Place a `malloy-config.json` alongside your `.malloy` files (or at the workspace root). Secrets use `{"env": "ENV_VAR_NAME"}` references:

```json
{
  "connections": {
    "duckdb": {
      "is": "duckdb",
      "databasePath": "./data/sales.duckdb"
    },
    "pg": {
      "is": "postgres",
      "connectionString": { "env": "PG_CONNECTION_STRING" }
    },
    "bq": {
      "is": "bigquery",
      "projectId": "my-gcp-project",
      "serviceAccountKey": { "env": "BIGQUERY_CREDENTIALS_JSON" }
    }
  }
}
```

Supported Malloy connection types: `duckdb`, `postgres`, `bigquery`, `snowflake`, `mysql`, `trino`, `databricks`.

Example `sales.malloy`:

```malloy
source: orders is duckdb.table('orders') extend {
  primary_key: order_id
  dimension:
    order_month is created_at.month
  measure:
    order_count is count()
    total_revenue is revenue.sum()
    avg_order_value is revenue.avg()
    gross_margin_pct is (revenue.sum() - cost.sum()) / nullif(revenue.sum(), 0)
}
```

---

## Literal `<query type="malloy">`

Point to your `.malloy` model via `<meta name="model" content="sales.malloy"/>` in `<head>` or `model="sales.malloy"` per `<query>`.

```html
<!doctype html>
<html lang="en">
<head>
  <title>Sales (Malloy)</title>
  <meta name="model" content="sales.malloy"/>
  <theme color="#0EA5E9" base="slate"/>

  <filter name="period" type="relative-date" default="this_year" label="Period"/>
  <filter name="region" type="multi-select" model="sales.malloy" source="orders"
          column="region" label="Region" placeholder="All regions"/>

  <query name="kpis" type="malloy">
    run: orders -> {
      where: ($period is null or created_at ~ $period)
      where: ($region is null or region ? $region)
      aggregate:
        order_count,
        total_revenue,
        avg_order_value,
        gross_margin_pct
    }
  </query>

  <query name="by_month" type="malloy">
    run: orders -> {
      where: ($period is null or created_at ~ $period)
      where: ($region is null or region ? $region)
      group_by: month is created_at.month
      aggregate: total_revenue, order_count
      order_by: month asc
    }
  </query>

  <query name="by_category" type="malloy">
    run: orders -> {
      where: ($period is null or created_at ~ $period)
      where: ($region is null or region ? $region)
      group_by: category
      aggregate: total_revenue
      order_by: total_revenue desc
      limit: 10
    }
  </query>
</head>
<body class="space-y-4 p-4">
  <h1 class="text-2xl font-semibold">Sales</h1>
  <filter-bar/>

  <kpis source="kpis">
    <kpi col="order_count" title="Orders" fmt="integer"
         spark-source="by_month" spark-x="month" spark-y="order_count"/>
    <kpi col="total_revenue" title="Revenue" fmt="currency" currency="USD"
         spark-source="by_month" spark-x="month" spark-y="total_revenue"/>
    <kpi col="avg_order_value" title="Avg order" fmt="currency" currency="USD"/>
    <kpi col="gross_margin_pct" title="Margin" fmt="percent-ratio"/>
  </kpis>

  <chart source="by_category" type="bar-h" x="category" y="total_revenue"
         sort="desc" fmt="currency" currency="USD" title="Top categories"/>
</body>
</html>
```

---

## Malloy Parameter Binding Idioms

The Dot Apps parameter binder has a native Malloy adapter (`dot_apps.params.adapters.malloy`). Always wrap every `$param` in a null-guard so unset filters become no-ops cleanly:

| Filter `type` | Canonical Malloy `where:` idiom | What the binder emits when set |
|---|---|---|
| `select`, `segmented`, `toggle` | `($p is null or col ? $p)` | `col ? 'EMEA'` (or `col = true`) |
| `multi-select`, `searchable-multi-select`, `pills` | `($p is null or col ? $p)` | `col ? ('EMEA' \| 'AMER')` (Malloy alternation) |
| `date` | `($p is null or created_at ? $p)` (or `>= $p`) | `@2026-01-15` literal |
| `date-range` | `($p is null or created_at ? $p)` | `@2026-01-01 to @2026-04-01` (auto end-exclusive!) |
| `relative-date` | `($p is null or created_at ~ $p)` | Temporal filter expression (`f'last 30 days'`, `f'this quarter'`, or range for Custom) |
| `number`, `slider` | `($p is null or amount >= $p)` | Numeric literal |
| `text` | `($p is null or name ~ $p)` | Substring filter expression |
| `identifier` | `$[p]` in `group_by:` / `aggregate:` | Validated field name (requires `default=`) |

### Important Malloy Gotchas

1. **Always guard `$p` with `($p is null or ...)`**: An unguarded unset `$p` raises a loud binding error instead of silently matching `NULL` rows.
2. **End-exclusive date ranges**: In raw Malloy, `created_at ? @2026-07-01 to @2026-09-30` excludes Sept 30. When using a `date-range` filter (`2026-07-01..2026-09-30`), the binder automatically adds 1 day so the end date is inclusive (`to @2026-10-01`). When writing literal dates in Malloy without a filter, use `@2026-Q3` or `to @2026-10-01`.
3. **Preserve semantic measures**: Never re-aggregate non-additive measures (ratios, averages, medians, distinct counts) outside Malloy. Query a measure-only `aggregate:` block for KPI cards and a grouped block for breakdowns.
4. **Dropdown options from a Malloy source**: Set `model="sales.malloy" source="orders" column="region"` on `<filter>` to auto-populate distinct dropdown options via Malloy without writing an `options-query`.
5. **Hot reload**: `dot-app dev` watches both `.app` and `.malloy` files — editing a measure in `sales.malloy` automatically recompiles and refreshes open apps.
6. **CI validation**: `dot-app validate ./apps` compiles every `<query type="malloy">` against the referenced `.malloy` model and verifies all bound column names on cards.
