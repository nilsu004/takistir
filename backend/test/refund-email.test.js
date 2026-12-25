import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { requestReturn } from '../src/service.js';
import { resolveReturn } from '../src/sales.js';
import { outboxMailer } from '../src/mailer.js';
import {
  MAX_ATTEMPTS,
  loadRefund,
  refundEmail,
  sendPendingRefundEmails,
  sendRefundEmail,
  startRefundEmailWorker,
} from '../src/refund-email.js';
import { buy, buyer, salesperson } from './order-fixtures.js';
import { card } from './payment.js';
import { freshDb, stopServer } from './postgres.js';

// SCRUM-94: the customer is emailed when a refund is approved (R16).

after(stopServer);

function recordingMailer({ failures = 0 } = {}) {
  const sent = [];
  let left = failures;
  return {
    sent,
    async send(message) {
      if (left > 0) {
        left -= 1;
        throw new Error('injected mail failure');
      }
      sent.push(message);
    },
  };
}

const emails = async (db) =>
  (
    await db.query(
      'SELECT return_id, status, attempt_count FROM refund_emails ORDER BY return_id',
    )
  ).rows;

/** A delivered order with a return request for 1 × TK-001 and 1 × TK-002. */
async function returnRequest(db) {
  const order = await buy(db, [
    { id: 'TK-001', qty: 2 },
    { id: 'TK-002', qty: 1 },
  ]);
  await db.query("UPDATE orders SET status='Delivered' WHERE id=$1", [order]);
  await db.tx((c) =>
    requestReturn(c, buyer, order, { 'TK-001': 1, 'TK-002': 1 }),
  );
  const id = (
    await db.query('SELECT id FROM return_requests WHERE order_id=$1', [order])
  ).rows[0].id;
  return { order, id };
}
const decide = (db, id, action, body = {}) =>
  db.tx((c) => resolveReturn(c, salesperson, id, action, body));
async function approved(db) {
  const r = await returnRequest(db);
  await decide(db, r.id, 'receive', { confirmed: true });
  await decide(db, r.id, 'approve');
  return r;
}

test('approval queues exactly one email; receiving, rejecting and repeats queue none', async (t) => {
  const { db } = await freshDb(t);
  const kept = await returnRequest(db);
  await decide(db, kept.id, 'receive', { confirmed: true });
  assert.deepEqual(await emails(db), []);
  const rejected = await returnRequest(db);
  await decide(db, rejected.id, 'reject', { reason: 'Item was worn.' });
  assert.deepEqual(await emails(db), []);

  await Promise.all([1, 2, 3].map(() => decide(db, kept.id, 'approve')));
  await decide(db, kept.id, 'approve');
  assert.deepEqual(await emails(db), [
    { return_id: kept.id, status: 'pending', attempt_count: 0 },
  ]);
});

test('a failed approval queues no email', async (t) => {
  const { db } = await freshDb(t);
  const r = await returnRequest(db);
  await decide(db, r.id, 'receive', { confirmed: true });
  await db.query(`CREATE FUNCTION fail_notice() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'injected notification failure'; END $$;
    CREATE TRIGGER fail_notice BEFORE INSERT ON demo_notifications
    FOR EACH ROW EXECUTE FUNCTION fail_notice()`);
  await assert.rejects(decide(db, r.id, 'approve'), /injected/);
  assert.deepEqual(await emails(db), []);
});

test('the email keeps the purchased product name after a rename and removal', async (t) => {
  const { db } = await freshDb(t);
  const { id } = await approved(db);
  const { rows } = await db.query(
    "SELECT name FROM products WHERE code='TK-001'",
  );
  const oldName = rows[0].name;
  await db.query(
    "UPDATE products SET name='Renamed product', archived=TRUE WHERE code='TK-001'",
  );

  const refund = await db.tx((c) => loadRefund(c, id));
  assert.equal(refund.items.length, 2);
  const { text } = refundEmail(refund);
  assert(text.includes(oldName));
  assert(!text.includes('Renamed product'));
});

