import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { freshDb, stopServer } from './postgres.js';
import { buyer, salesperson, anotherUser, buy } from './order-fixtures.js';
import {
  createConversation,
  claimConversation,
  closeConversation,
} from '../src/support-storage.js';
import { agentConversations, customerContext } from '../src/support-context.js';
after(stopServer);

// SCRUM-99 tests
const agent = { id: 'SA-001', role: 'support-agent' };
const guest = {
  guestTokenHash: createHash('sha256').update('guest-cookie').digest('hex'),
};

async function claimedChat(t, owner = { user: buyer }) {
  const { db } = await freshDb(t);
  const id = await db.tx((c) => createConversation(c, owner));
  await db.tx((c) => claimConversation(c, agent, id));
  return { db, id };
}
function context(db, user, id) {
  return db.tx((c) => customerContext(c, user, id));
}

test('the assigned agent sees the customer profile, cart, orders and wishlist', async (t) => {
  const { db, id } = await claimedChat(t);
  const orderId = await buy(db, [{ id: 'TK-001', qty: 2 }]);
  await db.query(
    `INSERT INTO carts(customer_id) VALUES ($1) ON CONFLICT DO NOTHING`,
    [buyer.id],
  );
  await db.query(
    `INSERT INTO cart_items(cart_id, product_id, quantity)
     SELECT ca.id, p.id, 3 FROM carts ca, products p
     WHERE ca.customer_id = $1 AND p.code = 'TK-002'
     ON CONFLICT (cart_id, product_id) DO UPDATE SET quantity = 3`,
    [buyer.id],
  );
  await db.query(
    `INSERT INTO wishlist_items(customer_id, product_id)
     SELECT $1, id FROM products WHERE code = 'TK-003'
     ON CONFLICT DO NOTHING`,
    [buyer.id],
  );

  const result = await context(db, agent, id);
  assert.equal(result.guest, false);
  assert.equal(result.profile.email, 'deniz@example.com');

  const newest = result.orders[0];
  assert.equal(newest.id, orderId);
  assert.equal(newest.status, 'Processing');
  assert(newest.total > 0);

  const cartItem = result.cart.find((item) => item.productId === 'TK-002');
  assert.equal(cartItem.quantity, 3);
  assert(result.wishlist.some((item) => item.productId === 'TK-003'));
});

test('the order total uses the price the customer paid', async (t) => {
  const { db, id } = await claimedChat(t);
  const orderId = await buy(db, [{ id: 'TK-001', qty: 2 }]);
  const paid = (
    await db.query(
      'SELECT SUM(quantity * unit_price) AS total FROM order_items WHERE order_id = $1',
      [orderId],
    )
  ).rows[0].total;
  // A later price change must not change the old order's total.
  await db.query("UPDATE products SET price = price * 3 WHERE code = 'TK-001'");

  const result = await context(db, agent, id);
  const order = result.orders.find((o) => o.id === orderId);
  assert.equal(order.total, paid);
});

test('a guest chat returns no customer data', async (t) => {
  const { db, id } = await claimedChat(t, guest);
  assert.deepEqual(await context(db, agent, id), { guest: true });
});

test('private fields are never returned', async (t) => {
  const { db, id } = await claimedChat(t);
  const result = JSON.stringify(await context(db, agent, id));
  const user = (
    await db.query('SELECT password_hash FROM users WHERE id = $1', [buyer.id])
  ).rows[0];
  assert(!result.includes(user.password_hash));
  assert(!result.includes('tax'));
});

test('only the agent who claimed the chat can see the context', async (t) => {
  const { db, id } = await claimedChat(t);
  const otherAgent = await anotherUser(db, 'CONTEXT-AGENT', 'support-agent');

  // Another agent: the chat looks like it does not exist.
  await assert.rejects(context(db, otherAgent, id), { status: 404 });
  // Customers, other staff and guests are not support agents.
  await assert.rejects(context(db, buyer, id), { status: 403 });
  await assert.rejects(context(db, salesperson, id), { status: 403 });
  await assert.rejects(context(db, null, id), { status: 401 });
});

test('an unclaimed chat has no context yet', async (t) => {
  const { db } = await freshDb(t);
  const id = await db.tx((c) => createConversation(c, { user: buyer }));
  await assert.rejects(context(db, agent, id), { status: 404 });
});

test('an agent lists only the open chats they claimed', async (t) => {
  const { db, id } = await claimedChat(t);
  const otherAgent = await anotherUser(db, 'LIST-AGENT', 'support-agent');
  const guestChat = await db.tx((c) => createConversation(c, guest));
  await db.tx((c) => claimConversation(c, otherAgent, guestChat));
  // Nobody has claimed this one.
  await db.tx((c) => createConversation(c, { user: buyer }));

  const mine = await agentConversations(db, agent);
  assert.deepEqual(
    mine.map((chat) => chat.id),
    [id],
  );
  const customerName = (
    await db.query('SELECT name FROM users WHERE id = $1', [buyer.id])
  ).rows[0].name;
  assert.equal(mine[0].customerName, customerName);

  const others = await agentConversations(db, otherAgent);
  assert.deepEqual(
    others.map((chat) => chat.id),
    [guestChat],
  );
  assert.equal(others[0].customerName, null);
});

test('a closed chat leaves the agent list', async (t) => {
  const { db, id } = await claimedChat(t);
  await db.tx((c) => closeConversation(c, { user: agent }, id));
  assert.deepEqual(await agentConversations(db, agent), []);
});

test('only support agents can list claimed chats', async (t) => {
  const { db } = await freshDb(t);
  await assert.rejects(agentConversations(db, buyer), { status: 403 });
  await assert.rejects(agentConversations(db, salesperson), { status: 403 });
  await assert.rejects(agentConversations(db, null), { status: 401 });
});
