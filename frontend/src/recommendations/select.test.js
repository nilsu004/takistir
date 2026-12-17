import test from 'node:test';
import assert from 'node:assert/strict';
import { completeLook, readLooks, saveLooks } from './select.js';
const products = 'abcdefg'.split('').map((id) => ({ id, stock: 2, price: 90 }));
const group = { id: '1', name: 'Pearl', ids: ['a', 'b', 'c'] };
const suggestions = (item, looks) =>
  completeLook(products, item, looks).map((p) => p.id);

test('every member recommends its peers, never itself', () => {
  for (const p of products.slice(0, 3))
    assert.deepEqual(
      suggestions(p, [group]),
      group.ids.filter((id) => id !== p.id),
    );
});
test('no automatic fallback for ungrouped products', () => {
  assert.deepEqual(suggestions(products[6], [group]), []);
});
test('overlapping groups show at most four distinct pieces in saved order', () => {
  assert.deepEqual(
    suggestions(products[0], [group, { ids: ['c', 'a', 'd', 'e', 'f'] }]),
    ['b', 'c', 'd', 'e'],
  );
});
test('omits archived, unavailable and missing products', () => {
  const items = [
    products[0],
    { ...products[1], stock: 0 },
    { ...products[2], price: null },
    { ...products[3], archived: true },
  ];
  assert.deepEqual(
    completeLook(items, items[0], [{ ids: ['a', 'b', 'c', 'd', 'z'] }]),
    [],
  );
});
test('browser storage supports creating, editing and removing groups', (t) => {
  const data = new Map();
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, v) => data.set(key, v),
    },
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  });
  saveLooks([group]);
  assert.deepEqual(readLooks(), [group]);
  saveLooks([{ ...group, ids: ['a', 'd'] }]);
  assert.deepEqual(suggestions(products[0], readLooks()), ['d']);
  saveLooks([
    { ...group, ids: ['a', 'a'] },
    { ...group, ids: ['a'] },
    { ...group, ids: 'abcdef'.split('') },
  ]);
  assert.deepEqual(readLooks(), []);
  saveLooks([]);
  assert.deepEqual(readLooks(), []);
});

test('skips pieces already in the cart before limiting popup suggestions', () => {
  const looks = [group, { ids: ['a', 'd', 'e', 'f'] }];
  assert.deepEqual(
    completeLook(products, products[0], looks, [{ id: 'b' }]).map((p) => p.id),
    ['c', 'd', 'e', 'f'],
  );
  assert.deepEqual(
    completeLook(products, products[0], [group], [{ id: 'b' }, { id: 'c' }]),
    [],
  );
});
