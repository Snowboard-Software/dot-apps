-- Reusable quarterly segment performance matrix (referenced via <query src="queries/segment_quarter_matrix.sql"/>)
SELECT
  strftime(order_date, '%Y') || '-Q' || CAST(quarter(order_date) AS VARCHAR) AS quarter,
  segment,
  ROUND(SUM(revenue), 0) AS revenue,
  ROUND(SUM(target_revenue), 0) AS target_revenue,
  ROUND((SUM(revenue) - SUM(cost)) / NULLIF(SUM(revenue), 0) * 100.0, 1) AS margin_pct,
  SUM(won_deals) AS won_deals
FROM orders
WHERE ($segment IS NULL OR segment = $segment)
  AND ($region IS NULL OR region IN ($region))
GROUP BY 1, 2
ORDER BY 1 ASC, 2 ASC
