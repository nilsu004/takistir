import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { freshDb, stopServer } from './postgres.js';
import { buyer, salesperson, anotherUser } from './order-fixtures.js';
import {
  createConversation,
  queuedConversations,
  claimConversation,
  closeConversation,
  storeAttachment,
  attachmentFor,
} from '../src/support-storage.js';
after(stopServer);
const customer = { user: buyer };
const agent = { id: 'SA-001', role: 'support-agent' };
const assigned = { user: agent };
const guestCookie = 'test-only-opaque-guest-cookie';
const guest = {
  guestTokenHash: createHash('sha256').update(guestCookie).digest('hex'),
};
const policy = { maxBytes: 1000000 };
const file = {
  key: 'file-1',
  filename: 'return-photo.png',
  mimeType: 'image/png',
  byteSize: 1200,
  sha256: 'a'.repeat(64),
};
async function fixture(t, principal = customer) {
  const { db } = await freshDb(t);
  const id = await db.tx((c) => createConversation(c, principal));
  return { db, id };
}
const save = (db, principal, id, input = file, limit = policy) =>
  db.tx((c) => storeAttachment(c, principal, id, input, limit));
const read = (db, principal, id, fileId) =>
  db.tx((c) => attachmentFor(c, principal, id, fileId));

test('customer and guest ownership are exclusive; the queue exposes no private attachment metadata', async (t) => {
  const { db, id } = await fixture(t);
  const guestId = await db.tx((c) => createConversation(c, guest));
  await save(db, guest, guestId);
  const rows = (
    await db.query(
      'SELECT id,customer_id,guest_token_hash FROM support_conversations ORDER BY customer_id NULLS LAST',
    )
  ).rows;
  assert.deepEqual(rows, [
    { id, customer_id: buyer.id, guest_token_hash: null },
    { id: guestId, customer_id: null, guest_token_hash: guest.guestTokenHash },
  ]);
  assert(!JSON.stringify(rows).includes(guestCookie));
  const queue = await queuedConversations(db, agent);
  assert.equal(queue.length, 2);
  for (const card of queue)
    assert.deepEqual(Object.keys(card).sort(), ['created_at', 'id']);
  await assert.rejects(queuedConversations(db, buyer), { status: 403 });
  await assert.rejects(
    db.tx((c) => createConversation(c, {})),
    { status: 401 },
  );
  await assert.rejects(
    db.tx((c) => createConversation(c, { user: salesperson, ...guest })),
    { status: 403 },
  );
});

test('only one competing agent claims a conversation; claim retries are harmless', async (t) => {
  const { db, id } = await fixture(t);
  const otherAgent = await anotherUser(db, 'SUPPORT-OTHER', 'support-agent');
  const results = await Promise.allSettled(
    [agent, otherAgent].map((u) => db.tx((c) => claimConversation(c, u, id))),
  );
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(results.find((r) => r.status === 'rejected').reason.status, 409);
  const row = (
    await db.query(
      'SELECT agent_id,status FROM support_conversations WHERE id=$1',
      [id],
    )
  ).rows[0];
  const winner = [agent, otherAgent].find((u) => u.id === row.agent_id);
  await db.tx((c) => claimConversation(c, winner, id));
  assert.equal(row.status, 'active');
  assert.deepEqual(await queuedConversations(db, agent), []);
});

test('both directions allow only the conversation owner and assigned agent to read files', async (t) => {
  const { db, id } = await fixture(t);
  const customerFile = await save(db, customer, id);
  await assert.rejects(read(db, assigned, id, customerFile.id), {
    status: 404,
  });
  await db.tx((c) => claimConversation(c, agent, id));
  const agentFile = await save(db, assigned, id, {
    ...file,
    key: 'agent-pdf',
    filename: 'instructions.pdf',
    mimeType: 'application/pdf',
  });
  const otherCustomer = await anotherUser(db, 'SUPPORT-CUSTOMER');
  const otherAgent = await anotherUser(
    db,
    'SUPPORT-UNASSIGNED',
    'support-agent',
  );
  for (const item of [customerFile, agentFile]) {
    for (const principal of [customer, assigned]) {
      const metadata = await read(db, principal, id, item.id);
      assert.equal(metadata.storage_key, item.storageKey);
    }
    for (const principal of [
      { user: otherCustomer },
      { user: otherAgent },
      { user: salesperson },
      guest,
      {},
    ]) {
      await assert.rejects(read(db, principal, id, item.id), { status: 404 });
      await assert.rejects(save(db, principal, id), { status: 404 });
    }
  }
  const second = await db.tx((c) => createConversation(c, customer));
  await assert.rejects(read(db, customer, second, customerFile.id), {
    status: 404,
  });
  await assert.rejects(read(db, customer, 'malformed-id', customerFile.id), {
    status: 404,
  });
});

test('guest attachments require the original hash even after an agent claims the conversation', async (t) => {
  const { db, id } = await fixture(t, guest);
  const attachment = await save(db, guest, id, {
    ...file,
    filename: 'clip.webm',
    mimeType: 'video/webm',
  });
  await db.tx((c) => claimConversation(c, agent, id));
  assert.equal(
    (await read(db, assigned, id, attachment.id)).mime_type,
    'video/webm',
  );
  assert.equal((await read(db, guest, id, attachment.id)).id, attachment.id);
  for (const principal of [
    { guestTokenHash: 'b'.repeat(64) },
    { user: salesperson, ...guest },
    customer,
  ])
    await assert.rejects(read(db, principal, id, attachment.id), {
      status: 404,
    });
  const sender = (
    await db.query('SELECT sender_kind,sender_user_id FROM support_attachments')
  ).rows[0];
  assert.deepEqual(sender, { sender_kind: 'guest', sender_user_id: null });
});

