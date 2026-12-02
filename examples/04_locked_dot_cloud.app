<!doctype html>
<html lang="en">
<head>
  <title>Locked Dot Cloud Report (Zero-LLM Replay)</title>
  <meta name="lead-table" content="orders">
  <theme color="#0284C7" base="stone" radius="0.5" space="3" card-style="bordered"/>

  <filter name="region" type="select" label="Region" column="region" table="orders"/>

  <!-- Authored as natural-language intent in Dot Cloud, executed deterministically from sibling .app.lock -->
  <query name="regional_summary" type="sql" connection="warehouse" lead-table="orders">
    Total revenue and won deals per region, highest revenue first.
  </query>
</head>
<body class="space-y-4 p-4">
  <header class="space-y-1">
    <h1 class="text-2xl font-semibold tracking-tight">Locked Dot Cloud Report</h1>
    <p class="text-sm opacity-75">
      Authored with natural-language queries in Dot Cloud and executed offline with zero LLM tokens via <code>04_locked_dot_cloud.app.lock</code>.
    </p>
  </header>

  <filter-bar/>

  <chart source="regional_summary" type="bar-h" x="region" y="total_revenue"
         fmt="currency" currency="USD" title="Revenue by Region"/>

  <data-table source="regional_summary" title="Regional Breakdown">
    <column col="region" label="Region"/>
    <column col="total_revenue" label="Total Revenue" fmt="currency" currency="USD" bar/>
    <column col="won_deals" label="Won Deals" fmt="integer"/>
  </data-table>
</body>
</html>
