-- SCRUM-45: product search by name or description ($1 = search text).
-- Same rules as the search API: the text is trimmed, % _ and ! are matched
-- literally (not as LIKE wildcards), and deleted (archived) products or
-- categories are never returned. Out-of-stock products are still returned.
WITH q AS (
    SELECT '%' || regexp_replace(btrim($1, E' \t\r\n'), '([!%_])', '!\1', 'g') || '%' AS pattern
)
SELECT p.id, p.name, p.description, p.price, p.stock_quantity, c.name AS category
FROM products p
JOIN categories c ON c.id = p.category_id
CROSS JOIN q
WHERE NOT p.archived
  AND NOT c.archived
  AND (p.name ILIKE q.pattern ESCAPE '!'
       OR p.description ILIKE q.pattern ESCAPE '!')
ORDER BY p.price ASC;
