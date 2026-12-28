import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createApp } from '../src/app.js';
import { anotherUser } from './order-fixtures.js';
import { card } from './payment.js';
import { freshDb, stopServer } from './postgres.js';

// SCRUM-106: who may use each API route (requirements 10 and 17). Every route
// is called by every kind of user. A new route without a rule fails the first
// test, so its permissions cannot be forgotten.

after(stopServer);

const CHAT = '/api/support/conversations';

// What each kind of user gets: 'ok' means the request passes the role check
// (it may still fail validation), a number is the exact refusal. 404 hides
// that someone else's order or chat exists.
const users = ['guest', 'owner', 'other', 'product', 'sales', 'agent'];
const access = (...expected) =>
  Object.fromEntries(users.map((user, i) => [user, expected[i]]));
const rules = {
  public: access('ok', 'ok', 'ok', 'ok', 'ok', 'ok'),
  signedIn: access(401, 'ok', 'ok', 'ok', 'ok', 'ok'),
  shopper: access('ok', 'ok', 'ok', 403, 403, 403),
  customer: access(401, 'ok', 'ok', 403, 403, 403),
  // Only a customer with a delivered purchase of the product.
  reviewer: access(401, 'ok', 403, 403, 403, 403),
  owner: access(401, 'ok', 404, 403, 403, 403),
  orderReader: access(401, 'ok', 404, 'ok', 'ok', 404),
  productManager: access(401, 403, 403, 'ok', 403, 403),
  salesManager: access(401, 403, 403, 403, 'ok', 403),
  supportAgent: access(401, 403, 403, 403, 403, 'ok'),
  chatMember: access(404, 'ok', 404, 404, 404, 'ok'),
};

const routes = {
  'GET /api/health': rules.public,
  'POST /api/auth/login': rules.public,
  'POST /api/auth/register': rules.public,
  'POST /api/auth/logout': rules.public,
  'GET /api/state': rules.public,
  'GET /api/categories': rules.public,
  'GET /api/products': rules.public,
  'GET /api/products/:id': rules.public,
  'PATCH /api/profile': rules.signedIn,

  'GET /api/cart': rules.shopper,
  'DELETE /api/cart': rules.shopper,
  'PUT /api/cart/items/:id': rules.shopper,
  'DELETE /api/cart/items/:id': rules.shopper,

  'GET /api/orders': rules.customer,
  'POST /api/orders': rules.customer,
  'POST /api/reviews': rules.reviewer,
  'PUT /api/wishlist/items/:id': rules.customer,
  'DELETE /api/wishlist/items/:id': rules.customer,
  'POST /api/orders/:id/cancel': rules.owner,
  'POST /api/orders/:id/returns': rules.owner,
  'PATCH /api/notifications/:id/read': rules.owner,
  'GET /api/orders/:id': rules.orderReader,
  'GET /api/orders/:id/invoice': rules.orderReader,
  'GET /api/orders/:id/invoice.pdf': rules.orderReader,

  'POST /api/manager/products': rules.productManager,
  'PUT /api/manager/products/:id': rules.productManager,
  'DELETE /api/manager/products/:id': rules.productManager,
  'PATCH /api/manager/products/:id/stock': rules.productManager,
  'PUT /api/manager/seasonal-picks': rules.productManager,
  'POST /api/manager/looks': rules.productManager,
  'PUT /api/manager/looks/:id': rules.productManager,
  'DELETE /api/manager/looks/:id': rules.productManager,
  'POST /api/manager/categories': rules.productManager,
  'DELETE /api/manager/categories/:name': rules.productManager,
  'PATCH /api/manager/orders/:id/status': rules.productManager,
  'PATCH /api/manager/reviews/:id': rules.productManager,
  'GET /api/manager/deliveries': rules.productManager,

  'PATCH /api/sales/products/:id/pricing': rules.salesManager,
  'POST /api/sales/discounts': rules.salesManager,
  'POST /api/sales/returns/:id/approve': rules.salesManager,
  'POST /api/sales/returns/:id/:action': rules.salesManager,
  'GET /api/sales/workspace': rules.salesManager,

  [`POST ${CHAT}`]: rules.shopper,
  [`GET ${CHAT}/queue`]: rules.supportAgent,
  [`GET ${CHAT}/assigned`]: rules.supportAgent,
  [`POST ${CHAT}/:id/claim`]: rules.supportAgent,
  [`POST ${CHAT}/:id/close`]: rules.supportAgent, // SCRUM-156
  [`GET ${CHAT}/:id/context`]: rules.supportAgent,
  [`GET ${CHAT}/:id/messages`]: rules.chatMember,
  [`POST ${CHAT}/:id/messages`]: rules.chatMember,
  [`GET ${CHAT}/:id/events`]: rules.chatMember,
  [`GET ${CHAT}/:id/attachments`]: rules.chatMember,
  [`POST ${CHAT}/:id/attachments`]: rules.chatMember,
  [`GET ${CHAT}/:id/attachments/:attachmentId`]: rules.chatMember,
};

