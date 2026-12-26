import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { stopServer } from './postgres.js';
import { fixture } from './customer-api-fixture.js';

// SCRUM-155: an order can have several return requests, but every purchased
// unit can be requested only once (requirement 16).

after(stopServer);

const items = [
  { id: 'TK-001', qty: 2 },
  { id: 'TK-002', qty: 1 },
];

async function delivered(t) {
  const api = await fixture(t);
  const id = await api.buy(items);
  await api.move(id, 'In transit', 'Delivered');
  const ask = (selected, client = api.customer) =>
    client(`/orders/${id}/returns`, 'POST', { selected });
  const resolve = async (returnId, action, body = {}) =>
    assert.equal(
      (await api.sales(`/sales/returns/${returnId}/${action}`, 'POST', body))
        .status,
      200,
    );
  const approve = async (returnId) => {
    await resolve(returnId, 'receive', { confirmed: true });
    await resolve(returnId, 'approve');
  };
  return { ...api, id, ask, resolve, approve };
}

test('another item can be returned after the first return was approved', async (t) => {
  const { id, order, ask, approve, stock, sales, customer } =
    await delivered(t);
  const [first, second] = [await stock('TK-001'), await stock('TK-002')];
  const price = Object.fromEntries(
    (await order(id)).items.map((i) => [i.id, i.price]),
  );
  assert.deepEqual((await order(id)).returnRequests, []);

  assert.equal((await ask({ 'TK-001': 1 })).status, 200);
  await approve((await order(id)).returnRequests[0].id);
  assert.equal((await ask({ 'TK-002': 1 })).status, 200);

  // Newest first; each request keeps its own status, items and amount, and the
  // order is still listed once.
  const history = (await customer('/orders')).body;
  assert.equal(history.filter((o) => o.id === id).length, 1);
  const { returnRequests } = await order(id);
  assert.deepEqual(
    returnRequests.map((r) => [
      r.status,
      r.amount,
      r.items.map((i) => [i.id, i.qty]),
    ]),
    [
      ['Awaiting item', price['TK-002'], [['TK-002', 1]]],
      ['Approved', price['TK-001'], [['TK-001', 1]]],
    ],
  );

  await approve(returnRequests[0].id);
  assert.equal(await stock('TK-001'), first + 1);
  assert.equal(await stock('TK-002'), second + 1);
  const today = new Date().toISOString().slice(0, 10);
  const { totals } = (await sales(`/sales/workspace?from=${today}&to=${today}`))
    .body;
  assert.equal(totals.refunds, price['TK-001'] + price['TK-002']);
});

test('a second unit can be requested while the first request is open, but no unit twice', async (t) => {
  const { id, order, ask } = await delivered(t);
  assert.equal((await ask({ 'TK-001': 1 })).status, 200);

  const tooMany = await ask({ 'TK-001': 2 });
  assert.equal(tooMany.status, 409);
  assert.match(tooMany.body.error, /^Only 1 of .+ can still be returned\.$/);
  assert.equal((await ask({ 'TK-001': 3 })).status, 400);
  // One line that is not available refuses the whole request.
  assert.equal((await ask({ 'TK-001': 2, 'TK-002': 1 })).status, 409);
  assert.equal((await order(id)).returnRequests.length, 1);

  assert.equal((await ask({ 'TK-001': 1, 'TK-002': 1 })).status, 200);
  for (const code of ['TK-001', 'TK-002']) {
    const again = await ask({ [code]: 1 });
    assert.equal(again.status, 409);
    assert.match(again.body.error, /^A return was already requested for /);
  }
  assert.equal((await order(id)).returnRequests.length, 2);
});

test('a rejected item cannot be requested again, the other items can', async (t) => {
  const { id, order, ask, resolve } = await delivered(t);
  assert.equal((await ask({ 'TK-002': 1 })).status, 200);
  await resolve((await order(id)).returnRequests[0].id, 'reject', {
    reason: 'Damaged item',
  });

  assert.equal((await ask({ 'TK-002': 1 })).status, 409);
  assert.equal((await ask({ 'TK-001': 2 })).status, 200);
  assert.deepEqual(
    (await order(id)).returnRequests.map((r) => [r.status, r.reason]),
    [
      ['Awaiting item', null],
      ['Rejected', 'Damaged item'],
    ],
  );
});

test('the 30 days count from the purchase, also for a later return', async (t) => {
  const { db, id, order, ask } = await delivered(t);
  const purchased = (daysAgo) =>
    db.query(
      `UPDATE orders SET order_date =
         ((now() AT TIME ZONE 'UTC')::DATE - $2::int) WHERE id = $1`,
      [id, daysAgo],
    );
  await purchased(25);
  assert.equal((await ask({ 'TK-001': 1 })).status, 200);
  await purchased(30);
  assert.equal((await ask({ 'TK-001': 1 })).status, 200);
  await purchased(31);
  assert.equal((await ask({ 'TK-002': 1 })).status, 409);
  assert.equal((await order(id)).returnRequests.length, 2);
});

test('simultaneous requests never return more units than were purchased', async (t) => {
  const { id, order, ask } = await delivered(t);
  const results = await Promise.all(
    Array.from({ length: 6 }, () => ask({ 'TK-001': 1 })),
  );
  assert.deepEqual(
    results.map((r) => r.status).sort(),
    [200, 200, 409, 409, 409, 409],
  );
  const { returnRequests } = await order(id);
  assert.equal(returnRequests.length, 2);
});
