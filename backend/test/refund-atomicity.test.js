import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, stopServer } from './postgres.js';
import { buy, buyer, salesperson, inventory } from './order-fixtures.js';
import { requestReturn } from '../src/service.js';
import { resolveReturn } from '../src/sales.js';
after(stopServer);

test('notification failure rolls back refund, all restocks and approval; retry succeeds once', async (t) => {
  const { db } = await freshDb(t);
  const id = await buy(db, [
    { id: 'TK-001', qty: 2 },
    { id: 'TK-002', qty: 1 },
  ]);
  await db.query("UPDATE orders SET status='Delivered' WHERE id=$1", [id]);
  await db.tx((c) => requestReturn(c, buyer, id, { 'TK-001': 1, 'TK-002': 1 }));
  const returnId = (
    await db.query('SELECT id FROM return_requests WHERE order_id=$1', [id])
  ).rows[0].id;
  const paid = (
    await db.query(
      `SELECT sum(oi.unit_price*ri.quantity) AS amount
    FROM return_request_items ri JOIN order_items oi ON oi.order_id=$2 AND oi.product_id=ri.product_id WHERE ri.return_id=$1`,
      [returnId, id],
    )
  ).rows[0].amount;
  const before = await inventory(db);
  await assert.rejects(
    db.tx((c) => resolveReturn(c, salesperson, returnId, 'approve', {})),
    { status: 409 },
  );
  await db.tx((c) =>
    resolveReturn(c, salesperson, returnId, 'receive', { confirmed: true }),
  );
  await db.query(`CREATE FUNCTION fail_refund_notice() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'injected notification failure'; END $$;
    CREATE TRIGGER fail_refund_notice BEFORE INSERT ON demo_notifications FOR EACH ROW EXECUTE FUNCTION fail_refund_notice()`);
  await assert.rejects(
    db.tx((c) => resolveReturn(c, salesperson, returnId, 'approve', {})),
    /injected notification failure/,
  );
  assert.deepEqual(await inventory(db), before);
  assert.equal(
    (await db.query('SELECT count(*)::int AS n FROM refunds')).rows[0].n,
    0,
  );
  assert.equal(
    (
      await db.query('SELECT status FROM return_requests WHERE id=$1', [
        returnId,
      ])
    ).rows[0].status,
    'Received',
  );
  await db.query('DROP TRIGGER fail_refund_notice ON demo_notifications');
  await db.query(
    "UPDATE products SET price=1,cost=0 WHERE code IN ('TK-001','TK-002')",
  );
  await Promise.all(
    [1, 2].map(() =>
      db.tx((c) => resolveReturn(c, salesperson, returnId, 'approve', {})),
    ),
  );
  assert.deepEqual(
    (
      await db.query('SELECT amount,actor_id FROM refunds WHERE return_id=$1', [
        returnId,
      ])
    ).rows,
    [{ amount: paid, actor_id: salesperson.id }],
  );
  const after = await inventory(db);
  for (const product of after)
    assert.equal(
      product.stock_quantity,
      before.find((p) => p.code === product.code).stock_quantity +
        (['TK-001', 'TK-002'].includes(product.code) ? 1 : 0),
    );
  const notices = (
    await db.query('SELECT customer_id,message FROM demo_notifications')
  ).rows;
  assert.equal(notices.length, 1);
  assert.equal(notices[0].customer_id, buyer.id);
  assert(notices[0].message.includes(paid.toFixed(2)));
});
