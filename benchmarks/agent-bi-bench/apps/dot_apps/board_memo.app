<!doctype html>
<html lang="en">
<head>
  <title>Executive Board Memo</title>
  <meta name="category" content="Benchmark">
  <meta name="description" content="Narrative executive memo with live inline metric citations, margin heatmap, and regional scorecard.">
  <meta name="connection" content="warehouse">
  <theme preset="executive"/>

  <filter name="region" type="select" label="Region" column="region" table="orders"/>
  <filter name="segment" type="select" label="Segment" column="segment" table="orders"/>

  <query name="headline" type="raw-sql" connection="warehouse">
    SELECT
      ROUND(SUM(revenue), 0) AS total_revenue,
      ROUND(SUM(target_revenue), 0) AS total_target,
      (SUM(revenue) - SUM(cost)) / NULLIF(SUM(revenue), 0) AS gross_margin,
      SUM(revenue) / NULLIF(SUM(target_revenue), 0) AS plan_attainment,
      SUM(won_deals) AS won_deals,
      ROUND(SUM(revenue) / NULLIF(SUM(won_deals), 0), 2) AS avg_deal_size
    FROM orders
    WHERE ($region IS NULL OR region = $region)
      AND ($segment IS NULL OR segment = $segment)
  </query>

  <query name="cohort_matrix" type="raw-sql" connection="warehouse">
    SELECT
      strftime(order_date, '%Y') || '-Q' || CAST(quarter(order_date) AS VARCHAR) AS quarter,
      segment,
      ROUND(SUM(revenue - cost) / NULLIF(SUM(revenue), 0) * 100, 1) AS margin_pct
    FROM orders
    WHERE ($region IS NULL OR region = $region)
      AND ($segment IS NULL OR segment = $segment)
    GROUP BY 1, 2
    ORDER BY 1 ASC, 2 ASC
  </query>

  <query name="segment_summary" type="raw-sql" connection="warehouse">
    SELECT
      segment,
      region,
      ROUND(SUM(revenue), 0) AS revenue,
      ROUND(SUM(target_revenue), 0) AS target_revenue,
      ROUND(SUM(revenue - cost) / NULLIF(SUM(revenue), 0), 4) AS gross_margin,
      SUM(won_deals) AS won_deals
    FROM orders
    WHERE ($region IS NULL OR region = $region)
      AND ($segment IS NULL OR segment = $segment)
    GROUP BY 1, 2
    ORDER BY revenue DESC
  </query>
</head>
<body class="space-y-5 p-4 max-w-6xl mx-auto">
  <header class="space-y-1">
    <p class="text-xs font-semibold uppercase tracking-wider opacity-60">Quarterly Board Briefing</p>
    <h1 class="text-2xl font-semibold tracking-tight">Executive Revenue &amp; Margin Memo</h1>
  </header>

  <filter-bar sticky/>

  <md>
## Executive Summary

Across the selected portfolio, booked revenue reached **{{headline.total_revenue | currency_compact}}** across **{{headline.won_deals | integer}}** closed-won deals, delivering an average deal size of **{{headline.avg_deal_size | currency_whole}}** and a blended gross margin of **{{headline.gross_margin | percent_ratio}}**.

Commercial teams achieved **{{headline.plan_attainment | percent_ratio}}** of cumulative target revenue (**{{headline.total_target | currency_compact}}**). Select a region or segment above, or click a cell in the margin matrix below, to recalculate every inline citation in place.
  </md>

  <kpis source="headline">
    <kpi col="total_revenue" title="Booked Revenue" fmt="currency" currency="USD"/>
    <kpi col="gross_margin" title="Gross Margin" fmt="percent-ratio"/>
    <kpi col="plan_attainment" title="Plan Attainment" fmt="percent-ratio"/>
    <kpi col="avg_deal_size" title="Avg Deal Size" fmt="currency" currency="USD"/>
  </kpis>

  <chart source="cohort_matrix" type="heatmap"
         x="quarter" y="segment" value="margin_pct" fmt="percent-unit"
         click-filter="segment" height="320"
         title="Quarterly Gross Margin % by Segment"
         subtitle="Click any cell to cross-filter the memo by segment."/>

  <data-table source="segment_summary" title="Segment &amp; Region Scorecard"
              sort="revenue desc" totals="true">
    <column col="segment" label="Segment"/>
    <column col="region" label="Region"/>
    <column col="revenue" label="Revenue" fmt="currency" currency="USD" bar/>
    <column col="target_revenue" label="Target" fmt="currency" currency="USD"/>
    <column col="gross_margin" label="Gross Margin" fmt="percent-ratio" decimals="1"/>
    <column col="won_deals" label="Won Deals" fmt="integer"/>
  </data-table>
</body>
</html>
