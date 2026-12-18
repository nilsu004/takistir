BEGIN;

-- SCRUM-96: save who sent each support message.
-- Guests have no user, so their messages keep it empty.
ALTER TABLE support_messages
  ADD COLUMN sender_user_id VARCHAR(60) REFERENCES users(id) ON DELETE RESTRICT;

-- Fill old messages from their conversation.
UPDATE support_messages m
SET sender_user_id = c.customer_id
FROM support_conversations c
WHERE m.conversation_id = c.id AND m.sender_kind = 'customer';

UPDATE support_messages m
SET sender_user_id = c.agent_id
FROM support_conversations c
WHERE m.conversation_id = c.id AND m.sender_kind = 'agent';

ALTER TABLE support_messages
  ADD CONSTRAINT support_message_sender_valid CHECK (
    (sender_kind = 'guest' AND sender_user_id IS NULL) OR
    (sender_kind IN ('customer', 'agent') AND sender_user_id IS NOT NULL));

CREATE INDEX support_messages_sender ON support_messages(sender_user_id);

COMMIT;
