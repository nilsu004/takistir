// SCRUM-146: hyphens and spaces are treated alike in product search. The store
// page, the API and search_products.sql each run the search, so every case here
// is checked against all three.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { catalogProducts } from '../../shared/catalog-rules.js';
import { listProducts } from '../src/service.js';
import { freshDb, stopServer } from './postgres.js';

after(stopServer);

const searchSql = readFileSync(
  new URL('../db/queries/search_products.sql', import.meta.url),
  'utf8',
);
const catalogue = [
  ['SIGNET', 'Gold-Plated Signet Ring', 'Polished surface'],
  ['CHAIN', 'Layered Chain', 'Three gold-plated strands'],
  ['BANGLE', 'Plain Bangle', 'Solid gold, plated clasp'],
  ['WATCH', "Rose Gold Women's Watch", 'Mesh strap'],
  ['CUFF', 'Silver Cuff', 'Open–ended, 100% silver'],
  ['TAG', 'Name Tag', 'Sale_item'],
];

async function searchers(t) {
  const { db } = await freshDb(t, { seed: false });
  const { rows } = await db.query(
    "INSERT INTO categories (name) VALUES ('Search test') RETURNING id",
  );
  for (const [code, name, description] of catalogue)
    await db.query(
      `INSERT INTO products (category_id, code, name, model, serial_number,
         description, stock_quantity, price, warranty_status, distributor)
       VALUES ($1, $2::varchar, $3, 'M', $2::varchar, $4, 0, 100, '1 year', 'Test')`,
      [rows[0].id, code, name, description],
    );
  const page = catalogue.map(([id, name, description]) => ({
    id,
    name,
    description,
  }));
  return {
    page: async (query) => catalogProducts(page, { query }).map((p) => p.id),
    api: async (q) =>
      (await db.tx((c) => listProducts(c, { q }))).map((p) => p.id),
    sql: async (q) => {
      const found = (await db.query(searchSql, [q])).rows.map((r) => r.name);
      return catalogue.filter(([, n]) => found.includes(n)).map(([id]) => id);
    },
  };
}

const cases = [
  // All spellings find the name and description matches, sold out or not.
  ['gold-plated', ['BANGLE', 'CHAIN', 'SIGNET']],
  ['gold plated', ['BANGLE', 'CHAIN', 'SIGNET']],
  ['  GOLD   Plated ', ['BANGLE', 'CHAIN', 'SIGNET']],
  ['gold–plated', ['BANGLE', 'CHAIN', 'SIGNET']], // en dash
  ['goldplated', ['CHAIN', 'SIGNET']],
  ['signet-ring', ['SIGNET']],
  ["women's", ['WATCH']],
  ['women’s', ['WATCH']], // the apostrophe iPhones type
  ['womens', ['WATCH']],
  ['open ended', ['CUFF']],
  // Separate words are not joined, so unrelated text is not found.
  ['meshstrap', []],
  ['nametag', []],
  ['plated gold', []],
  // Other symbols are still matched literally.
  ['%', ['CUFF']],
  ['_', ['TAG']],
  ['sale item', []],
  // A search with only punctuation does not return the whole catalog.
  ['-', ['CHAIN', 'SIGNET']],
  ['?!', []],
  ["' OR TRUE --", []],
];

test('every spelling of a hyphenated word finds the same products everywhere', async (t) => {
  const search = await searchers(t);
  for (const [query, expected] of cases)
    for (const [where, run] of Object.entries(search))
      assert.deepEqual(
        (await run(query)).sort(),
        expected,
        `${where}: ${query}`,
      );
});
