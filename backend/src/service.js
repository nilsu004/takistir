import { randomUUID } from 'node:crypto';
import { recordMockPayment } from './mock-payments.js';
import { loadInvoice, storeInvoice } from './invoices.js';
import { returnEligible } from '../../shared/order-rules.js';
import {
  canTransition,
  productIdPattern,
  searchBreaks,
  searchForms,
  searchJoiners,
  stockChangedMessage,
  validateProduct,
} from '../../shared/catalog-rules.js';

// PostgreSQL business rules. Every mutating function receives `c`, a client
// that is already inside a transaction (see db.tx), so a thrown error rolls
// back everything the function changed.

export function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  throw error;
}
export function text(value, label, max = 160) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max)
    fail(400, `${label} is required (maximum ${max} characters).`);
  return value.trim();
}
// SCRUM-154: a tax ID is optional; users.tax_id and invoices.tax_id hold 40.
export function taxIdText(value) {
  if (typeof value !== 'string' || value.trim().length > 40)
    fail(400, 'Tax ID must contain at most 40 characters.');
  return value.trim();
}
export function customer(user) {
  if (user?.role !== 'customer')
    fail(user ? 403 : 401, 'A customer account is required.');
}
export function manager(user) {
  if (user?.role !== 'product-manager')
    fail(user ? 403 : 401, 'Product Manager access is required.');
}

// ---------- Row → API object mapping ----------

const USER_COLUMNS = `id, name, email, home_address, tax_id, role`;
export function publicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    home: row.home_address,
    taxId: row.tax_id,
    role: row.role,
  };
}
export async function findUser(c, where, value) {
  const column = where === 'email' ? 'email' : 'id';
  const { rows } = await c.query(
    `SELECT ${USER_COLUMNS}, password_hash FROM users WHERE ${column} = $1`,
    [value],
  );
  return rows[0] ?? null;
}

function productFromRow(r) {
  return {
    id: r.code,
    name: r.name,
    category: r.category,
    price: r.price,
    originalPrice: r.discount_percent > 0 ? r.list_price : null,
    discount: r.discount_percent,
    stock: r.stock_quantity,
    rating: r.seed_rating,
    ratingCount: r.seed_rating_count,
    publishedRatingCount: r.published_rating_count,
    publishedRatingTotal: r.published_rating_total,
    // products.popularity is the imported starting value; sales add to it.
    popularity: r.popularity + (r.units_sold ?? 0),
    collection: r.collection,
    model: r.model,
    serial: r.serial_number,
    material: r.material,
    description: r.description,
    warranty: r.warranty_status,
    distributor: r.distributor,
    image: r.image,
    ...(r.detail_image ? { detailImage: r.detail_image } : {}),
    archived: r.archived,
  };
}

const ratingColumns = `(SELECT COUNT(*)::int FROM reviews r WHERE r.product_id = p.id) AS published_rating_count,
  (SELECT COALESCE(SUM(r.rating), 0)::int FROM reviews r WHERE r.product_id = p.id) AS published_rating_total`;

// The same sales definition as the state snapshot: imported orders already
// contribute to seeded popularity, cancelled orders do not count.
const catalogSalesJoin = `LEFT JOIN (
  SELECT i.product_id, sum(i.quantity) AS units_sold
  FROM order_items i JOIN orders o ON o.id = i.order_id
  WHERE o.status <> 'Cancelled' AND o.inventory_reserved
  GROUP BY i.product_id
) s ON s.product_id = p.id`;

export async function listCategories(c) {
  const { rows } = await c.query(
    'SELECT name FROM categories WHERE NOT archived ORDER BY id',
  );
  return rows.map((row) => row.name);
}

const catalogSort = new Map([
  ['price-asc', 'p.price ASC NULLS LAST, p.id'],
  ['price-desc', 'p.price DESC NULLS LAST, p.id'],
  ['popularity', '(p.popularity + COALESCE(s.units_sold, 0)) DESC, p.id'],
]);

