import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { fixture } from './customer-api-fixture.js';
import { stopServer } from './postgres.js';

// SCRUM-152: a Product Manager's change must not bring back stock that was
// sold after they opened the page (requirements 3, 12 and 18).

after(stopServer);

const code = 'TK-001';
const path = `/manager/products/${code}`;
const fields = [
  'id',
  'name',
  'category',
  'model',
  'serial',
  'description',
  'warranty',
  'distributor',
  'material',
  'stock',
  'image',
];

async function setup(t) {
  const api = await fixture(t);
  const read = async () =>
    (await api.manager('/state')).body.state.products.find(
      (p) => p.id === code,
    );
  const opened = await read();
  assert.equal(opened.stock, 12);
  const form = Object.fromEntries(fields.map((key) => [key, opened[key]]));
  const save = (changes, expectedStock = opened.stock) =>
    api.manager(path, 'PUT', { ...form, ...changes, expectedStock });
  const setStock = (stock, expectedStock) =>
    api.manager(`${path}/stock`, 'PATCH', { stock, expectedStock });
  return { ...api, read, save, setStock };
}

test('saving other fields keeps the stock sold while the form was open', async (t) => {
  const { buy, read, save } = await setup(t);
  await buy([{ id: code, qty: 2 }]);
  const saved = await save({ description: 'Updated description' });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const product = await read();
  assert.equal(product.stock, 10);
  assert.equal(product.description, 'Updated description');
});

test('editing an outdated stock in the form is refused and saves nothing', async (t) => {
  const { buy, read, save } = await setup(t);
  const before = await read();
  await buy([{ id: code, qty: 2 }]);
  const refused = await save({ stock: 20, description: 'Not saved' });
  assert.equal(refused.status, 409);
  assert.equal(
    refused.body.error,
    'Stock changed to 10. Review it and save again.',
  );
  assert.deepEqual(await read(), {
    ...before,
    stock: 10,
    popularity: before.popularity + 2,
  });

  // Saving again after seeing the current stock works.
  assert.equal((await save({ stock: 20 }, 10)).status, 200);
  assert.equal((await read()).stock, 20);
});

test('the quick stock update follows the same rule', async (t) => {
  const { buy, stock, setStock } = await setup(t);
  assert.equal((await setStock(15, 12)).status, 200);
  assert.equal(await stock(code), 15);

  await buy([{ id: code, qty: 2 }]);
  const refused = await setStock(30, 15);
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /Stock changed to 13\./);
  assert.equal(await stock(code), 13);

  // Pressing Update without editing the number keeps the current stock.
  assert.equal((await setStock(15, 15)).status, 200);
  assert.equal(await stock(code), 13);
  assert.equal((await setStock(30, 13)).status, 200);
  assert.equal(await stock(code), 30);
});

test('a cancelled order that restocks the product is not overwritten either', async (t) => {
  const { customer, buy, stock, setStock } = await setup(t);
  const order = await buy([{ id: code, qty: 2 }]);
  assert.equal(
    (await customer(`/orders/${order}/cancel`, 'POST', {})).status,
    200,
  );
  assert.equal((await setStock(5, 10)).status, 409);
  assert.equal(await stock(code), 12);
});

test('invalid expected stock is rejected and unknown products stay 404', async (t) => {
  const { manager, save, setStock, stock } = await setup(t);
  for (const expected of [-1, 1.5, '12', null]) {
    assert.equal((await setStock(5, expected)).status, 400);
    assert.equal((await save({ stock: 5 }, expected)).status, 400);
  }
  assert.equal(
    (
      await manager('/manager/products/TK-NONE/stock', 'PATCH', {
        stock: 5,
        expectedStock: 5,
      })
    ).status,
    404,
  );
  assert.equal(await stock(code), 12);
});

for (const [name, change] of [
  ['form', ({ save }) => save({ stock: 20 })],
  ['quick update', ({ setStock }) => setStock(20, 12)],
])
  test(`the ${name} waits for a running sale and then sees its stock`, async (t) => {
    const api = await setup(t);
    const { db, stock } = api;
    const sale = await db.pool.connect();
    let pending;
    try {
      await sale.query('BEGIN');
      await sale.query(
        'UPDATE products SET stock_quantity = stock_quantity - 2 WHERE code = $1',
        [code],
      );
      pending = change(api);
      const deadline = Date.now() + 3000;
      let waiting = false;
      while (!waiting && Date.now() < deadline) {
        waiting =
          (
            await db.query(
              `SELECT 1 FROM pg_stat_activity
               WHERE datname = current_database() AND wait_event_type = 'Lock'
                 AND query LIKE '%stock_quantity%' AND pid <> pg_backend_pid()`,
            )
          ).rowCount > 0;
        if (!waiting) await delay(10);
      }
      assert.equal(waiting, true, 'the change must wait for the sale');
      await sale.query('COMMIT');
      assert.equal((await pending).status, 409);
      assert.equal(await stock(code), 10);
    } finally {
      await sale.query('ROLLBACK');
      sale.release();
      await pending;
    }
  });
