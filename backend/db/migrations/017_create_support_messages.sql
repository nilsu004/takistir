BEGIN;
CREATE TABLE support_messages (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  conversation_id UUID NOT NULL REFERENCES support_conversations(id) ON DELETE RESTRICT,
  sender_kind VARCHAR(10) NOT NULL CHECK (sender_kind IN ('customer', 'guest', 'agent')),
  client_key VARCHAR(100) NOT NULL CHECK (btrim(client_key) <> ''),
  body VARCHAR(2000) NOT NULL CHECK (btrim(body) <> ''),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (conversation_id, sender_kind, client_key)
);
CREATE INDEX support_messages_conversation ON support_messages(conversation_id, id);
COMMIT;
