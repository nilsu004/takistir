BEGIN;

CREATE TABLE seasonal_picks (
    product_id INTEGER PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
    position INTEGER NOT NULL UNIQUE CHECK (position > 0)
);

-- Preserve the storefront's original selection when upgrading a seeded database.
INSERT INTO seasonal_picks (product_id, position)
SELECT p.id, pick.position
FROM (VALUES ('TK-001', 1), ('TK-002', 2), ('TK-004', 3)) AS pick(code, position)
JOIN products p ON p.code = pick.code AND NOT p.archived
JOIN categories c ON c.id = p.category_id AND NOT c.archived;

COMMIT;
