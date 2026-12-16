import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createApp } from '../src/app.js';
import { freshDb } from './postgres.js';
import { card } from './payment.js';

// Shared setup for the customer account API tests (SCRUM-79, SCRUM-88 and
// SCRUM-91): a fresh seeded database, an API server, signed-in clients for
// each role and helpers to place and move orders.

const address = {
  name: 'Deniz',
  street: 'Demo street 1',
  city: 'İstanbul',
  postcode: '34000',
};

export async function fixture(t) {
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
      const setCookie = res.headers.get('set-cookie');
      if (setCookie) cookie = setCookie.split(';')[0];
      return { status: res.status, body: await res.json() };
    };
  }
  async function login(email, password) {
    const c = client();
    assert.equal(
      (await c('/auth/login', 'POST', { email, password })).status,
      200,
    );
    return c;
  }
  const customer = await login('deniz@example.com', 'CustomerDemo!24');
  const manager = await login('manager@takistir.local', 'ManagerDemo!24');
  const sales = await login('sales@takistir.local', 'SalesDemo!24');
  const guest = client();
  const other = client();
  assert.equal(
    (
      await other('/auth/register', 'POST', {
        email: 'other@example.com',
        name: 'Other',
        password: 'TestPass!24',
      })
    ).status,
    200,
  );

  async function stock(code) {
    const { products } = (await manager('/state')).body.state;
    return products.find((p) => p.id === code).stock;
  }
  async function buy(items) {
    const r = await customer('/orders', 'POST', {
      payment: card(),
      key: randomUUID(),
      address,
      items,
    });
    assert.equal(r.status, 200);
    return r.body.data;
  }
  async function move(id, ...statuses) {
    for (const status of statuses)
      assert.equal(
        (await manager(`/manager/orders/${id}/status`, 'PATCH', { status }))
          .status,
        200,
      );
  }
  async function order(id) {
    return (await customer('/state')).body.state.orders.find(
      (o) => o.id === id,
    );
  }
  return {
    db,
    customer,
    manager,
    sales,
    guest,
    other,
    stock,
    buy,
    move,
    order,
  };
}
