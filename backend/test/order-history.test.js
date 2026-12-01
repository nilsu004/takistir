import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { placeOrder, updateStatus } from '../src/service.js';
import { freshDb, stopServer } from './postgres.js';

after(stopServer);

// SCRUM-64: order history and delivery APIs (requirements 3 and 12).

const address = {
  name: 'Ada Kaya',
  street: 'Çiçek Sok. No: 4',
  city: 'İzmir',
  postcode: '35000',
  phone: '+90 555 000 11 22',
};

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
  async function signIn(email, password) {
    const c = client();
    assert.equal(
      (await c('/auth/login', 'POST', { email, password })).status,
      200,
    );
    return c;
  }
  async function register(email) {
    const c = client();
    assert.equal(
      (
        await c('/auth/register', 'POST', {
          email,
          name: 'Ada Kaya',
          password: 'AdaKaya!2024',
        })
      ).status,
      200,
    );
    const { rows } = await db.query('SELECT id FROM users WHERE email = $1', [
      email,
    ]);
    return { call: c, user: { id: rows[0].id, role: 'customer' } };
  }
  const buy = (user, key, items) =>
    db.tx((c) => placeOrder(c, user, { key, items, address }));
  const move = (id, status) => db.tx((c) => updateStatus(c, id, status));
  return { db, client, signIn, register, buy, move };
}

test('customers see only their own orders, newest first, with totals and status', async (t) => {
  const { register, buy, move } = await setup(t);
  const ada = await register('ada@example.com');
  const other = await register('other@example.com');
  const first = await buy(ada.user, 'h-1', [{ id: 'TK-001', qty: 2 }]);
  const second = await buy(ada.user, 'h-2', [
    { id: 'TK-001', qty: 1 },
    { id: 'TK-002', qty: 3 },
  ]);
  await buy(other.user, 'h-3', [{ id: 'TK-001', qty: 1 }]);
  await move(first, 'In transit');
  await move(first, 'Delivered');

  const { status, body } = await ada.call('/orders');
  assert.equal(status, 200);
  assert.deepEqual(
    body.map((o) => [o.id, o.status, o.completed]),
    [
      [second, 'Processing', false],
      [first, 'Delivered', true],
    ],
  );
  const [latest] = body;
  assert.equal(latest.customerId, ada.user.id);
  assert.match(latest.deliveryId, /^DL-/);
  assert.equal(latest.deliveryPhone, address.phone);
  assert.match(latest.address, /İzmir/);
  const expected =
    (Math.round(latest.items[0].price * 100) * 1 +
      Math.round(latest.items[1].price * 100) * 3) /
    100;
  assert.equal(latest.total, expected);
  assert.deepEqual(
    latest.items.map((i) => [i.id, i.qty]),
    [
      ['TK-001', 1],
      ['TK-002', 3],
    ],
  );

  // Filters
  assert.deepEqual(
    (await ada.call('/orders?status=Delivered')).body.map((o) => o.id),
    [first],
  );
  assert.deepEqual(
    (await ada.call('/orders?completed=false')).body.map((o) => o.id),
    [second],
  );
  for (const bad of ['?status=Shipped', '?status=delivered', '?completed=yes'])
    assert.equal((await ada.call(`/orders${bad}`)).status, 400);
});

test('order history needs a customer account', async (t) => {
  const { client, signIn } = await setup(t);
  assert.equal((await client()('/orders')).status, 401);
  const manager = await signIn('manager@takistir.local', 'ManagerDemo!24');
  assert.equal((await manager('/orders')).status, 403);
});

test('one order can be read by its customer and by managers only', async (t) => {
  const { client, signIn, register, buy } = await setup(t);
  const ada = await register('ada@example.com');
  const other = await register('other@example.com');
  const id = await buy(ada.user, 'd-1', [{ id: 'TK-001', qty: 2 }]);

  const own = await ada.call(`/orders/${id}`);
  assert.equal(own.status, 200);
  assert.equal(own.body.id, id);
  assert.equal(own.body.status, 'Processing');
  assert.equal(own.body.completed, false);
  assert.equal(own.body.total, own.body.items[0].price * 2);

  for (const [email, password] of [
    ['manager@takistir.local', 'ManagerDemo!24'],
    ['sales@takistir.local', 'SalesDemo!24'],
  ])
    assert.equal(
      (await (await signIn(email, password))(`/orders/${id}`)).status,
      200,
    );
  assert.equal((await other.call(`/orders/${id}`)).status, 404);
  assert.equal((await client()(`/orders/${id}`)).status, 401);
  assert.equal((await ada.call('/orders/TK-999999')).status, 404);
});

