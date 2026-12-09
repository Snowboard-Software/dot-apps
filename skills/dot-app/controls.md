# Controls, Filters & Scopes

Dot Apps distinguishes two kinds of controls:
1. **Data filters** (`scope="data"`, default): Re-run dependent SQL, Malloy, or Python queries when changed.
2. **View controls** (`scope="view"`): Transform already-loaded data **client-side and instantly** on native charts, `<data-table>`, and custom scripts — zero database queries.

---

## Declaring `<filter>` Controls

| Attribute | Purpose |
|---|---|
| `name` | Parameter id (`$name` in SQL/Malloy, `params["name"]` in Python, `for="name"` on `<control>`) |
| `type` | `select`, `multi-select`, `searchable-multi-select`, `segmented`, `pills`, `toggle`, `number`, `slider`, `date`, `date-range`, `relative-date`, `text`, `identifier`, `json`, `tree`, `file` |
| `scope` | `data` (default) or `view` (client-side only) |
| `default` | Initial value. Leave empty unless needed (`identifier` requires a default; `date-range` takes `"start..end"`). |
| `label`, `placeholder` | Display label and unset chip label (e.g. `placeholder="All regions"`) |
| `options` | Static CSV list: `options="Linear,Log"` or `options="draft,pending,active"` |
| `options-query` | Name of a `<query>` returning dropdown options (`options-column` picks the column if >1) |
| `table`, `column`, `connection` | Auto-populate distinct SQL dropdown options from `table.column` without writing a separate options query |
| `model`, `source`, `column` | Auto-populate distinct dropdown options from a Malloy source (`malloy.md`) |
| `levels` | `type="tree"` only: hierarchy columns outermost first (`levels="category, subcategory, product"`) |
| `min`, `max`, `step` | Numeric bounds for `slider` / `number` |
| `accept` | `type="file"` only: accepted file extensions (`accept=".csv,.parquet,.xlsx"`) |
| `disabled-when` | Display-only disable rule (`disabled-when="basis!=Raw"` or `"mode=a,b"`) |

### `relative-date` Presets

Valid defaults and `options` subset keys:
`today`, `yesterday`, `last_7_days`, `last_30_days`, `last_90_days`, `last_3_months`, `last_6_months`, `last_12_months`, `this_month`, `last_month`, `month_to_date`, `this_quarter`, `last_quarter`, `quarter_to_date`, `this_year`, `last_year`, `year_to_date`.

Users can also pick any **Custom range** in the widget, which populates both `$p` and `$p_end` in SQL — always write the two-guard SQL idiom:

```sql
WHERE ($period IS NULL OR created_at >= $period)
  AND ($period_end IS NULL OR created_at < $period_end)
```

For static/historical datasets whose newest rows are months old, prefer a fixed `type="date-range" default="2025-01-01..2025-12-31"` so the app never loads empty.

---

## View Controls (`scope="view"`)

View controls never re-query the backend. Bind them to native `<chart>` elements with `view-*`, to `<data-table>` with `view-columns`, or read them in `<script>` via `dot.state()` / `dot.onChange()`.

```html
<!doctype html>
<html lang="en">
<head>
  <title>Regional Sales View Controls</title>
  <meta name="connection" content="warehouse"/>

  <filter name="scale"  type="segmented" scope="view" options="Linear,Log" default="Linear"
          disabled-when="basis!=Raw"/>
  <filter name="window" type="segmented" scope="view" options="3M,6M,1Y,All" default="All"/>
  <filter name="basis"  type="segmented" scope="view" options="Raw,Rebase 100,% change" default="Raw"/>
  <filter name="smooth" type="slider"    scope="view" min="1" max="30" step="1" default="1" label="MA"/>
  <filter name="series" type="pills"     scope="view" options="North,South,East,West"
          default="North,South,East,West"/>
  <filter name="metric" type="segmented" scope="view" options="Revenue,Units" default="Revenue"/>

  <query name="daily_sales" type="raw-sql">
    SELECT
      CAST(order_date AS DATE) AS day,
      region,
      SUM(revenue) AS revenue
    FROM orders
    GROUP BY 1, 2
    ORDER BY 1, 2
  </query>

  <query name="summary" type="raw-sql">
    SELECT
      region,
      SUM(revenue) AS revenue,
      SUM(units) AS units
    FROM orders
    GROUP BY 1
    ORDER BY revenue DESC
  </query>
</head>
<body class="space-y-4 p-4">
  <filter-bar/>

  <chart source="daily_sales" type="line" x="day" y="revenue" series="region"
         view-scale="scale" view-window="window" view-normalize="basis"
         view-smooth="smooth" view-series="series"
         fmt="currency" currency="USD" title="Daily revenue"/>

  <data-table source="summary" title="Regional summary" view-columns="metric">
    <column col="region" label="Region"/>
    <column col="revenue" name="Revenue" label="Revenue" fmt="currency" currency="USD"/>
    <column col="units" name="Units" label="Units" fmt="integer"/>
  </data-table>
</body>
</html>
```

