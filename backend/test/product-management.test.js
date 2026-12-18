import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createApp } from '../src/app.js';
import { freshDb, stopServer } from './postgres.js';
import { setTimeout as delay } from 'node:timers/promises';
import { saveProduct } from '../src/service.js';
import { seedDemoData } from '../src/seed.js';

after(stopServer);
const product = {
  id: 'TK-MANAGED',
  name: 'Managed watch',
  category: 'Watches',
  model: 'MODEL-76',
  serial: 'SERIAL-76',
  description: 'Product manager acceptance fixture',
  warranty: '2 years',
  distributor: 'Takıştır',
  material: 'Steel',
  stock: 3,
  image: 'watch-card.svg',
};
async function fixture(t) {
  const { db } = await freshDb(t);
  const server = createApp({ db }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((r) => server.close(r)));
  function client() {
    let cookie = '';
    return async (path, method = 'GET', body) => {
      const response = await fetch(
        `http://127.0.0.1:${server.address().port}/api${path}`,
        {
          method,
          headers: {
            'Content-Type': 'application/json',
            'X-Takistir-Request': '1',
            Cookie: cookie,
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        },
      );
      for (const c of response.headers.getSetCookie())
        if (c.startsWith('takistir_session=')) cookie = c.split(';')[0];
      const contentType = response.headers.get('content-type');
      return {
        status: response.status,
        contentType,
        body: contentType?.startsWith('application/pdf')
          ? Buffer.from(await response.arrayBuffer())
          : await response.json(),
      };
    };
  }
  async function login(email, password) {
    const call = client();
    assert.equal(
      (await call('/auth/login', 'POST', { email, password })).status,
      200,
    );
    return call;
  }
  const manager = await login('manager@takistir.local', 'ManagerDemo!24');
  return { db, manager, login, guest: client() };
}

test('bracelet galleries expose the second photo on fresh and upgraded catalogues', async (t) => {
  const { db, guest } = await fixture(t);
  const mainPhoto = 'natural-stone-gold-bracelet.jpg';
  const secondPhoto = 'natural-stone-gold-bracelet-on-model.jpg';
  const detail = await guest('/products/TK-021');
  assert.equal(detail.status, 200);
  assert.equal(detail.body.image, mainPhoto);
  assert.equal(detail.body.detailImage, secondPhoto);

  await db.query(
    "UPDATE products SET detail_image = NULL WHERE code IN ('TK-021', 'TK-023')",
  );
  await db.query(
    "UPDATE products SET detail_image = 'custom-view.jpg' WHERE code = 'TK-022'",
  );
  await db.query(
    "UPDATE products SET image = 'custom-main.jpg' WHERE code = 'TK-023'",
  );
  await db.query(
    readFileSync(
      new URL(
        '../db/migrations/016_add_product_gallery_photos.sql',
        import.meta.url,
      ),
      'utf8',
    ),
  );

  const { body } = await guest('/state');
  const bracelets = body.state.products.filter(
    (p) => p.category === 'Bracelets',
  );
  assert.deepEqual(
    bracelets.map(({ id, image, detailImage }) => [id, image, detailImage]),
    [
      ['TK-021', mainPhoto, secondPhoto],
      ['TK-022', 'silver-chain-bracelet.jpg', 'custom-view.jpg'],
      ['TK-023', 'custom-main.jpg', undefined],
    ],
  );
});

test('all five demo necklaces expose a matching second photo in the catalogue', async (t) => {
  const { guest } = await fixture(t);
  const { status, body } = await guest('/products?category=Necklaces');
  assert.equal(status, 200);
  assert.deepEqual(
    body.data.map(({ id, image, detailImage }) => [id, image, detailImage]),
    [
      ['TK-001', 'luna-pearl-necklace.jpg', 'luna-pearl-necklace-on-model.jpg'],
      [
        'TK-009',
        'initial-letter-necklace.jpg',
        'initial-letter-necklace-on-model.jpg',
      ],
      ['TK-010', 'evil-eye-pendant.jpg', 'evil-eye-pendant-on-model.jpg'],
      [
        'TK-011',
        'layered-chain-necklace.jpg',
        'layered-chain-necklace-on-model.jpg',
      ],
      [
        'TK-012',
        'moon-and-star-choker.jpg',
        'moon-and-star-choker-on-model.jpg',
      ],
    ],
  );
});

test('all five demo watches expose the on-model photo in the catalogue', async (t) => {
  const { guest } = await fixture(t);
  const { status, body } = await guest('/products?category=Watches');
  assert.equal(status, 200);
  assert.deepEqual(
    body.data.map(({ id, detailImage }) => [id, detailImage]),
    [
      ['TK-016', 'classic-leather-watch-on-model.jpg'],
      ['TK-017', 'steel-chronograph-watch-on-model.jpg'],
      ['TK-018', 'minimalist-mesh-watch-on-model.jpg'],
      ['TK-019', 'digital-sport-watch-on-model.jpg'],
      ['TK-020', 'rose-gold-womens-watch-on-model.jpg'],
    ],
  );
});

test('demo earrings and rings expose their on-model photos in the catalogue', async (t) => {
  const { guest } = await fixture(t);
  for (const [category, ids] of [
    ['Earrings', ['TK-002', 'TK-004', 'TK-013', 'TK-014', 'TK-015']],
    ['Rings', ['TK-003', 'TK-005', 'TK-006', 'TK-007', 'TK-008']],
  ]) {
    const { status, body } = await guest(`/products?category=${category}`);
    assert.equal(status, 200);
    assert.deepEqual(
      body.data.map(({ id }) => id),
      ids,
    );
    for (const { image, detailImage } of body.data) {
      assert.equal(detailImage, image.replace(/\.jpg$/, '-on-model.jpg'));
    }
  }
});

test('Product Managers can publish an ordered seasonal selection that guests see', async (t) => {
  const { db, manager, guest, login } = await fixture(t);
  const path = '/manager/seasonal-picks';
  const initial = (await guest('/state')).body.state.seasonalProductIds;
  assert.deepEqual(initial, ['TK-001', 'TK-002', 'TK-004']);

  const picks = { productIds: ['TK-004', 'TK-005', 'TK-002'] };
  assert.equal((await guest(path, 'PUT', picks)).status, 401);
  for (const [email, password] of [
    ['deniz@example.com', 'CustomerDemo!24'],
    ['sales@takistir.local', 'SalesDemo!24'],
  ]) {
    const other = await login(email, password);
    assert.equal((await other(path, 'PUT', picks)).status, 403);
  }

  const saved = await manager(path, 'PUT', picks);
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body.state.seasonalProductIds, picks.productIds);
  assert.deepEqual(
    (await guest('/state')).body.state.seasonalProductIds,
    picks.productIds,
  );

  for (const productIds of [
    ['TK-004', 'TK-004'],
    ['TK-002', 'TK-UNKNOWN'],
    ['TK-005', 'Bad ID'],
  ]) {
    assert.equal((await manager(path, 'PUT', { productIds })).status, 400);
    assert.deepEqual(
      (await guest('/state')).body.state.seasonalProductIds,
      picks.productIds,
    );
  }
  assert.equal(
    (await manager('/manager/products/TK-005', 'DELETE')).status,
    200,
  );
  assert.deepEqual((await guest('/state')).body.state.seasonalProductIds, [
    'TK-004',
    'TK-002',
  ]);
  assert.equal(
    (await manager(path, 'PUT', { productIds: ['TK-005'] })).status,
    400,
  );

  assert.equal((await manager(path, 'PUT', { productIds: [] })).status, 200);
  await seedDemoData(db);
  assert.deepEqual((await guest('/state')).body.state.seasonalProductIds, []);
});