test('status changes by the Product Manager appear in the customer history', async (t) => {
  const { signIn, register, buy } = await setup(t);
  const ada = await register('ada@example.com');
  const id = await buy(ada.user, 's-1', [{ id: 'TK-001', qty: 1 }]);
  const manager = await signIn('manager@takistir.local', 'ManagerDemo!24');
  const statusOf = async () => (await ada.call(`/orders/${id}`)).body.status;

  assert.equal(await statusOf(), 'Processing');
  // Steps cannot be skipped.
  assert.equal(
    (
      await manager(`/manager/orders/${id}/status`, 'PATCH', {
        status: 'Delivered',
      })
    ).status,
    409,
  );
  for (const next of ['In transit', 'Delivered']) {
    assert.equal(
      (
        await manager(`/manager/orders/${id}/status`, 'PATCH', {
          status: next,
        })
      ).status,
      200,
    );
    assert.equal(await statusOf(), next);
  }
  const done = (await ada.call(`/orders/${id}`)).body;
  assert.equal(done.completed, true);
});

test('the Product Manager delivery list has the requirement 12 fields', async (t) => {
  const { db, signIn, register, buy, move } = await setup(t);
  const ada = await register('ada@example.com');
  const older = await buy(ada.user, 'l-1', [{ id: 'TK-001', qty: 2 }]);
  const newer = await buy(ada.user, 'l-2', [{ id: 'TK-002', qty: 1 }]);
  const shipped = await buy(ada.user, 'l-3', [{ id: 'TK-003', qty: 1 }]);
  await move(shipped, 'In transit');
  await move(shipped, 'Delivered');
  const paid = (
    await db.query(
      `SELECT unit_price::float AS p FROM order_items i JOIN orders o ON o.id = i.order_id
       WHERE o.id = $1`,
      [older],
    )
  ).rows[0].p;
  // A later price change does not change the delivery total.
  await db.query(
    "UPDATE products SET price = price + 100 WHERE code = 'TK-001'",
  );

  const manager = await signIn('manager@takistir.local', 'ManagerDemo!24');
  const all = await manager('/manager/deliveries');
  assert.equal(all.status, 200);
  const mine = all.body.filter((d) => d.customerId === ada.user.id);
  // Open deliveries first, oldest first; finished ones after them.
  assert.deepEqual(
    mine.map((d) => [d.orderId, d.status, d.completed]),
    [
      [older, 'Processing', false],
      [newer, 'Processing', false],
      [shipped, 'Delivered', true],
    ],
  );
  const d = mine[0];
  assert.deepEqual(Object.keys(d).sort(), [
    'address',
    'completed',
    'customerId',
    'customerName',
    'date',
    'deliveryId',
    'items',
    'orderId',
    'phone',
    'status',
    'total',
  ]);
  assert.match(d.deliveryId, /^DL-/);
  assert.equal(d.phone, address.phone);
  assert.match(d.address, /Çiçek Sok/);
  assert.deepEqual(d.items, [
    {
      productId: 'TK-001',
      name: d.items[0].name,
      qty: 2,
      unitPrice: paid,
      total: paid * 2,
    },
  ]);
  assert.equal(d.total, paid * 2);

  const delivered = await manager('/manager/deliveries?status=Delivered');
  assert(delivered.body.every((x) => x.status === 'Delivered' && x.completed));
  assert(delivered.body.some((x) => x.orderId === shipped));
  const open = await manager('/manager/deliveries?completed=false');
  assert(open.body.every((x) => !x.completed));
  assert(!open.body.some((x) => x.orderId === shipped));
  assert.equal((await manager('/manager/deliveries?status=x')).status, 400);
});

test('cancelled orders stay visible but are not completed deliveries', async (t) => {
  const { signIn, register, buy } = await setup(t);
  const ada = await register('ada@example.com');
  const id = await buy(ada.user, 'c-1', [{ id: 'TK-001', qty: 1 }]);
  assert.equal(
    (await ada.call(`/orders/${id}/cancel`, 'POST', {})).status,
    200,
  );
  const history = await ada.call(`/orders/${id}`);
  assert.deepEqual(
    [history.body.status, history.body.completed],
    ['Cancelled', false],
  );
  const manager = await signIn('manager@takistir.local', 'ManagerDemo!24');
  const list = (await manager('/manager/deliveries?status=Cancelled')).body;
  assert.deepEqual(
    list.filter((x) => x.orderId === id).map((x) => x.completed),
    [false],
  );
});

test('only the Product Manager can see the delivery list', async (t) => {
  const { client, signIn, register } = await setup(t);
  const ada = await register('ada@example.com');
  assert.equal((await client()('/manager/deliveries')).status, 401);
  assert.equal((await ada.call('/manager/deliveries')).status, 403);
  const sales = await signIn('sales@takistir.local', 'SalesDemo!24');
  assert.equal((await sales('/manager/deliveries')).status, 403);
});
