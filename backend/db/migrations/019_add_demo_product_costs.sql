BEGIN;

-- SCRUM-84: documented unit costs (TRY) for the demo products.
-- Requirement 11: the Product Manager sets the cost; when it is empty,
-- reports use 50% of the sale price.
--
-- 1. A fresh database has no products yet, so nothing changes here and the
--    seed (backend/src/seed-costs.js) inserts the same costs.
-- 2. An older database only gets a cost where it is still empty (NULL).
--    A cost the Product Manager entered, even 0, is kept.
-- 3. Old orders are not touched: they keep the cost from the sale time.
-- TK-021..TK-023 stay empty on purpose to show the 50% rule.
-- Keep these numbers the same as backend/src/seed-costs.js
-- (backend/test/sales-report-query.test.js checks this).
UPDATE products p
SET cost = c.cost
FROM (
  VALUES
    ('TK-001', 500.00), ('TK-002', 360.00), ('TK-003', 580.00),
    ('TK-004', 390.00), ('TK-005', 600.00), ('TK-006', 760.00),
    ('TK-007', 250.00), ('TK-008', 280.00), ('TK-009', 520.00),
    ('TK-010', 300.00), ('TK-011', 680.00), ('TK-012', 400.00),
    ('TK-013', 270.00), ('TK-014', 460.00), ('TK-015', 300.00),
    ('TK-016', 2100.00), ('TK-017', 4800.00), ('TK-018', 1500.00),
    ('TK-019', 1300.00), ('TK-020', 1900.00)
) AS c(code, cost)
WHERE p.code = c.code
  AND p.cost IS NULL;

COMMIT;
