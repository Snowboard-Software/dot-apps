# Charts: Native Components & Plotly

Dot Apps renders 13+ native chart families deterministically in the browser from declared query columns, plus full custom Plotly figures produced by Python queries (`type="plotly"`).

## Authoring Rules

1. **Aggregate to the chart's grain in SQL/Malloy/Python.** One row per `(x)` or `(x, series)`. Do not rely on the renderer to sum duplicate coordinates.
2. **Preserve nulls and signs.** Keep missing periods as `NULL` (lines draw honest gaps); never substitute zero for missing observations.
3. **Bind exact column names.** `x`, `y`, `series`, `size`, `value`, `path`, `lower`, `upper` must match the query's output column aliases.
4. **Use explicit percent formats.** `fmt="percent-ratio"` for `0.25` → `25%`, `fmt="percent-unit"` for `25` → `25%`. For percentage-point deltas, use `fmt="decimal"` and note `pp` in the title/subtitle.

---

## Native Chart Families

| `type` | Required bindings | Optional bindings & variants |
|---|---|---|
| `bar`, `bar-h` | `x`, `y` | `series`, `mode="grouped\|stacked\|stacked-100"`, `sort="asc\|desc\|none"`, `top`, `stack-total`, `color-by="sign"` |
| `stacked-bar`, `stacked-bar-100` | `x`, `y` | `series`, `sort`, `top`, `stack-total`, `round-segments` |
| `line`, `area` | `x`, `y` | `series`, `markers`, `last-value`, `step="true\|after"`, `stacked`, `dash-series`, `y-zero` |
| `combo` | `x`, `y` (CSV) | `bars="col1"`, `lines="col2"`, `right="col2"`, `right-fmt`, `right-currency`, `right-label` |
| `pie` | `x`, `y` | `donut="true"`, `top`, `radius` (positive measures only) |
| `heatmap` | `x`, `y`, `value` | `size`, `size-label`, `color-scale="auto\|sequential\|diverging"` |
| `scatter`, `bubble` | `x`, `y` (+ `size` for `bubble`) | `series`, `label`, `x-fmt`, `size-fmt`, `density="auto\|points\|bins"`, `point-radius`, `point-opacity` |
| `waterfall` | `x`, `y` | `role` (column with `total`, `subtotal`, `delta`), `show-values`, `legend`, `colors="inc,dec,tot"` |
| `treemap` | `path` (CSV) and `y` | or `x` leaf + `series` parent (do not pre-sum parent rows alongside leaves) |
| `gauge` | `col` | `min` (default `0`), `max` (default `1` for percent, `100` else), `target`, `fmt`, `currency` |
| `plotly` | `source` (Python query calling `save_figure`) | `height`, `title`, `subtitle` — renders any Plotly figure (`python-and-interactive.md`) |

### Field Convention Notes

- `x` is always the category/time column — **even on `bar-h`** (`y` is always the numeric measure).
- `y` accepts a single column (`y="revenue"`) or wide CSV (`y="revenue,cost"`).
- `series` splits long-form rows by category (`y="revenue" series="product"`). Do **not** use `color="product"` — `color` tints the card chrome.
- `x-type="category"` preserves exact row order and equal spacing when `x` contains numeric IDs or date-like strings you don't want treated as a continuous axis.

### Examples

```html
<!-- Stacked bar with totals -->
<chart source="monthly_mix" type="bar" x="month" y="revenue" series="product"
       mode="stacked" stack-total="true" fmt="currency" currency="USD"
       title="Monthly revenue by product"/>

<!-- Dual-axis combo with mean reference line -->
<chart id="rev-margin" source="monthly" type="combo" x="month" y="revenue,margin"
       bars="revenue" lines="margin" right="margin"
       fmt="currency" currency="USD" right-fmt="percent-ratio" right-label="Margin"
       title="Revenue and gross margin">
  <ref-line at="mean" of="revenue" label="Avg · {value}"/>
</chart>

<!-- Treemap hierarchy -->
<chart source="portfolio" type="treemap" path="division,category,product" y="revenue"
       fmt="currency" currency="USD" title="Portfolio breakdown"/>

<!-- Semicircular gauge -->
<chart source="margin_now" type="gauge" col="gross_margin_ratio"
       fmt="percent-ratio" target="0.45" title="Gross margin"/>

<!-- Python-generated Plotly figure -->
<chart source="forecast_fig" type="plotly" title="12-month forecast" height="420"/>
```

---

## Common Attributes

