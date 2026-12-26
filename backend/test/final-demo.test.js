import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createApp } from '../src/app.js';
import { card } from './payment.js';
import { freshDb, stopServer } from './postgres.js';

after(stopServer);

async function demo(t) {
  const { db } = await freshDb(t);
  const server = createApp({ db }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    const closed = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections();
    return closed;
  });
  const base = `http://127.0.0.1:${server.address().port}/api`;

  function browser() {
    const cookies = new Map();
    async function request(path, { method = 'GET', body, status = 200 } = {}) {
      const response = await fetch(base + path, {
        method,
        headers: {
          'X-Takistir-Request': '1',
          Cookie: [...cookies]
            .map(([name, value]) => `${name}=${value}`)
            .join('; '),
          ...(body && { 'Content-Type': 'application/json' }),
        },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
      assert.equal(response.status, status, `${method} ${path}`);
      for (const header of response.headers.getSetCookie()) {
        const pair = header.split(';', 1)[0];
        const separator = pair.indexOf('=');
        const name = pair.slice(0, separator);
        const value = pair.slice(separator + 1);
        if (value) cookies.set(name, value);
        else cookies.delete(name);
      }
      return response;
    }
    const json = async (path, options) => (await request(path, options)).json();
    return {
      request,
      json,
      login: (email, password) =>
        json('/auth/login', {
          method: 'POST',
          body: { email, password },
        }),
    };
  }
  return { browser };
}

test('final demo: guest cart survives login and the paid invoice survives delivery and a partial refund', async (t) => {
  const { browser } = await demo(t);
  const buyer = browser();
  const manager = browser();
  const sales = browser();
  const visitor = browser();
  const productId = 'TK-001';
  const product = `/products/${productId}`;
  const initial = await buyer.json(product);

  await buyer.json(`/cart/items/${productId}`, {
    method: 'PUT',
    body: { qty: 2 },
  });
  const checkout = {
    key: randomUUID(),
    items: [{ id: productId, qty: 2 }],
    payment: card(),
    address: {
      name: 'Deniz',
      street: 'Demo Sok. 1',
      city: 'İstanbul',
      postcode: '34000',
    },
  };
  await buyer.json('/orders', { method: 'POST', body: checkout, status: 401 });
  await buyer.login('deniz@example.com', 'CustomerDemo!24');
  const cart = await buyer.json('/cart');
  assert.deepEqual(
    cart.items.map(({ id, qty }) => [id, qty]),
    [[productId, 2]],
  );
  await manager.login('manager@takistir.local', 'ManagerDemo!24');
  await sales.login('sales@takistir.local', 'SalesDemo!24');

  const { data: id } = await buyer.json('/orders', {
    method: 'POST',
    body: checkout,
  });
  const order = `/orders/${id}`;
  assert.equal(
    (await buyer.json('/orders', { method: 'POST', body: checkout })).data,
    id,
  );
  assert.deepEqual((await buyer.json('/cart')).items, []);
  assert.equal((await visitor.json(product)).stock, initial.stock - 2);

  const invoice = await buyer.json(`${order}/invoice`);
  assert.equal(invoice.total, initial.price * 2);
  await visitor.json(`${order}/invoice`, { status: 401 });
  const pdf = await buyer.request(`${order}/invoice.pdf`);
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  assert.match(pdf.headers.get('content-disposition'), /attachment.*\.pdf/);
  assert.equal(
    Buffer.from(await pdf.arrayBuffer())
      .subarray(0, 5)
      .toString(),
    '%PDF-',
  );

  for (const status of ['In transit', 'Delivered']) {
    await manager.json(`/manager/orders/${id}/status`, {
      method: 'PATCH',
      body: { status },
    });
    assert.equal((await buyer.json(order)).status, status);
  }

  // Change the current catalogue price before returning one purchased unit.
  await sales.json(`/sales/products/${productId}/pricing`, {
    method: 'PATCH',
    body: { price: initial.price + 100 },
  });
  const { state } = await buyer.json(`${order}/returns`, {
    method: 'POST',
    body: { selected: { [productId]: 1 } },
  });
  const returnId = state.orders.find((entry) => entry.id === id)
    .returnRequests[0].id;
  const salesReturn = `/sales/returns/${returnId}`;
  await sales.json(`${salesReturn}/approve`, { method: 'POST', status: 409 });
  await sales.json(`${salesReturn}/receive`, {
    method: 'POST',
    body: { confirmed: true },
  });
  await sales.json(`${salesReturn}/approve`, { method: 'POST' });
  const updated = (await buyer.json('/state')).state;
  assert.equal(
    updated.orders.find((entry) => entry.id === id).returnRequests[0].status,
    'Approved',
  );
  assert.ok(
    updated.notifications.some(({ message }) =>
      message.includes(`${initial.price.toFixed(2)} TRY`),
    ),
  );
  assert.equal((await visitor.json(product)).stock, initial.stock - 1);
  const savedInvoice = await buyer.json(`${order}/invoice`);
  assert.equal(savedInvoice.invoiceNumber, invoice.invoiceNumber);
  assert.equal(savedInvoice.total, invoice.total);
});

test('final demo: a wishlist price campaign updates the guest catalogue and notifies only its subscriber', async (t) => {
  const { browser } = await demo(t);
  const subscriber = browser();
  const spectator = browser();
  const sales = browser();
  const guest = browser();
  await subscriber.login('deniz@example.com', 'CustomerDemo!24');
  await sales.login('sales@takistir.local', 'SalesDemo!24');
  await spectator.json('/auth/register', {
    method: 'POST',
    body: {
      name: 'Demo spectator',
      email: 'demo-spectator@example.com',
      password: 'SpectatorDemo!24',
    },
  });

  const productId = 'TK-002';
  await subscriber.json(`/wishlist/items/${productId}`, { method: 'PUT' });
  await sales.json(`/sales/products/${productId}/pricing`, {
    method: 'PATCH',
    body: { price: 39.99 },
  });
  const campaign = { ids: [productId], percent: 50, key: randomUUID() };
  for (let attempt = 0; attempt < 2; attempt++) {
    await sales.json('/sales/discounts', { method: 'POST', body: campaign });
  }
  const product = await guest.json(`/products/${productId}`);
  assert.equal(product.price, 20);
  assert.equal(product.originalPrice, 39.99);
  const { notifications } = (await subscriber.json('/state')).state;
  assert.equal(notifications.length, 1);
  assert.match(notifications[0].message, /20\.00 TRY/);
  assert.deepEqual((await spectator.json('/state')).state.notifications, []);
  await subscriber.json(`/notifications/${notifications[0].id}/read`, {
    method: 'PATCH',
  });
  assert.ok((await subscriber.json('/state')).state.notifications[0].readAt);
});