test('simultaneous seasonal saves publish one complete selection', async (t) => {
  const { manager, guest } = await fixture(t);
  const pickLists = [
    ['TK-001', 'TK-002'],
    ['TK-004', 'TK-001'],
  ];
  const results = await Promise.all(
    pickLists.map((productIds) =>
      manager('/manager/seasonal-picks', 'PUT', { productIds }),
    ),
  );
  assert.deepEqual(
    results.map(({ status }) => status),
    [200, 200],
  );

  const { seasonalProductIds } = (await guest('/state')).body.state;
  assert.ok(
    pickLists.some((ids) => ids.join(',') === seasonalProductIds.join(',')),
  );
});

test('product field lengths match storage limits for create and update without partial writes', async (t) => {
  const { db, manager } = await fixture(t);
  for (const field of ['model', 'serial', 'warranty']) {
    const invalid = await manager('/manager/products', 'POST', {
      ...product,
      [field]: 'ş'.repeat(101),
    });
    assert.equal(invalid.status, 400, field);
    assert.match(invalid.body.error, /maximum length/);
  }
  assert.equal(
    (await db.query('SELECT 1 FROM products WHERE code = $1', [product.id]))
      .rowCount,
    0,
  );
  const boundary = {
    ...product,
    model: 'ğ'.repeat(100),
    serial: 'İ'.repeat(100),
    warranty: 'ş'.repeat(100),
  };
  assert.equal(
    (await manager('/manager/products', 'POST', boundary)).status,
    200,
  );
  for (const field of ['model', 'serial', 'warranty'])
    assert.equal(
      (
        await manager(`/manager/products/${product.id}`, 'PUT', {
          ...boundary,
          [field]: 'x'.repeat(101),
        })
      ).status,
      400,
      field,
    );
  const {
    rows: [row],
  } = await db.query(
    'SELECT model, serial_number, warranty_status FROM products WHERE code = $1',
    [product.id],
  );
  assert.deepEqual(row, {
    model: boundary.model,
    serial_number: boundary.serial,
    warranty_status: boundary.warranty,
  });
});

