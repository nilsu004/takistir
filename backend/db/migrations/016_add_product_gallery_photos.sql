BEGIN;

UPDATE products AS product
SET detail_image = photo.slug || '-on-model.jpg'
FROM (
  VALUES
    ('TK-001', 'luna-pearl-necklace'),
    ('TK-002', 'aurea-hoop-earrings'),
    ('TK-003', 'sol-gold-ring'),
    ('TK-004', 'pearl-drop-earrings'),
    ('TK-005', 'gold-plated-signet-ring'),
    ('TK-006', 'emerald-stone-ring'),
    ('TK-007', 'twisted-rope-ring'),
    ('TK-008', 'black-steel-ring'),
    ('TK-009', 'initial-letter-necklace'),
    ('TK-010', 'evil-eye-pendant'),
    ('TK-011', 'layered-chain-necklace'),
    ('TK-012', 'moon-and-star-choker'),
    ('TK-013', 'statement-tassel-earrings'),
    ('TK-014', 'geometric-drop-earrings'),
    ('TK-015', 'crystal-ear-cuff'),
    ('TK-016', 'classic-leather-watch'),
    ('TK-017', 'steel-chronograph-watch'),
    ('TK-018', 'minimalist-mesh-watch'),
    ('TK-019', 'digital-sport-watch'),
    ('TK-020', 'rose-gold-womens-watch'),
    ('TK-021', 'natural-stone-gold-bracelet'),
    ('TK-022', 'silver-chain-bracelet'),
    ('TK-023', 'gold-bangle-bracelet')
) AS photo(code, slug)
WHERE product.code = photo.code
  AND product.image = photo.slug || '.jpg'
  AND product.detail_image IS NULL;

COMMIT;
