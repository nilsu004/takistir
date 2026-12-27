import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { signedInDestination } from './auth/model.js';
import { products } from './data.js';

const vite = await createServer({
  root: fileURLToPath(new URL('..', import.meta.url)),
  server: { middlewareMode: true, ws: false, watch: null },
  appType: 'custom',
});
after(() => vite.close());
const load = (file) => vite.ssrLoadModule('/src/' + file);
const { StoreContext } = await load('store-context.js');
const { Header, Footer, Overlays, MissingOrder } = await load('components.jsx');
const { AccountShell, Orders, Order, Invoice } = await load('Account.jsx');
const { Product, Info } = await load('Storefront.jsx');
const { Confirmation } = await load('Checkout.jsx');
const workspaces = [
  [
    'product-manager',
    '/product-manager',
    (await load('manager/ProductManager.jsx')).default,
  ],
  [
    'sales-manager',
    '/sales-manager',
    (await load('sales/SalesManager.jsx')).default,
  ],
  ['support-agent', '/support', (await load('AgentInbox.jsx')).default],
];
const roles = [null, 'customer', ...workspaces.map(([role]) => role)];
const order = {
  id: 'TK-42',
  customerId: 'buyer',
  status: 'Delivered',
  items: [],
};
function render(Page, role, props = {}, overrides = {}) {
  const value = {
    user: role && { role, id: role === 'customer' ? 'buyer' : 'staff' },
    cart: [],
    categories: [],
    notifications: [],
    wishlist: [],
    products,
    orders: [order],
    reviews: [],
    checkout: {},
    ...overrides,
  };
  return renderToStaticMarkup(
    createElement(StoreContext.Provider, { value }, createElement(Page, props)),
  );
}

for (const [owner, path, Page] of workspaces) {
  test(
    owner + ' lands on its workspace and has a route back from the storefront',
    () => {
      assert.equal(signedInDestination({ role: owner }, '/orders'), path);
      assert.match(
        render(Page, owner),
        /href="#\/catalog"[^>]*>View storefront/,
      );
      for (const role of roles) {
        const link = 'href="#' + path + '"';
        assert.equal(render(Header, role).includes(link), role === owner);
        assert.equal(render(AccountShell, role).includes(link), role === owner);
        if (role !== owner) {
          const denied = render(Page, role);
          assert.match(denied, /access required|Sign in to access/);
          assert.doesNotMatch(denied, /View storefront|Refresh inbox/);
        }
      }
    },
  );
}

test('only guests and customers see cart controls and customer chat entry points', () => {
  for (const role of roles) {
    const shopper = !role || role === 'customer';
    assert.equal(render(Header, role).includes('href="#/cart"'), shopper);
    assert.equal(
      render(Product, role, { id: products[0].id }).includes('Add to cart'),
      shopper,
    );
    assert.equal(render(Footer, role).includes('Live chat'), shopper);
    assert.equal(
      render(Info, role, { section: 'contact' }).includes('Contact support'),
      shopper,
    );
    assert.equal(render(Overlays, role).includes('chat-launcher'), shopper);
  }
});

test('order history belongs only to the customer menu and blocks staff deep links', () => {
  for (const role of roles) {
    assert.equal(
      render(AccountShell, role).includes('href="#/orders"'),
      role === 'customer',
    );
    const history = render(Orders, role);
    if (!role) assert.match(history, /Sign in to view your account/);
    else if (role === 'customer') assert.match(history, /Order status/);
    else {
      assert.match(history, /Order history is for customers/);
      assert.doesNotMatch(history, /Order status|Loading orders/);
    }
  }
});

test('support agents cannot open order or invoice pages, managers keep shared detail access', () => {
  for (const Page of [Order, Invoice]) {
    assert.match(
      render(Page, 'support-agent', { id: order.id }),
      /Customer or manager access required/,
    );
    for (const role of ['customer', 'product-manager', 'sales-manager'])
      assert.match(
        render(Page, role, { id: order.id }),
        /Loading (order|invoice)/,
      );
  }
});

test('confirmation requires an owning customer even when a staff snapshot contains the order', () => {
  const otherCustomer = render(
    Confirmation,
    'customer',
    { id: order.id },
    {
      user: { role: 'customer', id: 'someone-else' },
    },
  );
  assert.match(otherCustomer, /Order not found/);
  assert.doesNotMatch(otherCustomer, /Order confirmed|Confirmed total/);
  for (const role of roles) {
    const html = render(Confirmation, role, { id: order.id });
    if (role === 'customer') {
      assert.match(html, /Order confirmed/);
      assert.match(html, /Order status: Delivered/);
    } else {
      assert.match(html, /Sign in as a customer/);
      assert.doesNotMatch(html, /Order confirmed|TK-42|Confirmed total/);
    }
  }
});

test('missing orders and invoices link back to a page the viewer can open', () => {
  for (const [role, path] of [
    ['customer', '/orders'],
    ['product-manager', '/product-manager'],
    ['sales-manager', '/sales-manager'],
  ]) {
    const html = render(MissingOrder, role, {
      user: { role },
      title: 'Order not found',
    });
    assert.ok(html.includes('href="#' + path + '"'));
  }
});