async function waitForCategoryLock(db, operation) {
  let finished = false;
  operation
    .finally(() => {
      finished = true;
    })
    .catch(() => {});
  const deadline = Date.now() + 3000;
  while (!finished && Date.now() < deadline) {
    const { rowCount } = await db.query(
      `SELECT 1 FROM pg_stat_activity
       WHERE datname = current_database() AND wait_event_type = 'Lock'
         AND query LIKE '%categories%' AND pid <> pg_backend_pid()`,
    );
    if (rowCount) return true;
    await delay(10);
  }
  return false;
}

test('a concurrent category removal cannot leave a newly created product hidden in an archived category', async (t) => {
  const { db, manager } = await fixture(t);
  assert.equal(
    (
      await manager('/manager/categories', 'POST', {
        name: 'Concurrent category',
      })
    ).status,
    200,
  );
  const blocker = await db.pool.connect();
  let pending;
  try {
    await blocker.query('BEGIN');
    await blocker.query(
      "SELECT id FROM categories WHERE name = 'Concurrent category' FOR UPDATE",
    );
    await blocker.query(
      "UPDATE categories SET archived = TRUE WHERE name = 'Concurrent category'",
    );
    pending = manager('/manager/products', 'POST', {
      ...product,
      category: 'Concurrent category',
    });
    assert.equal(
      await waitForCategoryLock(db, pending),
      true,
      'product creation must wait for category removal',
    );
    await blocker.query('COMMIT');
    assert.equal((await pending).status, 400);
    assert.equal(
      (await db.query('SELECT 1 FROM products WHERE code = $1', [product.id]))
        .rowCount,
      0,
    );
  } finally {
    await blocker.query('ROLLBACK');
    blocker.release();
    await pending;
  }
});

test('a product save locks its category until commit so removal sees the new product', async (t) => {
  const { db, manager } = await fixture(t);
  await manager('/manager/categories', 'POST', { name: 'Creation first' });
  const creator = await db.pool.connect();
  let pending;
  try {
    await creator.query('BEGIN');
    await saveProduct(creator, { ...product, category: 'Creation first' });
    pending = manager('/manager/categories/Creation%20first', 'DELETE');
    assert.equal(await waitForCategoryLock(db, pending), true);
    await creator.query('COMMIT');
    assert.equal((await pending).status, 409);
    assert.equal(
      (
        await db.query(
          "SELECT 1 FROM categories WHERE name = 'Creation first' AND NOT archived",
        )
      ).rowCount,
      1,
    );
  } finally {
    await creator.query('ROLLBACK');
    creator.release();
    await pending;
  }
});

