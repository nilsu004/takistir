BEGIN;

-- Update only the original catalogue entries that still use their demo artwork.
-- Old image files remain available to saved orders and other products.
UPDATE products AS product
SET image = photo.new_image,
    detail_image = CASE
      WHEN product.code = 'TK-001' AND product.detail_image = 'necklace-detail.svg' THEN NULL
      ELSE product.detail_image
    END
FROM (
  VALUES
    ('TK-001', 'LN-2026-001', 'necklace-card.svg', 'luna-pearl-necklace.jpg'),
    ('TK-002', 'AU-2026-002', 'earrings-card.svg', 'aurea-hoop-earrings.jpg'),
    ('TK-003', 'SL-2026-003', 'ring-card.svg', 'sol-gold-ring.jpg'),
    ('TK-004', 'PR-2026-004', 'necklace-card.svg', 'pearl-drop-earrings.jpg'),
    ('TK-005', 'TKS-RNG-0002', 'ring-card.svg', 'gold-plated-signet-ring.jpg'),
    ('TK-006', 'TKS-RNG-0003', 'ring-card.svg', 'emerald-stone-ring.jpg'),
    ('TK-007', 'TKS-RNG-0004', 'ring-card.svg', 'twisted-rope-ring.jpg'),
    ('TK-008', 'TKS-RNG-0005', 'ring-card.svg', 'black-steel-ring.jpg'),
    ('TK-009', 'TKS-NCK-0002', 'necklace-card.svg', 'initial-letter-necklace.jpg'),
    ('TK-010', 'TKS-NCK-0003', 'necklace-card.svg', 'evil-eye-pendant.jpg'),
    ('TK-011', 'TKS-NCK-0004', 'necklace-card.svg', 'layered-chain-necklace.jpg'),
    ('TK-012', 'TKS-NCK-0005', 'necklace-card.svg', 'moon-and-star-choker.jpg'),
    ('TK-013', 'TKS-EAR-0003', 'earrings-card.svg', 'statement-tassel-earrings.jpg'),
    ('TK-014', 'TKS-EAR-0004', 'earrings-card.svg', 'geometric-drop-earrings.jpg'),
    ('TK-015', 'TKS-EAR-0005', 'earrings-card.svg', 'crystal-ear-cuff.jpg'),
    ('TK-016', 'TKS-WTC-0001', 'watch-card.svg', 'classic-leather-watch.jpg'),
    ('TK-017', 'TKS-WTC-0002', 'watch-card.svg', 'steel-chronograph-watch.jpg'),
    ('TK-018', 'TKS-WTC-0003', 'watch-card.svg', 'minimalist-mesh-watch.jpg'),
    ('TK-019', 'TKS-WTC-0004', 'watch-card.svg', 'digital-sport-watch.jpg'),
    ('TK-020', 'TKS-WTC-0005', 'watch-card.svg', 'rose-gold-womens-watch.jpg')
) AS photo(code, serial_number, old_image, new_image)
WHERE product.code = photo.code
  AND product.serial_number = photo.serial_number
  AND product.image = photo.old_image;

COMMIT;
