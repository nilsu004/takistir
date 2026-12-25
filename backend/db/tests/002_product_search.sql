-- SCRUM-45: tests for product search
BEGIN;
-- Same search as search_products.sql (keep the two in sync; the Node test
-- backend/test/search-query.test.js runs the file itself)
CREATE FUNCTION pg_temp.search_products(search_text TEXT)
RETURNS TABLE (name VARCHAR, price NUMERIC, stock_quantity INTEGER)
LANGUAGE sql AS $$
    WITH q AS (
        SELECT '%' || regexp_replace(btrim(search_text, E' \t\r\n'), '([!%_])', '!\1', 'g') || '%' AS pattern,
               btrim(lower(regexp_replace(search_text, '[-‐‑‒–—''‘’.,:;/()"“”\s]+', ' ', 'g'))) AS spaced,
               btrim(lower(regexp_replace(regexp_replace(search_text, '[-‐‑‒–—''‘’]+', '', 'g'), '[-‐‑‒–—''‘’.,:;/()"“”\s]+', ' ', 'g'))) AS joined
    )
    SELECT p.name, p.price, p.stock_quantity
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
$$;

INSERT INTO categories (name) VALUES ('Test Category');

INSERT INTO products (category_id, name, model, serial_number, description,
                      stock_quantity, price, warranty_status, distributor)
SELECT c.id, v.name, v.model, v.serial, v.description, v.stock, v.price, '1 year', 'Test Distributor'
FROM categories c,
     (VALUES
        ('Zxqtest Gold Ring', 'T-01', 'TEST-0001', 'Plain ring', 5, 300.00),
        ('Plain Necklace', 'T-02', 'TEST-0002', 'Necklace with a zxqtest charm', 0, 100.00),
        ('Other Watch', 'T-03', 'TEST-0003', 'Nothing special', 3, 200.00),
        ('Zxqtest 100% Silver', 'T-04', 'TEST-0004', 'Sale_item', 2, 150.00),
        ('Zxqtest Old Bracelet', 'T-05', 'TEST-0005', 'Deleted product', 4, 50.00)
     ) AS v(name, model, serial, description, stock, price)
WHERE c.name = 'Test Category';

UPDATE products SET archived = TRUE WHERE serial_number = 'TEST-0005';

DO $$
DECLARE
    n INTEGER;
    first_name TEXT;
BEGIN
    --finds a product by name
    SELECT count(*) INTO n FROM pg_temp.search_products('Zxqtest Gold');
    ASSERT n = 1, 'Test 1 failed: name search should find 1 product';

    --finds a product by description
    SELECT count(*) INTO n FROM pg_temp.search_products('zxqtest charm');
    ASSERT n = 1, 'Test 2 failed: description search should find 1 product';

    --search is not case-sensitive and checks both name and description
    SELECT count(*) INTO n FROM pg_temp.search_products('ZXQTEST');
    ASSERT n = 3, 'Test 3 failed: uppercase search should find 3 products';

    --out-of-stock products are still shown
    SELECT count(*) INTO n FROM pg_temp.search_products('zxqtest') WHERE stock_quantity = 0;
    ASSERT n = 1, 'Test 4 failed: out-of-stock product should be in results';

    --a word that matches nothing returns no products
    SELECT count(*) INTO n FROM pg_temp.search_products('nosuchproduct123');
    ASSERT n = 0, 'Test 5 failed: unknown word should return 0 products';

    --sorted by price, cheapest first
    SELECT s.name INTO first_name FROM pg_temp.search_products('zxqtest') s LIMIT 1;
    ASSERT first_name = 'Plain Necklace', 'Test 6 failed: cheapest product should be first';

    --both search indexes exist
    SELECT count(*) INTO n FROM pg_indexes
    WHERE tablename = 'products'
      AND indexname IN ('products_name_trgm_idx', 'products_description_trgm_idx');
    ASSERT n = 2, 'Test 7 failed: search indexes are missing';

    --% and _ are matched literally, not as wildcards (SCRUM bug)
    SELECT count(*) INTO n FROM pg_temp.search_products('%');
    ASSERT n = 1, 'Test 8 failed: "%" should only find the product with % in its name';
    SELECT count(*) INTO n FROM pg_temp.search_products('_');
    ASSERT n = 1, 'Test 9 failed: "_" should only find the product with _ in its description';

    --spaces around the search text are ignored
    SELECT count(*) INTO n FROM pg_temp.search_products('  Zxqtest Gold  ');
    ASSERT n = 1, 'Test 10 failed: padded search should find 1 product';

    --deleted (archived) products are not returned
    SELECT count(*) INTO n FROM pg_temp.search_products('Old Bracelet');
    ASSERT n = 0, 'Test 11 failed: archived product should not be found';

    --hyphens and spaces are treated alike (SCRUM-146)
    UPDATE products SET description = 'Zxqgold-plated brass' WHERE serial_number = 'TEST-0003';
    SELECT count(*) INTO n FROM unnest(ARRAY['zxqgold plated', 'zxqgold-plated', 'zxqgoldplated']) AS t(term)
    WHERE (SELECT count(*) FROM pg_temp.search_products(t.term)) = 1;
    ASSERT n = 3, 'Test 12 failed: all three spellings should find the product';

    RAISE NOTICE 'All 12 search tests passed';
END $$;

ROLLBACK;