| Attribute | Purpose |
|---|---|
| `id` | Stable DOM id (required for `dot.tooltip(id, ...)` hover/drill scripts) |
| `source` | Query name (required) |
| `title`, `subtitle`, `span`, `height` | Card heading, muted qualifier line, `<grid>` column span, explicit pixel height |
| `fmt`, `currency` | `integer`, `decimal`, `currency` (`USD`, `EUR`, `GBP`), `percent`, `percent-ratio`, `percent-unit` |
| `colors` | CSV of hex colors overriding the `<theme>` palette in trace order |
| `legend` | `auto` (default), `true`, `false` |
| `top` | Series budget before collapsing tail into `Other`; `top="0"` keeps every series |
| `show-values`, `last-value`, `markers` | Value labels (`auto\|true\|false`), line endpoint labels, point markers |
| `dash-series` | CSV of line/area/combo series names drawn dashed (e.g. `dash-series="Forecast,Plan"`) |
| `radius`, `round-base`, `round-segments` | Corner radius `0..24` px (default `6` on bars/treemaps/waterfalls, `0` on donuts) |
| `controls`, `show-tabs` | `controls="false"` hides export/fullscreen toolbar; `show-tabs="false"` hides Data/Source tabs |
| `tooltip-extra`, `tooltip-sort`, `tooltip-max`, `tooltip-total` | Extra hover fields (`"orders:integer,margin:percent-ratio"`), sort order (`value\|series\|stack`), cap, and stack sum |

---

## Client-Side `view-*` Bindings on Native Charts

Native charts bind directly to `scope="view"` controls for instant, zero-requery transformations:

| Attribute | Effect |
|---|---|
| `view-scale="<filter>"` | Switches y-axis between `Linear` and `Log` |
| `view-window="<filter>"` | Slices a time x-axis to `1M`, `3M`, `6M`, `YTD`, `1Y`, `5Y`, `All` |
| `view-normalize="<filter>"` | Transforms line/area series between `Raw`, `Rebase 100`, and `% change` |
| `view-smooth="<filter>"` | Applies a trailing N-point moving average (bind to a `type="slider"`) |
| `view-series="<filter>"` | Filters displayed series to selected values (bind to `type="pills"`) |

```html
<filter name="scale" type="segmented" scope="view" options="Linear,Log" default="Linear"
        disabled-when="basis!=Raw"/>
<filter name="basis" type="segmented" scope="view" options="Raw,Rebase 100,% change" default="Raw"/>
<filter name="smooth" type="slider" scope="view" min="1" max="30" default="1" label="Smoothing"/>

<chart source="daily_metrics" type="line" x="day" y="revenue" series="segment"
       view-scale="scale" view-normalize="basis" view-smooth="smooth"
       fmt="currency" currency="USD" title="Segment revenue"/>
```

See [`controls.md`](./controls.md) for placing controls inline or in a side rail.

---

## Annotations, Confidence Intervals & Small Multiples

### Annotation Children

Place 1–2 declarative children inside `<chart>...</chart>`:

- `<note at="first|last|min|max" of="col" label="Peak · {value}"/>` — point callout (or explicit `x="..." y="..."`)
- `<highlight at="max" of="col" label="{x}: {value}"/>` — emphasized point
- `<ref-line at="mean|median|min|max|first|last" of="col" label="Avg · {value}"/>` — horizontal or vertical (`x="..."`) reference line
- `<ref-band x1="2026-03-01" x2="2026-03-31" label="Promo window"/>` (or `y1`/`y2`) — shaded region
- `<delta from="2026-01" to="2026-06" of="revenue" label="{delta} ({percent})"/>` — change callout between two points
- `<trend of="revenue" label="Trend"/>` — fitted trend line
- `<markers source="launches" x="launch_date" label="name"/>` — vertical event markers read from another query

All annotations accept `weight="quiet|normal|loud"`.

### Uncertainty Intervals

Supply absolute lower and upper bound columns in your query (not offsets from `y`):

```html
<chart source="forecast" type="line" x="month" y="revenue" series="kind"
       dash-series="Forecast" interval="band" lower="ci_low" upper="ci_high"
       interval-label="95% CI" fmt="currency" currency="USD" title="Revenue forecast"/>
```

Use `interval="error"` on bar or line charts for error whiskers.

### High-Density Scatter & Small Multiples

- **Density bins**: `<chart type="scatter" density="auto|points|bins">` switches automatically to exact count-preserving density cells above 1,500 points (hover shows exact counts/ranges; legend still filters).
- **Facets**: Add `facet="region" facet-columns="2"` on `bar`, `bar-h`, `line`, `area`, `scatter`, or `bubble` for shared-scale small multiples. Filter high-cardinality dimensions before faceting.
