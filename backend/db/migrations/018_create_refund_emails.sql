-- SCRUM-94: one email per approved refund (requirement 16). The row is added
-- in the approval transaction; the email itself is sent afterwards, so a mail
-- failure never undoes a refund and a failed send is retried.
BEGIN;
CREATE TABLE refund_emails (
  return_id VARCHAR(60) PRIMARY KEY REFERENCES refunds(return_id) ON DELETE RESTRICT,
  status VARCHAR(10) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'sending', 'sent', 'failed')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  claim_token UUID,
  lease_until TIMESTAMPTZ,
  sent_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT refund_email_claim_state CHECK (
    (status = 'sending' AND claim_token IS NOT NULL AND lease_until IS NOT NULL)
    OR (status <> 'sending' AND claim_token IS NULL AND lease_until IS NULL)
  ),
  CONSTRAINT refund_email_sent_state CHECK (
    (status = 'sent' AND sent_at IS NOT NULL)
    OR (status <> 'sent' AND sent_at IS NULL)
  )
);
CREATE INDEX refund_email_pending ON refund_emails(status, lease_until);
COMMIT;