test('attachment retries retain an opaque key and reject changed content or a different sender', async (t) => {
  const { db, id } = await fixture(t);
  const [first, second] = await Promise.all([
    save(db, customer, id),
    save(db, customer, id),
  ]);
  assert.deepEqual(second, first);
  assert.match(first.storageKey, /^[0-9a-f-]{36}$/);
  assert(!first.storageKey.includes(file.filename));
  for (const changed of [
    { byteSize: 1201 },
    { sha256: 'b'.repeat(64) },
    { filename: 'changed.png' },
    { mimeType: 'application/pdf' },
  ])
    await assert.rejects(save(db, customer, id, { ...file, ...changed }), {
      status: 409,
    });
  await db.tx((c) => claimConversation(c, agent, id));
  await assert.rejects(save(db, assigned, id), { status: 409 });
  assert.equal(
    (await db.query('SELECT count(*)::int AS n FROM support_attachments'))
      .rows[0].n,
    1,
  );
});

test('invalid names, MIME types, sizes and digests fail before metadata is stored', async (t) => {
  const { db, id } = await fixture(t);
  for (const invalid of [
    { filename: '../private.pdf' },
    { filename: 'a\\b.pdf' },
    { filename: 'bad\nname.png' },
    { filename: '' },
    { mimeType: 'text/html' },
    { byteSize: 0 },
    { byteSize: 1.5 },
    { byteSize: policy.maxBytes + 1 },
    { sha256: 'not-a-digest' },
    { key: '' },
  ])
    await assert.rejects(save(db, customer, id, { ...file, ...invalid }), {
      status: 400,
    });
  await assert.rejects(
    save(db, customer, id, file, {}),
    /Configure a positive upload size limit/,
  );
  assert.equal(
    (await db.query('SELECT count(*)::int AS n FROM support_attachments'))
      .rows[0].n,
    0,
  );
});

test('closed conversations keep authorized downloads and identical retries but reject new uploads and claims', async (t) => {
  const { db, id } = await fixture(t);
  const attachment = await save(db, customer, id);
  await db.tx((c) => closeConversation(c, customer, id));
  await db.tx((c) => closeConversation(c, customer, id));
  assert.equal((await read(db, customer, id, attachment.id)).id, attachment.id);
  assert.deepEqual(await save(db, customer, id), attachment);
  await assert.rejects(save(db, customer, id, { ...file, key: 'new-file' }), {
    status: 409,
  });
  await assert.rejects(
    db.tx((c) => claimConversation(c, agent, id)),
    { status: 409 },
  );
});

test('database rejects broken ownership, states, senders and foreign keys and preserves referenced history', async (t) => {
  const { db, id } = await fixture(t);
  for (const values of [
    [randomUUID(), null, null],
    [randomUUID(), buyer.id, guest.guestTokenHash],
    [randomUUID(), null, 'invalid'],
  ])
    await assert.rejects(
      db.query(
        'INSERT INTO support_conversations(id,customer_id,guest_token_hash) VALUES ($1,$2,$3)',
        values,
      ),
      { code: '23514' },
    );
  await assert.rejects(
    db.query("UPDATE support_conversations SET status='active' WHERE id=$1", [
      id,
    ]),
    { code: '23514' },
  );
  await assert.rejects(
    db.query(
      "UPDATE support_conversations SET customer_id='missing' WHERE id=$1",
      [id],
    ),
    { code: '23503' },
  );
  const attachment = await save(db, customer, id);
  for (const sql of [
    'UPDATE support_attachments SET byte_size=0 WHERE id=$1',
    "UPDATE support_attachments SET mime_type='text/html' WHERE id=$1",
    'UPDATE support_attachments SET sender_user_id=NULL WHERE id=$1',
    "UPDATE support_attachments SET sha256='bad' WHERE id=$1",
  ])
    await assert.rejects(db.query(sql, [attachment.id]), { code: '23514' });
  await assert.rejects(
    db.query('UPDATE support_attachments SET conversation_id=$2 WHERE id=$1', [
      attachment.id,
      randomUUID(),
    ]),
    { code: '23503' },
  );
  await assert.rejects(
    db.query('DELETE FROM support_conversations WHERE id=$1', [id]),
    { code: '23503' },
  );
});

test('a failed transaction removes a claim and attachment metadata together', async (t) => {
  const { db, id } = await fixture(t);
  await assert.rejects(
    db.tx(async (c) => {
      await claimConversation(c, agent, id);
      await storeAttachment(c, assigned, id, file, policy);
      throw new Error('upload transaction failed');
    }),
    /upload transaction failed/,
  );
  assert.deepEqual(
    (
      await db.query(
        'SELECT status,agent_id FROM support_conversations WHERE id=$1',
        [id],
      )
    ).rows,
    [{ status: 'queued', agent_id: null }],
  );
  assert.equal(
    (await db.query('SELECT count(*)::int AS n FROM support_attachments'))
      .rows[0].n,
    0,
  );
});
