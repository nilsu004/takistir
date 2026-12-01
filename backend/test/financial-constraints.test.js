import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { freshDb, stopServer } from './postgres.js';
import { buy } from './order-fixtures.js';
import { migrate } from '../src/db.js';
after(stopServer);

test('direct SQL cannot store NaN in paid prices, return amounts or refund ledger amounts', async (t) => {
  const { db } = await freshDb(t);
  const id = await buy(db);
  await assert.rejects(
    db.query("UPDATE order_items SET unit_price='NaN' WHERE order_id=$1", [id]),
    { code: '23514' },
  );
  await assert.rejects(
    db.query(
      "INSERT INTO return_requests(id,order_id,amount) VALUES ('finite-test',$1,'NaN')",
      [id],
    ),
    { code: '23514' },
  );
  await db.query(
    "INSERT INTO return_requests(id,order_id,amount) VALUES ('finite-test',$1,0)",
    [id],
  );
  for (const [amount, cost] of [
    ['NaN', 0],
    [0, 'NaN'],
  ])
    await assert.rejects(
      db.query(
        "INSERT INTO refunds(return_id,amount,returned_cost,actor_id) VALUES ('finite-test',$1,$2,'SM-001')",
        [amount, cost],
      ),
      { code: '23514' },
    );
  await db.query(
    "INSERT INTO refunds(return_id,amount,returned_cost,actor_id) VALUES ('finite-test',0,0,'SM-001')",
  );
  assert.equal(
    (await db.query('SELECT amount FROM refunds')).rows[0].amount,
    0,
  );
});

test('financial hardening preserves historical records and the migration runner remains repeatable', async (t) => {
  const { db } = await freshDb(t);
  const original = (
    await db.query(
      'SELECT order_id,product_id,unit_price FROM order_items ORDER BY order_id,product_id',
    )
  ).rows;
  await db.query(`ALTER TABLE order_items DROP CONSTRAINT order_items_unit_price_finite;
    ALTER TABLE return_requests DROP CONSTRAINT return_requests_amount_finite;
    ALTER TABLE refunds DROP CONSTRAINT refunds_amounts_finite;`);
  await db.query(
    readFileSync(
      new URL(
        '../db/migrations/011_reject_nonfinite_order_amounts.sql',
        import.meta.url,
      ),
      'utf8',
    ),
  );
  assert.deepEqual(
    (
      await db.query(
        'SELECT order_id,product_id,unit_price FROM order_items ORDER BY order_id,product_id',
      )
    ).rows,
    original,
  );
  assert.deepEqual(await migrate(db), []);
});
