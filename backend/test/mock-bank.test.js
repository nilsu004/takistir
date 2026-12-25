import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { readCard } from '../src/mock-bank.js';
import { freshDb, stopServer } from './postgres.js';
import { card, DECLINED_CARD } from './payment.js';

after(stopServer);

// SCRUM-58: mock payment handling. The mock bank decides before anything is
// saved; a declined card leaves the order, stock and cart unchanged.

const address = {
  name: 'Deniz Yılmaz',
  street: 'Demo Sok. No: 1',
  city: 'İstanbul',
  postcode: '34000',
};
const NOW = new Date('2026-12-01T10:00:00Z');

function rejects(payment, pattern) {
  assert.throws(
    () => readCard(payment, NOW),
    (e) => e.status === 400 && pattern.test(e.message),
  );
}

async function setup(t) {
  const { db } = await freshDb(t);
  const server = createApp({ db }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  function client() {
    let cookie = '';
    return async (path, method = 'GET', body) => {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          'X-Takistir-Request': '1',
          ...(cookie ? { Cookie: cookie } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      for (const c of res.headers.getSetCookie())
        if (c.startsWith('takistir_session=')) cookie = c.split(';')[0];
      return { status: res.status, body: await res.json() };
    };
  }
  async function buyer() {
    const c = client();
    const r = await c('/auth/register', 'POST', {
      email: 'payer@example.com',
      name: 'Payer',
      password: 'PayerPass!24',
    });
    assert.equal(r.status, 200);
    return c;
  }
  const count = async (sql, params = []) =>
    (await db.query(sql, params)).rows[0].n;
  const stock = (code) =>
    count('SELECT stock_quantity AS n FROM products WHERE code = $1', [code]);
  const attempts = async () =>
    (
      await db.query(
        `SELECT checkout_key, attempt_key, outcome, order_id, amount::float AS amount
         FROM mock_payment_attempts ORDER BY created_at, attempt_key`,
      )
    ).rows;
  const orders = () => count('SELECT count(*)::int AS n FROM orders');
  return { db, client, buyer, stock, attempts, orders };
}

test('valid cards are accepted with spaces; only the documented test card is declined', () => {
  assert.deepEqual(readCard(card({ key: 'a1' }), NOW), {
    key: 'a1',
    approved: true,
    last4: '4242',
  });
  assert.deepEqual(
    readCard(card({ key: 'a2', number: '4111-1111-1111-1111' }), NOW),
    { key: 'a2', approved: true, last4: '1111' },
  );
  assert.deepEqual(readCard(card({ key: 'd1', number: DECLINED_CARD }), NOW), {
    key: 'd1',
    approved: false,
    last4: '0002',
  });
});

test('invalid payment details are rejected without repeating the card number', () => {
  rejects(undefined, /Payment details are required/);
  rejects([], /Payment details are required/);
  rejects(card({ key: ' ' }), /Payment attempt key/);
  rejects(card({ cardholder: '  ' }), /Cardholder name/);
  for (const number of [
    '4242 4242 4242 4241', // fails the Luhn check
    '4242 4242 42', // too short
    '4242 4242 4242 424X',
    4242424242424242,
  ])
    assert.throws(
      () => readCard(card({ number }), NOW),
      (e) =>
        e.status === 400 &&
        /valid card number/.test(e.message) &&
        !e.message.includes('4242'),
    );
  for (const expiry of ['13/30', '1/30', '12-30', '', undefined])
    rejects(card({ expiry }), /MM\/YY/);
  for (const cvc of ['12', '12345', 'abc', 123])
    rejects(card({ cvc }), /security code/);
});

test('a card is valid until the end of its expiry month', () => {
  const lastDay = new Date('2026-11-30T23:59:59Z');
  assert.equal(readCard(card({ expiry: '11/26' }), lastDay).approved, true);
  rejects(card({ expiry: '11/26' }), /expired/);
  assert.equal(readCard(card({ expiry: '12 / 26' }), NOW).approved, true);
});

test('an approved card creates the order and one payment record; the card number and code are never stored', async (t) => {
  const { db, buyer, stock, attempts } = await setup(t);
  const payer = await buyer();
  const payment = card({ number: '4242 4242 4242 4242', cvc: '987' });
  const r = await payer('/orders', 'POST', {
    key: 'paid',
    items: [{ id: 'TK-001', qty: 2, price: 1 }],
    address,
    payment,
  });
  assert.equal(r.status, 200);
  assert.equal(await stock('TK-001'), 10);
  assert.deepEqual(await attempts(), [
    {
      checkout_key: 'paid',
      attempt_key: payment.key,
      outcome: 'succeeded',
      order_id: r.body.data,
      amount: 2500, // server price, not the price sent by the client
    },
  ]);
  // No table contains the card number or the security code.
  const { rows: tables } = await db.query(
    "SELECT tablename FROM pg_tables WHERE schemaname = 'public'",
  );
  for (const { tablename } of tables) {
    const { rows } = await db.query(
      `SELECT row_to_json(t)::text AS j FROM "${tablename}" t`,
    );
    const dump = rows.map((x) => x.j).join('\n');
    assert(!/4242\s?4242/.test(dump), `card number found in ${tablename}`);
    assert(!dump.includes('"987"'), `security code found in ${tablename}`);
  }
  assert(!JSON.stringify(r.body).includes('4242'));
});

test('a declined card records one failed attempt and changes nothing else', async (t) => {
  const { buyer, stock, attempts, orders } = await setup(t);
  const payer = await buyer();
  await payer('/cart/items/TK-001', 'PUT', { qty: 2 });
  const before = await orders();
  const body = {
    key: 'declined-checkout',
    items: [{ id: 'TK-001', qty: 2, price: 1 }],
    address,
    payment: card({ number: DECLINED_CARD }),
  };
  const first = await payer('/orders', 'POST', body);
  assert.equal(first.status, 402);
  assert.match(first.body.error, /declined.*No charge/);
  // Sending the same attempt again does not add another record.
  assert.equal((await payer('/orders', 'POST', body)).status, 402);
  assert.equal(await orders(), before);
  assert.equal(await stock('TK-001'), 12);
  assert.deepEqual(
    (await payer('/cart')).body.items.map((i) => [i.id, i.qty]),
    [['TK-001', 2]],
  );
  assert.deepEqual(await attempts(), [
    {
      checkout_key: 'declined-checkout',
      attempt_key: body.payment.key,
      outcome: 'failed',
      order_id: null,
      amount: 2500,
    },
  ]);
});

test('an invalid order item list never records a mock payment regardless of the card decision', async (t) => {
  const { buyer, stock, attempts, orders } = await setup(t);
  const payer = await buyer();
  const beforeStock = await stock('TK-001');
  const beforeOrders = await orders();
  for (const payment of [card(), card({ number: DECLINED_CARD })]) {
    for (const items of [
      [],
      [null],
      [
        { id: 'TK-001', qty: 1 },
        { id: 'TK-001', qty: 1 },
      ],
      Array.from({ length: 101 }, () => ({ id: 'TK-001', qty: 1 })),
    ]) {
      const result = await payer('/orders', 'POST', {
        key: 'malformed-order',
        address,
        items,
        payment,
      });
      assert.equal(result.status, 400, JSON.stringify(result.body));
    }
  }
  assert.deepEqual(await attempts(), []);
  assert.equal(await stock('TK-001'), beforeStock);
  assert.equal(await orders(), beforeOrders);
});

test('after a decline, the same checkout can be paid with another card once', async (t) => {
  const { buyer, stock, attempts } = await setup(t);
  const payer = await buyer();
  await payer('/cart/items/TK-001', 'PUT', { qty: 1 });
  const checkout = { key: 'retry', items: [{ id: 'TK-001', qty: 1 }], address };
  const declined = card({ number: DECLINED_CARD });
  assert.equal(
    (await payer('/orders', 'POST', { ...checkout, payment: declined })).status,
    402,
  );
  // Reusing the declined attempt key for a different result is refused.
  const reused = await payer('/orders', 'POST', {
    ...checkout,
    payment: card({ key: declined.key }),
  });
  assert.equal(reused.status, 409);
  assert.equal(await stock('TK-001'), 12);

  const approved = card();
  const paid = await payer('/orders', 'POST', {
    ...checkout,
    payment: approved,
  });
  assert.equal(paid.status, 200);
  // A late retry of the paid checkout returns the same order.
  const again = await payer('/orders', 'POST', {
    ...checkout,
    payment: approved,
  });
  assert.equal(again.body.data, paid.body.data);
  assert.equal(await stock('TK-001'), 11);
  assert.deepEqual((await payer('/cart')).body.items, []);
  assert.deepEqual(
    (await attempts()).map((a) => [a.attempt_key, a.outcome]),
    [
      [declined.key, 'failed'],
      [approved.key, 'succeeded'],
    ],
  );
});

test('invalid card details and unavailable items store nothing', async (t) => {
  const { buyer, stock, attempts, orders } = await setup(t);
  const payer = await buyer();
  const before = await orders();
  const order = { key: 'bad', items: [{ id: 'TK-001', qty: 1 }], address };
  for (const payment of [
    undefined,
    card({ number: '4242 4242 4242 4241' }),
    card({ expiry: '01/20' }),
  ])
    assert.equal(
      (await payer('/orders', 'POST', { ...order, payment })).status,
      400,
    );
  // A declined card for items that cannot be bought: report the cart problem.
  const stale = await payer('/orders', 'POST', {
    ...order,
    items: [{ id: 'TK-001', qty: 999 }],
    payment: card({ number: DECLINED_CARD }),
  });
  assert.equal(stale.status, 409);
  assert.equal(await orders(), before);
  assert.equal(await stock('TK-001'), 12);
  assert.deepEqual(await attempts(), []);
});

test('guests and staff cannot pay, whatever card they send', async (t) => {
  const { client } = await setup(t);
  const order = {
    key: 'not-a-customer',
    items: [{ id: 'TK-001', qty: 1 }],
    address,
    payment: card(),
  };
  assert.equal((await client()('/orders', 'POST', order)).status, 401);
  const manager = client();
  await manager('/auth/login', 'POST', {
    email: 'manager@takistir.local',
    password: 'ManagerDemo!24',
  });
  assert.equal((await manager('/orders', 'POST', order)).status, 403);
});
