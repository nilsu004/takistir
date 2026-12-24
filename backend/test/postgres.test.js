import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import { createApp } from '../src/app.js';
import { migrate } from '../src/db.js';
import { seedDemoData } from '../src/seed.js';
import { placeOrder } from '../src/service.js';
import { freshDb, stopServer } from './postgres.js';
import { buyer } from './order-fixtures.js';
import { card } from './payment.js';

after(stopServer);

// Read from the folder so new migrations (such as 002 search indexes) do not
// require editing these tests.
const migrationFiles = readdirSync(
  new URL('../db/migrations/', import.meta.url),
)
  .filter((f) => /^\d{3}_.+\.sql$/.test(f))
  .sort();

const address = {
  name: 'Test',
  street: 'Demo street 1',
  city: 'İstanbul',
  postcode: '34000',
};

async function api(t) {
  const { db } = await freshDb(t);
  const server = createApp({ db }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  function client() {
    let cookie = '';
    return async (path, method = 'GET', body) => {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          'X-Takistir-Request': '1',
          ...(cookie ? { Cookie: cookie } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const setCookie = res.headers.get('set-cookie');
      if (setCookie) cookie = setCookie.split(';')[0];
      return { status: res.status, body: await res.json() };
    };
  }
  async function newCustomer(n) {
    const c = client();
    const r = await c('/auth/register', 'POST', {
      email: `buyer${n}@example.com`,
      name: `Buyer ${n}`,
      password: 'BuyerPass!24',
    });
    assert.equal(r.status, 200);
    return c;
  }
  const stock = async (code) =>
    (
      await db.query('SELECT stock_quantity FROM products WHERE code = $1', [
        code,
      ])
    ).rows[0].stock_quantity;
  return { db, client, newCustomer, stock };
}

test('migrations are recorded and running them again changes nothing', async (t) => {
  const { db } = await freshDb(t, { seed: false });
  const { rows } = await db.query(
    'SELECT version FROM schema_migrations ORDER BY version',
  );
  assert.deepEqual(
    rows.map((r) => r.version),
    migrationFiles,
  );
  assert(migrationFiles.includes('004_create_accounts_orders_reviews.sql'));
  assert.deepEqual(await migrate(db), []);
});

test('a database where 001 was applied by hand with psql is adopted, not re-created', async (t) => {
  const { db } = await freshDb(t, { seed: false, migrate: false });
  // The workflow documented in backend/db/README.md before this runner existed.
  await db.query(
    readFileSync(
      new URL(
        '../db/migrations/001_create_categories_and_products.sql',
        import.meta.url,
      ),
      'utf8',
    ),
  );
  assert.deepEqual(
    await migrate(db),
    migrationFiles.filter((f) => !f.startsWith('001_')),
  );
  const { rows } = await db.query(
    "SELECT 1 FROM schema_migrations WHERE version LIKE '001_%'",
  );
  assert.equal(rows.length, 1);
});

test('seeding twice does not duplicate demo data', async (t) => {
  const { db } = await freshDb(t);
  assert.equal(await seedDemoData(db), false);
  const { rows } = await db.query('SELECT count(*)::int AS n FROM users');
  assert.equal(rows[0].n, 4);
});

test('rows inserted without the new store columns get safe defaults (DB team seeds stay valid)', async (t) => {
  const { db } = await freshDb(t, { seed: false });
  const { rows } = await db.query(
    `WITH c AS (INSERT INTO categories (name) VALUES ('Anklets') RETURNING id)
     INSERT INTO products (category_id, name, model, serial_number, description,
       stock_quantity, price, warranty_status, distributor)
     SELECT id, 'Classic Leather Watch', 'WTC-LTH-01', 'TKS-WTC-0001', 'Quartz',
       14, 4250.00, '2 years', 'Anadolu Saat'
     FROM c RETURNING code, archived, image, price`,
  );
  assert.match(rows[0].code, /^PRD-\d{4}$/);
  assert.equal(rows[0].archived, false);
  assert.equal(rows[0].price, 4250);
});

test('the database itself rejects negative stock and duplicate category names', async (t) => {
  const { db } = await freshDb(t);
  await assert.rejects(
    db.query("UPDATE products SET stock_quantity = -1 WHERE code = 'TK-001'"),
    { code: '23514' },
  );
  await assert.rejects(
    db.query("INSERT INTO categories (name) VALUES (' rings ')"),
    { code: '23505' },
  );
});

test('a failed checkout rolls back: no order and no stock change', async (t) => {
  const { db, client, stock } = await api(t);
  const customer = client();
  await customer('/auth/login', 'POST', {
    email: 'deniz@example.com',
    password: 'CustomerDemo!24',
  });
  const before = (await db.query('SELECT count(*)::int AS n FROM orders'))
    .rows[0].n;
  // TK-001 is available, but TK-004 is out of stock, so the whole order fails.
  const r = await customer('/orders', 'POST', {
    payment: card(),
    key: 'rollback-1',
    items: [
      { id: 'TK-001', qty: 1 },
      { id: 'TK-004', qty: 1 },
    ],
    address,
  });
  assert.equal(r.status, 409);
  assert.equal(await stock('TK-001'), 12);
  const afterCount = (await db.query('SELECT count(*)::int AS n FROM orders'))
    .rows[0].n;
  assert.equal(afterCount, before);
});

test('an invalid delivery address rolls back the stock decrease', async (t) => {
  const { client, stock } = await api(t);
  const customer = client();
  await customer('/auth/login', 'POST', {
    email: 'deniz@example.com',
    password: 'CustomerDemo!24',
  });
  const r = await customer('/orders', 'POST', {
    payment: card(),
    key: 'bad-address',
    items: [{ id: 'TK-002', qty: 2 }],
    address: { ...address, city: '' },
  });
  assert.equal(r.status, 400);
  assert.equal(await stock('TK-002'), 8);
});

test('checkout validates the combined delivery address before saving the order', async (t) => {
  const { db, newCustomer, stock } = await api(t);
  const buyer = await newCustomer(1);
  const order = {
    payment: card(),
    key: 'long-address',
    items: [{ id: 'TK-002', qty: 2 }],
    address: {
      name: 'N'.repeat(160),
      street: 'S'.repeat(300),
      city: 'C'.repeat(115),
      postcode: '1'.repeat(20),
    },
  };

  const rejected = await buyer('/orders', 'POST', order);
  assert.equal(rejected.status, 400);
  assert.match(rejected.body.error, /Delivery address.*600/);
  const { rows } = await db.query(
    'SELECT id FROM orders WHERE checkout_key = $1',
    [order.key],
  );
  assert.deepEqual(rows, []);
  assert.equal(await stock('TK-002'), 8);

  // Remove one character to reach the 600-character storage limit.
  order.address.city = order.address.city.slice(1);
  const accepted = await buyer('/orders', 'POST', order);
  assert.equal(accepted.status, 200);
  const invoice = await buyer(`/orders/${accepted.body.data}/invoice`);
  assert.equal(invoice.status, 200);
  assert.equal(invoice.body.address.length, 600);
  assert.equal(await stock('TK-002'), 6);
});

test('checkout saves the delivery phone and exposes it only with authorized orders', async (t) => {
  const { db, client, newCustomer } = await api(t);
  const [owner, other] = await Promise.all([newCustomer(1), newCustomer(2)]);
  const phone = '+90 555 010 0020';
  const placed = await owner('/orders', 'POST', {
    payment: card(),
    key: 'delivery-contact',
    items: [{ id: 'TK-001', qty: 1 }],
    address: { ...address, phone: ` ${phone} ` },
  });
  assert.equal(placed.status, 200);
  const id = placed.body.data;
  const { rows } = await db.query(
    'SELECT delivery_phone FROM orders WHERE id = $1',
    [id],
  );
  assert.equal(rows[0].delivery_phone, phone);
  const path = `/orders/${id}/invoice`;
  const invoice = await owner(path);
  assert.equal(invoice.status, 200);
  assert.equal(invoice.body.deliveryPhone, phone);
  assert.equal((await other(path)).status, 404);
  assert.equal((await client()(path)).status, 401);
  const otherState = await other('/state');
  assert.deepEqual(otherState.body.state.orders, []);

  const manager = client();
  const login = await manager('/auth/login', 'POST', {
    email: 'manager@takistir.local',
    password: 'ManagerDemo!24',
  });
  assert.equal(login.status, 200);
  const orders = login.body.state.orders;
  assert.equal(orders.find((order) => order.id === id).deliveryPhone, phone);
  assert.equal(
    orders.find((order) => order.id === 'TK-1024').deliveryPhone,
    undefined,
  );
});

test('checkout rejects invalid delivery phone values without reducing stock', async (t) => {
  const { newCustomer, stock } = await api(t);
  const buyer = await newCustomer(1);
  const order = {
    key: 'invalid-delivery-phone',
    items: [{ id: 'TK-001', qty: 1 }],
  };
  for (const phone of ['  ', '1'.repeat(41), 5550100020]) {
    const response = await buyer('/orders', 'POST', {
      payment: card(),
      ...order,
      address: { ...address, phone },
    });
    assert.equal(response.status, 400);
    assert.match(response.body.error, /Delivery phone/);
  }
  assert.equal(await stock('TK-001'), 12);
  const accepted = await buyer('/orders', 'POST', {
    payment: card(),
    ...order,
    address,
  });
  assert.equal(accepted.status, 200);
  const invoice = await buyer(`/orders/${accepted.body.data}/invoice`);
  assert.equal(invoice.body.deliveryPhone, undefined);
});

test('many concurrent buyers: exactly the available stock is sold', async (t) => {
  const { db, newCustomer, stock } = await api(t);
  await db.query(
    "UPDATE products SET stock_quantity = 3 WHERE code = 'TK-003'",
  );
  const buyers = await Promise.all([1, 2, 3, 4, 5, 6, 7, 8].map(newCustomer));
  const results = await Promise.all(
    buyers.map((buy, i) =>
      buy('/orders', 'POST', {
        payment: card(),
        key: `crowd-${i}`,
        items: [{ id: 'TK-003', qty: 1 }],
        address,
      }),
    ),
  );
  const statuses = results.map((r) => r.status);
  assert.equal(statuses.filter((s) => s === 200).length, 3);
  assert.equal(statuses.filter((s) => s === 409).length, 5);
  assert.equal(await stock('TK-003'), 0);
});

test('checkouts locking the same products in opposite order do not deadlock', async (t) => {
  const { newCustomer, stock } = await api(t);
  const [a, b] = await Promise.all([newCustomer(1), newCustomer(2)]);
  const results = await Promise.all([
    a('/orders', 'POST', {
      payment: card(),
      key: 'ab',
      items: [
        { id: 'TK-001', qty: 1 },
        { id: 'TK-002', qty: 1 },
      ],
      address,
    }),
    b('/orders', 'POST', {
      payment: card(),
      key: 'ba',
      items: [
        { id: 'TK-002', qty: 1 },
        { id: 'TK-001', qty: 1 },
      ],
      address,
    }),
  ]);
  assert.deepEqual(
    results.map((r) => r.status),
    [200, 200],
  );
  assert.equal(await stock('TK-001'), 10);
  assert.equal(await stock('TK-002'), 6);
});

test('the same checkout sent twice at once creates one order and one stock decrease', async (t) => {
  const { db, newCustomer, stock } = await api(t);
  const buyer = await newCustomer(1);
  const body = {
    payment: card(),
    key: 'double-click',
    items: [{ id: 'TK-001', qty: 2 }],
    address,
  };
  const [first, second] = await Promise.all([
    buyer('/orders', 'POST', body),
    buyer('/orders', 'POST', body),
  ]);
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(first.body.data, second.body.data);
  assert.equal(await stock('TK-001'), 10);
  const { rows } = await db.query(
    "SELECT count(*)::int AS n FROM orders WHERE checkout_key = 'double-click'",
  );
  assert.equal(rows[0].n, 1);
});

test('concurrent retries with disjoint cart snapshots resolve to one paid checkout', async (t) => {
  const { db } = await freshDb(t);
  const products = ['TK-001', 'TK-002'];
  const key = 'concurrent-cart-snapshots';
  const inventory = async () =>
    (
      await db.query(
        'SELECT code, stock_quantity FROM products WHERE code = ANY($1) ORDER BY code',
        [products],
      )
    ).rows;
  const before = await inventory();
  const bothReady = Promise.withResolvers();
  let pending = products.length;

  function checkout(code) {
    return db.tx((c) =>
      placeOrder(
        {
          async query(sql, params) {
            if (sql.startsWith('INSERT INTO orders')) {
              // Both requests have checked for a saved order and locked different products.
              if (--pending === 0) bothReady.resolve();
              await bothReady.promise;
            }
            return c.query(sql, params);
          },
        },
        buyer,
        { key, address, items: [{ id: code, qty: 1 }] },
      ),
    );
  }

  const [first, second] = await Promise.all(products.map(checkout));
  assert.equal(first, second);
  const { rows } = await db.query(
    `SELECT o.id, p.code, m.outcome, v.order_id AS invoice_order
     FROM orders o JOIN order_items i ON i.order_id = o.id
     JOIN products p ON p.id = i.product_id
     JOIN mock_payment_attempts m ON m.order_id = o.id
     JOIN invoices v ON v.order_id = o.id
     WHERE o.customer_id = $1 AND o.checkout_key = $2`,
    [buyer.id, key],
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, first);
  assert.equal(rows[0].outcome, 'succeeded');
  assert.equal(rows[0].invoice_order, first);
  assert.deepEqual(
    await inventory(),
    before.map((row) => ({
      ...row,
      stock_quantity: row.stock_quantity - Number(row.code === rows[0].code),
    })),
  );
});

test('new order numbers skip numbers already used', async (t) => {
  const { db, newCustomer } = await api(t);
  await db.query("SELECT setval('order_number_seq', 1023)"); // next is 1024 (seeded)
  const buyer = await newCustomer(1);
  const r = await buyer('/orders', 'POST', {
    payment: card(),
    key: 'numbering',
    items: [{ id: 'TK-001', qty: 1 }],
    address,
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.data, 'TK-1025');
});

test('expired sessions are treated as signed out', async (t) => {
  const { db, client } = await api(t);
  const customer = client();
  await customer('/auth/login', 'POST', {
    email: 'deniz@example.com',
    password: 'CustomerDemo!24',
  });
  assert.equal((await customer('/state')).body.state.user.id, 'CU-001');
  await db.query(
    "UPDATE sessions SET expires_at = now() - interval '1 second'",
  );
  assert.equal((await customer('/state')).body.state.user, null);
  assert.equal((await customer('/orders/TK-1011/invoice')).status, 401);
});

test('state revision increases after each change', async (t) => {
  const { client } = await api(t);
  const manager = client();
  const login = await manager('/auth/login', 'POST', {
    email: 'manager@takistir.local',
    password: 'ManagerDemo!24',
  });
  const before = login.body.state.revision;
  const changed = await manager('/manager/products/TK-001/stock', 'PATCH', {
    stock: 5,
  });
  assert(changed.body.state.revision > before);
  assert.equal(
    changed.body.state.products.find((p) => p.id === 'TK-001').stock,
    5,
  );
});

test('a deleted category with archived products keeps their history and can be restored', async (t) => {
  const { client } = await api(t);
  const manager = client();
  await manager('/auth/login', 'POST', {
    email: 'manager@takistir.local',
    password: 'ManagerDemo!24',
  });
  // A category can be removed only after all of its products are removed.
  for (const id of ['TK-003', 'TK-005', 'TK-006', 'TK-007', 'TK-008'])
    assert.equal(
      (await manager(`/manager/products/${id}`, 'DELETE')).status,
      200,
    );
  assert.equal(
    (await manager('/manager/categories/Rings', 'DELETE')).status,
    200,
  );
  let state = (await manager('/state')).body.state;
  assert(!state.categories.includes('Rings'));
  // Order TK-1024 still shows the archived ring and its category.
  assert.equal(state.products.find((p) => p.id === 'TK-003').category, 'Rings');
  assert.equal(
    (await manager('/manager/categories', 'POST', { name: 'rings' })).status,
    200,
  );
  state = (await manager('/state')).body.state;
  assert(state.categories.includes('rings'));
});

test('test databases are UTF8 and text limits count characters, not bytes', async (t) => {
  const { db } = await freshDb(t, { seed: false });
  const { rows } = await db.query(
    'SELECT pg_encoding_to_char(encoding) AS enc FROM pg_database WHERE datname = current_database()',
  );
  assert.equal(rows[0].enc, 'UTF8');
  // 160 Turkish characters fill users.name (VARCHAR(160)) exactly; under
  // SQL_ASCII they would count as 320 bytes and be rejected.
  await db.query(
    `INSERT INTO users (id, name, email, role, password_hash)
     VALUES ('UTF-1', $1, 'utf@example.com', 'customer', 'x:y')`,
    ['Ş'.repeat(160)],
  );
  const stored = await db.query(
    "SELECT length(name) AS chars FROM users WHERE id = 'UTF-1'",
  );
  assert.equal(stored.rows[0].chars, 160);
});
