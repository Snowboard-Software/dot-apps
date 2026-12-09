<!doctype html>
<html lang="en">
<head>
  <title>DuckDB SQL Explorer</title>
  <meta name="category" content="SQL &amp; Exploration">
  <meta name="description" content="Direct DuckDB SQL explorer with interactive treemap drill-downs, cross-filtering margin heatmap, and inline formatted citations.">
  <meta name="connection" content="warehouse">
  <meta name="refresh" content="5m">
  <theme color="#245A8D" base="stone" radius="0.5" space="3" card-style="bordered">
    <viz>{"colors": ["#245A8D", "#D88A2E", "#4D9693", "#8FB8D6", "#6D7896", "#C46D5E"]}</viz>
  </theme>

  <filter name="region" type="multi-select" label="Region" column="region" table="orders"/>
  <filter name="product" type="select" label="Product" column="product" table="orders"/>
  <filter name="drill_segment" type="text"/>

  <query name="summary" type="raw-sql" connection="warehouse">
    SELECT
      ROUND(SUM(revenue), 0) AS total_revenue,
      ROUND(SUM(revenue - cost), 0) AS gross_profit,
      SUM(won_deals) AS won_deals,
      ROUND(SUM(revenue) / NULLIF(SUM(won_deals), 0), 2) AS avg_deal_size,
      COUNT(*) AS records
    FROM orders
    WHERE ($region IS NULL OR region IN ($region))
      AND ($product IS NULL OR product = $product)
  </query>

  <query name="portfolio_tree" type="raw-sql" connection="warehouse">
    SELECT region, segment, product, SUM(revenue) AS revenue
    FROM orders
    WHERE ($region IS NULL OR region IN ($region))
      AND ($product IS NULL OR product = $product)
    GROUP BY 1, 2, 3
    ORDER BY revenue DESC
  </query>

  <query name="region_product_heat" type="raw-sql" connection="warehouse">
    SELECT region, product, ROUND(SUM(revenue - cost) / NULLIF(SUM(revenue), 0) * 100, 1) AS margin_pct
    FROM orders
    WHERE ($region IS NULL OR region IN ($region))
      AND ($product IS NULL OR product = $product)
    GROUP BY 1, 2
  </query>

  <query name="region_detail" type="raw-sql" connection="warehouse" on-demand="true">
    SELECT order_id, order_date, region, segment, product, revenue, won_deals
    FROM orders
    WHERE ($region IS NULL OR region IN ($region))
      AND ($product IS NULL OR product = $product)
      AND ($drill_segment IS NULL OR $drill_segment = '' OR segment = $drill_segment)
    ORDER BY revenue DESC
    LIMIT 50
  </query>
</head>
<body class="space-y-4 p-4">
  <header class="space-y-1">
    <h1 class="text-2xl font-semibold tracking-tight">DuckDB SQL Explorer</h1>
    <p class="text-sm opacity-75">
      Direct SQL queries over DuckDB totaling <strong>{{summary.total_revenue | currency_whole}}</strong> across <strong>{{summary.won_deals | integer}}</strong> won deals.
    </p>
  </header>

  <filter-bar filters="region,product"/>

  <kpis source="summary">
    <kpi col="total_revenue" title="Revenue" fmt="currency" currency="USD"/>
    <kpi col="gross_profit" title="Gross Profit" fmt="currency" currency="USD"/>
    <kpi col="won_deals" title="Won Deals" fmt="integer"/>
    <kpi col="avg_deal_size" title="Avg Deal Size" fmt="currency" currency="USD"/>
  </kpis>

  <tabs>
    <tab label="Portfolio Treemap & Margin">
      <grid cols="2">
        <chart id="portfolio-treemap" source="portfolio_tree" type="treemap"
               path="region,segment,product" y="revenue" fmt="currency" currency="USD" height="380"
               title="Revenue Hierarchy"
               subtitle="Click any tile to inspect live underlying order records from DuckDB."/>
        <chart source="region_product_heat" type="heatmap"
               x="product" y="region" value="margin_pct" fmt="percent-unit" height="380"
               click-filter="product"
               title="Gross Margin % by Region & Product"
               subtitle="Click any cell to cross-filter by product line."/>
      </grid>
    </tab>
    <tab label="Product Summary">
      <data-table source="portfolio_tree" title="Segment & Product Summary" sort="revenue desc" totals="true" click-filter="region">
        <column col="region" label="Region"/>
        <column col="segment" label="Segment"/>
        <column col="product" label="Product"/>
        <column col="revenue" label="Revenue" fmt="currency" currency="USD" bar/>
      </data-table>
    </tab>
  </tabs>

  <script>
    dot.tooltip('portfolio-treemap', {
      drillLabel: 'Inspect DuckDB orders',
      async render({ point, dot, signal }) {
        const levels = Object.fromEntries(
          (point.selection?.hierarchy || []).map(h => [h.column, h.value])
        );
        const overrides = {};
        if (levels.region) overrides.region = [levels.region];
        if (levels.product) overrides.product = levels.product;
        if (levels.segment) overrides.drill_segment = levels.segment;

        const res = await dot.query('region_detail', overrides, { signal });
        const cols = [
          { key: 'order_id', label: 'Order ID' },
          { key: 'order_date', label: 'Order Date' },
        ];
        if (!levels.region) cols.push({ key: 'region', label: 'Region' });
        if (!levels.segment) cols.push({ key: 'segment', label: 'Segment' });
        if (!levels.product) cols.push({ key: 'product', label: 'Product' });
        cols.push(
          { key: 'revenue', label: 'Revenue', fmt: 'currency', currency: 'USD' },
          { key: 'won_deals', label: 'Won Deals', fmt: 'integer' },
        );
        return {
          title: point.title || 'Underlying Orders',
          description: 'Live order records queried on-demand from DuckDB.',
          records: {
            rows: res.rows,
            truncated: res.truncated,
            columns: cols,
          },
        };
      },
    });
  </script>
</body>
</html>
