---
title: Executive Revenue Dashboard
---

```sql regions
SELECT DISTINCT region FROM warehouse.orders ORDER BY 1
```

```sql segments
SELECT DISTINCT segment FROM warehouse.orders ORDER BY 1
```

```sql products
SELECT DISTINCT product FROM warehouse.orders ORDER BY 1
```

<Dropdown data={regions} name=region value=region title="Region">
  <DropdownOption value="%" valueLabel="All Regions"/>
</Dropdown>
<Dropdown data={segments} name=segment value=segment title="Segment">
  <DropdownOption value="%" valueLabel="All Segments"/>
</Dropdown>
<Dropdown data={products} name=product value=product title="Product">
  <DropdownOption value="%" valueLabel="All Products"/>
</Dropdown>

<ButtonGroup name=basis title="Basis">
  <ButtonGroupItem valueLabel="Raw" value="raw" default/>
  <ButtonGroupItem valueLabel="Rebase 100" value="rebase"/>
  <ButtonGroupItem valueLabel="% change" value="pct_change"/>
</ButtonGroup>

<Slider name=smooth title="Smooth (mo)" min=1 max=6 step=1 defaultValue=1/>

```sql headline
SELECT
  ROUND(SUM(revenue), 0) AS total_revenue,
  (SUM(revenue) - SUM(cost)) / NULLIF(SUM(revenue), 0) AS gross_margin,
  SUM(won_deals) AS won_deals,
  ROUND(SUM(revenue) / NULLIF(SUM(won_deals), 0), 2) AS avg_deal_size
FROM warehouse.orders
WHERE region LIKE '${inputs.region.value}'
  AND segment LIKE '${inputs.segment.value}'
  AND product LIKE '${inputs.product.value}'
```

```sql monthly_revenue
WITH base AS (
  SELECT
    DATE_TRUNC('month', order_date)::DATE AS order_month,
    ROUND(SUM(revenue), 0) AS raw_revenue,
    ROUND(SUM(target_revenue), 0) AS raw_target
  FROM warehouse.orders
  WHERE region LIKE '${inputs.region.value}'
    AND segment LIKE '${inputs.segment.value}'
    AND product LIKE '${inputs.product.value}'
  GROUP BY 1
),
smoothed AS (
  SELECT
    order_month,
    AVG(raw_revenue) OVER (
      ORDER BY order_month
      ROWS BETWEEN ${inputs.smooth - 1} PRECEDING AND CURRENT ROW
    ) AS smooth_revenue,
    AVG(raw_target) OVER (
      ORDER BY order_month
      ROWS BETWEEN ${inputs.smooth - 1} PRECEDING AND CURRENT ROW
    ) AS smooth_target
  FROM base
),
anchor AS (
  SELECT
    FIRST_VALUE(smooth_revenue) OVER (ORDER BY order_month) AS rev0,
    FIRST_VALUE(smooth_target) OVER (ORDER BY order_month) AS tgt0,
    *
  FROM smoothed
)
SELECT
  order_month,
  CASE '${inputs.basis}'
    WHEN 'rebase' THEN smooth_revenue / NULLIF(rev0, 0) * 100
    WHEN 'pct_change' THEN (smooth_revenue / NULLIF(rev0, 0) - 1) * 100
    ELSE smooth_revenue
  END AS revenue,
  CASE '${inputs.basis}'
    WHEN 'rebase' THEN smooth_target / NULLIF(tgt0, 0) * 100
    WHEN 'pct_change' THEN (smooth_target / NULLIF(tgt0, 0) - 1) * 100
    ELSE smooth_target
  END AS target
FROM anchor
ORDER BY order_month ASC
```

```sql monthly_by_product
SELECT
  DATE_TRUNC('month', order_date)::DATE AS order_month,
  product,
  ROUND(SUM(revenue), 0) AS revenue
FROM warehouse.orders
WHERE region LIKE '${inputs.region.value}'
  AND segment LIKE '${inputs.segment.value}'
  AND product LIKE '${inputs.product.value}'
GROUP BY 1, 2
ORDER BY 1 ASC, 2 ASC
```

```sql margin_heatmap
SELECT
  region,
  product,
  ROUND(SUM(revenue - cost) / NULLIF(SUM(revenue), 0) * 100, 1) AS margin_pct
FROM warehouse.orders
WHERE region LIKE '${inputs.region.value}'
  AND segment LIKE '${inputs.segment.value}'
  AND product LIKE '${inputs.product.value}'
GROUP BY 1, 2
ORDER BY 1, 2
```

<BigValue data={headline} value=total_revenue title="Total Revenue" fmt=usd0/>
<BigValue data={headline} value=gross_margin title="Gross Margin" fmt=pct1/>
<BigValue data={headline} value=won_deals title="Won Deals" fmt=num0/>
<BigValue data={headline} value=avg_deal_size title="Avg Deal Size" fmt=usd2/>

<Grid cols=2>
  <LineChart
    data={monthly_revenue}
    x=order_month
    y={['revenue', 'target']}
    title="Monthly Revenue vs. Target"
  />
  <BarChart
    data={monthly_by_product}
    x=order_month
    y=revenue
    series=product
    type=stacked
    yFmt=usd0
    title="Monthly Revenue by Product"
  />
</Grid>

<Heatmap
  data={margin_heatmap}
  x=product
  y=region
  value=margin_pct
  valueFmt=num1
  title="Gross Margin % by Region & Product"
/>
