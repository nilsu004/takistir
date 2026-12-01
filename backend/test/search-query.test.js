// SCRUM-45 search query (backend/db/queries/search_products.sql): runs the
// file itself, so the tests cannot drift from the query.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { freshDb, stopServer } from './postgres.js';

after(stopServer);

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const searchSql = read('../db/queries/search_products.sql');

async function catalogue(t) {
  const { db } = await freshDb(t, { seed: false });
  const {
    rows: [{ id: shop }],
  } = await db.query(
    "INSERT INTO categories (name) VALUES ('Search test') RETURNING id",
  );
  const {
    rows: [{ id: old }],
  } = await db.query(
    "INSERT INTO categories (name, archived) VALUES ('Old category', TRUE) RETURNING id",
  );
  const products = [
    ['Gold Ring', 'A plain ring', shop, false, 300],
    ['Pearl Necklace', 'Necklace with a ring charm', shop, false, 100],
    ['Sport Watch', 'Nothing special', shop, false, 200],
    ['100% Silver Ring', 'Sale_item', shop, false, 150],
    ['Vintage Bracelet', 'Deleted product', shop, true, 50],
    ['Hidden Ring', 'In a deleted category', old, false, 60],
  ];
  for (const [
    i,
    [name, description, category, archived, price],
  ] of products.entries())
    await db.query(
      `INSERT INTO products (category_id, name, model, serial_number, description,
         stock_quantity, price, warranty_status, distributor, archived)
       VALUES ($1, $2, $3, $4, $5, 3, $6, '1 year', 'Test Distributor', $7)`,
      [category, name, `S-${i}`, `SEARCH-${i}`, description, price, archived],
    );
  const search = async (text) =>
    (await db.query(searchSql, [text])).rows.map((r) => r.name);
  return { db, search };
}

test('search finds name and description matches, cheapest first', async (t) => {
  const { search } = await catalogue(t);
  assert.deepEqual(await search('ring'), [
    'Pearl Necklace', // "ring charm" in the description
    '100% Silver Ring',
    'Gold Ring',
  ]);
  assert.deepEqual(await search('WATCH'), ['Sport Watch']);
  assert.deepEqual(await search('nosuchproduct'), []);
});

test('% and _ are matched literally, not as wildcards', async (t) => {
  const { search } = await catalogue(t);
  assert.deepEqual(await search('%'), ['100% Silver Ring']);
  assert.deepEqual(await search('_'), ['100% Silver Ring']);
  assert.deepEqual(await search('100%'), ['100% Silver Ring']);
  assert.deepEqual(await search('!'), []);
});

test('spaces around the search text are ignored', async (t) => {
  const { search } = await catalogue(t);
  assert.deepEqual(await search('  gold ring  '), await search('gold ring'));
  assert.deepEqual(await search('\tWatch\n'), ['Sport Watch']);
});

test('deleted products and products in deleted categories are not returned', async (t) => {
  const { search } = await catalogue(t);
  assert.deepEqual(await search('Vintage'), []);
  assert.deepEqual(await search('Hidden'), []);
  assert.ok(!(await search('ring')).includes('Hidden Ring'));
});

test('out-of-stock products are still returned', async (t) => {
  const { db, search } = await catalogue(t);
  await db.query(
    "UPDATE products SET stock_quantity = 0 WHERE name = 'Sport Watch'",
  );
  assert.deepEqual(await search('watch'), ['Sport Watch']);
});

test('the SQL test file for search passes', async (t) => {
  const { db } = await freshDb(t, { seed: false });
  // The file asserts inside a DO block and rolls itself back; a failed
  // ASSERT rejects this query.
  await db.query(read('../db/tests/002_product_search.sql'));
});
