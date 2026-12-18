-- SCRUM-84 / SCRUM-30: revenue, cost and refunds per day, for the chart.
-- $1 = start date, $2 = end date (YYYY-MM-DD). Both days are included.
-- Same query as salesWorkspace() in backend/src/sales.js.
--
-- Rules:
-- 1. Sales use the price and cost saved on the order (sale time),
--    never today's product price or cost.
-- 2. If the Product Manager gave no cost, the order saved 50% of the price.
-- 3. Cancelled orders are not counted.
-- 4. A refund is counted on the day it was approved (UTC date), and its
--    cost comes back (returned_cost), so profit goes down only by the margin.
--
-- Profit for a day = gross - refunds - cost + returned_cost
WITH events AS (
    -- (a) sales of each day
    SELECT o.order_date AS day,
           sum(i.unit_price * i.quantity) AS gross,
           sum(i.unit_cost * i.quantity) AS cost,
           0::numeric AS refunds,
           0::numeric AS returned_cost
    FROM orders o
    JOIN order_items i ON i.order_id = o.id
    WHERE o.status <> 'Cancelled'
      AND o.order_date BETWEEN $1 AND $2
    GROUP BY o.order_date

    UNION ALL

    -- (b) approved refunds of each day
    SELECT (f.approved_at AT TIME ZONE 'UTC')::date AS day,
           0,
           0,
           sum(f.amount),
           sum(f.returned_cost)
    FROM refunds f
    WHERE (f.approved_at AT TIME ZONE 'UTC')::date BETWEEN $1 AND $2
    GROUP BY day
)
SELECT day,
       sum(gross) AS gross,
       sum(cost) AS cost,
       sum(refunds) AS refunds,
       sum(returned_cost) AS returned_cost,
       sum(gross) - sum(refunds) - sum(cost) + sum(returned_cost) AS profit
FROM events
GROUP BY day
ORDER BY day;
