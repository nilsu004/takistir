import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { applyDiscount, saveWishlist } from '../src/sales.js';
import { outboxMailer } from '../src/mailer.js';
import {
  MAX_ATTEMPTS,
  discountEmail,
  loadDiscount,
  sendDiscountEmail,
  sendPendingDiscountEmails,
  startDiscountEmailWorker,
} from '../src/discount-email.js';
import { buyer, salesperson } from './order-fixtures.js';
import { freshDb, stopServer } from './postgres.js';

// Requirement 11: customers are emailed when a wishlist product is discounted.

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
const discount = (db, key, percent = 20, ids = ['TK-001']) =>
  db.tx((c) => applyDiscount(c, salesperson, { key, percent, ids }));
const save = (db, code, user = buyer) =>
  db.tx((c) => saveWishlist(c, user, code, true));
const emails = async (db) =>
  (
    await db.query(
      `SELECT id, operation_id, customer_id, status, attempt_count
       FROM discount_emails ORDER BY operation_id, customer_id`,
    )
  ).rows;
async function addCustomer(db, id) {
  await db.query(
    `INSERT INTO users (id, name, email, role, password_hash)
     VALUES ($1, $2, $3, 'customer', 'x')`,
    [id, `Customer ${id}`, `${id.toLowerCase()}@example.com`],
  );
  return { id, role: 'customer' };
}

test('only customers who saved the product get an email, and retries add none', async (t) => {
  const { db } = await freshDb(t);
  const second = await addCustomer(db, 'CU-SECOND');
  const other = await addCustomer(db, 'CU-OTHER');
  await save(db, 'TK-001');
  await save(db, 'TK-001', second);
  await save(db, 'TK-002', other);
  await Promise.all([1, 2, 3].map(() => discount(db, 'campaign')));
  assert.deepEqual(
    (await emails(db)).map((e) => [e.customer_id, e.status]),
    [
      [buyer.id, 'pending'],
      [second.id, 'pending'],
    ],
  );
});

test('no email when the price does not decrease', async (t) => {
  const { db } = await freshDb(t);
  await save(db, 'TK-001');
  await discount(db, 'a', 20);
  await discount(db, 'b', 20); // the same discount again
  await discount(db, 'c', 10); // a smaller discount raises the price
  await discount(db, 'd', 0); // the campaign ends
  assert.deepEqual(
    (await emails(db)).map((e) => e.operation_id),
    ['a'],
  );
});

test('one email lists every saved product with the prices of that campaign', async (t) => {
  const { db } = await freshDb(t);
  await db.query(
    "UPDATE products SET list_price=100, price=100 WHERE code='TK-001'",
  );
  await db.query(
    "UPDATE products SET list_price=59.99, price=59.99 WHERE code='TK-002'",
  );
  await save(db, 'TK-001');
  await save(db, 'TK-002');
  await discount(db, 'campaign', 20, ['TK-001', 'TK-002', 'TK-003']);
  const names = (
    await db.query('SELECT code, name FROM products ORDER BY code')
  ).rows;
  const name = (code) => names.find((p) => p.code === code).name;
  // Later changes do not alter an email that is still waiting.
  await discount(db, 'ended', 0, ['TK-001', 'TK-002']);
  await db.query("UPDATE products SET name='Renamed' WHERE code='TK-001'");

  const queued = await emails(db);
  assert.equal(queued.length, 1);
  const email = discountEmail(await loadDiscount(db, queued[0].id));
  const customer = (
    await db.query('SELECT name, email FROM users WHERE id=$1', [buyer.id])
  ).rows[0];
  assert.equal(email.to, customer.email);
  assert.equal(email.subject, 'Takıştır: 20% off 2 wishlist products');
  assert.equal(email.messageId, `<discount-${queued[0].id}@takistir.local>`);
  assert(email.text.includes(`Hello ${customer.name},`));
  assert(
    email.text.includes(`- ${name('TK-001')}: 80.00 TRY (was 100.00 TRY)`),
  );
  assert(email.text.includes(`- ${name('TK-002')}: 47.99 TRY (was 59.99 TRY)`));
  assert(!email.text.includes(name('TK-003')));
});

test('a second discount shows the price just before it, not the list price', async (t) => {
  const { db } = await freshDb(t);
  await db.query(
    "UPDATE products SET list_price=100, price=100 WHERE code='TK-001'",
  );
  await save(db, 'TK-001');
  await discount(db, 'a', 20); // 100 -> 80
  await discount(db, 'b', 30); // 80 -> 70
  const [first, second] = await Promise.all(
    (await emails(db)).map(async (e) =>
      discountEmail(await loadDiscount(db, e.id)),
    ),
  );
  assert.match(first.text, /: 80\.00 TRY \(was 100\.00 TRY\)$/m);
  assert.match(
    second.text,
    /: 70\.00 TRY \(was 80\.00 TRY, list price 100\.00 TRY\)$/m,
  );
});

test('a failed campaign changes no price and queues no email', async (t) => {
  const { db } = await freshDb(t);
  await save(db, 'TK-001');
  const price = async () =>
    (await db.query("SELECT price FROM products WHERE code='TK-001'")).rows[0]
      .price;
  const before = await price();
  await db.query(`CREATE FUNCTION fail_email() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'injected queue failure'; END $$;
    CREATE TRIGGER fail_email BEFORE INSERT ON discount_emails
    FOR EACH ROW EXECUTE FUNCTION fail_email()`);
  await assert.rejects(discount(db, 'campaign'), /injected/);
  assert.equal(await price(), before);
  assert.deepEqual(await emails(db), []);
  assert.equal(
    (await db.query('SELECT 1 FROM demo_notifications')).rowCount,
    0,
  );
});