// Most routes answer 400 to an empty body, after the role check. This one
// needs a product that the demo customer has bought and received.
const bodies = { 'POST /api/reviews': { productId: 'TK-002', rating: 5 } };

function registeredRoutes(app) {
  const found = app.router.stack
    .filter((layer) => layer.route)
    .flatMap(({ route }) =>
      Object.keys(route.methods).map(
        (method) => `${method.toUpperCase()} ${route.path}`,
      ),
    );
  return [...new Set(found)];
}

async function setup(t) {
  const { db } = await freshDb(t);
  const app = createApp({ db });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    const closed = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections();
    return closed;
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  // Cookies are sent but never updated, so every call in the matrix is made
  // as the same user (also after a logout or a new guest chat).
  const caller = (cookie) => async (method, path, body) => {
    const response = await fetch(base + path, {
      method,
      headers: {
        'X-Takistir-Request': '1',
        ...(cookie && { Cookie: cookie }),
        ...(method !== 'GET' && { 'Content-Type': 'application/json' }),
      },
      ...(method !== 'GET' && { body: JSON.stringify(body ?? {}) }),
      signal: AbortSignal.timeout(10_000),
    });
    // The live chat stream stays open, so its body is not read.
    const live = response.headers
      .get('content-type')
      ?.startsWith('text/event-stream');
    const text = live ? '' : await response.text();
    if (live) await response.body.cancel();
    return {
      status: response.status,
      text,
      cookie: response.headers.getSetCookie()[0]?.split(';')[0],
    };
  };
  async function login(email, password) {
    const r = await caller()('POST', '/api/auth/login', { email, password });
    assert.equal(r.status, 200);
    return caller(r.cookie);
  }
  await anotherUser(db, 'CU-OTHER');
  const as = {
    guest: caller(),
    owner: await login('deniz@example.com', 'CustomerDemo!24'),
    other: await login('cu-other@example.com', 'CustomerDemo!24'),
    product: await login('manager@takistir.local', 'ManagerDemo!24'),
    sales: await login('sales@takistir.local', 'SalesDemo!24'),
    agent: await login('support@takistir.local', 'SupportDemo!24'),
  };
  return { db, app, as };
}

/** An order, a notification and a claimed chat that belong to `owner`. */
async function ownedRecords(as) {
  const ok = async (user, ...args) => {
    const r = await as[user](...args);
    assert.ok(r.status < 300, `${args[0]} ${args[1]}: ${r.status} ${r.text}`);
    return r.text ? JSON.parse(r.text) : null;
  };
  const { data: order } = await ok('owner', 'POST', '/api/orders', {
    key: randomUUID(),
    items: [{ id: 'TK-001', qty: 1 }],
    address: { name: 'Deniz', street: 'S 1', city: 'İzmir', postcode: '35000' },
    payment: card(),
  });
  await ok('owner', 'PUT', '/api/wishlist/items/TK-002');
  await ok('sales', 'POST', '/api/sales/discounts', {
    ids: ['TK-002'],
    percent: 10,
    key: randomUUID(),
  });
  const { state } = await ok('owner', 'GET', '/api/state');
  const { id: chat } = await ok('owner', 'POST', CHAT);
  await ok('agent', 'POST', `${CHAT}/${chat}/claim`);
  return { order, notification: state.notifications[0].id, chat };
}

