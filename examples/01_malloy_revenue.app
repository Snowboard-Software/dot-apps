<!doctype html>
<html lang="en">
<head>
  <title>Malloy Revenue Pulse</title>
  <meta name="category" content="BI &amp; Semantic">
  <meta name="description" content="Shared Malloy semantic metrics with live warehouse filters, KPI sparklines, client-side view transforms, and hierarchical pivots.">
  <meta name="model" content="malloy/sales.malloy">
  <meta name="refresh" content="5m">
  <theme style="Nova" color="#245A8D" base="stone" radius="0.6" space="3" card-style="bordered">
    <viz>{"colors": ["#245A8D", "#D88A2E", "#4D9693", "#8FB8D6", "#6D7896", "#C46D5E"]}</viz>
  </theme>

  <filter name="region" type="multi-select" label="Region" column="region"
          model="malloy/sales.malloy" source="orders"/>
  <filter name="segment" type="select" label="Segment" column="segment"
          model="malloy/sales.malloy" source="orders"/>
  <filter name="period" type="date-range" label="Order date" column="order_date"
          default="2025-01-01..2026-12-31"/>

  <!-- View controls drive client-side transforms on NativeChart with zero re-query -->
  <filter name="basis" type="segmented" scope="view" label="Basis"
          options="Raw,Rebase 100,% change" default="Raw"/>
  <filter name="smooth" type="slider" scope="view" label="Smooth (mo)"
          min="1" max="6" step="1" default="1"/>
  <filter name="scale" type="segmented" scope="view" label="Scale"
          options="Linear,Log" default="Linear" disabled-when="basis!=Raw"/>

  <query name="headline" type="malloy" model="malloy/sales.malloy">
    run: orders -> {
      where: ($region is null or region ? $region)
      where: ($segment is null or segment ? $segment)
      where: ($period is null or order_date ? $period)
      aggregate:
        total_revenue
        total_target
        gross_margin
        win_rate
        avg_deal_size
    }
  </query>

  <query name="monthly_revenue" type="malloy" model="malloy/sales.malloy">
    run: orders -> {
      where: ($region is null or region ? $region)
      where: ($segment is null or segment ? $segment)
      where: ($period is null or order_date ? $period)
      group_by: order_month
      aggregate:
        revenue is total_revenue
        target is total_target
        gross_margin
        win_rate
        avg_deal_size
      order_by: order_month asc
    }
  </query>

  <query name="monthly_by_product" type="malloy" model="malloy/sales.malloy">
    run: orders -> {
      where: ($region is null or region ? $region)
      where: ($segment is null or segment ? $segment)
      where: ($period is null or order_date ? $period)
      group_by:
        order_month
        product
      aggregate:
        revenue is total_revenue
      order_by: order_month asc, product asc
    }
  </query>

  <query name="region_segment_pivot" type="malloy" model="malloy/sales.malloy">
    run: orders -> {
      where: ($region is null or region ? $region)
      where: ($segment is null or segment ? $segment)
      where: ($period is null or order_date ? $period)
      group_by:
        region
        segment
        product
      aggregate:
        actual is total_revenue
        target is total_target
        profit is total_profit
      order_by: actual desc
    }
  </query>

  <query name="quarterly_pivot" type="malloy" model="malloy/sales.malloy">
    run: orders -> {
      where: ($region is null or region ? $region)
      where: ($segment is null or segment ? $segment)
      where: ($period is null or order_date ? $period)
      group_by:
        region
        segment
        order_month
      aggregate:
        actual is total_revenue
      order_by: order_month asc
    }
  </query>
</head>
<body class="space-y-4 p-4">
  <header class="space-y-1">
    <h1 class="text-2xl font-semibold tracking-tight">Malloy Revenue Pulse</h1>
    <p class="text-sm opacity-75">
      Shared semantic metrics powered by <code>malloy/sales.malloy</code> with live warehouse filters and instant client-side chart transforms.
    </p>
  </header>

  <filter-bar filters="region,segment,period" sticky/>

  <if source="headline" when="total_revenue == 0">
    <alert type="info" title="No matching orders">
      Widen the date range or clear region/segment filters to restore the view.
    </alert>
  </if>

  <kpis source="headline">
    <kpi col="total_revenue" title="Total Revenue" fmt="currency" currency="USD"
         spark-source="monthly_revenue" spark-x="order_month" spark-y="revenue" spark-compare="target"
         spark-label="Monthly Actual" spark-compare-label="Monthly Target"/>
    <kpi col="gross_margin" title="Gross Margin" fmt="percent"
         spark-source="monthly_revenue" spark-x="order_month" spark-y="gross_margin"/>
    <kpi col="win_rate" title="Win Rate" fmt="percent"
         spark-source="monthly_revenue" spark-x="order_month" spark-y="win_rate"/>
    <kpi col="avg_deal_size" title="Avg Deal Size" fmt="currency" currency="USD"
         spark-source="monthly_revenue" spark-x="order_month" spark-y="avg_deal_size"/>
  </kpis>

  <filter-bar filters="basis,smooth,scale"/>

  <grid cols="2">
    <chart source="monthly_revenue" type="line" x="order_month" y="revenue,target"
           fmt="currency" currency="USD" dash-series="target"
           view-normalize="basis" view-smooth="smooth" view-scale="scale"
           title="Monthly Revenue vs. Target"
           subtitle="Actual vs. plan with instant client-side view transforms."/>
    <chart source="monthly_by_product" type="stacked-bar" x="order_month" y="revenue" series="product"
           fmt="currency" currency="USD" show-values="false"
           title="Revenue Mix by Product"
           subtitle="Monthly contribution across all four product lines."/>
  </grid>

  <tabs>
    <tab label="Performance Hierarchy">
      <data-table source="region_segment_pivot" title="Performance Hierarchy (Region → Segment → Product)"
                  group-by="region,segment,product" group-label="Account Mix" sort="actual desc" visible-rows="12">
        <column col="actual" label="Revenue" fmt="currency" currency="USD"/>
        <column col="target" label="Target" fmt="currency" currency="USD"/>
        <column name="vs_target" label="vs Target" formula="actual / target - 1" fmt="percent" decimals="1" color-by="sign"/>
        <column name="share" label="% Share" formula="actual / total(actual)" fmt="percent" decimals="1" bar/>
        <column col="profit" label="Gross Profit" fmt="currency" currency="USD"/>
        <column name="margin" label="Margin" formula="profit / actual" fmt="percent" decimals="1"/>
      </data-table>
    </tab>
    <tab label="Quarterly Pivot">
      <data-table source="quarterly_pivot" title="Quarterly Revenue Pivot (Year → Quarter)"
                  group-by="region,segment" group-label="Region / Segment"
                  pivot="order_month:year, order_month:quarter" pivot-expand="all"
                  pivot-subtotals="false" sort="actual desc" visible-rows="12">
        <column col="actual" label="Revenue" fmt="currency" currency="USD" units="k"/>
      </data-table>
    </tab>
  </tabs>
</body>
</html>