| Binding | Target | Behavior |
|---|---|---|
| `view-scale` | `<chart>` | `Linear` vs `Log` y-axis |
| `view-window` | `<chart>` | `1M`, `3M`, `6M`, `YTD`, `1Y`, `5Y`, `All` time slice |
| `view-normalize` | `<chart>` | `Raw`, `Rebase 100`, `% change` (forces linear axis) |
| `view-smooth` | `<chart>` | Trailing N-point moving average |
| `view-series` | `<chart>` | Show/hide named traces |
| `view-columns` | `<data-table>` | Show only columns matching selected label or `name` |

---

## Placing Controls Anywhere

- `<filter-bar/>`: Renders all declared filters (or a subset via `filters="period,region"`).
- `<filter-bar sticky/>`: Pins the bar below the top navigation bar while scrolling (desktop/tablet).
- `<control for="smooth"/>`: Renders one declared filter inline anywhere in the layout (card header, beside a chart, inside a sidebar).
- `orientation="vertical"`: Stacks a `<control>` or `<filter-bar>` cleanly in a side rail:

```html
<div class="flex flex-col lg:flex-row gap-4">
  <div class="flex-1 space-y-4">
    <chart source="daily_sales" type="line" x="day" y="revenue" series="region"
           view-scale="scale" view-series="series"/>
  </div>
  <aside class="rounded-2xl border border-gray-200 bg-white p-3 space-y-3" style="width: 240px">
    <control for="series" orientation="vertical"/>
    <control for="scale" orientation="vertical"/>
  </aside>
</div>
```

---

## Independent Filter Scopes: `<section scope="filters">`

Keep the top `<filter-bar/>` honest: only include filters that recut **most** cards on the page. When one block of cards (or a single card, or a tab) needs its own filter without re-querying the rest of the app, wrap it in `<section id="..." scope="filters">`:

```html
<head>
  <filter name="period" type="relative-date" default="last_90_days" label="Period"/>
</head>
<body class="space-y-4 p-4">
  <filter-bar filters="period"/>

  <grid cols="2">
    <section id="sales" scope="filters" class="space-y-3">
      <filter name="region" type="select" table="orders" column="region" label="Sales region"/>
      <query name="sales_monthly" type="raw-sql">
        SELECT DATE_TRUNC('month', created_at)::DATE AS month, SUM(revenue) AS revenue
        FROM orders
        WHERE ($period IS NULL OR created_at >= $period)
          AND ($period_end IS NULL OR created_at < $period_end)
          AND ($region IS NULL OR region = $region)
        GROUP BY 1 ORDER BY 1
      </query>
      <filter-bar filters="region"/>
      <chart source="sales_monthly" type="bar" x="month" y="revenue" title="Sales"/>
    </section>

    <section id="support" scope="filters" class="space-y-3">
      <filter name="region" type="select" table="tickets" column="region" label="Support region"/>
      <query name="ticket_monthly" type="raw-sql">
        SELECT DATE_TRUNC('month', created_at)::DATE AS month, COUNT(*) AS tickets
        FROM tickets
        WHERE ($period IS NULL OR created_at >= $period)
          AND ($period_end IS NULL OR created_at < $period_end)
          AND ($region IS NULL OR region = $region)
        GROUP BY 1 ORDER BY 1
      </query>
      <filter-bar filters="region"/>
      <chart source="ticket_monthly" type="bar" x="month" y="tickets" title="Tickets"/>
    </section>
  </grid>
</body>
```

Rules for `<section scope="filters">`:
- Declare the section's `<filter>` and `<query>` tags **inside** the `<section>`.
- Queries inside a section see file-level filters **plus** that section's own filters (still referenced as bare `$region`).
- Always pass explicit `filters="..."` on a `<filter-bar>` inside a section.
- Sections cannot nest; `scope="view"` controls must be declared at file level in `<head>`.

---

## Hierarchy Filter: `type="tree"`

Use a single `type="tree"` filter instead of cascading Category / Subcategory / Product dropdowns:

```html
<filter name="product" type="tree" label="Product"
        table="dim_products"
        levels="product_category, product_subcategory, product_name"/>

<query name="sales" type="raw-sql">
  WITH products AS (
    SELECT * FROM dim_products WHERE $product
  )
  SELECT p.product_category, p.product_subcategory, SUM(s.revenue) AS revenue
  FROM fct_sales s
  JOIN products p USING (product_id)
  GROUP BY ALL
</query>
```

`$product` expands to a complete boolean predicate (or `TRUE` when unset). Write it bare in `WHERE $product` where the level columns are in scope without table aliases. Tree filters take no `default=`.

---

## Cross-Filter Narrowing & Declarative `click-filter`

- **Dropdown narrowing:** Dropdowns populated via `table=` / `column=` automatically narrow each other when sibling filters share the same table. To opt out for independent side-by-side comparisons, add `<meta name="auto-cross-filter" content="false"/>` in `<head>`.
- **Zero-JS chart & table `click-filter`:** Add `click-filter="product"` (or `click-filter="filter_name:source_col"` when a chart has multiple dimensions, such as a `heatmap`) to any `<chart>` (`bar`, `bar-h`, `line`, `heatmap`, `pie`, `treemap`) or `<data-table>`. Clicking a bar, slice, heatmap cell, or row toggles the declared `<filter>` value and re-runs dependent queries with zero custom `<script>`.