function pathFor(route, records) {
  const [, template] = route.split(' ');
  const id = template.startsWith(CHAT)
    ? records.chat
    : template.startsWith('/api/orders')
      ? records.order
      : template.startsWith('/api/notifications')
        ? records.notification
        : 'NO-SUCH-ID';
  return template
    .replace(':id', id)
    .replace(':name', 'No such category')
    .replace(':action', 'receive')
    .replace(':attachmentId', randomUUID());
}

async function everything(db) {
  const { rows: tables } = await db.query(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public'
     ORDER BY tablename`,
  );
  const dump = {};
  for (const { tablename } of tables)
    dump[tablename] = (
      await db.query(
        `SELECT to_jsonb(t) AS row FROM "${tablename}" t ORDER BY to_jsonb(t)::text`,
      )
    ).rows.map((r) => r.row);
  return dump;
}

test('every API route has a permission rule', async (t) => {
  const { app } = await setup(t);
  const missing = registeredRoutes(app).filter((route) => !routes[route]);
  assert.deepEqual(missing, [], 'add these routes to the table in this file');
});

test('every route refuses the wrong roles and changes nothing', async (t) => {
  const { db, app, as } = await setup(t);
  const records = await ownedRecords(as);
  const before = await everything(db);
  let refused = 0;
  for (const route of registeredRoutes(app))
    for (const user of users) {
      const expected = routes[route][user];
      if (expected === 'ok') continue;
      const [method] = route.split(' ');
      const r = await as[user](method, pathFor(route, records), bodies[route]);
      assert.equal(r.status, expected, `${user}: ${route}`);
      assert.deepEqual(Object.keys(JSON.parse(r.text)), ['error']);
      refused += 1;
    }
  assert.ok(refused > 150, `only ${refused} refusals were checked`);
  assert.deepEqual(await everything(db), before);
});

test('every route lets the right roles through', async (t) => {
  const { app, as } = await setup(t);
  const records = await ownedRecords(as);
  // Logging out ends the session, so it is called last.
  const ordered = registeredRoutes(app).sort(
    (a, b) => a.endsWith('/logout') - b.endsWith('/logout'),
  );
  for (const route of ordered)
    for (const user of users) {
      const rule = routes[route];
      if (rule[user] !== 'ok') continue;
      const [method] = route.split(' ');
      const r = await as[user](method, pathFor(route, records), bodies[route]);
      const where = `${user}: ${route} answered ${r.status}`;
      assert.ok(![401, 403].includes(r.status) && r.status < 500, where);
      // The record exists and belongs to them, so it must not be hidden.
      if (Object.values(rule).includes(404) && !route.endsWith(':attachmentId'))
        assert.notEqual(r.status, 404, where);
    }
});

test('responses never contain credentials or another customer’s data', async (t) => {
  const { db, app, as } = await setup(t);
  const records = await ownedRecords(as);
  const { rows: secrets } = await db.query(
    `SELECT password_hash AS value FROM users
     UNION ALL SELECT token_hash FROM sessions
     UNION ALL SELECT guest_token_hash FROM support_conversations
       WHERE guest_token_hash IS NOT NULL`,
  );
  const reads = registeredRoutes(app).filter((r) => r.startsWith('GET '));
  for (const route of reads)
    for (const user of users) {
      const { text } = await as[user]('GET', pathFor(route, records));
      const where = `${user}: ${route}`;
      assert.ok(!/password|token_?hash/i.test(text), where);
      assert.ok(!secrets.some(({ value }) => text.includes(value)), where);
      if (['guest', 'other'].includes(user)) {
        assert.ok(!text.includes('deniz@example.com'), where);
        assert.ok(!text.includes(records.order), where);
      }
    }
});

test('a role change applies at once to a session that is already open', async (t) => {
  const { db, as } = await setup(t);
  const status = async () =>
    (await as.product('GET', '/api/manager/deliveries')).status;
  assert.equal(await status(), 200);
  await db.query("UPDATE users SET role = 'sales-manager' WHERE id = 'PM-001'");
  assert.equal(await status(), 403);
  assert.equal(
    (
      await as.product(
        'GET',
        '/api/sales/workspace?from=2026-01-01&to=2026-12-31',
      )
    ).status,
    200,
  );
});
