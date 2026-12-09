BEGIN;

-- Add the demo bracelets (shared/seed.js TK-021..TK-023) to databases that were
-- seeded before they existed. TK-021 is the demo's one-unit "Product B".
-- A fresh database has no categories yet, so nothing is inserted here and the
-- seed loads these products instead. Existing codes or serials are left alone.
INSERT INTO products (code, category_id, name, model, serial_number,
  description, stock_quantity, price, warranty_status, distributor, material,
  image, collection, popularity, list_price, seed_rating, seed_rating_count)
SELECT b.code, c.id, b.name, b.model, b.serial, b.description, b.stock,
  b.price, b.warranty, b.distributor, b.material, b.image, b.collection,
  b.popularity, b.price, b.rating, b.rating_count
FROM (
  VALUES
    ('TK-021', 'Natural Stone Gold Bracelet', 'BRC-STN-01', 'TKS-BRC-0001',
     'Gold-plated bracelet with small natural stone beads; adjustable clasp.',
     1, 1190.00, '1 year', 'Ege Takı Dağıtım A.Ş.',
     'Gold-plated brass / natural stone', 'natural-stone-gold-bracelet.jpg',
     'Stone collection', 10, 4.6, 5),
    ('TK-022', 'Silver Chain Bracelet', 'BRC-SLV-02', 'TKS-BRC-0002',
     'Fine 925 silver link chain bracelet for everyday wear.',
     25, 850.00, '6 months', 'Boğaziçi Gümüş Ltd.',
     '925 sterling silver', 'silver-chain-bracelet.jpg',
     'Everyday collection', 17, 4.5, 7),
    ('TK-023', 'Gold Bangle Bracelet', 'BRC-GLD-03', 'TKS-BRC-0003',
     'Slim polished gold-plated bangle with a hinged opening.',
     10, 1350.00, '1 year', 'Marmara Aksesuar Tic.',
     'Gold-plated stainless steel', 'gold-bangle-bracelet.jpg',
     'Sol collection', 22, 4.7, 8)
) AS b(code, name, model, serial, description, stock, price, warranty,
       distributor, material, image, collection, popularity, rating, rating_count)
JOIN categories c ON lower(btrim(c.name)) = 'bracelets'
WHERE NOT EXISTS (
  SELECT 1 FROM products p
  WHERE lower(p.code) = lower(b.code) OR p.serial_number = b.serial
);

COMMIT;
