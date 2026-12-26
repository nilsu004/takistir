import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, stopServer } from './postgres.js';
import { buy, buyer, inventory, anotherUser } from './order-fixtures.js';
import { requestReturn } from '../src/service.js';
after(stopServer);

test('return eligibility uses inclusive UTC purchase day 30 and rejects future or day 31 purchases', async (t) => {
  const { db } = await freshDb(t);
  for (const age of [30, 31, -1]) {
    const id = await buy(db, [{ id: 'TK-001', qty: 1 }]);
    await db.query(
      "UPDATE orders SET status='Delivered',order_date=(now() AT TIME ZONE 'UTC')::date-$2::int WHERE id=$1",
      [id, age],
    );
    const request = () =>
      db.tx((c) => requestReturn(c, buyer, id, { 'TK-001': 1 }));
    if (age === 30) await request();
    else await assert.rejects(request(), { status: 409 });
    assert.equal(
      (
        await db.query(
          'SELECT count(*)::int AS n FROM return_requests WHERE order_id=$1',
          [id],
        )
      ).rows[0].n,
      age === 30 ? 1 : 0,
    );
  }
});

test('foreign owners and mixed invalid selections cannot create partial return data', async (t) => {
  const { db } = await freshDb(t);
  const id = await buy(db);
  await db.query("UPDATE orders SET status='Delivered' WHERE id=$1", [id]);
  const other = await anotherUser(db, 'RETURN-OTHER');
  await assert.rejects(
    db.tx((c) => requestReturn(c, other, id, { 'TK-001': 1 })),
    { status: 404 },
  );
  const before = await inventory(db);
  for (const selected of [
    { 'TK-001': 1, 'TK-002': 1 },
    { 'TK-001': 3 },
    { 'TK-001': 0 },
    { 'TK-001': 1.5 },
  ])
    await assert.rejects(
      db.tx((c) => requestReturn(c, buyer, id, selected)),
      { status: 400 },
    );
  assert.equal(
    (await db.query('SELECT count(*)::int AS n FROM return_requests')).rows[0]
      .n,
    0,
  );
  assert.equal(
    (await db.query('SELECT count(*)::int AS n FROM return_request_items'))
      .rows[0].n,
    0,
  );
  assert.deepEqual(await inventory(db), before);
  await db.tx((c) => requestReturn(c, buyer, id, { 'TK-001': 1 }));
  const request = (
    await db.query('SELECT * FROM return_requests WHERE order_id=$1', [id])
  ).rows[0];
  assert.equal(request.amount, 1250);
  // The second unit can still be requested, a third one was never bought.
  await db.tx((c) => requestReturn(c, buyer, id, { 'TK-001': 1 }));
  await assert.rejects(
    db.tx((c) => requestReturn(c, buyer, id, { 'TK-001': 1 })),
    { status: 409 },
  );
  await assert.rejects(
    db.query('UPDATE return_request_items SET quantity=0 WHERE return_id=$1', [
      request.id,
    ]),
    { code: '23514' },
  );
  await assert.rejects(
    db.query("INSERT INTO return_request_items VALUES ('missing',-1,1)"),
    { code: '23503' },
  );
});

test('return availability counts multiple requests and keeps rejected quantities used', async (t) => {
  const { db } = await freshDb(t);
  const id = await buy(db, [
    { id: 'TK-001', qty: 2 },
    { id: 'TK-002', qty: 1 },
  ]);
  await db.query("UPDATE orders SET status='Delivered' WHERE id=$1", [id]);
  await db.tx((c) => requestReturn(c, buyer, id, { 'TK-001': 1 }));
  await db.query(
    `INSERT INTO return_requests (id, order_id, amount) VALUES ('second-return', $1, 2140)`,
    [id],
  );
  await db.query(
    `INSERT INTO return_request_items (return_id, product_id, quantity)
     SELECT 'second-return', id, 1 FROM products WHERE code IN ('TK-001', 'TK-002')`,
  );

  async function availability() {
    const { rows } = await db.query(
      `SELECT p.code, a.remaining_quantity
       FROM order_item_return_availability a JOIN products p ON p.id = a.product_id
       WHERE a.order_id = $1 ORDER BY p.code`,
      [id],
    );
    return rows.map((row) => [row.code, Number(row.remaining_quantity)]);
  }

  assert.deepEqual(await availability(), [
    ['TK-001', 0],
    ['TK-002', 0],
  ]);
  await db.query(
    "UPDATE return_requests SET status='Rejected' WHERE id='second-return'",
  );
  assert.deepEqual(await availability(), [
    ['TK-001', 0],
    ['TK-002', 0],
  ]);
});