test('all product/category/stock mutations enforce product-manager access and preserve data', async (t) => {
  const { db, manager, guest, login } = await fixture(t);
  const customer = await login('deniz@example.com', 'CustomerDemo!24');
  const sales = await login('sales@takistir.local', 'SalesDemo!24');
  await manager('/manager/products', 'POST', product);
  const mutations = [
    [
      '/manager/products',
      'POST',
      { ...product, id: 'TK-DENIED', serial: 'DENIED' },
    ],
    [
      `/manager/products/${product.id}`,
      'PUT',
      { ...product, name: 'Denied edit' },
    ],
    [`/manager/products/${product.id}`, 'DELETE'],
    [`/manager/products/${product.id}/stock`, 'PATCH', { stock: 99 }],
    ['/manager/categories', 'POST', { name: 'Denied category' }],
    ['/manager/categories/Watches', 'DELETE'],
  ];
  const before = (await db.query('SELECT * FROM products ORDER BY id')).rows;
  for (const [call, expected] of [
    [guest, 401],
    [customer, 403],
    [sales, 403],
  ])
    for (const args of mutations)
      assert.equal((await call(...args)).status, expected, args[0]);
  assert.deepEqual(
    (await db.query('SELECT * FROM products ORDER BY id')).rows,
    before,
  );
  assert.equal(
    (await db.query("SELECT 1 FROM categories WHERE name = 'Denied category'"))
      .rowCount,
    0,
  );
});

test('stock updates expose sold-out and restocked products without changing catalog details', async (t) => {
  const { manager, guest } = await fixture(t);
  const id = 'TK-001';
  const detailPath = `/products/${id}`;
  const initial = await guest(detailPath);
  assert.equal(initial.status, 200);
  assert.equal(initial.body.available, true);

  for (const stock of [0, 7]) {
    const updated = await manager(`/manager${detailPath}/stock`, 'PATCH', {
      stock,
    });
    assert.equal(updated.status, 200);
    const detail = await guest(detailPath);
    assert.equal(detail.status, 200);
    assert.deepEqual(detail.body, {
      ...initial.body,
      stock,
      available: stock > 0,
    });
    const catalog = (await guest('/state')).body.state.products;
    assert.equal(catalog.find((entry) => entry.id === id)?.stock, stock);
  }
});

test('archiving and editing purchased products preserve stored orders, invoices and PDF access', async (t) => {
  const { manager, login } = await fixture(t);
  const customer = await login('deniz@example.com', 'CustomerDemo!24');
  const invoice = (await customer('/orders/TK-1024/invoice')).body;
  const order = (await customer('/orders/TK-1024')).body;
  const state = (await manager('/state')).body.state;
  const ring = state.products.find((p) => p.id === 'TK-003');
  assert.equal(
    (
      await manager('/manager/products/TK-003', 'PUT', {
        ...Object.fromEntries(
          Object.keys(product).map((key) => [key, ring[key]]),
        ),
        name: 'New catalogue name',
        stock: 0,
      })
    ).status,
    200,
  );
  assert.equal(
    (await manager('/manager/products/TK-003', 'DELETE')).status,
    200,
  );
  assert.equal((await customer('/products/TK-003')).status, 404);
  assert.deepEqual((await customer('/orders/TK-1024/invoice')).body, invoice);
  assert.deepEqual((await customer('/orders/TK-1024')).body, order);
  const pdf = await customer('/orders/TK-1024/invoice.pdf');
  assert.equal(pdf.status, 200);
  assert.equal(pdf.contentType, 'application/pdf');
  assert.equal(pdf.body.subarray(0, 5).toString(), '%PDF-');
  assert.equal(
    (await manager('/manager/products/TK-003/stock', 'PATCH', { stock: 5 }))
      .status,
    404,
  );
  assert.equal(
    (await manager('/manager/products', 'POST', { ...product, id: 'TK-003' }))
      .status,
    400,
  );
});

test('required fields, reserved categories and out-of-range stock fail without writes', async (t) => {
  const { db, manager } = await fixture(t);
  for (const field of [
    'id',
    'name',
    'category',
    'model',
    'serial',
    'description',
    'warranty',
    'distributor',
    'material',
  ])
    assert.equal(
      (await manager('/manager/products', 'POST', { ...product, [field]: ' ' }))
        .status,
      400,
      field,
    );
  for (const stock of [-1, 1.5, 1000001, '3', null])
    assert.equal(
      (await manager('/manager/products', 'POST', { ...product, stock }))
        .status,
      400,
    );
  for (const name of ['All accessories', 'New arrivals'])
    assert.equal(
      (await manager('/manager/categories', 'POST', { name })).status,
      409,
    );
  for (const field of ['price', 'discount', 'role'])
    assert.equal(
      (await manager('/manager/products', 'POST', { ...product, [field]: 1 }))
        .status,
      403,
    );
  assert.equal(
    (await db.query('SELECT 1 FROM products WHERE code = $1', [product.id]))
      .rowCount,
    0,
  );
});
