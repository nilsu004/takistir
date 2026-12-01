import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { freshDb, stopServer } from './postgres.js';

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
      return { status: response.status, body: await response.json() };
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
