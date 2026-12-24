import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { freshDb, stopServer } from './postgres.js';
import { buyer } from './order-fixtures.js';
import {
  createConversation,
  claimConversation,
} from '../src/support-storage.js';

after(stopServer);

const agent = { id: 'SA-001', role: 'support-agent' };
const guest = {
  guestTokenHash: createHash('sha256').update('test-guest').digest('hex'),
};
const migration = readFileSync(
  new URL(
    '../db/migrations/019_add_support_message_sender.sql',
    import.meta.url,
  ),
  'utf8',
);

function addMessage(db, conversationId, kind, userId) {
  return db.query(
    `INSERT INTO support_messages(conversation_id, sender_kind, sender_user_id, client_key, body)
     VALUES ($1, $2, $3, $4, 'test')`,
    [conversationId, kind, userId, `${kind}-${Math.random()}`],
  );
}

test('a guest message cannot have a user id', async (t) => {
  const { db } = await freshDb(t);
  const id = await db.tx((c) => createConversation(c, guest));

  await addMessage(db, id, 'guest', null);
  await assert.rejects(addMessage(db, id, 'guest', buyer.id), {
    code: '23514',
  });
});

test('customer and agent messages need a user id', async (t) => {
  const { db } = await freshDb(t);
  const id = await db.tx((c) => createConversation(c, { user: buyer }));

  await addMessage(db, id, 'customer', buyer.id);
  await assert.rejects(addMessage(db, id, 'customer', null), {
    code: '23514',
  });
  await assert.rejects(addMessage(db, id, 'agent', null), { code: '23514' });
});

test('the sender must be a real user', async (t) => {
  const { db } = await freshDb(t);
  const id = await db.tx((c) => createConversation(c, { user: buyer }));

  await assert.rejects(addMessage(db, id, 'customer', 'NO-SUCH-USER'), {
    code: '23503',
  });
});

test('migration 019 fills the sender of old messages', async (t) => {
  const { db } = await freshDb(t);

  // Go back to the old table without the column.
  await db.query(
    'ALTER TABLE support_messages DROP COLUMN sender_user_id CASCADE',
  );

  const customerChat = await db.tx((c) =>
    createConversation(c, { user: buyer }),
  );
  await db.tx((c) => claimConversation(c, agent, customerChat));
  const guestChat = await db.tx((c) => createConversation(c, guest));

  await db.query(
    `INSERT INTO support_messages(conversation_id, sender_kind, client_key, body)
     VALUES ($1, 'customer', 'a', 'old 1'),
            ($1, 'agent', 'b', 'old 2'),
            ($2, 'guest', 'c', 'old 3')`,
    [customerChat, guestChat],
  );

  await db.query(migration);

  const { rows } = await db.query(
    'SELECT body, sender_user_id FROM support_messages ORDER BY id',
  );
  assert.deepEqual(rows, [
    { body: 'old 1', sender_user_id: buyer.id },
    { body: 'old 2', sender_user_id: agent.id },
    { body: 'old 3', sender_user_id: null },
  ]);
});
