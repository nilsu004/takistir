import test from 'node:test';
import assert from 'node:assert/strict';
import {
  guestKey,
  readGuestWishlist,
  saveGuestWishlist,
  validateProfile,
  wishlistFor,
} from './model.js';

const profile = {
  name: ' Deniz Yılmaz ',
  email: ' Deniz@Example.com ',
  home: ' Moda, İstanbul ',
};

test('only normalized editable profile fields are submitted', () => {
  assert.deepEqual(
    validateProfile({
      ...profile,
      id: '1',
      role: 'customer',
      taxId: ' 1234567890 ',
    }),
    {
      fields: {
        name: 'Deniz Yılmaz',
        email: 'deniz@example.com',
        home: 'Moda, İstanbul',
        taxId: '1234567890',
      },
      errors: {},
    },
  );
});

test('profile validates all fields together and permits clearing the address', () => {
  const invalid = validateProfile({
    name: '   ',
    email: 'name@site',
    home: 'a'.repeat(501),
    taxId: '1'.repeat(41),
  });
  assert.deepEqual(Object.keys(invalid.errors), [
    'name',
    'email',
    'home',
    'taxId',
  ]);
  assert.deepEqual(validateProfile({ ...profile, home: '' }).errors, {});
  assert.deepEqual(
    validateProfile({
      ...profile,
      name: 'x'.repeat(160),
      home: 'a'.repeat(500),
      taxId: '1'.repeat(40),
    }).errors,
    {},
  );
  assert.ok(validateProfile({ ...profile, name: 'x'.repeat(161) }).errors.name);
  assert.ok(
    validateProfile({ ...profile, email: 'x'.repeat(250) + '@ex.co' }).errors
      .email,
  );
});

test('changing identity never exposes another wishlist or an archived item', () => {
  const state = {
    products: [{ id: 'A' }, { id: 'B', stock: 0 }, { id: 'C', archived: true }],
    wishlist: ['B', 'C', 'missing', 'B'],
  };
  const guest = ['A', 'C'];
  const customer = { role: 'customer' };
  assert.deepEqual(wishlistFor(null, guest), []);
  assert.deepEqual(wishlistFor(state, guest), ['A']);
  assert.deepEqual(wishlistFor({ ...state, user: customer }, guest), ['B']);
  assert.deepEqual(
    wishlistFor({ ...state, user: customer, wishlist: [] }, guest),
    [],
  );
  for (const role of ['product-manager', 'sales-manager', 'support-agent']) {
    assert.deepEqual(wishlistFor({ ...state, user: { role } }, guest), []);
  }
  assert.deepEqual(wishlistFor(state, guest), ['A']);
});

function stubStorage(t, get) {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get,
  });
  t.after(() => {
    if (old) Object.defineProperty(globalThis, 'localStorage', old);
    else delete globalThis.localStorage;
  });
}

test('guest favourites survive reload and tolerate invalid legacy data', (t) => {
  const data = new Map();
  stubStorage(t, () => ({
    getItem: (key) => data.get(key),
    setItem: (key, value) => data.set(key, value),
  }));
  data.set(guestKey, 'bad JSON');
  assert.deepEqual(readGuestWishlist(), []);
  data.set(guestKey, '["A",1,"A"]');
  assert.deepEqual(readGuestWishlist(), ['A']);
  assert.equal(saveGuestWishlist(['B', 'A']), true);
  assert.deepEqual(readGuestWishlist(), ['B', 'A']);
  saveGuestWishlist([]);
  assert.deepEqual(readGuestWishlist(), []);
});

test('blocked storage cannot interrupt rendering or saving in memory', (t) => {
  stubStorage(t, () => {
    throw new DOMException('Storage denied', 'SecurityError');
  });
  assert.deepEqual(readGuestWishlist(), []);
  assert.equal(saveGuestWishlist(['A']), false);
});
