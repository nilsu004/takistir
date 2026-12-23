import { fail } from './service.js';
import { conversation } from './support-storage.js';

// SCRUM-99: what a support agent sees about the customer in a chat
// (requirement 13 + SCRUM-35): profile, cart, orders with delivery status
// and wishlist. Guests have no account, so no customer data is shown for them.

export async function customerContext(c, user, conversationId) {
  // 1. Only support agents can use this.
  if (user?.role !== 'support-agent')
    fail(user ? 403 : 401, 'Support Agent access is required.');

  // 2. The agent must have claimed this conversation.
  //    conversation() returns 404 for anyone who is not part of the chat.
  const chat = await conversation(c, { user }, conversationId);

  // 3. A guest chat has no customer account: do not invent any context.
  if (!chat.customer_id) return { guest: true };
  const customerId = chat.customer_id;

  // 4. Profile: only the fields the customer sees on their own profile page.
  //    password_hash and tax_id are not selected on purpose.
  const profile = await c.query(
    'SELECT name, email, home_address FROM users WHERE id = $1',
    [customerId],
  );

  // 5. Current cart.
  const cart = await c.query(
    `SELECT p.code, p.name, ci.quantity, p.price
     FROM carts ca
     JOIN cart_items ci ON ci.cart_id = ca.id
     JOIN products p ON p.id = ci.product_id
     WHERE ca.customer_id = $1
     ORDER BY ci.added_at`,
    [customerId],
  );

  // 6. Orders with their delivery status, newest first.
  //    The total comes from the prices actually paid.
  const orders = await c.query(
    `SELECT o.id, o.order_date, o.status, o.delivery_id, o.tracking_number,
            SUM(i.quantity * i.unit_price) AS total
     FROM orders o
     JOIN order_items i ON i.order_id = o.id
     WHERE o.customer_id = $1
     GROUP BY o.id
     ORDER BY o.seq DESC`,
    [customerId],
  );

  // 7. Wishlist.
  const wishlist = await c.query(
    `SELECT p.code, p.name, p.price
     FROM wishlist_items w
     JOIN products p ON p.id = w.product_id
     WHERE w.customer_id = $1
     ORDER BY p.name`,
    [customerId],
  );

  return {
    guest: false,
    profile: {
      name: profile.rows[0].name,
      email: profile.rows[0].email,
      address: profile.rows[0].home_address,
    },
    cart: cart.rows.map((row) => ({
      productId: row.code,
      name: row.name,
      quantity: row.quantity,
      price: row.price,
    })),
    orders: orders.rows.map((row) => ({
      id: row.id,
      date: row.order_date,
      status: row.status,
      deliveryId: row.delivery_id,
      trackingNumber: row.tracking_number,
      total: row.total,
    })),
    wishlist: wishlist.rows.map((row) => ({
      productId: row.code,
      name: row.name,
      price: row.price,
    })),
  };
}

// The open chats this agent has claimed, oldest first.
// customerName is null for guests.
export async function agentConversations(c, user) {
  if (user?.role !== 'support-agent')
    fail(user ? 403 : 401, 'Support Agent access is required.');
  const { rows } = await c.query(
    `SELECT s.id, s.created_at AS "createdAt", u.name AS "customerName"
     FROM support_conversations s
     LEFT JOIN users u ON u.id = s.customer_id
     WHERE s.agent_id = $1 AND s.status = 'active'
     ORDER BY s.created_at, s.id`,
    [user.id],
  );
  return rows;
}
