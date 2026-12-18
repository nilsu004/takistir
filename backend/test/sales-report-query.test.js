// SCRUM-84: tests for the sales report queries and the cost data.
// Each test runs the .sql file from backend/db/queries/ on a new test database.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { freshDb, stopServer } from './postgres.js';
import { salesWorkspace } from '../src/sales.js';
import { seedCosts } from '../src/seed-costs.js';

after(stopServer);

// 1. Read the SQL files once.
function readFile(path) {
  return readFileSync(new URL(path, import.meta.url), 'utf8');
}
const invoicesSql = readFile('../db/queries/sales_invoices.sql');
const dailySql = readFile('../db/queries/sales_daily_profit.sql');
const costsSql = readFile('../db/queries/product_costs.sql');
const costMigration = readFile(
  '../db/migrations/019_add_demo_product_costs.sql',
);

// 2. The demo database has 3 orders in October 2026:
//    TK-0988  2026-10-15  product TK-002  price  890  cost 360
//    TK-1011  2026-10-28  product TK-001  price 1250  cost 500
//    TK-1024  2026-10-30  product TK-003  price 1450  cost 580
const FROM = '2026-10-01';
const TO = '2026-10-31';

// 3. Helper: find one product in the result of product_costs.sql.
async function getProductCost(db, code) {
  const result = await db.query(costsSql);
  for (const row of result.rows) {
    if (row.code === code) {
      return row;
    }
  }
  return null;
}

// 4. Helper: add up one column of the query result.
function sumColumn(rows, column) {
  let total = 0;
  for (const row of rows) {
    total = total + Number(row[column]);
  }
  return total;
}

test('demo products have costs, bracelets use the 50% rule', async (t) => {
  const { db } = await freshDb(t);

  // TK-001 has an entered cost of 500.
  const necklace = await getProductCost(db, 'TK-001');
  assert.equal(Number(necklace.cost), 500);
  assert.equal(Number(necklace.effective_cost), 500);
  assert.equal(necklace.cost_source, 'entered');

  // TK-021 has no cost, so it uses 50% of 1190 = 595.
  const bracelet = await getProductCost(db, 'TK-021');
  assert.equal(bracelet.cost, null);
  assert.equal(Number(bracelet.effective_cost), 595);
  assert.equal(bracelet.cost_source, 'default 50%');
});

test('migration 019 and seed-costs.js have the same costs', () => {
  // Every product code in seed-costs.js must be in the migration
  // with the same number, for example ('TK-001', 500.00).
  const codes = Object.keys(seedCosts);
  for (const code of codes) {
    const text = "('" + code + "', " + seedCosts[code].toFixed(2) + ')';
    assert.ok(costMigration.includes(text), 'missing in migration: ' + text);
  }
  // The migration has 20 products, the same as seed-costs.js.
  assert.equal(codes.length, 20);
  assert.equal(costMigration.split("('TK-").length - 1, 20);
});

test('migration 019 only fills empty costs', async (t) => {
  const { db } = await freshDb(t);

  // Make it look like an old database:
  // TK-001 has no cost yet, and the manager set TK-002 to 0.
  await db.query("UPDATE products SET cost = NULL WHERE code = 'TK-001'");
  await db.query("UPDATE products SET cost = 0 WHERE code = 'TK-002'");

  await db.query(costMigration);

  const necklace = await getProductCost(db, 'TK-001');
  const earrings = await getProductCost(db, 'TK-002');
  const bracelet = await getProductCost(db, 'TK-022');
  assert.equal(Number(necklace.cost), 500); // filled
  assert.equal(Number(earrings.cost), 0); // kept, not changed
  assert.equal(bracelet.cost, null); // still uses the 50% rule
});

