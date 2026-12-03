<!doctype html>
<html lang="en">
<head>
  <title>Executive Board Memo</title>
  <meta name="category" content="Narrative &amp; Memo">
  <meta name="description" content="Evidence-style executive board memo combining live formatted narrative citations, external SQL queries, heatmaps, and stacked revenue mix.">
  <meta name="connection" content="warehouse">
  <meta name="refresh" content="5m">
  <theme preset="executive"/>

  <filter name="segment" type="select" label="Segment" column="segment" table="orders"/>
  <filter name="region" type="multi-select" label="Region" column="region" table="orders"/>

  <query name="headline" type="raw-sql" connection="warehouse">
    SELECT
      ROUND(SUM(revenue), 0) AS total_revenue,
      ROUND(SUM(target_revenue), 0) AS total_target,
      (SUM(revenue) - SUM(cost)) / NULLIF(SUM(revenue), 0) AS gross_margin,
      SUM(revenue) / NULLIF(SUM(target_revenue), 0) AS plan_attainment,
      SUM(won_deals) AS won_deals,
      ROUND(SUM(revenue) / NULLIF(SUM(won_deals), 0), 2) AS avg_deal_size
    FROM orders
    WHERE ($segment IS NULL OR segment = $segment)
      AND ($region IS NULL OR region IN ($region))
  </query>

  <query name="cohort_matrix" type="raw-sql" connection="warehouse" src="queries/segment_quarter_matrix.sql"/>

  <query name="product_mix" type="raw-sql" connection="warehouse">
    SELECT
      strftime(order_date, '%Y') || '-Q' || CAST(quarter(order_date) AS VARCHAR) AS quarter,
      product,
      ROUND(SUM(revenue), 0) AS revenue
    FROM orders
    WHERE ($segment IS NULL OR segment = $segment)
      AND ($region IS NULL OR region IN ($region))
    GROUP BY 1, 2
    ORDER BY 1 ASC, 2 ASC
  </query>

  <query name="segment_summary" type="raw-sql" connection="warehouse">
    SELECT
      segment,
      region,
      ROUND(SUM(revenue), 0) AS revenue,
      ROUND(SUM(revenue) - SUM(cost), 0) AS gross_profit,
      ROUND(SUM(target_revenue), 0) AS target_revenue,
      SUM(won_deals) AS won_deals
    FROM orders
    WHERE ($segment IS NULL OR segment = $segment)
      AND ($region IS NULL OR region IN ($region))
    GROUP BY 1, 2
    ORDER BY revenue DESC
  </query>
</head>
<body class="space-y-5 p-4 max-w-6xl mx-auto">
  <header class="space-y-1">
    <p class="text-xs font-semibold uppercase tracking-wider opacity-60">Quarterly Board Briefing</p>
    <h1 class="text-2xl font-semibold tracking-tight">Executive Revenue &amp; Margin Memo</h1>
    <p class="text-sm opacity-75">
      Live narrative brief powered by reusable SQL files and inline formatted metric citations.
    </p>
  </header>

  <filter-bar sticky/>

  <md>
## Executive Summary

Across the selected portfolio, booked revenue reached **{{headline.total_revenue | currency_compact}}** across **{{headline.won_deals | integer}}** closed-won deals, delivering an average deal size of **{{headline.avg_deal_size | currency_whole}}** and a blended gross margin of **{{headline.gross_margin | percent_ratio}}**.

- **Plan execution:** Commercial teams achieved **{{headline.plan_attainment | percent_ratio}}** of cumulative target revenue while preserving unit economics across Enterprise, Mid-Market, and SMB cohorts.
- **Interactive memo:** Select any region above or click a segment row in the quarterly margin heatmap below to cross-filter every figure in this narrative in place.
  </md>

  <kpis source="headline">
    <kpi col="total_revenue" title="Booked Revenue" fmt="currency" currency="USD"/>
    <kpi col="gross_margin" title="Gross Margin" fmt="percent-ratio"/>
    <kpi col="won_deals" title="Won Deals" fmt="integer"/>
    <kpi col="avg_deal_size" title="Avg Deal Size" fmt="currency" currency="USD"/>
  </kpis>

  <alert type="info" title="Board Focus Area">
    Plan attainment stands at <strong>{{headline.plan_attainment | percent_ratio}}</strong> on <strong>{{headline.total_revenue | currency_compact}}</strong> booked. Click any segment cell in the heatmap to inspect segment-specific product mix and regional contribution.
  </alert>

  <grid cols="2">
    <chart source="cohort_matrix" type="heatmap"
           x="quarter" y="segment" value="margin_pct" fmt="percent-unit"
           click-filter="segment" height="340"
           title="Quarterly Gross Margin % by Segment"
           subtitle="Powered by queries/segment_quarter_matrix.sql — click a cell to filter by segment."/>
    <chart source="product_mix" type="bar" mode="stacked"
           x="quarter" y="revenue" series="product"
           fmt="currency" currency="USD" stack-total="true" height="340"
           title="Quarterly Revenue Mix by Product"
           subtitle="Stacked revenue contribution across all four product lines."/>
  </grid>

  <data-table source="segment_summary" title="Segment &amp; Region Scorecard"
              group-by="segment,region" group-label="Segment / Region"
              sort="revenue desc" totals="true">
    <column col="revenue" label="Revenue" fmt="currency" currency="USD" bar/>
    <column col="target_revenue" label="Target" fmt="currency" currency="USD"/>
    <column name="attainment" label="Attainment" formula="revenue / target_revenue" fmt="percent" decimals="1"/>
    <column name="gross_margin" label="Gross Margin" formula="gross_profit / revenue" fmt="percent-ratio" decimals="1"/>
    <column col="won_deals" label="Won Deals" fmt="integer"/>
  </data-table>
</body>
</html>
