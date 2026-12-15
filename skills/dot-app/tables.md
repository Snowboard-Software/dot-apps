# Tables: Flat Lists, Hierarchies & Pivots

`<data-table>` is one native component with three modes — drawn in the browser with built-in sorting, search, branch expand/collapse, drill buttons, column resize, copy, CSV download, and print pagination.

- **Flat**: every row returned by the query.
- **Hierarchy (`group-by`)**: nested rows (`category → subcategory → product`) with automatic subtotals on every parent row and a grand total.
- **Pivot (`pivot`)**: spreads a dimension or date grain (`month:year, month:month`) across columns with group subtotals and a grand total column.

## Write the Query at the Deepest Grain

Return one row per combination of your deepest row and column levels, with measures as raw summable numbers (never pre-formatted text strings, never `UNION ALL` total rows, never SQL `PIVOT` columns per month). The table computes subtotals, grand totals, and formulas live in the browser when filters change.

```html
<query name="erp_leaf" type="raw-sql">
  SELECT
    p.product_category,
    p.product_subcategory,
    p.product_name,
    DATE_TRUNC('month', s.day)::DATE AS month,
    SUM(s.actual_revenue) AS actual,
    SUM(s.target_revenue) AS target,
    SUM(s.ly_revenue) AS ly
  FROM fct_sales s
  JOIN dim_products p USING (product_id)
  WHERE ($period IS NULL OR s.day >= $period)
    AND ($period_end IS NULL OR s.day < $period_end)
    AND $product
  GROUP BY ALL
</query>

<data-table source="erp_leaf" title="Performance by product"
            group-by="product_category, product_subcategory, product_name"
            group-label="Product"
            sort="actual desc" visible-rows="12">
  <column col="actual" label="Actual" fmt="currency" currency="EUR" units="k"/>
  <column name="share" label="% of total" formula="actual / total(actual)" fmt="percent-ratio"/>
  <column-group label="Target">
    <column col="target" label="Target" fmt="currency" currency="EUR" units="k"/>
    <column name="vs_target" label="vs Target" formula="actual - target"
            fmt="currency" currency="EUR" units="k" color-by="sign" bar/>
    <column name="pct_target" label="% vs Target" formula="actual / target - 1"
            fmt="percent-ratio" color-by="sign"/>
  </column-group>
  <column-group label="Last year">
    <column col="ly" label="LY" fmt="currency" currency="EUR" units="k"/>
    <column name="pct_ly" label="% vs LY" formula="actual / ly - 1"
            fmt="percent-ratio" color-by="sign"/>
  </column-group>
</data-table>
```

Add `pivot="month:quarter, month:month"` (and optionally `pivot-expand="all" pivot-subtotals="false"`) to turn the same query into a matrix.

---

## Aggregations & Formulas

- `<column col="...">` sums amounts and counts by default. Non-additive rates/prices/averages/scores stay blank on parent rows (or set `agg="none"`). IDs, codes, and years are treated as labels. Override with `agg="sum|avg|min|max|count|distinct|none"`.
- `<column formula="...">` recomputes ratios and variances **at every row, subtotal, and grand total** from the additive parts — never compute a ratio in SQL and sum it across rows.

Formula functions and rules:
- `total(x)` — column grand total (`actual / total(actual)` = share of total)
- `parent(x)` — value one hierarchy level up (`actual / parent(actual)` = share of parent)
- `rank(x)` — 1-based rank among siblings (`rank(-x)` ranks lower as better)
- `abs(x)`, `+`, `-`, `*`, `/`, `[Column With Spaces]`
- Division by zero or missing denominator renders blank (never `NaN` or `-100%`).

---

## Links, Status Tones, Definitions & Units