export async function listProducts(c, { category, q, sort }) {
  const categoryName =
    category === undefined ? null : text(category, 'Category');
  const search = q === undefined ? null : text(q, 'Search', 200);
  const orderBy = sort === undefined ? 'p.id' : catalogSort.get(sort);
  if (!orderBy) fail(400, 'Sort must be price-asc, price-desc, or popularity.');
  const pattern = search && `%${search.replace(/[!%_]/g, '!$&')}%`;
  const { spaced, joined } = searchForms(search ?? '');
  const { rows } = await c.query(
    `SELECT p.*, c.name AS category, ${ratingColumns},
       COALESCE(s.units_sold, 0)::int AS units_sold
     FROM products p JOIN categories c ON c.id = p.category_id
     ${catalogSalesJoin}
     WHERE NOT p.archived AND NOT c.archived
       AND ($1::text IS NULL OR c.name = $1)
       AND ($2::text IS NULL OR EXISTS (
         SELECT 1 FROM (VALUES (p.name::text), (p.description)) AS f(value)
         WHERE f.value ILIKE $2 ESCAPE '!'
            OR ($3 <> '' AND strpos(lower(regexp_replace(f.value, $5, ' ', 'g')), $3) > 0)
            OR ($4 <> '' AND strpos(lower(regexp_replace(regexp_replace(f.value, $6, '', 'g'), $5, ' ', 'g')), $4) > 0)))
     ORDER BY ${orderBy}`,
    [categoryName, pattern, spaced, joined, searchBreaks, searchJoiners],
  );
  return rows.map(publicCatalogProduct);
}

function publicCatalogProduct(row) {
  return {
    ...productFromRow(row),
    available: row.stock_quantity > 0 && row.price !== null,
  };
}

export async function getProduct(c, id) {
  if (!productIdPattern.test(id)) fail(400, 'Invalid product ID.');
  const { rows } = await c.query(
    `SELECT p.*, c.name AS category, ${ratingColumns},
       COALESCE(s.units_sold, 0)::int AS units_sold
     FROM products p JOIN categories c ON c.id = p.category_id
     ${catalogSalesJoin}
     WHERE p.code = $1 AND NOT p.archived AND NOT c.archived`,
    [id],
  );
  if (!rows.length) fail(404, 'Product not found.');
  return publicCatalogProduct(rows[0]);
}

/**
 * Orders with their items and return requests, in the API's shape. An order
 * can have several return requests, newest first (SCRUM-155).
 */
export async function loadOrders(c, whereSql, params) {
  const { rows: orders } = await c.query(
    `SELECT o.*, COALESCE(v.customer_name, u.name) AS customer_name,
       COALESCE(v.customer_email, u.email) AS customer_email
     FROM orders o JOIN users u ON u.id=o.customer_id
     LEFT JOIN invoices v ON v.order_id = o.id
     WHERE ${whereSql} ORDER BY o.seq DESC`,
    params,
  );
  if (!orders.length) return [];
  const ids = orders.map((o) => o.id);
  const { rows: items } = await c.query(
    `SELECT i.order_id, p.code, i.product_name, i.product_image, i.quantity, i.unit_price
     FROM order_items i JOIN products p ON p.id = i.product_id
     WHERE i.order_id = ANY($1) ORDER BY i.order_id, i.position`,
    [ids],
  );
  const { rows: requests } = await c.query(
    `SELECT id, order_id, status, amount, rejection_reason, received_at
     FROM return_requests WHERE order_id = ANY($1)
     ORDER BY created_at DESC, id`,
    [ids],
  );
  const { rows: returned } = await c.query(
    `SELECT ri.return_id, p.code, ri.quantity
     FROM return_request_items ri
     JOIN return_requests r ON r.id = ri.return_id
     JOIN products p ON p.id = ri.product_id
     WHERE r.order_id = ANY($1)
     ORDER BY ri.product_id`,
    [ids],
  );
  return orders.map((o) => {
    const orderItems = items
      .filter((i) => i.order_id === o.id)
      .map((i) => ({
        id: i.code,
        name: i.product_name,
        image: i.product_image,
        qty: i.quantity,
        price: i.unit_price,
      }));
    return {
      id: o.id,
      customerId: o.customer_id,
      customerName: o.customer_name,
      customerEmail: o.customer_email,
      deliveryId: o.delivery_id,
      date: o.order_date,
      status: o.status,
      items: orderItems,
      address: o.delivery_address,
      ...(o.delivery_phone ? { deliveryPhone: o.delivery_phone } : {}),
      ...(o.tracking_number ? { tracking: o.tracking_number } : {}),
      returnRequests: requests
        .filter((r) => r.order_id === o.id)
        .map((r) => ({
          id: r.id,
          status: r.status,
          reason: r.rejection_reason,
          receivedAt: r.received_at,
          items: returned
            .filter((i) => i.return_id === r.id)
            .map((i) => ({
              ...orderItems.find((line) => line.id === i.code),
              qty: i.quantity,
            })),
          amount: r.amount,
        })),
    };
  });
}

