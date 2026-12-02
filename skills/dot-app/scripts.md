# Custom Scripts & the `dot` Browser SDK

Use `<script>` blocks only for behavior that declarative tags cannot express: rich chart hover previews, multi-level drill-downs, driving controls programmatically, bespoke D3/canvas visuals, or saving viewer preferences.

Never rebuild `<data-table>` or standard charts in JS — you lose built-in sorting, search, CSV/clipboard export, virtual scrolling, and print layout.

---

## Reading Query Data

```js
// Resolve once when the query finishes ([] if empty; rejects only on query error)
const rows = await dot.data('monthly');

// Subscribe: fires immediately if loaded, and on every filter change or refresh
dot.onData('monthly', (rows, meta) => {
  // Always render idempotently (replace contents, never append)
  renderSummary(rows);
});

// Inspect schema & current filter values
const cols = dot.columns('monthly'); // [{ name: 'month', type: 'date' }, ...]
const current = dot.params();        // { period: 'last_90_days', ... }
```

- `[]` is a valid empty answer, not a loading signal — render an empty state rather than polling `rows.length`.
- For single scalar values in prose, prefer `{{query.column}}` in HTML body text (never inside `<script>` or `<style>`).
- Format numbers cleanly with `Intl.NumberFormat`.

---

## Native Hover Previews & Multi-Step Drills (`dot.tooltip`)

Attach rich synchronous hover previews and on-demand async drill-downs to any native `bar`, `bar-h`, `stacked-bar`, `stacked-bar-100`, `line`, `area`, `combo`, or `heatmap` chart by its `id` (and `render` drills to `treemap`).

- `sources`: Already-loaded queries passed into `preview({ point, data })` — hover is strictly synchronous and never executes queries.
- `render({ point, dot, signal })`: Runs only when the user clicks the drill action. Calls `on-demand="true"` queries via `dot.query(name, overrides, { signal })`.
- Always pass raw keys from `point.selection.category.rawValues` — never parse formatted tooltip text.

```html
<head>
  <meta name="connection" content="warehouse"/>
  <filter name="selected_month" type="text" default=""/>
  <filter name="selected_product" type="text" default=""/>

  <query name="monthly" type="raw-sql">
    SELECT STRFTIME(created_at, '%Y-%m') AS month, SUM(revenue) AS revenue
    FROM orders GROUP BY 1 ORDER BY 1
  </query>

  <query name="mix" type="raw-sql">
    SELECT STRFTIME(created_at, '%Y-%m') AS month,
           COALESCE(product, 'Unassigned') AS product,
           SUM(revenue) AS revenue
    FROM orders GROUP BY 1, 2
  </query>

  <query name="product_detail" type="raw-sql" on-demand="true">
    SELECT COALESCE(product, 'Unassigned') AS product, SUM(revenue) AS revenue
    FROM orders
    WHERE STRFTIME(created_at, '%Y-%m') = $selected_month
    GROUP BY 1 ORDER BY revenue DESC
  </query>

  <query name="order_detail" type="raw-sql" on-demand="true">
    SELECT order_id, product, revenue
    FROM orders
    WHERE STRFTIME(created_at, '%Y-%m') = $selected_month
      AND COALESCE(product, 'Unassigned') = $selected_product
    ORDER BY created_at DESC LIMIT 200
  </query>
</head>
<body class="space-y-4 p-4">
  <chart id="revenue-chart" source="monthly" type="bar" x="month" y="revenue"
         fmt="currency" currency="USD" title="Monthly revenue"
         subtitle="Hover for product mix; click a bar to inspect products and orders."/>

  <script>
    dot.tooltip('revenue-chart', {
      sources: ['mix'],
      drillLabel: 'Break down by product',
      preview({ point, data }) {
        const month = point.selection.category.rawValues[0];
        return {
          title: 'Product mix',
          chart: {
            type: 'bar-h', x: 'product', y: 'revenue',
            fmt: 'currency', currency: 'USD', sort: 'desc',
            rows: data.mix.filter(r => r.month === month),
          },
        };
      },
      async render({ point, dot, signal }) {
        const month = point.selection.category.rawValues[0];
        const products = await dot.query('product_detail', { selected_month: month }, { signal });
        return {
          title: 'Revenue by product',
          chart: {
            type: 'bar-h', x: 'product', y: 'revenue', rows: products.rows,
            fmt: 'currency', currency: 'USD', sort: 'desc',
            drillLabel: 'View orders',
            async onSelect(productPoint, { signal }) {
              const orders = await dot.query('order_detail', {
                selected_month: month,
                selected_product: productPoint.selection.category.rawValues[0],
              }, { signal });
              return {
                title: 'Orders',
                records: {
                  rows: orders.rows,
                  truncated: orders.truncated,
                  columns: [
                    'order_id',
                    'product',
                    { key: 'revenue', label: 'Revenue', fmt: 'currency', currency: 'USD' },
                  ],
                },
              };
            },
          },
        };
      },
    });
  </script>
</body>
```

---

## Driving View Controls & Custom Components

```js
dot.state();                            // snapshot of all view-control values
dot.get('scale');                       // read one view control
dot.set('series', ['North', 'South']);  // update a view control (updates bound charts instantly)
dot.onChange(['scale', 'smooth'], state => { ... });
dot.onView('scale', value => { ... });
dot.component('#custom-el', {
  deps: ['scale', 'smooth'],
  render({ el, state, dot }) { ... },
});
```

---

## Persisting Per-Viewer State: `dot.store`

Standalone `dot-apps` renders directly in the SPA window (not inside an opaque iframe), while Dot Cloud runs apps in a sandboxed iframe where `localStorage`, `sessionStorage`, `indexedDB`, cookies, and `alert()` are blocked. Always use `dot.store` for small per-viewer JSON state (up to 256 KB) — it persists server-side per authenticated viewer (keyed by viewer identity) so your `.app` stays 100% portable between standalone `dot-apps` and Dot Cloud:

```js
if (dot.store.persists) {
  const saved = dot.store.get('scenario') || { discount: 10 };
  dot.store.set('scenario', { ...saved, discount: 15 });
  await dot.store.flush(); // confirm write completed; check dot.store.error
}
```

Methods: `get(key)`, `set(key, value)`, `remove(key)`, `keys()`, `flush()`, plus flags `persists` and `error`.

---

## External Libraries (CDN)

Load client-side libraries from trusted CDNs (`cdn.jsdelivr.net`, `unpkg.com`, `esm.sh`, `cdnjs.cloudflare.com`):

```html
<script src="https://cdn.jsdelivr.net/npm/d3@7/dist/d3.min.js"></script>
```

External scripts execute in source order before subsequent inline `<script>` blocks run. Prefer computation-only libraries that do not make external runtime network requests.