test('a mail failure keeps the discount, is retried, and stops after the limit', async (t) => {
  const { db } = await freshDb(t);
  await save(db, 'TK-001');
  await discount(db, 'a', 20);
  const [{ id }] = await emails(db);
  const flaky = recordingMailer({ failures: 1 });
  assert.deepEqual(await sendPendingDiscountEmails(db, flaky), {
    [id]: 'failed',
  });
  assert.equal(
    (
      await db.query(
        "SELECT discount_percent FROM products WHERE code='TK-001'",
      )
    ).rows[0].discount_percent,
    20,
  );
  assert.deepEqual(await sendPendingDiscountEmails(db, flaky), {
    [id]: 'sent',
  });
  assert.deepEqual(await sendPendingDiscountEmails(db, flaky), {});
  assert.equal(await sendDiscountEmail(db, id, flaky), null);
  assert.equal(flaky.sent.length, 1);

  await discount(db, 'b', 30);
  const broken = recordingMailer({ failures: Infinity });
  for (let i = 0; i < MAX_ATTEMPTS; i += 1)
    await sendPendingDiscountEmails(db, broken);
  assert.deepEqual(await sendPendingDiscountEmails(db, broken), {});
  const last = (await emails(db)).find((e) => e.operation_id === 'b');
  assert.equal(last.status, 'failed');
  assert.equal(last.attempt_count, MAX_ATTEMPTS);
});

test('an interrupted send is retried only while attempts are left', async (t) => {
  const { db } = await freshDb(t);
  await save(db, 'TK-001');
  const mailer = recordingMailer();
  const crash = (operation, attempts) =>
    db.query(
      `UPDATE discount_emails SET status='sending', attempt_count=$2,
         claim_token=gen_random_uuid(), lease_until=now()-interval '1 second'
       WHERE operation_id=$1`,
      [operation, attempts],
    );
  await discount(db, 'a', 20);
  await crash('a', MAX_ATTEMPTS - 1);
  assert.deepEqual(Object.values(await sendPendingDiscountEmails(db, mailer)), [
    'sent',
  ]);
  await discount(db, 'b', 30);
  await crash('b', MAX_ATTEMPTS);
  assert.deepEqual(await sendPendingDiscountEmails(db, mailer), {});
  assert.equal(mailer.sent.length, 1);
  assert.equal(
    (await emails(db)).find((e) => e.operation_id === 'b').status,
    'failed',
  );
});

test('two senders running at the same time send each email once', async (t) => {
  const { db } = await freshDb(t);
  await save(db, 'TK-001');
  await save(db, 'TK-001', await addCustomer(db, 'CU-SECOND'));
  await discount(db, 'campaign');
  const mailer = recordingMailer();
  const worker = startDiscountEmailWorker(db, mailer, { intervalMs: 60_000 });
  t.after(() => worker.stop());
  await Promise.all([
    sendPendingDiscountEmails(db, mailer),
    sendPendingDiscountEmails(db, mailer),
    worker.runNow(),
  ]);
  assert.equal(mailer.sent.length, 2);
  assert.equal(new Set(mailer.sent.map((m) => m.to)).size, 2);
});

test('applying a discount through the API emails the customer', async (t) => {
  const { db } = await freshDb(t);
  const outbox = await mkdtemp(join(tmpdir(), 'takistir-discount-mail-'));
  t.after(() => rm(outbox, { recursive: true, force: true }));
  const discountEmails = startDiscountEmailWorker(db, outboxMailer(outbox), {
    intervalMs: 60_000,
  });
  t.after(() => discountEmails.stop());
  let kicks = 0;
  const server = createApp({
    db,
    discountEmails: {
      kick() {
        kicks += 1;
      },
    },
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  async function login(email, password) {
    let cookie = '';
    const call = async (path, method, body = {}) => {
      const r = await fetch(base + path, {
        method,
        headers: {
          'Content-Type': 'application/json',
          'X-Takistir-Request': '1',
          Cookie: cookie,
        },
        body: JSON.stringify(body),
      });
      cookie = r.headers.get('set-cookie')?.split(';')[0] ?? cookie;
      await r.arrayBuffer();
      return r.status;
    };
    assert.equal(await call('/auth/login', 'POST', { email, password }), 200);
    return call;
  }
  const customer = await login('deniz@example.com', 'CustomerDemo!24');
  const sales = await login('sales@takistir.local', 'SalesDemo!24');
  await customer('/wishlist/items/TK-001', 'PUT');
  const campaign = { ids: ['TK-001'], percent: 20, key: 'campaign' };
  assert.equal(await customer('/sales/discounts', 'POST', campaign), 403);
  assert.equal(kicks, 0);
  assert.equal(await sales('/sales/discounts', 'POST', campaign), 200);
  assert.equal(kicks, 1);

  await discountEmails.runNow();
  const [{ id }] = await emails(db);
  assert.deepEqual(await readdir(outbox), [`discount-${id}.eml`]);
  const eml = await readFile(join(outbox, `discount-${id}.eml`), 'utf8');
  assert.match(eml, /^To: deniz@example\.com/m);
  assert(eml.includes('Luna Pearl Necklace'));
});