/**
 * The state snapshot returned by GET /api/state and every mutation.
 * Same shape and the same role/ownership filtering as before.
 */
export async function view(c, user) {
  const isManager = user?.role === 'product-manager';
  const isSales = user?.role === 'sales-manager';
  // Before the first nextval() a sequence reports last_value = 1 with
  // is_called = false; treat that as revision 0.
  const revision = Number(
    (
      await c.query(
        'SELECT CASE WHEN is_called THEN last_value ELSE 0 END AS v FROM state_revision',
      )
    ).rows[0].v,
  );
  const categories = await listCategories(c);
  const { rows: seasonalPicks } = await c.query(
    `SELECT p.code FROM seasonal_picks sp
     JOIN products p ON p.id = sp.product_id AND NOT p.archived
     JOIN categories c ON c.id = p.category_id AND NOT c.archived
     ORDER BY sp.position`,
  );
  const { rows: looks } = await c.query(
    `SELECT l.id, l.name, array_agg(p.code ORDER BY i.position) AS ids
     FROM looks l
     JOIN look_items i ON i.look_id = l.id
     JOIN products p ON p.id = i.product_id
     GROUP BY l.id ORDER BY l.id`,
  );
  const orders = user
    ? await loadOrders(
        c,
        isManager || isSales ? 'TRUE' : 'o.customer_id = $1',
        isManager || isSales ? [] : [user.id],
      )
    : [];
  const historicalIds = orders.flatMap((o) => o.items.map((i) => i.id));
  const { rows: productRows } = await c.query(
    `SELECT p.*, c.name AS category,
       COALESCE(r.rating_count, 0)::int AS published_rating_count,
       COALESCE(r.rating_sum, 0)::int AS published_rating_total,
       COALESCE(s.units_sold, 0)::int AS units_sold
     FROM products p JOIN categories c ON c.id = p.category_id
     LEFT JOIN (SELECT product_id, count(*) AS rating_count, sum(rating) AS rating_sum
                FROM reviews GROUP BY product_id) r ON r.product_id = p.id
     -- Units sold in this store (SCRUM-45 decision): cancelled orders do not
     -- count, returned items still do. Imported demo orders are already part
     -- of the seeded popularity, so only orders placed here are added.
     LEFT JOIN (SELECT i.product_id, sum(i.quantity) AS units_sold
                FROM order_items i JOIN orders o ON o.id = i.order_id
                WHERE o.status <> 'Cancelled' AND o.inventory_reserved
                GROUP BY i.product_id) s ON s.product_id = p.id
     WHERE NOT p.archived OR $1 OR p.code = ANY($2)
     ORDER BY p.id`,
    [isManager || isSales, historicalIds],
  );
  const { rows: reviewRows } = await c.query(
    `SELECT r.*, p.code FROM reviews r JOIN products p ON p.id = r.product_id
     WHERE $1 OR r.status = 'Approved' OR r.customer_id = $2
     ORDER BY r.seq`,
    [isManager, user?.id ?? null],
  );
  return {
    wishlist:
      user?.role === 'customer'
        ? (
            await c.query(
              'SELECT p.code FROM wishlist_items w JOIN products p ON p.id=w.product_id WHERE w.customer_id=$1 AND NOT p.archived ORDER BY p.id',
              [user.id],
            )
          ).rows.map((r) => r.code)
        : [],
    notifications:
      user?.role === 'customer'
        ? (
            await c.query(
              'SELECT id, message, created_at AS "createdAt", read_at AS "readAt" FROM demo_notifications WHERE customer_id=$1 ORDER BY created_at DESC, id',
              [user.id],
            )
          ).rows
        : [],
    revision,
    user: publicUser(user),
    categories,
    seasonalProductIds: seasonalPicks.map(({ code }) => code),
    looks,
    products: productRows.map((row) => {
      const product = productFromRow(row);
      const count = (product.ratingCount || 0) + row.published_rating_count;
      const sum =
        (product.rating || 0) * (product.ratingCount || 0) +
        row.published_rating_total;
      return {
        ...product,
        // The Product Manager enters costs; the Sales Manager needs them for
        // profit/loss. Customers never see them.
        ...(isSales || isManager ? { cost: row.cost } : {}),
        ...(isSales ? { listPrice: row.list_price } : {}),
        publishedRating: {
          count,
          rating: count ? (sum / count).toFixed(1) : 'No ratings yet',
        },
      };
    }),
    orders,
    reviews: reviewRows.map((r) =>
      isManager || (user && r.customer_id === user.id)
        ? {
            id: r.id,
            productId: r.code,
            rating: r.rating,
            comment: r.comment,
            customerId: r.customer_id,
            author: r.author_name,
            status: r.status,
          }
        : {
            id: r.id,
            productId: r.code,
            author: `${r.author_name.slice(0, 1)}***`,
            rating: r.rating,
            comment: r.comment,
            status: r.status,
          },
    ),
  };
}

