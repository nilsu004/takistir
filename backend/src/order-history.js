import { customer, fail, loadOrders, manager, orderFor } from './service.js';

// SCRUM-64: order history and delivery APIs (requirements 3 and 12).
// Built on the SCRUM-63 delivery model: orders keep the paid prices, the
// recipient snapshot and the status (Processing → In transit → Delivered, or
// Cancelled). Totals always come from the paid order lines, never from the
// current catalogue price.

export const ORDER_STATUSES = [
  'Processing',
  'In transit',
  'Delivered',
  'Cancelled',
];

function statusFilter(query = {}) {
  const { status, completed } = query;
  if (status !== undefined && !ORDER_STATUSES.includes(status))
    fail(400, `Status must be one of: ${ORDER_STATUSES.join(', ')}.`);
  if (completed !== undefined && !['true', 'false'].includes(completed))
    fail(400, 'completed must be true or false.');
  return {
    status,
    completed: completed === undefined ? undefined : completed === 'true',
  };
}

function totalOf(items) {
  return (
    items.reduce((sum, i) => sum + Math.round(i.price * 100) * i.qty, 0) / 100
  );
}

/** An order as the history page shows it: adds its total and completion. */
function withTotals(order) {
  return {
    ...order,
    total: totalOf(order.items),
    completed: order.status === 'Delivered',
  };
}

/** GET /api/orders — the signed-in customer's own orders, newest first. */
export async function customerOrders(c, user, query) {
  customer(user);
  const { status, completed } = statusFilter(query);
  const where = ['o.customer_id = $1'];
  const params = [user.id];
  if (status) {
    params.push(status);
    where.push(`o.status = $${params.length}`);
  }
  if (completed !== undefined)
    where.push(
      completed ? "o.status = 'Delivered'" : "o.status <> 'Delivered'",
    );
  return (await loadOrders(c, where.join(' AND '), params)).map(withTotals);
}

/** GET /api/orders/:id — one order for its customer or a manager, else 404. */
export async function orderDetail(c, user, id) {
  if (!user) fail(401, 'Sign in first.');
  await orderFor(c, user, id);
  return withTotals((await loadOrders(c, 'o.id = $1', [id]))[0]);
}

/**
 * GET /api/manager/deliveries — the Product Manager's delivery list
 * (requirement 12): delivery ID, customer ID, products and quantities, total
 * price, delivery address and whether the delivery is completed.
 * Filters: ?status=Processing|In transit|Delivered|Cancelled, ?completed=.
 * Open deliveries come first (oldest first, so they are handled in order),
 * then the finished ones, newest first.
 */
export async function deliveryList(c, user, query) {
  manager(user);
  const { status, completed } = statusFilter(query);
  const where = ['TRUE'];
  const params = [];
  if (status) {
    params.push(status);
    where.push(`o.status = $${params.length}`);
  }
  if (completed !== undefined)
    where.push(
      completed ? "o.status = 'Delivered'" : "o.status <> 'Delivered'",
    );
  const orders = await loadOrders(c, where.join(' AND '), params);
  const open = (o) => ['Processing', 'In transit'].includes(o.status);
  const ordered = [
    ...orders.filter(open).reverse(),
    ...orders.filter((o) => !open(o)),
  ];
  return ordered.map((o) => ({
    deliveryId: o.deliveryId,
    orderId: o.id,
    customerId: o.customerId,
    customerName: o.customerName,
    date: o.date,
    status: o.status,
    completed: o.status === 'Delivered',
    address: o.address,
    ...(o.deliveryPhone ? { phone: o.deliveryPhone } : {}),
    ...(o.tracking ? { tracking: o.tracking } : {}),
    items: o.items.map((i) => ({
      productId: i.id,
      name: i.name,
      qty: i.qty,
      unitPrice: i.price,
      total: (Math.round(i.price * 100) * i.qty) / 100,
    })),
    total: totalOf(o.items),
  }));
}
