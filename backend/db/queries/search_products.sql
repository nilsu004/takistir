-- SCRUM-45: product search by name or description ($1 = search text).
-- Same rules as the search API: the text is trimmed, % _ and ! are matched
-- literally (not as LIKE wildcards), and deleted (archived) products or
-- categories are never returned. Out-of-stock products are still returned.
-- SCRUM-146: hyphens, apostrophes and spaces are treated alike, so "gold plated",
-- "gold-plated" and "goldplated" find the same products. The patterns are
-- searchBreaks and searchJoiners in shared/catalog-rules.js.
WITH q AS (
    SELECT '%' || regexp_replace(btrim($1::text, E' \t\r\n'), '([!%_])', '!\1', 'g') || '%' AS pattern,
           btrim(lower(regexp_replace($1::text, '[-‐‑‒–—''‘’.,:;/()"“”\s]+', ' ', 'g'))) AS spaced,
           btrim(lower(regexp_replace(regexp_replace($1::text, '[-‐‑‒–—''‘’]+', '', 'g'), '[-‐‑‒–—''‘’.,:;/()"“”\s]+', ' ', 'g'))) AS joined
)
SELECT p.id, p.name, p.description, p.price, p.stock_quantity, c.name AS category
FROM products p
JOIN categories c ON c.id = p.category_id
CROSS JOIN q
WHERE NOT p.archived
  AND NOT c.archived
  AND EXISTS (
      SELECT 1 FROM (VALUES (p.name::text), (p.description)) AS f(value)
      WHERE f.value ILIKE q.pattern ESCAPE '!'
         OR (q.spaced <> '' AND strpos(lower(regexp_replace(f.value, '[-‐‑‒–—''‘’.,:;/()"“”\s]+', ' ', 'g')), q.spaced) > 0)
         OR (q.joined <> '' AND strpos(lower(regexp_replace(regexp_replace(f.value, '[-‐‑‒–—''‘’]+', '', 'g'), '[-‐‑‒–—''‘’.,:;/()"“”\s]+', ' ', 'g')), q.joined) > 0)
  )
ORDER BY p.price ASC;