// ---------- Product Manager ----------

export async function setSeasonalPicks(c, productIds) {
  if (
    !Array.isArray(productIds) ||
    productIds.some(
      (id) => typeof id !== 'string' || !productIdPattern.test(id),
    ) ||
    new Set(productIds).size !== productIds.length
  )
    fail(400, 'Select a list of distinct product IDs.');

  // Serialize complete replacements while allowing storefront reads.
  await c.query('LOCK TABLE seasonal_picks IN SHARE ROW EXCLUSIVE MODE');
  const { rows } = await c.query(
    `SELECT p.id, p.code FROM products p
     JOIN categories c ON c.id = p.category_id AND NOT c.archived
     WHERE p.code = ANY($1) AND NOT p.archived
     ORDER BY p.id FOR SHARE OF p`,
    [productIds],
  );
  if (rows.length !== productIds.length)
    fail(400, 'Seasonal picks must be active products.');

  const ids = new Map(rows.map(({ id, code }) => [code, id]));
  await c.query('DELETE FROM seasonal_picks');
  await c.query(
    `INSERT INTO seasonal_picks (product_id, position)
     SELECT * FROM unnest($1::integer[]) WITH ORDINALITY`,
    [productIds.map((code) => ids.get(code))],
  );
}

async function saveLookItems(c, lookId, codes) {
  const { rows } = await c.query(
    'SELECT id, code FROM products WHERE code = ANY($1) AND NOT archived',
    [codes],
  );
  if (rows.length !== codes.length)
    fail(400, 'Looks can only contain active products.');

  await c.query('DELETE FROM look_items WHERE look_id = $1', [lookId]);
  for (const [index, code] of codes.entries()) {
    const product = rows.find((row) => row.code === code);
    await c.query(
      'INSERT INTO look_items (look_id, product_id, position) VALUES ($1, $2, $3)',
      [lookId, product.id, index + 1],
    );
  }
}

function checkLook(body) {
  const name = text(body?.name, 'Look name', 60);
  const ids = body.ids;
  if (
    !Array.isArray(ids) ||
    ids.some((id) => typeof id !== 'string') ||
    ids.length < 2 ||
    ids.length > 5 ||
    new Set(ids).size !== ids.length
  )
    fail(400, 'Choose 2 to 5 different products.');
  return { name, ids };
}

export async function createLook(c, body) {
  const { name, ids } = checkLook(body);
  const { rows } = await c.query(
    'INSERT INTO looks (name) VALUES ($1) RETURNING id',
    [name],
  );
  await saveLookItems(c, rows[0].id, ids);
}

export async function updateLook(c, id, body) {
  const { name, ids } = checkLook(body);
  const { rows } = await c.query(
    'UPDATE looks SET name = $1 WHERE id::text = $2 RETURNING id',
    [name, id],
  );
  if (!rows.length) fail(404, 'Look not found.');
  await saveLookItems(c, rows[0].id, ids);
}

export async function deleteLook(c, id) {
  const { rowCount } = await c.query('DELETE FROM looks WHERE id::text = $1', [
    id,
  ]);
  if (!rowCount) fail(404, 'Look not found.');
}

/**
 * SCRUM-152: returns the stock to store for a Product Manager's change.
 * `expected` is the stock their screen showed. The product row stays locked
 * until the transaction ends, so a checkout, cancellation or refund cannot
 * change the stock between this check and the update.
 * - Stock not edited: keep the current stock, whatever was sold meanwhile.
 * - Stock edited, but it is no longer what they saw: 409, nothing is saved.
 */
