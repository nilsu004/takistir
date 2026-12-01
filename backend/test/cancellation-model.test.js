import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, stopServer } from './postgres.js';
import { buy, buyer, inventory } from './order-fixtures.js';
import { cancelOrder, updateStatus } from '../src/service.js';
after(stopServer);

test('opposite multi-product cancellations restore each reserved unit once', async (t) => {
  const { db } = await freshDb(t);
  const before = await inventory(db);
  const items = [
    { id: 'TK-001', qty: 2 },
    { id: 'TK-002', qty: 1 },
  ];
  const a = await buy(db, items);
  const b = await buy(db, [...items].reverse());
  await Promise.all(
    [a, b].map((id) => db.tx((c) => cancelOrder(c, buyer, id))),
  );
  assert.deepEqual(await inventory(db), before);
  for (const id of [a, b])
    await assert.rejects(
      db.tx((c) => cancelOrder(c, buyer, id)),
      { status: 409 },
    );
  assert.deepEqual(await inventory(db), before);
});

test('a failed second restock rolls back both cancellation and the first restock', async (t) => {
  const { db } = await freshDb(t);
  const id = await buy(db, [
    { id: 'TK-001', qty: 1 },
    { id: 'TK-002', qty: 1 },
  ]);
  const before = await inventory(db);
  await db.query(`CREATE FUNCTION fail_cancel_restock() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.code='TK-002' THEN RAISE EXCEPTION 'injected restock failure'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER fail_cancel_restock BEFORE UPDATE OF stock_quantity ON products FOR EACH ROW EXECUTE FUNCTION fail_cancel_restock()`);
  await assert.rejects(
    db.tx((c) => cancelOrder(c, buyer, id)),
    /injected restock failure/,
  );
  assert.deepEqual(await inventory(db), before);
  assert.equal(
    (await db.query('SELECT status FROM orders WHERE id=$1', [id])).rows[0]
      .status,
    'Processing',
  );
});

test('shipped orders cannot be cancelled and imported orders do not add unreserved stock', async (t) => {
  const { db } = await freshDb(t);
  const id = await buy(db);
  await db.tx((c) => updateStatus(c, id, 'In transit'));
  const before = await inventory(db);
  await assert.rejects(
    db.tx((c) => cancelOrder(c, buyer, id)),
    { status: 409 },
  );
  const imported = (
    await db.query(
      "SELECT id FROM orders WHERE NOT inventory_reserved AND status='Processing' LIMIT 1",
    )
  ).rows[0];
  assert(imported, 'seed includes a Processing imported order');
  await db.tx((c) => cancelOrder(c, buyer, imported.id));
  assert.deepEqual(await inventory(db), before);
});

test('a concurrent shipment and cancellation cannot both change a Processing order', async (t) => {
  const { db } = await freshDb(t);
  const originalStock = await inventory(db);
  const id = await buy(db);
  const reservedStock = await inventory(db);
  const results = await Promise.allSettled([
    db.tx((c) => cancelOrder(c, buyer, id)),
    db.tx((c) => updateStatus(c, id, 'In transit')),
  ]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(results.find((r) => r.status === 'rejected').reason.status, 409);
  const status = (await db.query('SELECT status FROM orders WHERE id=$1', [id]))
    .rows[0].status;
  assert(['Cancelled', 'In transit'].includes(status));
  assert.deepEqual(
    await inventory(db),
    status === 'Cancelled' ? originalStock : reservedStock,
  );
});