test('the email names the order, items and the discounted price actually paid', async (t) => {
  const { db } = await freshDb(t);
  // A 20 % campaign price at purchase time ...
  await db.query("UPDATE products SET price=price*0.8 WHERE code='TK-001'");
  const paid = Number(
    (await db.query("SELECT price FROM products WHERE code='TK-001'")).rows[0]
      .price,
  );
  const { order, id } = await returnRequest(db);
  // ... that ended before the refund was approved.
  await db.query("UPDATE products SET price=price/0.8 WHERE code='TK-001'");
  await decide(db, id, 'receive', { confirmed: true });
  await decide(db, id, 'approve');

  const refund = await db.tx((c) => loadRefund(c, id));
  const stored = Number(
    (await db.query('SELECT amount FROM refunds WHERE return_id=$1', [id]))
      .rows[0].amount,
  );
  assert.equal(refund.amount, stored);
  assert.equal(
    refund.items.find((i) => Number(i.unitPrice) === paid)?.quantity,
    1,
  );
  const email = refundEmail(refund);
  const customer = (
    await db.query('SELECT name, email FROM users WHERE id=$1', [buyer.id])
  ).rows[0];
  assert.equal(email.to, customer.email);
  assert.match(email.subject, new RegExp(order));
  assert.equal(email.messageId, `<refund-${id}@takistir.local>`);
  assert(email.text.includes(`Hello ${customer.name},`));
  assert(email.text.includes(`Refunded amount: ${stored.toFixed(2)} TRY`));
  assert(email.text.includes(`${paid.toFixed(2)} TRY each`));
  for (const item of refund.items) assert(email.text.includes(item.name));
});

test('a queued refund email is sent once', async (t) => {
  const { db } = await freshDb(t);
  const { id } = await approved(db);
  const mailer = recordingMailer();
  assert.deepEqual(await sendPendingRefundEmails(db, mailer), {
    [id]: 'sent',
  });
  assert.deepEqual(await sendPendingRefundEmails(db, mailer), {});
  assert.equal(await sendRefundEmail(db, id, mailer), null);
  assert.equal(mailer.sent.length, 1);
  const row = (
    await db.query(
      'SELECT status, sent_at FROM refund_emails WHERE return_id=$1',
      [id],
    )
  ).rows[0];
  assert.equal(row.status, 'sent');
  assert(row.sent_at);
});

test('a mail failure keeps the refund, is retried, and stops after the limit', async (t) => {
  const { db } = await freshDb(t);
  const { id } = await approved(db);
  const flaky = recordingMailer({ failures: 1 });
  assert.deepEqual(await sendPendingRefundEmails(db, flaky), {
    [id]: 'failed',
  });
  assert.equal(
    (await db.query('SELECT status FROM return_requests WHERE id=$1', [id]))
      .rows[0].status,
    'Approved',
  );
  assert.deepEqual(await sendPendingRefundEmails(db, flaky), { [id]: 'sent' });
  assert.equal(flaky.sent.length, 1);

  const other = await approved(db);
  const broken = recordingMailer({ failures: Infinity });
  for (let i = 0; i < MAX_ATTEMPTS; i += 1)
    await sendPendingRefundEmails(db, broken);
  assert.deepEqual(await sendPendingRefundEmails(db, broken), {});
  assert.deepEqual(
    (await emails(db)).find((e) => e.return_id === other.id),
    { return_id: other.id, status: 'failed', attempt_count: MAX_ATTEMPTS },
  );
});