async function reviewedStock(c, id, stock, expected) {
  const { rows } = await c.query(
    `SELECT stock_quantity FROM products
     WHERE code = $1 AND NOT archived FOR UPDATE`,
    [id],
  );
  if (!rows.length) fail(404, 'Product not found.');
  if (expected === undefined) return stock;
  if (!Number.isSafeInteger(expected) || expected < 0)
    fail(400, 'Expected stock must be a non-negative whole number.');
  const current = rows[0].stock_quantity;
  if (stock === expected) return current;
  if (current !== expected) fail(409, stockChangedMessage(current));
  return stock;
}

export async function saveProduct(c, body, editingId) {
  const fields = [
    'id',
    'name',
    'category',
    'model',
    'serial',
    'description',
    'warranty',
    'distributor',
    'material',
    'stock',
    'image',
  ];
  const draft = Object.fromEntries(
    fields.map((key) => [
      key,
      typeof body[key] === 'string' ? body[key].trim() : body[key],
    ]),
  );
  // Requirement 11: the Product Manager enters the unit cost when adding a
  // product (optional; blank uses 50% of the paid price). An edit without a
  // cost field keeps the stored cost.
  const costGiven = body.cost !== undefined;
  draft.cost = body.cost === '' || body.cost === undefined ? null : body.cost;
  if ('price' in body || 'discount' in body || 'role' in body)
    fail(403, 'Pricing and discounts are outside Product Manager permissions.');
  // Shared validation (also used by the manager UI) needs the existing IDs,
  // serials and categories. Archived products are included on purpose:
  // their IDs and serials cannot be reused.
  const { rows: existing } = await c.query(
    'SELECT code AS id, serial_number AS serial FROM products',
  );
  const { rows: categories } = await c.query(
    // Share the selected category lock until the product write commits.
    // Category removal takes FOR UPDATE, so it must either see this product
    // or finish first and make validation reject the archived category.
    'SELECT id, name FROM categories WHERE name = $1 AND NOT archived FOR SHARE',
    [draft.category],
  );
  const error = validateProduct(
    draft,
    existing,
    categories.map((r) => r.name),
    editingId,
  );
  if (error) fail(400, error);
  const categoryId = categories.find((r) => r.name === draft.category).id;
  if (editingId) {
    const stock = await reviewedStock(
      c,
      editingId,
      draft.stock,
      body.expectedStock,
    );
    await c.query(
      `UPDATE products SET name=$2, category_id=$3, model=$4, serial_number=$5,
         description=$6, warranty_status=$7, distributor=$8, material=$9,
         stock_quantity=$10,
         detail_image = CASE WHEN image = $11 THEN detail_image ELSE NULL END,
         image=$11,
         cost = CASE WHEN $12 THEN $13::numeric ELSE cost END
       WHERE code = $1 AND NOT archived`,
      [
        editingId,
        draft.name,
        categoryId,
        draft.model,
        draft.serial,
        draft.description,
        draft.warranty,
        draft.distributor,
        draft.material,
        stock,
        draft.image,
        costGiven,
        draft.cost,
      ],
    );
  } else
    await c.query(
      `INSERT INTO products (code, name, category_id, model, serial_number,
         description, warranty_status, distributor, material, stock_quantity,
         image, price, cost)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NULL,$12)`,
      [
        draft.id,
        draft.name,
        categoryId,
        draft.model,
        draft.serial,
        draft.description,
        draft.warranty,
        draft.distributor,
        draft.material,
        draft.stock,
        draft.image,
        draft.cost,
      ],
    );
}
export async function archiveProduct(c, id) {
  const { rowCount } = await c.query(
    'UPDATE products SET archived = TRUE WHERE code = $1 AND NOT archived',
    [id],
  );
  if (!rowCount) fail(404, 'Product not found.');
}
export async function setStock(c, id, stock, expected) {
  if (!Number.isSafeInteger(stock) || stock < 0 || stock > 1000000)
    fail(400, 'Stock must be a whole number between 0 and 1,000,000.');
  const next = await reviewedStock(c, id, stock, expected);
  await c.query('UPDATE products SET stock_quantity = $2 WHERE code = $1', [
    id,
    next,
  ]);
}
export async function addCategory(c, rawName) {
  const name = text(rawName, 'Category', 60);
  if (
    ['new arrivals', 'seasonal picks', 'all accessories'].includes(
      name.toLowerCase(),
    )
  )
    fail(409, 'This category name is already used or reserved.');
  // A previously deleted (archived) category with the same name is restored.
  const { rows } = await c.query(
    `INSERT INTO categories (name) VALUES ($1)
     ON CONFLICT ((lower(btrim(name)))) DO UPDATE
       SET archived = FALSE, name = EXCLUDED.name
       WHERE categories.archived
     RETURNING id`,
    [name],
  );
  if (!rows.length)
    fail(409, 'This category name is already used or reserved.');
}
export async function removeCategory(c, name) {
  const { rows } = await c.query(
    'SELECT id FROM categories WHERE name = $1 AND NOT archived FOR UPDATE',
    [name],
  );
  if (!rows.length) fail(404, 'Category not found.');
  const inUse = await c.query(
    'SELECT 1 FROM products WHERE category_id = $1 AND NOT archived LIMIT 1',
    [rows[0].id],
  );
  if (inUse.rowCount)
    fail(409, 'Move or remove products in this category first.');
  // Archived products still point at this category, so it is archived too.
  await c.query('UPDATE categories SET archived = TRUE WHERE id = $1', [
    rows[0].id,
  ]);
}
export async function updateStatus(c, id, status) {
  const { rows } = await c.query(
    'SELECT status FROM orders WHERE id = $1 FOR UPDATE',
    [id],
  );
  if (!rows.length) fail(404, 'Order not found.');
  if (!canTransition(rows[0].status, status))
    fail(409, 'Orders must progress Processing → In transit → Delivered.');
  await c.query('UPDATE orders SET status = $2 WHERE id = $1', [id, status]);
}
export async function moderateReview(c, id, status) {
  const { rows } = await c.query(
    'SELECT status FROM reviews WHERE id = $1 FOR UPDATE',
    [id],
  );
  if (!rows.length) fail(404, 'Review not found.');
  if (rows[0].status !== 'Pending')
    fail(409, 'This review has already been moderated.');
  if (!['Approved', 'Rejected'].includes(status))
    fail(400, 'Choose Approved or Rejected.');
  await c.query('UPDATE reviews SET status = $2 WHERE id = $1', [id, status]);
}

