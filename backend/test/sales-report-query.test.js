// SCRUM-84: tests for the sales report queries and the cost data.
// Each test runs the .sql file from backend/db/queries/ on a new test database.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { freshDb, stopServer } from './postgres.js';
import { salesWorkspace } from '../src/sales.js';
import { dateDaysAgo } from '../src/seed.js';
import { returnEligible } from '../../shared/order-rules.js';

after(stopServer);

// 1. Read the SQL files once.
function readFile(path) {
  return readFileSync(new URL(path, import.meta.url), 'utf8');
}
const invoicesSql = readFile('../db/queries/sales_invoices.sql');
const dailySql = readFile('../db/queries/sales_daily_profit.sql');
const costsSql = readFile('../db/queries/product_costs.sql');

// 2. The demo database has 7 orders in the last 30 days:
//    TK-1024   1 day ago    TK-003      price 1450      cost  580
//    TK-1011   3 days ago   TK-001      price 1250      cost  500
//    TK-0988   6 days ago   TK-002      price  890      cost  360
//    TK-0983  10 days ago   TK-016      price 4250      cost 2100
//    TK-0975  15 days ago   TK-010 x 2  price 2 x 780   cost 2 x 300
//    TK-0962  20 days ago   TK-022      price  850      cost  425 (50% rule)
//    TK-0950  25 days ago   TK-014      price 1150      cost  460
const GROSS = 11400;
const COST = 5025;
const FROM = dateDaysAgo(30);
const TO = dateDaysAgo(0);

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

test('orders keep the cost from the sale time', async (t) => {
  const { db } = await freshDb(t);

  const beforeChange = await db.query(dailySql, [FROM, TO]);
  assert.equal(sumColumn(beforeChange.rows, 'gross'), GROSS);
  assert.equal(sumColumn(beforeChange.rows, 'cost'), COST);
  assert.equal(sumColumn(beforeChange.rows, 'profit'), GROSS - COST);

  // If the manager changes the cost today, old orders must not change.
  await db.query("UPDATE products SET cost = 900 WHERE code = 'TK-001'");
  const afterChange = await db.query(dailySql, [FROM, TO]);
  assert.equal(sumColumn(afterChange.rows, 'cost'), COST);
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
  const oneDay = await db.query(invoicesSql, [dateDaysAgo(6), dateDaysAgo(6)]);
  assert.equal(oneDay.rows.length, 1);
  assert.equal(oneDay.rows[0].id, 'TK-0988');

  // The last 30 days, newest invoice first.
  const month = await db.query(invoicesSql, [FROM, TO]);
  assert.equal(month.rows.length, 7);
  assert.equal(month.rows[0].id, 'TK-1024');
  assert.equal(month.rows[1].id, 'TK-1011');
  assert.equal(month.rows[2].id, 'TK-0988');

  // A range with no orders gives nothing.
  const empty = await db.query(invoicesSql, [dateDaysAgo(9), dateDaysAgo(7)]);
  assert.equal(empty.rows.length, 0);
  const emptyDays = await db.query(dailySql, [dateDaysAgo(9), dateDaysAgo(7)]);
  assert.equal(emptyDays.rows.length, 0);
});

test('cancelled orders are not counted but the invoice is listed', async (t) => {
  const { db } = await freshDb(t);

  await db.query("UPDATE orders SET status = 'Cancelled' WHERE id = 'TK-1024'");

  const days = await db.query(dailySql, [FROM, TO]);
  assert.equal(sumColumn(days.rows, 'gross'), GROSS - 1450);

  const invoices = await db.query(invoicesSql, [FROM, TO]);
  assert.equal(invoices.rows.length, 7);
});

test('a refund counts on the day it was approved', async (t) => {
  const { db } = await freshDb(t);

  // Order TK-0988 is returned, refund approved later, on 5 January 2030.
  await db.query(
    `INSERT INTO return_requests (id, order_id, status, amount)
     VALUES ('RT-TEST', 'TK-0988', 'Approved', 890)`,
  );
  await db.query(
    `INSERT INTO refunds (return_id, amount, returned_cost, approved_at, actor_id)
     VALUES ('RT-TEST', 890, 360, '2030-01-05 10:00+00', 'SM-001')`,
  );

  // 1. The days of the sales do not change.
  const sales = await db.query(dailySql, [FROM, TO]);
  assert.equal(sumColumn(sales.rows, 'profit'), GROSS - COST);

  // 2. January: we pay back 890 but get the 360 cost back,
  //    so profit goes down by 890 - 360 = 530.
  const january = await db.query(dailySql, ['2030-01-01', '2030-01-31']);
  assert.equal(january.rows.length, 1);
  assert.equal(Number(january.rows[0].refunds), 890);
  assert.equal(Number(january.rows[0].returned_cost), 360);
  assert.equal(Number(january.rows[0].profit), -530);

  // 3. The sales report says the same.
  const report = await salesWorkspace(db, {
    from: '2030-01-01',
    to: '2030-01-31',
  });
  assert.equal(report.totals.profit, -530);
});

test('the demo data has a delivered order that can be returned', async (t) => {
  const { db } = await freshDb(t);

  const { rows } = await db.query(
    "SELECT status, order_date AS date FROM orders WHERE id = 'TK-0988'",
  );
  assert.equal(returnEligible(rows[0]), true);
});

test('the demo data has a delivered order outside the return window', async (t) => {
  const { db } = await freshDb(t);

  const { rows } = await db.query(
    "SELECT status, order_date AS date FROM orders WHERE id = 'TK-0930'",
  );
  assert.equal(rows[0].status, 'Delivered');
  assert.equal(returnEligible(rows[0]), false);
});
