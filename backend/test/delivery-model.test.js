import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, stopServer } from './postgres.js';
import { buy, buyer, anotherUser, shippingAddress } from './order-fixtures.js';
import { updateStatus, view } from '../src/service.js';
after(stopServer);

test('delivery records retain required identities, paid totals and recipient snapshots', async (t) => {
  const { db } = await freshDb(t);
  const id = await buy(db);
  const other = await anotherUser(db, 'DELIVERY-OTHER');
  await db.query("UPDATE products SET price=1 WHERE code='TK-001'");
  for (const status of ['Processing', 'In transit', 'Delivered']) {
    if (status !== 'Processing')
      await db.tx((c) => updateStatus(c, id, status));
    const order = (await view(db, buyer)).orders.find((o) => o.id === id);
    assert.equal(order.customerId, buyer.id);
    assert.equal(order.deliveryId, `DL-${id}`);
    assert.equal(order.deliveryPhone, shippingAddress.phone);
    assert.match(order.address, /Demo street 1/);
    assert.equal(order.status, status);
    assert.equal(order.items[0].id, 'TK-001');
    assert.equal(order.items[0].qty, 2);
    assert.equal(
      order.items.reduce((sum, i) => sum + i.price * i.qty, 0),
      2500,
    );
    assert(!(await view(db, other)).orders.some((o) => o.id === id));
  }
  await assert.rejects(
    db.tx((c) => updateStatus(c, id, 'Processing')),
    { status: 409 },
  );
});

test('database rejects duplicate delivery IDs and unsupported delivery states', async (t) => {
  const { db } = await freshDb(t);
  const id = await buy(db);
  const second = await buy(db, [{ id: 'TK-002', qty: 1 }]);
  await assert.rejects(
    db.query('UPDATE orders SET delivery_id=$2 WHERE id=$1', [
      second,
      `DL-${id}`,
    ]),
    { code: '23505' },
  );
  await assert.rejects(
    db.query("UPDATE orders SET status='Lost' WHERE id=$1", [id]),
    { code: '23514' },
  );
  assert.equal(
    (await db.query('SELECT status FROM orders WHERE id=$1', [id])).rows[0]
      .status,
    'Processing',
  );
});