test('an interrupted send is retried only while attempts are left, never a sixth time', async (t) => {
  const { db } = await freshDb(t);
  const { id } = await approved(db);
  const mailer = recordingMailer();
  // A sender crashed during its fourth attempt: the expired lease is retried.
  const crash = (attempts) =>
    db.query(
      `UPDATE refund_emails SET status='sending', attempt_count=$2,
         claim_token=gen_random_uuid(), lease_until=now()-interval '1 second'
       WHERE return_id=$1`,
      [id, attempts],
    );
  await crash(MAX_ATTEMPTS - 1);
  assert.deepEqual(await sendPendingRefundEmails(db, mailer), { [id]: 'sent' });
  assert.equal(mailer.sent.length, 1);

  // The same crash on the last attempt: no sixth attempt, recorded as failed.
  const other = await approved(db);
  await db.query(
    `UPDATE refund_emails SET status='sending', attempt_count=$2,
       claim_token=gen_random_uuid(), lease_until=now()-interval '1 second'
     WHERE return_id=$1`,
    [other.id, MAX_ATTEMPTS],
  );
  assert.deepEqual(await sendPendingRefundEmails(db, mailer), {});
  assert.equal(await sendRefundEmail(db, other.id, mailer), null);
  assert.equal(mailer.sent.length, 1);
  assert.deepEqual(
    (await emails(db)).find((e) => e.return_id === other.id),
    { return_id: other.id, status: 'failed', attempt_count: MAX_ATTEMPTS },
  );
});

test('two senders running at the same time send each email once', async (t) => {
  const { db } = await freshDb(t);
  await approved(db);
  await approved(db);
  const mailer = recordingMailer();
  await Promise.all([
    sendPendingRefundEmails(db, mailer),
    sendPendingRefundEmails(db, mailer),
    startRefundEmailWorker(db, mailer, { intervalMs: 60_000 }).runNow(),
  ]);
  assert.equal(mailer.sent.length, 2);
  assert.equal(new Set(mailer.sent.map((m) => m.messageId)).size, 2);
});

test('approving through the API emails the customer after the refund is saved', async (t) => {
  const { db } = await freshDb(t);
  const outbox = await mkdtemp(join(tmpdir(), 'takistir-refund-mail-'));
  t.after(() => rm(outbox, { recursive: true, force: true }));
  const refundEmails = startRefundEmailWorker(db, outboxMailer(outbox), {
    intervalMs: 60_000,
  });
  t.after(() => refundEmails.stop());
  const server = createApp({ db, refundEmails }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  function client() {
    let cookie = '';
    return async (path, method = 'GET', body) => {
      const r = await fetch(base + path, {
        method,
        headers: {
          'Content-Type': 'application/json',
          'X-Takistir-Request': '1',
          ...(cookie && { Cookie: cookie }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
      const set = r.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      return { status: r.status, body: await r.json() };
    };
  }
  const customer = client();
  const sales = client();
  await customer('/auth/login', 'POST', {
    email: 'deniz@example.com',
    password: 'CustomerDemo!24',
  });
  await sales('/auth/login', 'POST', {
    email: 'sales@takistir.local',
    password: 'SalesDemo!24',
  });
  const order = (
    await customer('/orders', 'POST', {
      payment: card(),
      key: randomUUID(),
      items: [{ id: 'TK-001', qty: 1 }],
      address: {
        name: 'Deniz',
        street: 'Demo 1',
        city: 'İstanbul',
        postcode: '34000',
      },
    })
  ).body.data;
  await db.query("UPDATE orders SET status='Delivered' WHERE id=$1", [order]);
  const asked = await customer(`/orders/${order}/returns`, 'POST', {
    selected: { 'TK-001': 1 },
  });
  const id = asked.body.state.orders.find((o) => o.id === order)
    .returnRequests[0].id;
  assert.equal(
    (await sales(`/sales/returns/${id}/approve`, 'POST', {})).status,
    409,
  );
  await sales(`/sales/returns/${id}/receive`, 'POST', { confirmed: true });
  assert.deepEqual(await readdir(outbox).catch(() => []), []);
  assert.equal(
    (await sales(`/sales/returns/${id}/approve`, 'POST', {})).status,
    200,
  );
  await refundEmails.runNow();
  const files = await readdir(outbox);
  assert.deepEqual(files, [`refund-${id}.eml`]);
  const eml = await readFile(join(outbox, files[0]), 'utf8');
  assert.match(eml, /^To: deniz@example\.com/m);
  // The Turkish subject is MIME-encoded, so check the order id and amount.
  assert(eml.includes(`for_order_${order}`));
  assert(eml.includes('Refunded amount: '));
  // A customer can never approve their own refund.
  assert.equal(
    (await customer(`/sales/returns/${id}/approve`, 'POST', {})).status,
    403,
  );
});
