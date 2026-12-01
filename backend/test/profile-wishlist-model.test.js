import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, stopServer } from './postgres.js';
import { buyer, anotherUser } from './order-fixtures.js';
import { updateProfile, view } from '../src/service.js';
import { saveWishlist } from '../src/sales.js';
after(stopServer);

test('profile edits preserve tax ID, password and role; duplicate email rolls back all edits', async (t) => {
  const { db } = await freshDb(t);
  await anotherUser(db, 'PROFILE-OTHER');
  const original = (
    await db.query('SELECT tax_id,role,password_hash FROM users WHERE id=$1', [
      buyer.id,
    ])
  ).rows[0];
  const profile = {
    name: 'Yeni İsim',
    email: 'NEW@example.com',
    home: 'Ankara',
    role: 'sales-manager',
    taxId: 'override',
    password: 'override',
  };
  await db.tx((c) => updateProfile(c, buyer, profile));
  assert.deepEqual(
    (
      await db.query(
        'SELECT tax_id,role,password_hash FROM users WHERE id=$1',
        [buyer.id],
      )
    ).rows[0],
    original,
  );
  assert.equal(
    (await db.query('SELECT email FROM users WHERE id=$1', [buyer.id])).rows[0]
      .email,
    'new@example.com',
  );
  await assert.rejects(
    db.tx((c) =>
      updateProfile(c, buyer, {
        ...profile,
        name: 'Lost edit',
        email: 'PROFILE-OTHER@example.com',
      }),
    ),
    { status: 409 },
  );
  assert.equal(
    (await db.query('SELECT name FROM users WHERE id=$1', [buyer.id])).rows[0]
      .name,
    'Yeni İsim',
  );
});

test('wishlist keys and foreign keys protect owners and survive unrelated profile changes', async (t) => {
  const { db } = await freshDb(t);
  const other = await anotherUser(db, 'WISHLIST-OTHER');
  for (const user of [buyer, other])
    await db.tx((c) => saveWishlist(c, user, 'TK-001', true));
  const productId = (
    await db.query("SELECT id FROM products WHERE code='TK-001'")
  ).rows[0].id;
  await assert.rejects(
    db.query('INSERT INTO wishlist_items VALUES ($1,$2)', [
      buyer.id,
      productId,
    ]),
    { code: '23505' },
  );
  await assert.rejects(
    db.query('INSERT INTO wishlist_items VALUES ($1,-1)', [buyer.id]),
    { code: '23503' },
  );
  await db.tx((c) =>
    updateProfile(c, buyer, {
      name: 'Deniz',
      email: 'deniz@example.com',
      home: 'New address',
    }),
  );
  assert.deepEqual((await view(db, buyer)).wishlist, ['TK-001']);
  await db.query('DELETE FROM users WHERE id=$1', [other.id]);
  assert.deepEqual(
    (await db.query('SELECT customer_id FROM wishlist_items')).rows,
    [{ customer_id: buyer.id }],
  );
});
