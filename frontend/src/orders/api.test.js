import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../../../backend/src/app.js';
import { placeOrder } from '../../../backend/src/service.js';
import { freshDb, stopServer } from '../../../backend/test/postgres.js';
import { createOrdersClient } from './orders-client.js';

after(stopServer);
async function setup(t) {
  const { db } = await freshDb(t);
  const server = createApp({ db }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  function session() {
    let cookie = '';
    const request = async (path, { method = 'GET', body, signal } = {}) => {
      const res = await fetch(
        `http://127.0.0.1:${server.address().port}/api${path}`,
        {
          method,
          signal,
          headers: {
            'Content-Type': 'application/json',
            'X-Takistir-Request': '1',
            Cookie: cookie,
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        },
      );
      for (const c of res.headers.getSetCookie())
        if (c.startsWith('takistir_session=')) cookie = c.split(';')[0];
      const data = await res.json();
      if (!res.ok)
        throw Object.assign(new Error(data.error), { status: res.status });
      return data;
    };
    return { request, ...createOrdersClient(request) };
  }
  async function login(email, password) {
    const client = session();
    const data = await client.request('/auth/login', {
      method: 'POST',
      body: { email, password },
    });
    return { ...client, user: data.state.user };
  }
  const customer = await login('deniz@example.com', 'CustomerDemo!24');
  const manager = await login('manager@takistir.local', 'ManagerDemo!24');
  const sales = await login('sales@takistir.local', 'SalesDemo!24');
  const address = {
    name: 'Deniz',
    street: 'Çiçek Sokak 65',
    city: 'İzmir',
    postcode: '35000',
    phone: '+90 555 010 65 65',
  };
  const buy = (key) =>
    db.tx((c) =>
      placeOrder(c, customer.user, {
        key,
        items: [{ id: 'TK-001', qty: 2 }],
        address,
      }),
    );
  return { db, customer, manager, sales, guest: session(), buy, session };
}
const rejects = (fn, status) =>
  assert.rejects(fn, (error) => error.status === status);

test('customer client loads own newest orders and immutable paid totals with status/completed filters', async (t) => {
  const { db, customer, buy } = await setup(t);
  const id = await buy('history-client-1');
  await db.query("UPDATE products SET price = 9999 WHERE code = 'TK-001'");
  const data = await customer.listOrders();
  assert.equal(data[0].id, id);
  assert.ok(data.every((o) => o.customerId === customer.user.id));
  assert.equal(data[0].total, 2500);
  assert.equal(data[0].completed, false);
  assert.equal((await customer.getOrder(id)).total, 2500);
  assert.ok(
    (
      await customer.listOrders({ status: 'Processing', completed: false })
    ).every((o) => o.status === 'Processing' && !o.completed),
  );
  assert.ok(
    (await customer.listOrders({ completed: true })).every((o) => o.completed),
  );
  await rejects(() => customer.listOrders({ status: 'Invalid' }), 400);
  await rejects(() => customer.listOrders({ completed: 'invalid' }), 400);
});

test('another customer cannot read an order; guest and staff role errors propagate', async (t) => {
  const { customer, manager, sales, guest, buy, session } = await setup(t);
  const id = await buy('history-client-private');
  const other = session();
  await other.request('/auth/register', {
    method: 'POST',
    body: {
      name: 'Other',
      email: 'other-orders@example.com',
      password: 'OtherPassword!24',
    },
  });
  assert.equal((await other.listOrders()).length, 0);
  await rejects(() => other.getOrder(id), 404);
  await rejects(() => guest.listOrders(), 401);
  await rejects(() => guest.getOrder(id), 401);
  for (const staff of [manager, sales])
    await rejects(() => staff.listOrders(), 403);
  for (const denied of [customer, sales])
    await rejects(() => denied.listDeliveries(), 403);
  await rejects(() => guest.listDeliveries(), 401);
});

test('manager deliveries expose required snapshots and reload after sequential status changes', async (t) => {
  const { customer, manager, buy } = await setup(t);
  const id = await buy('delivery-client-1');
  const second = await buy('delivery-client-2');
  const list = await manager.listDeliveries();
  const row = list.find((d) => d.orderId === id);
  assert.equal(row.customerId, customer.user.id);
  assert.equal(row.customerName, customer.user.name);
  assert.equal(row.total, 2500);
  assert.equal(row.completed, false);
  assert.equal(row.phone, '+90 555 010 65 65');
  assert.match(row.address, /Çiçek Sokak/);
  assert.ok(row.deliveryId);
  assert.deepEqual(
    row.items.map((i) => [i.productId, i.qty, i.unitPrice, i.total]),
    [['TK-001', 2, 1250, 2500]],
  );
  assert.ok(
    list.findIndex((d) => d.orderId === id) <
      list.findIndex((d) => d.orderId === second),
  );
  const move = (status) =>
    manager.request(`/manager/orders/${id}/status`, {
      method: 'PATCH',
      body: { status },
    });
  await rejects(() => move('Delivered'), 409);
  await move('In transit');
  assert.ok(
    (await manager.listDeliveries({ status: 'In transit' })).some(
      (d) => d.orderId === id,
    ),
  );
  assert.equal((await customer.getOrder(id)).status, 'In transit');
  await move('Delivered');
  assert.equal((await customer.getOrder(id)).completed, true);
  assert.ok(
    (await manager.listDeliveries({ completed: true })).some(
      (d) => d.orderId === id,
    ),
  );
  assert.ok(
    !(await manager.listDeliveries({ completed: false })).some(
      (d) => d.orderId === id,
    ),
  );
  await rejects(() => move('In transit'), 409);
});