// ---------- Customer ----------

/** An order visible to this user (owner or Product Manager), else 404. */
export async function orderFor(c, user, id, { lock = false } = {}) {
  const { rows } = await c.query(
    `SELECT * FROM orders WHERE id = $1 AND ($2 OR customer_id = $3)
     ${lock ? 'FOR UPDATE' : ''}`,
    [
      id,
      ['product-manager', 'sales-manager'].includes(user?.role),
      user?.id ?? null,
    ],
  );
  if (!rows.length) fail(404, 'Order not found.');
  return rows[0];
}
export async function invoiceFor(c, user, id) {
  await orderFor(c, user, id);
  const order = (await loadOrders(c, 'o.id = $1', [id]))[0];
  const invoice = await loadInvoice(c, id);
  return { ...order, ...invoice };
}

async function existingCheckout(c, user, key) {
  const { rows } = await c.query(
    'SELECT id FROM orders WHERE customer_id = $1 AND checkout_key = $2',
    [user.id, key],
  );
  return rows[0]?.id;
}

export function checkoutProductCodes(items) {
  if (!Array.isArray(items) || !items.length || items.length > 100)
    fail(400, 'Your cart must contain 1–100 items.');
  const ids = new Set();
  for (const item of items) {
    if (!item || typeof item.id !== 'string' || ids.has(item.id))
      fail(400, 'Duplicate or invalid cart item.');
    ids.add(item.id);
  }
  return [...ids];
}

/**
 * Creates the order, decreases stock and records the successful payment in one
 * transaction. paymentKey is the client's payment attempt key (SCRUM-58) and
 * cardLast4 the last four digits of the validated card (SCRUM-150); callers
 * inside the server may leave them out.
 */
