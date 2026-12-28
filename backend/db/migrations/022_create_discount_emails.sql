-- One email per customer and discount campaign (requirement 11). The row is
-- added in the campaign's transaction, next to the in-app notifications; the
-- email itself is sent afterwards, so a mail failure never undoes a discount
-- and a failed send is retried. items keeps the names and prices of that
-- campaign, so a later price change does not alter a waiting email.
BEGIN;
CREATE TABLE discount_emails (
  id UUID PRIMARY KEY,
  operation_id VARCHAR(100) NOT NULL REFERENCES discount_operations(id) ON DELETE RESTRICT,
  customer_id VARCHAR(60) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  items JSONB NOT NULL CHECK (jsonb_typeof(items) = 'array' AND items <> '[]'),
  status VARCHAR(10) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'sending', 'sent', 'failed')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  claim_token UUID,
  lease_until TIMESTAMPTZ,
  sent_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (operation_id, customer_id),
  CONSTRAINT discount_email_claim_state CHECK (
    (status = 'sending' AND claim_token IS NOT NULL AND lease_until IS NOT NULL)
    OR (status <> 'sending' AND claim_token IS NULL AND lease_until IS NULL)
  ),
  CONSTRAINT discount_email_sent_state CHECK (
    (status = 'sent' AND sent_at IS NOT NULL)
    OR (status <> 'sent' AND sent_at IS NULL)
  )
);
CREATE INDEX discount_email_pending ON discount_emails(status, lease_until);
COMMIT;
