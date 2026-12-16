import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { stopServer } from './postgres.js';
import { fixture } from './customer-api-fixture.js';

// API tests for cancelling an order (requirements 14 and 18).

after(stopServer);

test('a multi-product Processing order cancels and restocks every product', async (t) => {
  const { customer, stock, buy, order } = await fixture(t);
  const before = { a: await stock('TK-001'), b: await stock('TK-002') };
  const id = await buy([
    { id: 'TK-001', qty: 1 },
    { id: 'TK-002', qty: 2 },
  ]);
  assert.equal(await stock('TK-001'), before.a - 1);
  assert.equal(await stock('TK-002'), before.b - 2);

  assert.equal(
    (await customer(`/orders/${id}/cancel`, 'POST', {})).status,
    200,
  );
  assert.equal((await order(id)).status, 'Cancelled');
  assert.equal(await stock('TK-001'), before.a);
  assert.equal(await stock('TK-002'), before.b);
});

test('In transit and Delivered orders cannot be cancelled', async (t) => {
  const { customer, stock, buy, move, order } = await fixture(t);
  for (const statuses of [['In transit'], ['In transit', 'Delivered']]) {
    const id = await buy([{ id: 'TK-001', qty: 1 }]);
    await move(id, ...statuses);
    const left = await stock('TK-001');
    assert.equal(
      (await customer(`/orders/${id}/cancel`, 'POST', {})).status,
      409,
    );
    assert.equal((await order(id)).status, statuses.at(-1));
    assert.equal(await stock('TK-001'), left);
  }
});

test('only the order owner can cancel; other roles and guests are refused', async (t) => {
  const { customer, other, guest, sales, manager, stock, buy, order } =
    await fixture(t);
  const id = await buy([{ id: 'TK-001', qty: 1 }]);
  const left = await stock('TK-001');
  assert.equal((await other(`/orders/${id}/cancel`, 'POST', {})).status, 404);
  assert.equal((await guest(`/orders/${id}/cancel`, 'POST', {})).status, 401);
  assert.equal((await sales(`/orders/${id}/cancel`, 'POST', {})).status, 403);
  assert.equal((await manager(`/orders/${id}/cancel`, 'POST', {})).status, 403);
  assert.equal((await order(id)).status, 'Processing');
  assert.equal(await stock('TK-001'), left);
  assert.equal(
    (await customer('/orders/TK-DOES-NOT-EXIST/cancel', 'POST', {})).status,
    404,
  );
});

test('two simultaneous cancellations restock the order only once', async (t) => {
  const { customer, stock, buy } = await fixture(t);
  const before = await stock('TK-001');
  const id = await buy([{ id: 'TK-001', qty: 2 }]);
  const results = await Promise.all([
    customer(`/orders/${id}/cancel`, 'POST', {}),
    customer(`/orders/${id}/cancel`, 'POST', {}),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  assert.equal(await stock('TK-001'), before);
});