test('orders keep the cost from the sale time', async (t) => {
  const { db } = await freshDb(t);

  const beforeChange = await db.query(dailySql, [FROM, TO]);
  assert.equal(sumColumn(beforeChange.rows, 'gross'), 890 + 1250 + 1450);
  assert.equal(sumColumn(beforeChange.rows, 'cost'), 360 + 500 + 580);
  assert.equal(sumColumn(beforeChange.rows, 'profit'), 3590 - 1440);

  // If the manager changes the cost today, old orders must not change.
  await db.query("UPDATE products SET cost = 900 WHERE code = 'TK-001'");
  const afterChange = await db.query(dailySql, [FROM, TO]);
  assert.equal(sumColumn(afterChange.rows, 'cost'), 360 + 500 + 580);
});

test('the SQL file gives the same numbers as the sales report', async (t) => {
  const { db } = await freshDb(t);

  const report = await salesWorkspace(db, { from: FROM, to: TO });
  const result = await db.query(dailySql, [FROM, TO]);

  // Same number of days, and the same numbers on each day.
  assert.equal(result.rows.length, report.series.length);
  for (let i = 0; i < result.rows.length; i++) {
    const row = result.rows[i];
    const day = report.series[i];
    assert.equal(Number(row.gross), Number(day.gross));
    assert.equal(Number(row.cost), Number(day.cost));
    assert.equal(Number(row.profit), day.profit);
  }

  // Same total profit.
  assert.equal(sumColumn(result.rows, 'profit'), report.totals.profit);
});

test('the start and end dates are included', async (t) => {
  const { db } = await freshDb(t);

  // Start and end on the same day as order TK-0988.
  const oneDay = await db.query(invoicesSql, ['2026-10-15', '2026-10-15']);
  assert.equal(oneDay.rows.length, 1);
  assert.equal(oneDay.rows[0].id, 'TK-0988');

  // The whole month, newest invoice first.
  const month = await db.query(invoicesSql, [FROM, TO]);
  assert.equal(month.rows.length, 3);
  assert.equal(month.rows[0].id, 'TK-1024');
  assert.equal(month.rows[1].id, 'TK-1011');
  assert.equal(month.rows[2].id, 'TK-0988');

  // A range with no orders gives nothing.
  const empty = await db.query(invoicesSql, ['2026-10-16', '2026-10-27']);
  assert.equal(empty.rows.length, 0);
  const emptyDays = await db.query(dailySql, ['2026-10-16', '2026-10-27']);
  assert.equal(emptyDays.rows.length, 0);
});

test('cancelled orders are not counted but the invoice is listed', async (t) => {
  const { db } = await freshDb(t);

  await db.query("UPDATE orders SET status = 'Cancelled' WHERE id = 'TK-1024'");

  const days = await db.query(dailySql, [FROM, TO]);
  assert.equal(sumColumn(days.rows, 'gross'), 890 + 1250);

  const invoices = await db.query(invoicesSql, [FROM, TO]);
  assert.equal(invoices.rows.length, 3);
});

test('a refund counts on the day it was approved', async (t) => {
  const { db } = await freshDb(t);

  // Order TK-0988 (October) is returned, refund approved on 5 November.
  await db.query(
    `INSERT INTO return_requests (id, order_id, status, amount)
     VALUES ('RT-TEST', 'TK-0988', 'Approved', 890)`,
  );
  await db.query(
    `INSERT INTO refunds (return_id, amount, returned_cost, approved_at, actor_id)
     VALUES ('RT-TEST', 890, 360, '2026-11-05 10:00+00', 'SM-001')`,
  );

  // 1. October does not change.
  const october = await db.query(dailySql, [FROM, TO]);
  assert.equal(sumColumn(october.rows, 'profit'), 2150);

  // 2. November: we pay back 890 but get the 360 cost back,
  //    so profit goes down by 890 - 360 = 530.
  const november = await db.query(dailySql, ['2026-11-01', '2026-11-30']);
  assert.equal(november.rows.length, 1);
  assert.equal(Number(november.rows[0].refunds), 890);
  assert.equal(Number(november.rows[0].returned_cost), 360);
  assert.equal(Number(november.rows[0].profit), -530);

  // 3. The sales report says the same.
  const report = await salesWorkspace(db, {
    from: '2026-11-01',
    to: '2026-11-30',
  });
  assert.equal(report.totals.profit, -530);
});