export async function placeOrder(
  c,
  user,
  body,
  { paymentKey, cardLast4 = null } = {},
) {
  customer(user);
  const key = text(body.key, 'Checkout key', 100);
  const prior = await existingCheckout(c, user, key);
  if (prior) return prior;
  const codes = checkoutProductCodes(body.items);
  // Lock the purchased products. Rows are locked in id order so two checkouts
  // with the same products in a different order cannot deadlock. A competing
  // checkout waits here and then sees the reduced stock.
  const { rows: locked } = await c.query(
    `SELECT id, code, name, image, price, cost, stock_quantity FROM products
     WHERE code = ANY($1) AND NOT archived ORDER BY id FOR UPDATE`,
    [codes],
  );
  // The same key may have been committed by a parallel retry while we waited.
  const raced = await existingCheckout(c, user, key);
  if (raced) return raced;
  const items = body.items.map((item) => {
    const p = locked.find((p) => p.code === item.id);
    if (
      !p ||
      p.price === null ||
      !Number.isSafeInteger(item.qty) ||
      item.qty < 1 ||
      item.qty > p.stock_quantity
    )
      fail(409, 'Stock or availability changed. Please review your cart.');
    // The price always comes from the database, never from the client.
    return {
      productId: p.id,
      name: p.name,
      image: p.image,
      qty: item.qty,
      price: p.price,
      cost: p.cost ?? Math.round(Math.round(p.price * 100) / 2) / 100,
    };
  });
  const address = body.address || {};
  const line = `${text(address.name, 'Recipient')} · ${text(address.street, 'Street', 300)}, ${text(address.city, 'City')} ${text(address.postcode, 'Postcode', 20)}`;
  if ([...line].length > 600)
    fail(400, 'Delivery address must contain at most 600 characters.');
  const phone =
    address.phone == null ? null : text(address.phone, 'Delivery phone', 40);
  let id;
  while (!id) {
    const n = (await c.query("SELECT nextval('order_number_seq') AS n")).rows[0]
      .n;
    const { rows } = await c.query(
      `INSERT INTO orders
         (id, customer_id, delivery_id, delivery_address, checkout_key,
          delivery_phone, card_last4)
       VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING RETURNING id`,
      [`TK-${n}`, user.id, `DL-TK-${n}`, line, key, phone, cardLast4],
    );
    id = rows[0]?.id;
    if (!id) {
      // A retry with different products may race without sharing a product lock.
      // Otherwise, skip the occupied order number and try the next one.
      const saved = await existingCheckout(c, user, key);
      if (saved) return saved;
    }
  }
  for (const item of items)
    await c.query(
      'UPDATE products SET stock_quantity = stock_quantity - $2 WHERE id = $1',
      [item.productId, item.qty],
    );
  for (const [position, item] of items.entries())
    await c.query(
      `INSERT INTO order_items (order_id, product_id, position, product_name,
         product_image, quantity, unit_price, unit_cost)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        id,
        item.productId,
        position,
        item.name,
        item.image,
        item.qty,
        item.price,
        item.cost,
      ],
    );
  await recordMockPayment(c, {
    customerId: user.id,
    checkoutKey: key,
    attemptKey: paymentKey ?? `order:${id}`,
    outcome: 'succeeded',
    orderId: id,
  });
  await storeInvoice(c, id);
  return id;
}
export async function cancelOrder(c, user, id) {
  customer(user);
  const order = await orderFor(c, user, id, { lock: true });
  if (order.status !== 'Processing')
    fail(409, 'Only Processing orders can be cancelled.');
  await c.query("UPDATE orders SET status = 'Cancelled' WHERE id = $1", [id]);
  if (order.inventory_reserved) {
    // Match checkout/refund product lock order. UPDATE ... FROM does not
    // guarantee a row order when two multi-product orders are cancelled.
    const { rows } = await c.query(
      `SELECT p.id, i.quantity FROM products p
       JOIN order_items i ON i.product_id = p.id
       WHERE i.order_id = $1 ORDER BY p.id FOR UPDATE OF p`,
      [id],
    );
    for (const item of rows)
      await c.query(
        'UPDATE products SET stock_quantity = stock_quantity + $2 WHERE id = $1',
        [item.id, item.quantity],
      );
  }
}
export async function submitReview(c, user, body) {
  customer(user);
  // One review per delivered purchase: a customer who bought the product in
  // three delivered orders may review it three times (team decision,
  // SCRUM-69). The orders are locked so two reviews sent at the same time
  // cannot both use the same purchase.
  const delivered = await c.query(
    `SELECT o.id FROM orders o
     JOIN order_items i ON i.order_id = o.id
     JOIN products p ON p.id = i.product_id
     WHERE o.customer_id = $1 AND o.status = 'Delivered' AND p.code = $2
     ORDER BY o.id
     FOR UPDATE OF o`,
    [user.id, typeof body.productId === 'string' ? body.productId : ''],
  );
  if (!delivered.rowCount)
    fail(403, 'Only delivered purchases can be reviewed.');
  const { rows } = await c.query(
    'SELECT id FROM products WHERE code = $1 AND NOT archived',
    [body.productId],
  );
  if (!rows.length) fail(404, 'Product not found.');
  if (!Number.isInteger(body.rating) || body.rating < 1 || body.rating > 5)
    fail(400, 'Rating must be between 1 and 5.');
  // The comment is optional: a rating alone is published directly, while a
  // comment waits for product manager approval (requirement 5).
  const hasComment =
    typeof body.comment === 'string' && body.comment.trim() !== '';
  const comment = hasComment ? text(body.comment, 'Comment', 500) : null;
  const { rows: used } = await c.query(
    'SELECT count(*)::int AS n FROM reviews WHERE customer_id = $1 AND product_id = $2',
    [user.id, rows[0].id],
  );
  if (used[0].n >= delivered.rowCount)
    fail(
      409,
      'You have already reviewed each delivered purchase of this product.',
    );
  await c.query(
    `INSERT INTO reviews (id, product_id, customer_id, author_name, rating, comment, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [
      randomUUID(),
      rows[0].id,
      user.id,
      user.name,
      body.rating,
      comment,
      hasComment ? 'Pending' : 'Approved',
    ],
  );
}
/**
 * Opens a return request for the selected items (requirement 16). An order can
 * have several requests (SCRUM-155), but each purchased unit can be requested
 * only once, whatever the outcome: a rejected unit stays closed. The order row
 * is locked, so simultaneous requests cannot take the same unit twice.
 */
export async function requestReturn(c, user, id, selected) {
  customer(user);
  const order = await orderFor(c, user, id, { lock: true });
  if (!returnEligible({ status: order.status, date: order.order_date }))
    fail(409, 'This order is not eligible for a new return request.');
  if (
    !selected ||
    typeof selected !== 'object' ||
    Array.isArray(selected) ||
    !Object.keys(selected).length
  )
    fail(400, 'Select items to return.');
  const { rows: orderItems } = await c.query(
    `SELECT p.code, i.product_id, i.product_name, i.quantity, i.unit_price,
            a.remaining_quantity::INT AS remaining
     FROM order_items i
     JOIN order_item_return_availability a
       ON a.order_id = i.order_id AND a.product_id = i.product_id
     JOIN products p ON p.id = i.product_id
     WHERE i.order_id = $1`,
    [id],
  );
  const items = Object.entries(selected).map(([code, qty]) => {
    const item = orderItems.find((i) => i.code === code);
    if (!item || !Number.isInteger(qty) || qty < 1 || qty > item.quantity)
      fail(400, 'Invalid return quantity.');
    return { ...item, qty };
  });
  for (const { product_name: name, remaining, qty } of items)
    if (qty > remaining)
      fail(
        409,
        remaining
          ? `Only ${remaining} of ${name} can still be returned.`
          : `A return was already requested for ${name}.`,
      );
  // Refund at the price actually paid (requirement 16), in exact cents.
  const cents = items.reduce(
    (sum, i) => sum + Math.round(i.unit_price * 100) * i.qty,
    0,
  );
  const returnId = `R-${randomUUID()}`;
  await c.query(
    'INSERT INTO return_requests (id, order_id, amount) VALUES ($1, $2, $3)',
    [returnId, id, cents / 100],
  );
  for (const item of items)
    await c.query(
      'INSERT INTO return_request_items (return_id, product_id, quantity) VALUES ($1,$2,$3)',
      [returnId, item.product_id, item.qty],
    );
}
export async function updateProfile(c, user, body) {
  const name = text(body?.name, 'Name');
  const email = text(body?.email, 'Email', 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    fail(400, 'Enter a valid email address.');
  const taken = await c.query(
    'SELECT 1 FROM users WHERE email = $1 AND id <> $2',
    [email, user.id],
  );
  if (taken.rowCount) fail(409, 'This email is already registered.');
  if (typeof body.home !== 'string' || body.home.length > 500)
    fail(400, 'Home address must contain at most 500 characters.');
  // Leaving taxId out keeps the saved one. Staff accounts have no tax ID.
  const taxId =
    body.taxId === undefined || user.role !== 'customer'
      ? null
      : taxIdText(body.taxId);
  const { rows } = await c.query(
    `UPDATE users SET name = $2, email = $3, home_address = $4,
       tax_id = COALESCE($5, tax_id)
     WHERE id = $1
     RETURNING ${USER_COLUMNS}`,
    [user.id, name, email, body.home.trim(), taxId],
  );
  return publicUser(rows[0]);
}
