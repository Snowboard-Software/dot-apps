---
title: Executive Board Memo
---

```sql regions
SELECT DISTINCT region FROM warehouse.orders ORDER BY 1
```

```sql segments
SELECT DISTINCT segment FROM warehouse.orders ORDER BY 1
```

<Dropdown data={regions} name=region value=region title="Region">
  <DropdownOption value="%" valueLabel="All Regions"/>
</Dropdown>
<Dropdown data={segments} name=segment value=segment title="Segment">
  <DropdownOption value="%" valueLabel="All Segments"/>
</Dropdown>

```sql headline
SELECT
  ROUND(SUM(revenue), 0) AS total_revenue,
  ROUND(SUM(target_revenue), 0) AS total_target,
  (SUM(revenue) - SUM(cost)) / NULLIF(SUM(revenue), 0) AS gross_margin,
  SUM(revenue) / NULLIF(SUM(target_revenue), 0) AS plan_attainment,
  SUM(won_deals) AS won_deals,
  ROUND(SUM(revenue) / NULLIF(SUM(won_deals), 0), 2) AS avg_deal_size
FROM warehouse.orders
WHERE region LIKE '${inputs.region.value}'
  AND segment LIKE '${inputs.segment.value}'
```

```sql cohort_matrix
SELECT
  strftime(order_date, '%Y') || '-Q' || CAST(quarter(order_date) AS VARCHAR) AS quarter,
  segment,
  ROUND(SUM(revenue - cost) / NULLIF(SUM(revenue), 0) * 100, 1) AS margin_pct
FROM warehouse.orders
WHERE region LIKE '${inputs.region.value}'
  AND segment LIKE '${inputs.segment.value}'
GROUP BY 1, 2
ORDER BY 1 ASC, 2 ASC
```

```sql segment_summary
SELECT
  segment,
  region,
  ROUND(SUM(revenue), 0) AS revenue,
  ROUND(SUM(target_revenue), 0) AS target_revenue,
  ROUND(SUM(revenue - cost) / NULLIF(SUM(revenue), 0), 4) AS gross_margin,
  SUM(won_deals) AS won_deals
FROM warehouse.orders
WHERE region LIKE '${inputs.region.value}'
  AND segment LIKE '${inputs.segment.value}'
GROUP BY 1, 2
ORDER BY revenue DESC
```

## Executive Summary

Across the selected portfolio, booked revenue reached **<Value data={headline} column=total_revenue fmt=usd0m/>** across **<Value data={headline} column=won_deals fmt=num0/>** closed-won deals, delivering an average deal size of **<Value data={headline} column=avg_deal_size fmt=usd0/>** and a blended gross margin of **<Value data={headline} column=gross_margin fmt=pct1/>**.

Commercial teams achieved **<Value data={headline} column=plan_attainment fmt=pct1/>** of cumulative target revenue (**<Value data={headline} column=total_target fmt=usd0m/>**).

<BigValue data={headline} value=total_revenue title="Booked Revenue" fmt=usd0/>
<BigValue data={headline} value=gross_margin title="Gross Margin" fmt=pct1/>
<BigValue data={headline} value=plan_attainment title="Plan Attainment" fmt=pct1/>
<BigValue data={headline} value=avg_deal_size title="Avg Deal Size" fmt=usd2/>

<Heatmap
  data={cohort_matrix}
  x=quarter
  y=segment
  value=margin_pct
  valueFmt=num1
  title="Quarterly Gross Margin % by Segment"
/>

<DataTable data={segment_summary} totalRow=true>
  <Column id=segment title="Segment"/>
  <Column id=region title="Region"/>
  <Column id=revenue title="Revenue" fmt=usd0 contentType=bar/>
  <Column id=target_revenue title="Target" fmt=usd0/>
  <Column id=gross_margin title="Gross Margin" fmt=pct1/>
  <Column id=won_deals title="Won Deals" fmt=num0/>
</DataTable>
