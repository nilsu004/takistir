-- SCRUM-102: ownership and metadata only. File transport belongs to SCRUM-103.
BEGIN;
CREATE TABLE support_conversations (
  id UUID PRIMARY KEY,
  customer_id VARCHAR(60) REFERENCES users(id) ON DELETE RESTRICT,
  guest_token_hash CHAR(64),
  agent_id VARCHAR(60) REFERENCES users(id) ON DELETE RESTRICT,
  status VARCHAR(10) NOT NULL DEFAULT 'queued',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at TIMESTAMPTZ,
  CONSTRAINT support_conversation_one_owner CHECK (
    (customer_id IS NOT NULL) <> (guest_token_hash IS NOT NULL)),
  CONSTRAINT support_guest_hash_valid CHECK (
    guest_token_hash IS NULL OR guest_token_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT support_conversation_state_valid CHECK (
    (status = 'queued' AND agent_id IS NULL AND closed_at IS NULL) OR
    (status = 'active' AND agent_id IS NOT NULL AND closed_at IS NULL) OR
    (status = 'closed' AND closed_at IS NOT NULL))
);
CREATE INDEX support_conversations_customer ON support_conversations(customer_id);
CREATE INDEX support_conversations_agent ON support_conversations(agent_id);
CREATE INDEX support_conversations_queue ON support_conversations(created_at, id)
  WHERE status = 'queued';

CREATE TABLE support_attachments (
  id UUID PRIMARY KEY,
  conversation_id UUID NOT NULL REFERENCES support_conversations(id) ON DELETE RESTRICT,
  sender_kind VARCHAR(10) NOT NULL CHECK (sender_kind IN ('customer','guest','agent')),
  sender_user_id VARCHAR(60) REFERENCES users(id) ON DELETE RESTRICT,
  client_key VARCHAR(100) NOT NULL CHECK (btrim(client_key) <> ''),
  filename VARCHAR(255) NOT NULL CHECK (btrim(filename) <> ''),
  storage_key UUID NOT NULL UNIQUE,
  mime_type VARCHAR(100) NOT NULL CHECK (mime_type IN (
    'application/pdf', 'image/jpeg', 'image/png', 'image/gif', 'image/webp',
    'video/mp4', 'video/webm')),
  byte_size INTEGER NOT NULL CHECK (byte_size > 0),
  sha256 CHAR(64) NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT support_attachment_sender_valid CHECK (
    (sender_kind = 'guest' AND sender_user_id IS NULL) OR
    (sender_kind IN ('customer','agent') AND sender_user_id IS NOT NULL)),
  UNIQUE(conversation_id, client_key)
);
CREATE INDEX support_attachments_conversation ON support_attachments(conversation_id, created_at, id);
CREATE INDEX support_attachments_sender ON support_attachments(sender_user_id);
COMMIT;
