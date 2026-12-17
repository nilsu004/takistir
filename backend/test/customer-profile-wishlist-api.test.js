import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { stopServer } from './postgres.js';
import { fixture } from './customer-api-fixture.js';

// API tests for the profile page and wish list (requirement 14).

after(stopServer);

test('profile shows name, email and home address and saves edits', async (t) => {
  const { customer, guest } = await fixture(t);
  const before = (await customer('/state')).body.state.user;
  assert.equal(before.email, 'deniz@example.com');
  assert.equal(typeof before.name, 'string');
  assert.equal(typeof before.home, 'string');
  assert(!('passwordHash' in before) && !('password_hash' in before));

  const saved = await customer('/profile', 'PATCH', {
    name: 'Deniz Yılmaz',
    email: 'Deniz.New@Example.com',
    home: '  Moda Cd. 5, Kadıköy  ',
  });
  assert.equal(saved.status, 200);
  const after = (await customer('/state')).body.state.user;
  assert.equal(after.name, 'Deniz Yılmaz');
  assert.equal(after.email, 'deniz.new@example.com');
  assert.equal(after.home, 'Moda Cd. 5, Kadıköy');
  assert.equal(after.taxId, before.taxId);

  assert.equal(
    (
      await guest('/profile', 'PATCH', {
        name: 'X',
        email: 'x@example.com',
        home: '',
      })
    ).status,
    401,
  );
});

test('invalid profile edits are rejected and change nothing', async (t) => {
  const { customer } = await fixture(t);
  const before = (await customer('/state')).body.state.user;
  const edit = (body) =>
    customer('/profile', 'PATCH', {
      name: 'Deniz',
      email: 'deniz@example.com',
      home: 'Home',
      ...body,
    });
  assert.equal((await edit({ email: 'not-an-email' })).status, 400);
  assert.equal((await edit({ email: 'other@example.com' })).status, 409);
  assert.equal((await edit({ home: 'x'.repeat(501) })).status, 400);
  assert.equal((await edit({ home: 42 })).status, 400);
  assert.equal((await edit({ name: '' })).status, 400);
  assert.deepEqual((await customer('/state')).body.state.user, before);
});

test('wish list saves and removes products once and stays private', async (t) => {
  const { customer, other, guest, sales } = await fixture(t);
  const wishlist = async (c) => (await c('/state')).body.state.wishlist;
  const start = await wishlist(customer);

  assert.equal((await customer('/wishlist/items/TK-002', 'PUT')).status, 200);
  assert.equal((await customer('/wishlist/items/TK-002', 'PUT')).status, 200);
  const saved = await wishlist(customer);
  assert.equal(saved.filter((code) => code === 'TK-002').length, 1);
  assert.deepEqual(await wishlist(other), []);

  assert.equal((await customer('/wishlist/items/TK-NOPE', 'PUT')).status, 404);
  assert.equal((await guest('/wishlist/items/TK-002', 'PUT')).status, 401);
  assert.equal((await sales('/wishlist/items/TK-002', 'PUT')).status, 403);

  // Another customer removing the product does not touch Deniz's list.
  assert.equal((await other('/wishlist/items/TK-002', 'DELETE')).status, 200);
  assert(
    (await wishlist(customer)).includes('TK-002'),
    'other customer must not remove Deniz’s saved product',
  );
  assert.equal(
    (await customer('/wishlist/items/TK-002', 'DELETE')).status,
    200,
  );
  assert.deepEqual(
    await wishlist(customer),
    start.filter((code) => code !== 'TK-002'),
  );
});
