-- SCRUM-84: cost data for every product that is still sold.
-- cost           = the cost the Product Manager entered (can be empty)
-- effective_cost = the cost a new sale will save: the entered cost,
--                  or 50% of today's price when it is empty
-- cost_source    = 'entered' or 'default 50%', so the demo can show both
-- An entered 0 stays 0 (COALESCE only replaces NULL).
SELECT p.code,
       p.name,
       p.price,
       p.cost,
       round(COALESCE(p.cost, p.price * 0.5), 2) AS effective_cost,
       CASE WHEN p.cost IS NULL THEN 'default 50%' ELSE 'entered' END AS cost_source
FROM products p
WHERE NOT p.archived
ORDER BY p.code;
