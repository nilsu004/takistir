BEGIN;

-- SCRUM-150: the only card data the store keeps (requirement 17), so the
-- invoice and the refund email can say which card was used. The card number,
-- expiry date, security code, card type and hashes of them are never stored.
-- Empty for orders placed before this migration.
ALTER TABLE orders
  ADD COLUMN card_last4 CHAR(4)
  CONSTRAINT orders_card_last4_digits CHECK (card_last4 ~ '^[0-9]{4}$');

COMMIT;
