import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { invoiceContent } from '../src/invoice-pdf.js';
import { loadInvoice } from '../src/invoices.js';
import { loadRefund, refundEmail } from '../src/refund-email.js';
import { fixture } from './customer-api-fixture.js';
import { buy as buyWithoutCard } from './order-fixtures.js';
import { DECLINED_CARD, card } from './payment.js';
import { stopServer } from './postgres.js';

// SCRUM-150: the last four digits are the only card data the store keeps
// (requirement 17). They appear on the invoice and in the refund email.

after(stopServer);

const NUMBER = '5555 5555 5555 4444';
const CODE = '987';
const EXPIRY = '11/39';

function checkout(customer, payment) {
  return customer('/orders', 'POST', {
    key: randomUUID(),
    items: [{ id: 'TK-001', qty: 1 }],
    address: {
      name: 'Deniz',
      street: 'Demo street 1',
      city: 'İstanbul',
      postcode: '34000',
    },
    payment: card({ number: NUMBER, cvc: CODE, expiry: EXPIRY, ...payment }),
  });
}
const last4 = async (db, id) =>
  (await db.query('SELECT card_last4 FROM orders WHERE id = $1', [id])).rows[0]
    .card_last4;

function noCardData(text, where) {
  const digits = text.replace(/[\s-]/g, '');
  assert(!digits.includes('55555555'), `card number found in ${where}`);
  assert(!digits.includes('55554444'), `card number found in ${where}`);
  assert(!text.includes(`"${CODE}"`), `security code found in ${where}`);
  assert(!/11\s?\/\s?39/.test(text), `expiry date found in ${where}`);
}

test('only the last four digits reach the database and nothing reaches the logs', async (t) => {
  const { db, customer } = await fixture(t);
  const logged = [];
  for (const method of ['log', 'info', 'warn', 'error'])
    t.mock.method(console, method, (...args) =>
      logged.push(args.map(String).join(' ')),
    );
  const paid = await checkout(customer);
  assert.equal(paid.status, 200);
  assert.equal(await last4(db, paid.body.data), '4444');
  // The response of a rejected card must not repeat it either.
  const rejected = await checkout(customer, { cvc: 'x' });
  assert.equal(rejected.status, 400);

  const { rows: tables } = await db.query(
    "SELECT tablename FROM pg_tables WHERE schemaname = 'public'",
  );
  for (const { tablename } of tables) {
    const { rows } = await db.query(
      `SELECT row_to_json(t)::text AS j FROM "${tablename}" t`,
    );
    noCardData(rows.map((r) => r.j).join('\n'), tablename);
  }
  const { rows: columns } = await db.query(
    `SELECT table_name, column_name FROM information_schema.columns
     WHERE table_schema = 'public'
       AND column_name ~ '(card|expiry|cvc|security_code)'`,
  );
  assert.deepEqual(columns, [
    { table_name: 'orders', column_name: 'card_last4' },
  ]);
  noCardData(logged.join('\n'), 'the logs');
  noCardData(JSON.stringify([paid.body, rejected.body]), 'a response');
});

test('a retry keeps the digits of the card that paid; a declined card keeps none', async (t) => {
  const { db, customer } = await fixture(t);
  const count = async () =>
    (await db.query('SELECT count(*)::int AS n FROM orders')).rows[0].n;
  const before = await count();
  assert.equal(
    (await checkout(customer, { number: DECLINED_CARD })).status,
    402,
  );
  assert.equal(await count(), before);
  const { rows: attempts } = await db.query(
    'SELECT row_to_json(m)::text AS j FROM mock_payment_attempts m',
  );
  assert.equal(attempts.length, 1);
  assert(!attempts[0].j.includes('40000000'));

  const body = {
    key: 'same-checkout',
    items: [{ id: 'TK-001', qty: 1 }],
    address: {
      name: 'Deniz',
      street: 'Demo street 1',
      city: 'İstanbul',
      postcode: '34000',
    },
  };
  const first = await customer('/orders', 'POST', {
    ...body,
    payment: card({ number: NUMBER }),
  });
  const retry = await customer('/orders', 'POST', {
    ...body,
    payment: card({ number: '4111 1111 1111 1111' }),
  });
  assert.equal(retry.body.data, first.body.data);
  assert.equal(await last4(db, first.body.data), '4444');
});

test('the database accepts exactly four digits or nothing', async (t) => {
  const { db, buy } = await fixture(t);
  const id = await buy([{ id: 'TK-001', qty: 1 }]);
  const set = (value) =>
    db.query('UPDATE orders SET card_last4 = $2 WHERE id = $1', [id, value]);
  await set('0042');
  assert.equal(await last4(db, id), '0042');
  await set(null);
  for (const value of ['123', '12a4', '    ', ''])
    await assert.rejects(set(value), { code: '23514' }, `"${value}"`);
  await assert.rejects(set('5555555555554444'), { code: '22001' });
});

test('the invoice and the refund email show the card that was used', async (t) => {
  const { db, customer, sales, guest, other, move, order } = await fixture(t);
  const id = (await checkout(customer)).body.data;
  const invoice = await customer(`/orders/${id}/invoice`);
  assert.equal(invoice.body.cardLast4, '4444');
  assert.deepEqual(
    invoiceContent(invoice.body).details.find(([k]) => k === 'Paid with card'),
    ['Paid with card', '**** 4444'],
  );
  assert.equal((await guest(`/orders/${id}/invoice`)).status, 401);
  assert.equal((await other(`/orders/${id}/invoice`)).status, 404);

  await move(id, 'In transit', 'Delivered');
  await customer(`/orders/${id}/returns`, 'POST', {
    selected: { 'TK-001': 1 },
  });
  const [returnRequest] = (await order(id)).returnRequests;
  for (const [action, body] of [
    ['receive', { confirmed: true }],
    ['approve', {}],
  ])
    assert.equal(
      (
        await sales(
          `/sales/returns/${returnRequest.id}/${action}`,
          'POST',
          body,
        )
      ).status,
      200,
    );
  const email = refundEmail(await loadRefund(db, returnRequest.id));
  assert.match(email.text, /the card you paid with \(\*\*\*\* 4444\)\./);
});

test('orders without stored digits still have an invoice and a refund email', async (t) => {
  const { db } = await fixture(t);
  const id = await buyWithoutCard(db);
  const invoice = await loadInvoice(db, id);
  assert.equal(invoice.cardLast4, null);
  assert(
    !invoiceContent({ id, ...invoice }).details.some(
      ([label]) => label === 'Paid with card',
    ),
  );
  const email = refundEmail({
    returnId: 'R-1',
    orderId: id,
    customerName: 'Deniz',
    customerEmail: 'deniz@example.com',
    amount: 10,
    cardLast4: null,
    items: [],
  });
  assert.match(email.text, /the card you paid with\.\n/);
});
