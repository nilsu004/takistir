import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { fixture } from '../../../backend/test/customer-api-fixture.js';
import { stopServer } from '../../../backend/test/postgres.js';
import { validateProfile, wishlistFor } from './model.js';

let vite, Profile, Wishlist, StoreContext;
before(async () => {
  vite = await createServer({
    root: fileURLToPath(new URL('../..', import.meta.url)),
    server: { middlewareMode: true, ws: false, watch: null },
    appType: 'custom',
  });
  ({ Profile } = await vite.ssrLoadModule('/src/Account.jsx'));
  ({ Wishlist } = await vite.ssrLoadModule('/src/Storefront.jsx'));
  ({ StoreContext } = await vite.ssrLoadModule('/src/store-context.js'));
});
after(async () => {
  await vite?.close();
  await stopServer();
});

function render(Page, state, guestIds = []) {
  const value = { ...state, wishlist: wishlistFor(state, guestIds) };
  return renderToStaticMarkup(
    createElement(StoreContext.Provider, { value }, createElement(Page)),
  );
}

test('guest account prompts for sign in and favourites link back to the wishlist', () => {
  const state = { user: null, products: [] };
  const account = render(Profile, state);
  assert.match(account, /Sign in to view your account/);
  assert.doesNotMatch(account, /<form/);
  const wishlist = render(Wishlist, state);
  assert.match(wishlist, /Your wishlist is empty/);
  assert.match(wishlist, /#\/login\?next=%2Fwishlist/);
  assert.match(
    render(Wishlist, { ...state, guestStorageFailed: true }),
    /lost on reload/,
  );
});

test('profile shows the saved API state and a duplicate email cannot overwrite it', async (t) => {
  const { customer } = await fixture(t);
  const { fields } = validateProfile({
    name: '  Deniz Kaya ',
    email: 'NEW@example.com',
    home: ' Moda, İstanbul ',
    taxId: ' 1234567890 ',
  });
  assert.equal((await customer('/profile', 'PATCH', fields)).status, 200);
  assert.equal(
    (
      await customer('/profile', 'PATCH', {
        ...fields,
        name: 'Rejected',
        email: 'other@example.com',
      })
    ).status,
    409,
  );
  const html = render(Profile, (await customer('/state')).body.state);
  assert.match(html, /value="Deniz Kaya"/);
  assert.match(html, /value="new@example.com"/);
  assert.match(html, /Moda, İstanbul/);
  assert.match(html, /value="1234567890"/);
  assert.doesNotMatch(html, /Rejected|name="password"/);
});

test('only customers see the tax ID field', async (t) => {
  const { customer, sales } = await fixture(t);
  const page = async (client) =>
    render(Profile, (await client('/state')).body.state);
  assert.match(await page(customer), /name="taxId"/);
  assert.doesNotMatch(await page(sales), /name="taxId"/);
});

test('wishlist renders saved items after reload, removal and account change', async (t) => {
  const { customer, other, sales } = await fixture(t);
  const page = async (client) =>
    render(Wishlist, (await client('/state')).body.state, ['TK-001']);
  const path = '/wishlist/items/TK-002';
  await customer(path, 'PUT');
  const html = await page(customer);
  assert.match(html, /#\/product\/TK-002/);
  assert.match(html, /Remove .* from wishlist/);
  assert.match(html, /#\/notifications/);
  assert.doesNotMatch(await page(other), /#\/product\/TK-00[12]/);
  assert.match(await page(sales), /Customer wishlist/);
  await customer(path, 'DELETE');
  assert.doesNotMatch(await page(customer), /#\/product\/TK-002/);
});
