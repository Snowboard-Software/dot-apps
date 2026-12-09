<!doctype html>
<html lang="en">
<head>
  <title>Executive Revenue Dashboard</title>
  <meta name="category" content="Benchmark">
  <meta name="description" content="Executive revenue dashboard with instant client-side view transforms and cross-filtering gross margin heatmap.">
  <meta name="connection" content="warehouse">
  <theme color="#245A8D" base="stone" radius="0.5" space="3" card-style="bordered">
    <viz>{"colors": ["#245A8D", "#D88A2E", "#4D9693", "#8FB8D6"]}</viz>
  </theme>

  <filter name="region" type="select" label="Region" column="region" table="orders"/>
  <filter name="segment" type="select" label="Segment" column="segment" table="orders"/>
  <filter name="product" type="select" label="Product" column="product" table="orders"/>

  <filter name="basis" type="segmented" scope="view" label="Basis"
          options="Raw,Rebase 100,% change" default="Raw"/>
  <filter name="smooth" type="slider" scope="view" label="Smooth (mo)"
          min="1" max="6" step="1" default="1"/>
  <filter name="scale" type="segmented" scope="view" label="Scale"
          options="Linear,Log" default="Linear" disabled-when="basis!=Raw"/>

  <query name="headline" type="raw-sql" connection="warehouse">
    SELECT
      ROUND(SUM(revenue), 0) AS total_revenue,
      (SUM(revenue) - SUM(cost)) / NULLIF(SUM(revenue), 0) AS gross_margin,
      SUM(won_deals) AS won_deals,
      ROUND(SUM(revenue) / NULLIF(SUM(won_deals), 0), 2) AS avg_deal_size
    FROM orders
    WHERE ($region IS NULL OR region = $region)
      AND ($segment IS NULL OR segment = $segment)
      AND ($product IS NULL OR product = $product)
  </query>

  <query name="monthly_revenue" type="raw-sql" connection="warehouse">
    SELECT
      strftime(DATE_TRUNC('month', order_date), '%Y-%m-%d') AS order_month,
      ROUND(SUM(revenue), 0) AS revenue,
      ROUND(SUM(target_revenue), 0) AS target
    FROM orders
    WHERE ($region IS NULL OR region = $region)
      AND ($segment IS NULL OR segment = $segment)
      AND ($product IS NULL OR product = $product)
    GROUP BY 1
    ORDER BY 1 ASC
  </query>

  <query name="monthly_by_product" type="raw-sql" connection="warehouse">
    SELECT
      strftime(DATE_TRUNC('month', order_date), '%Y-%m-%d') AS order_month,
      product,
      ROUND(SUM(revenue), 0) AS revenue
    FROM orders
    WHERE ($region IS NULL OR region = $region)
      AND ($segment IS NULL OR segment = $segment)
      AND ($product IS NULL OR product = $product)
    GROUP BY 1, 2
    ORDER BY 1 ASC, 2 ASC
  </query>

  <query name="margin_heatmap" type="raw-sql" connection="warehouse">
    SELECT
      region,
      product,
      ROUND(SUM(revenue - cost) / NULLIF(SUM(revenue), 0) * 100, 1) AS margin_pct
    FROM orders
    WHERE ($region IS NULL OR region = $region)
      AND ($segment IS NULL OR segment = $segment)
      AND ($product IS NULL OR product = $product)
    GROUP BY 1, 2
    ORDER BY 1, 2
  </query>
</head>
<body class="space-y-4 p-4">
  <header class="space-y-1">
    <h1 class="text-2xl font-semibold tracking-tight">Executive Revenue Dashboard</h1>
    <p class="text-sm opacity-75">
      Monthly revenue vs. target, product mix, and cross-filtering gross margin analysis.
    </p>
  </header>

  <filter-bar filters="region,segment,product" sticky/>

  <kpis source="headline">
    <kpi col="total_revenue" title="Total Revenue" fmt="currency" currency="USD"/>
    <kpi col="gross_margin" title="Gross Margin" fmt="percent-ratio"/>
    <kpi col="won_deals" title="Won Deals" fmt="integer"/>
    <kpi col="avg_deal_size" title="Avg Deal Size" fmt="currency" currency="USD"/>
  </kpis>

  <filter-bar filters="basis,smooth,scale"/>

  <grid cols="2">
    <chart source="monthly_revenue" type="line" x="order_month" y="revenue,target"
           fmt="currency" currency="USD" dash-series="target"
           view-normalize="basis" view-smooth="smooth" view-scale="scale"
           title="Monthly Revenue vs. Target"
           subtitle="Toggle Basis, Smooth, or Scale for instant client-side transforms."/>
    <chart source="monthly_by_product" type="stacked-bar" x="order_month" y="revenue" series="product"
           fmt="currency" currency="USD" show-values="false"
           title="Monthly Revenue by Product"
           subtitle="Stacked contribution across all four product lines."/>
  </grid>

  <chart source="margin_heatmap" type="heatmap"
         x="product" y="region" value="margin_pct" fmt="percent-unit"
         click-filter="product" height="320"
         title="Gross Margin % by Region &amp; Product"
         subtitle="Click any cell to cross-filter the dashboard by product."/>
</body>
</html>
