import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createApp } from '../src/app.js';
import { freshDb, stopServer } from './postgres.js';
import { card } from './payment.js';

// Requirement 11: "the product cost can default to 50% of the sale price ...
// or it can be specified by the product manager when adding the product."

after(stopServer);

const product = {
  id: 'TK-COST',
  name: 'Cost test bracelet',
  category: 'Bracelets',
  model: 'BR-COST',
  serial: 'SN-COST',
  description: 'A bracelet for cost tests.',
  warranty: '2 years',
  distributor: 'Takıştır',
  material: 'Silver',
  stock: 5,
  image: 'ring-card.svg',
};
const fields = Object.keys(product);

async function fixture(t) {
  const { db } = await freshDb(t);
  const server = createApp({ db }).listen(0, '127.0.0.1');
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
  const login = async (email, password) => {
    const c = client();
    assert.equal(
      (await c('/auth/login', 'POST', { email, password })).status,
      200,
    );
    return c;
  };
  const manager = await login('manager@takistir.local', 'ManagerDemo!24');
  const sales = await login('sales@takistir.local', 'SalesDemo!24');
  const customer = await login('deniz@example.com', 'CustomerDemo!24');
  const guest = client();
  const seen = async (c, code = product.id) =>
    (await c('/state')).body.state.products.find((p) => p.id === code);
  const stored = async (code = product.id) => {
    const { cost } = (
      await db.query('SELECT cost FROM products WHERE code=$1', [code])
    ).rows[0];
    return cost === null ? null : Number(cost);
  };
  const edit = (changes) =>
    manager(`/manager/products/${product.id}`, 'PUT', {
      ...product,
      ...changes,
    });
  return { db, manager, sales, customer, guest, seen, stored, edit };
}

test('the Product Manager enters the unit cost when adding a product; only managers see it', async (t) => {
  const { manager, sales, customer, guest, seen, stored } = await fixture(t);
  const created = await manager('/manager/products', 'POST', {
    ...product,
    cost: 42.5,
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal(await stored(), 42.5);
  assert.equal(Number((await seen(manager)).cost), 42.5);
  assert.equal(Number((await seen(sales)).cost), 42.5);
  // Customers and guests never receive costs.
  for (const c of [customer, guest]) {
    const state = (await c('/state')).body.state;
    assert(state.products.every((p) => !('cost' in p)));
  }
});

test('a blank cost is stored as unknown, and zero stays a real zero', async (t) => {
  const { manager, stored, edit } = await fixture(t);
  assert.equal(
    (await manager('/manager/products', 'POST', product)).status,
    200,
  );
  assert.equal(await stored(), null);
  assert.equal((await edit({ cost: 0 })).status, 200);
  assert.equal(await stored(), 0);
  assert.equal((await edit({ cost: '' })).status, 200);
  assert.equal(await stored(), null);
  assert.equal((await edit({ cost: 12 })).status, 200);
  // An edit that does not mention the cost keeps it.
  assert.equal((await edit({ name: 'Renamed bracelet' })).status, 200);
  assert.equal(await stored(), 12);
  assert.equal((await edit({ cost: null })).status, 200);
  assert.equal(await stored(), null);
});

test('invalid costs are refused and change nothing', async (t) => {
  const { db, manager, stored, edit } = await fixture(t);
  for (const cost of [-1, 0.001, 1e10, 'abc', '5', true, {}, []]) {
    const r = await manager('/manager/products', 'POST', { ...product, cost });
    assert.equal(r.status, 400, JSON.stringify(cost));
    assert.match(r.body.error, /Cost must be blank or a non-negative amount/);
  }
  assert.equal(
    (
      await db.query('SELECT count(*)::int AS n FROM products WHERE code=$1', [
        product.id,
      ])
    ).rows[0].n,
    0,
  );
  await manager('/manager/products', 'POST', { ...product, cost: 3 });
  for (const cost of [-0.01, 2.345, 'free'])
    assert.equal((await edit({ cost })).status, 400);
  assert.equal(await stored(), 3);
});

test('only the Product Manager can change a cost', async (t) => {
  const { manager, sales, customer, guest, stored } = await fixture(t);
  await manager('/manager/products', 'POST', { ...product, cost: 10 });
  for (const [c, status] of [
    [sales, 403],
    [customer, 403],
    [guest, 401],
  ]) {
    assert.equal(
      (
        await c(`/manager/products/${product.id}`, 'PUT', {
          ...product,
          cost: 1,
        })
      ).status,
      status,
    );
  }
  assert.equal(
    (
      await sales(`/sales/products/${product.id}/pricing`, 'PATCH', {
        price: 100,
        cost: 1,
      })
    ).status,
    403,
  );
  assert.equal(await stored(), 10);
});

test("checkout records the Product Manager's cost, or 50% of the paid price when blank", async (t) => {
  const { db, manager, sales, customer, edit } = await fixture(t);
  await manager('/manager/products', 'POST', { ...product, cost: 30 });
  assert.equal(
    (
      await sales(`/sales/products/${product.id}/pricing`, 'PATCH', {
        price: 100,
      })
    ).status,
    200,
  );
  const buy = async () => {
    const r = await customer('/orders', 'POST', {
      payment: card(),
      key: randomUUID(),
      items: [{ id: product.id, qty: 1 }],
      address: {
        name: 'Deniz',
        street: 'Demo street 1',
        city: 'İstanbul',
        postcode: '34000',
      },
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const row = (
      await db.query(
        'SELECT unit_price, unit_cost FROM order_items WHERE order_id=$1',
        [r.body.data],
      )
    ).rows[0];
    return { price: Number(row.unit_price), cost: Number(row.unit_cost) };
  };
  assert.deepEqual(await buy(), { price: 100, cost: 30 });
  await edit({ cost: null });
  assert.deepEqual(await buy(), { price: 100, cost: 50 });
  // A later cost change never rewrites the costs of earlier orders.
  await edit({ cost: 99 });
  const costs = (
    await db.query(
      `SELECT unit_cost FROM order_items i JOIN products p ON p.id=i.product_id
       WHERE p.code=$1 ORDER BY i.order_id`,
      [product.id],
    )
  ).rows.map((r) => Number(r.unit_cost));
  assert.deepEqual(costs.sort(), [30, 50]);
});
