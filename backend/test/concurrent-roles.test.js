import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createApp } from '../src/app.js';
import { anotherUser } from './order-fixtures.js';
import { card } from './payment.js';
import { freshDb, stopServer } from './postgres.js';

// SCRUM-106: people with different roles use the store at the same time
// (requirement 18). Whatever order the requests win in, stock, refunds,
// invoices and chats must stay correct.

after(stopServer);

const CHAT = '/support/conversations';
const PRODUCT = 'TK-001';
const consistency = readFileSync(
  new URL('../db/checks/consistency.sql', import.meta.url),
  'utf8',
);

async function store(t) {
  const { db } = await freshDb(t);
  const server = createApp({ db }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  async function login(email, password) {
    let cookie = '';
    const call = async (path, method = 'GET', body) => {
      const response = await fetch(base + path, {
        method,
        headers: {
          'Content-Type': 'application/json',
          'X-Takistir-Request': '1',
          Cookie: cookie,
        },
        ...(method !== 'GET' && { body: JSON.stringify(body ?? {}) }),
        signal: AbortSignal.timeout(20_000),
      });
      const issued = response.headers.getSetCookie()[0];
      if (issued) cookie = issued.split(';')[0];
      return {
        status: response.status,
        body: await response.json().catch(() => null),
      };
    };
    assert.equal(
      (await call('/auth/login', 'POST', { email, password })).status,
      200,
    );
    return call;
  }
  // Extra users copy the demo customer's password.
  async function person(id, role = 'customer') {
    await anotherUser(db, id, role);
    return login(`${id.toLowerCase()}@example.com`, 'CustomerDemo!24');
  }
  const customer = await login('deniz@example.com', 'CustomerDemo!24');
  const manager = await login('manager@takistir.local', 'ManagerDemo!24');
  const sales = await login('sales@takistir.local', 'SalesDemo!24');

  const buy = (who, qty = 1, id = PRODUCT) =>
    who('/orders', 'POST', {
      key: randomUUID(),
      items: [{ id, qty }],
      address: {
        name: 'Deniz',
        street: 'Demo street 1',
        city: 'İstanbul',
        postcode: '34000',
      },
      payment: card(),
    });
  async function bought(who, qty) {
    const r = await buy(who, qty);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.data;
  }
  const ship = (id, status) =>
    manager(`/manager/orders/${id}/status`, 'PATCH', { status });
  async function delivered(who, qty) {
    const id = await bought(who, qty);
    for (const status of ['In transit', 'Delivered'])
      assert.equal((await ship(id, status)).status, 200);
    return id;
  }
  /** A return whose items are back in the store, ready for approval. */
  async function receivedReturn(who, qty) {
    const id = await delivered(who, qty);
    const r = await who(`/orders/${id}/returns`, 'POST', {
      selected: { [PRODUCT]: qty },
    });
    assert.equal(r.status, 200);
    const [returnRequest] = r.body.state.orders.find(
      (o) => o.id === id,
    ).returnRequests;
    const path = `/sales/returns/${returnRequest.id}`;
    assert.equal(
      (await sales(`${path}/receive`, 'POST', { confirmed: true })).status,
      200,
    );
    return path;
  }
  const stock = async (code = PRODUCT) =>
    (
      await db.query('SELECT stock_quantity FROM products WHERE code = $1', [
        code,
      ])
    ).rows[0].stock_quantity;
  const setStock = (quantity) =>
    db.query('UPDATE products SET stock_quantity = $2 WHERE code = $1', [
      PRODUCT,
      quantity,
    ]);
  const problems = async () => (await db.query(consistency)).rows;
  return {
    db,
    customer,
    manager,
    sales,
    person,
    buy,
    bought,
    ship,
    delivered,
    receivedReturn,
    stock,
    setStock,
    problems,
  };
}

const statuses = (results) => results.map((r) => r.status);
const count = (results, status) =>
  results.filter((r) => r.status === status).length;

test('all roles work at the same time and the stock, money and chats still add up', async (t) => {
  const s = await store(t);
  await s.setStock(100);
  const second = await s.person('CU-SECOND');
  const third = await s.person('CU-THIRD');
  const agents = [
    await s.person('SA-ONE', 'support-agent'),
    await s.person('SA-TWO', 'support-agent'),
  ];
  const toCancel = [await s.bought(second, 2), await s.bought(second, 3)];
  const toShip = await s.bought(third, 1);
  const toRefund = [
    await s.receivedReturn(third, 2),
    await s.receivedReturn(second, 1),
  ];
  const product = (await s.manager('/state')).body.state.products.find(
    (p) => p.id === PRODUCT,
  );
  const start = await s.stock();
  assert.equal(start, 100 - 5 - 1 - 3);

  const work = [
    // Customers buy, cancel and ask for help.
    ...[s.customer, second, third, s.customer, second].map((who) =>
      s.buy(who, 2),
    ),
    ...toCancel.map((id) => second(`/orders/${id}/cancel`, 'POST')),
    s.customer(CHAT, 'POST'),
    third(CHAT, 'POST'),
    // The Product Manager ships an order and edits the product they opened.
    s.ship(toShip, 'In transit'),
    s.manager(`/manager/products/${PRODUCT}`, 'PUT', {
      ...product,
      price: undefined,
      discount: undefined,
      description: 'Edited while customers were buying',
      expectedStock: product.stock,
    }),
    // The Sales Manager approves refunds and starts a campaign.
    ...toRefund.map((path) => s.sales(`${path}/approve`, 'POST')),
    s.sales('/sales/discounts', 'POST', {
      ids: [PRODUCT],
      percent: 20,
      key: randomUUID(),
    }),
    ...agents.map((agent) => agent(`${CHAT}/queue`)),
  ];
  const results = await Promise.all(work);
  for (const r of results)
    assert.ok([200, 201].includes(r.status), JSON.stringify(r.body));

  assert.equal(await s.stock(), start - 5 * 2 + 5 + 3);
  assert.deepEqual(await s.problems(), []);
  const after = (await s.manager('/state')).body.state.products.find(
    (p) => p.id === PRODUCT,
  );
  assert.equal(after.description, 'Edited while customers were buying');
  assert.equal(after.price, 1000);

  // Each order was charged either the old or the campaign price, and its
  // invoice and payment show exactly that amount.
  const { rows: sold } = await s.db.query(
    `SELECT i.unit_price::float AS price, (i.quantity * i.unit_price)::float AS paid,
            v.total::float AS invoiced, m.amount::float AS charged
     FROM orders o JOIN order_items i ON i.order_id = o.id
     JOIN invoices v ON v.order_id = o.id
     JOIN mock_payment_attempts m ON m.order_id = o.id`,
  );
  assert.equal(sold.length, 5 + 2 + 1 + 2);
  for (const row of sold) {
    assert.ok([1250, 1000].includes(row.price), String(row.price));
    assert.equal(row.invoiced, row.paid);
    assert.equal(row.charged, row.paid);
  }
  // The returned units were bought before the campaign.
  const { rows: refunds } = await s.db.query(
    'SELECT amount::float AS amount FROM refunds ORDER BY amount',
  );
  assert.deepEqual(refunds, [{ amount: 1250 }, { amount: 2500 }]);
});

test('a refund restocks the last unit while a customer tries to buy it', async (t) => {
  const s = await store(t);
  const refund = await s.receivedReturn(s.customer, 1);
  await s.setStock(0);
  const buyer = await s.person('CU-WAITING');
  const [approved, purchase] = await Promise.all([
    s.sales(`${refund}/approve`, 'POST'),
    s.buy(buyer),
  ]);
  assert.equal(approved.status, 200);
  assert.ok([200, 409].includes(purchase.status));
  // The unit is either sold or back on the shelf, never both or neither.
  assert.equal(await s.stock(), purchase.status === 200 ? 0 : 1);
  assert.deepEqual(await s.problems(), []);
});

test('a refund and a manual stock change never overwrite each other', async (t) => {
  const s = await store(t);
  const refund = await s.receivedReturn(s.customer, 2);
  const seen = await s.stock();
  const [approved, edited] = await Promise.all([
    s.sales(`${refund}/approve`, 'POST'),
    s.manager(`/manager/products/${PRODUCT}/stock`, 'PATCH', {
      stock: 50,
      expectedStock: seen,
    }),
  ]);
  assert.equal(approved.status, 200);
  assert.ok([200, 409].includes(edited.status));
  assert.equal(await s.stock(), edited.status === 200 ? 52 : seen + 2);
});

test('a product removed during checkout is either sold first or not sold', async (t) => {
  const s = await store(t);
  const before = await s.stock();
  const [removed, ...purchases] = await Promise.all([
    s.manager(`/manager/products/${PRODUCT}`, 'DELETE'),
    ...Array.from({ length: 4 }, () => s.buy(s.customer)),
  ]);
  assert.equal(removed.status, 200);
  assert.equal(count(purchases, 200) + count(purchases, 409), 4);
  assert.equal(await s.stock(), before - count(purchases, 200));
  assert.equal((await s.buy(s.customer)).status, 409);
  assert.deepEqual(await s.problems(), []);
});

test('the same units cannot be returned twice by two requests at once', async (t) => {
  const s = await store(t);
  const id = await s.delivered(s.customer, 2);
  const results = await Promise.all(
    Array.from({ length: 3 }, () =>
      s.customer(`/orders/${id}/returns`, 'POST', {
        selected: { [PRODUCT]: 2 },
      }),
    ),
  );
  assert.deepEqual(statuses(results).sort(), [200, 409, 409]);
  const { rows } = await s.db.query(
    'SELECT sum(quantity)::int AS units FROM return_request_items',
  );
  assert.equal(rows[0].units, 2);
  assert.deepEqual(await s.problems(), []);
});

test('several agents claim several chats while the customers keep writing', async (t) => {
  const s = await store(t);
  const customers = [s.customer, await s.person('CU-CHAT')];
  const agents = await Promise.all(
    ['SA-A', 'SA-B', 'SA-C'].map((id) => s.person(id, 'support-agent')),
  );
  const chats = [];
  for (const who of customers) chats.push((await who(CHAT, 'POST')).body.id);

  const claims = chats.map((id) =>
    Promise.all(agents.map((agent) => agent(`${CHAT}/${id}/claim`, 'POST'))),
  );
  const messages = chats.flatMap((id, i) =>
    ['one', 'two', 'three'].map((body) =>
      customers[i](`${CHAT}/${id}/messages`, 'POST', { key: body, body }),
    ),
  );
  assert.deepEqual(statuses(await Promise.all(messages)), Array(6).fill(201));

  for (const [i, results] of (await Promise.all(claims)).entries()) {
    assert.deepEqual(statuses(results).sort(), [204, 409, 409]);
    // Only the agent who won can read the chat, and no message is missing.
    const history = await Promise.all(
      agents.map((agent) => agent(`${CHAT}/${chats[i]}/messages`)),
    );
    for (const [n, { status, body }] of history.entries()) {
      const won = results[n].status === 204;
      assert.equal(status, won ? 200 : 404);
      if (won)
        assert.deepEqual(body.messages.map((m) => m.body).sort(), [
          'one',
          'three',
          'two',
        ]);
    }
  }
});