```html
<data-table source="renewals" title="Renewals this quarter">
  <column col="account" link="https://crm.example.com/accounts/{account_id}"/>
  <column col="health" tones="At risk: negative, Watch: warning, Healthy: positive"/>
  <column col="arr" label="ARR" fmt="currency" currency="USD" units="compact"/>
  <column col="nrr" label="NRR" fmt="percent-ratio"
          tones="< 90%: negative, < 100%: warning, >= 100%: positive"
          definition="Current ARR from customers active 12 months ago divided by prior ARR"/>
  <column col="ticket" label="Ticket" link="{ticket_url}"/>
</data-table>
```

- **`link`**: Opens in a new tab. `{col_name}` substitutes and URL-encodes any column from the query (even hidden columns). Must begin with `https://`, `http://`, or be a single `{url_col}` placeholder.
- **`tones`**: `positive`, `negative`, `warning`, or `neutral`. Maps exact strings on text columns (renders colored dot) or ordered thresholds (`< 90%`, `>= 100%`) on numeric columns across rows, subtotals, and formulas. Do not combine `tones` and `color-by` on the same column.
- **`definition`**: Hover tooltip on the column header (dotted underline).
- **`units`**: `k`, `m`, `b`, `auto` (single scale for the whole column) or `compact` (per-cell `$1.2M`, `$340K`, `$950`).

---

## Attribute Reference

### `<data-table>`

| Attribute | Meaning |
|---|---|
| `source` | Query name (required) |
| `group-by` | Row hierarchy levels, outermost first. Supports date grains: `order_date:year`, `:quarter`, `:month`, `:week`, `:day` |
| `pivot` | Column levels, same syntax (`month:quarter, month:month`) |
| `group-label` | Heading over row labels |
| `sort` | `"<col> desc\|asc"`, `"label"`, or `"query"` (preserves SQL `ORDER BY` at every level) |
| `expand`, `pivot-expand` | Initial expanded depth (`0`, `1`, ..., or `all`) |
| `totals` | `true` adds a grand total row to a flat table; `false` hides totals |
| `pivot-subtotals` | `false` hides intermediate subtotal columns on opened pivot groups |
| `visible-rows` | Fixed viewport row count before scrolling (header & totals stay pinned) |
| `density` | `compact`, `normal` (default), or `comfortable` |
| `table-striped`, `table-border` | Zebra striping; `table-border="full\|none"` |
| `view-columns` | Binds a `scope="view"` control to toggle visible `<column>` sets |

### `<column>` (and `<column-group label="...">`)

| Attribute | Meaning |
|---|---|
| `col` / `formula` | Query column or formula expression |
| `name` | Identifier used by formulas, `sort`, and `view-columns` (defaults to `col`) |
| `label` | Header text (change display headers here, not via spaces in SQL aliases) |
| `agg` | `sum`, `avg`, `min`, `max`, `count`, `distinct`, `none` |
| `fmt`, `currency`, `decimals` | `currency`, `percent`, `percent-ratio`, `percent-unit`, `integer`, `decimal`, `text` |
| `units` | `k`, `m`, `b`, `auto`, `compact` |
| `color-by` | `sign` (green/red), `sign-inverse`, or `scale` (heatmap shading) |
| `bar` | Inline proportional bar (diverges from zero when signed) |
| `tones`, `link`, `definition` | Status coloring, record URL, header tooltip |
| `width`, `align` | Pixel width; `left`, `right`, or `center` (rarely needed: the table sets words left and figures right by itself) |

Write each `<column>` on its own line for clean diffs.

---

## Styling via CSS Variables

Never rewrite table cells from JS (`querySelectorAll('td')`) or CSS `content` — doing so breaks virtual scrolling, sorting, copy, and CSV export. Style via CSS custom properties instead:

```css
data-table {
  --dot-table-font-size: 12px;
  --dot-table-separator: #9bd29b;
  --dot-table-bar: #9bd29b;
  --dot-table-bar-width: 96px;
  --dot-table-heat: #3e6b8f;
  --dot-table-header-color: #6b7280;
  --dot-table-rule: #e5e7eb;
  --dot-table-total-bg: #f9fafb;
  --dot-table-positive: #16a34a;
  --dot-table-negative: #dc2626;
  --dot-table-warning: #d97706;
}
```
