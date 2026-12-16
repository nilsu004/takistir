import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { stopServer } from './postgres.js';
import { fixture } from './customer-api-fixture.js';

// API tests for return requests (requirements 14 and 16).

after(stopServer);

test('only Delivered orders can be returned', async (t) => {
  const { customer, buy, move } = await fixture(t);
  const ask = (id) =>
    customer(`/orders/${id}/returns`, 'POST', { selected: { 'TK-001': 1 } });

  const processing = await buy([{ id: 'TK-001', qty: 1 }]);
  assert.equal((await ask(processing)).status, 409);

  const inTransit = await buy([{ id: 'TK-001', qty: 1 }]);
  await move(inTransit, 'In transit');
  assert.equal((await ask(inTransit)).status, 409);

  const cancelled = await buy([{ id: 'TK-001', qty: 1 }]);
  await customer(`/orders/${cancelled}/cancel`, 'POST', {});
  assert.equal((await ask(cancelled)).status, 409);
});

test('returns are accepted up to day 30 after purchase and refused on day 31', async (t) => {
  const { db, customer, buy, move } = await fixture(t);
  const deliveredOn = async (daysAgo) => {
    const id = await buy([{ id: 'TK-001', qty: 1 }]);
    await move(id, 'In transit', 'Delivered');
    await db.query(
      `UPDATE orders SET order_date =
         ((now() AT TIME ZONE 'UTC')::DATE - $2::int) WHERE id = $1`,
      [id, daysAgo],
    );
    return id;
  };
  const ask = (id) =>
    customer(`/orders/${id}/returns`, 'POST', { selected: { 'TK-001': 1 } });
  assert.equal((await ask(await deliveredOn(30))).status, 200);
  assert.equal((await ask(await deliveredOn(31))).status, 409);
});

test('a selective return refunds only the chosen items at the price paid', async (t) => {
  const { customer, sales, manager, buy, move, order } = await fixture(t);
  const listPrice = (await manager('/state')).body.state.products.find(
    (p) => p.id === 'TK-001',
  ).price;
  assert.equal(
    (
      await sales('/sales/discounts', 'POST', {
        ids: ['TK-001'],
        percent: 20,
        key: 'scrum-91-campaign',
      })
    ).status,
    200,
  );
  const id = await buy([
    { id: 'TK-001', qty: 2 },
    { id: 'TK-002', qty: 1 },
  ]);
  const paid = (await order(id)).items.find((i) => i.id === 'TK-001').price;
  assert.equal(paid, Math.round(listPrice * 0.8 * 100) / 100);
  await move(id, 'In transit', 'Delivered');
  // The campaign ends before the customer asks for the return.
  await sales('/sales/discounts', 'POST', {
    ids: ['TK-001'],
    percent: 0,
    key: 'scrum-91-campaign-end',
  });

  const r = await customer(`/orders/${id}/returns`, 'POST', {
    selected: { 'TK-001': 1 },
  });
  assert.equal(r.status, 200);
  assert.equal((await order(id)).returnRequest.amount, paid);
});

test('return selections must name purchased items in valid quantities', async (t) => {
  const { customer, other, guest, buy, move } = await fixture(t);
  const id = await buy([{ id: 'TK-001', qty: 2 }]);
  await move(id, 'In transit', 'Delivered');
  const ask = (selected, c = customer) =>
    c(`/orders/${id}/returns`, 'POST', { selected });

  for (const selected of [
    undefined,
    {},
    [],
    { 'TK-002': 1 },
    { 'TK-001': 0 },
    { 'TK-001': -1 },
    { 'TK-001': 1.5 },
    { 'TK-001': '1' },
    { 'TK-001': 3 },
  ])
    assert.equal(
      (await ask(selected)).status,
      400,
      `selection ${JSON.stringify(selected)} should be refused`,
    );
  assert.equal((await ask({ 'TK-001': 1 }, other)).status, 404);
  assert.equal((await ask({ 'TK-001': 1 }, guest)).status, 401);
  // A refused request leaves the order open for one valid request.
  assert.equal((await ask({ 'TK-001': 2 })).status, 200);
});
