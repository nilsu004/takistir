import { customerOrders, deliveryList, orderDetail } from './order-history.js';
import {
  salesManager,
  setPricing,
  applyDiscount,
  saveWishlist,
  readNotification,
  resolveReturn,
  salesWorkspace,
} from './sales.js';
import express from 'express';
import { mountSupportChat } from './support-chat.js';
import { mountSupportAttachments } from './support-attachments.js';
import { fileURLToPath } from 'node:url';
import { loadInvoice } from './invoices.js';
import { renderInvoicePdf } from './invoice-pdf.js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { passwordHash, passwordMatches } from './passwords.js';
import {
  GUEST_CART_DAYS,
  cartOwner,
  clearCart,
  deleteExpiredGuestCarts,
  mergeGuestCart,
  removeOrderedItems,
  readCart,
  removeCartItem,
  setCartItem,
} from './cart.js';
import { readCard, recordDeclinedPayment } from './mock-bank.js';
import {
  addCategory,
  archiveProduct,
  cancelOrder,
  customer,
  fail,
  findUser,
  getProduct,
  invoiceFor,
  listCategories,
  listProducts,
  manager,
  moderateReview,
  orderFor,
  placeOrder,
  removeCategory,
  requestReturn,
  saveProduct,
  setSeasonalPicks,
  setStock,
  submitReview,
  text,
  taxIdText,
  updateProfile,
  updateStatus,
  view,
  createLook,
  deleteLook,
  updateLook,
} from './service.js';

const cookieName = 'takistir_session';
const cartCookieName = 'takistir_cart';
const supportCookieName = 'takistir_support';
function readCookie(req, name) {
  const match = req.headers.cookie
    ?.split(';')
    .map((v) => v.trim())
    .find((v) => v.startsWith(`${name}=`));
  return match ? match.slice(name.length + 1) : null;
}
const tokenHash = (token) => createHash('sha256').update(token).digest('hex');
const cookieOptions = {
  httpOnly: true,
  sameSite: 'strict',
  secure: process.env.NODE_ENV === 'production',
  path: '/',
};

// PostgreSQL error codes that mean the request conflicts with stored data.
const pgErrors = {
  23505: [409, 'This value is already in use.'],
  23503: [409, 'This record is referenced by other data.'],
  23514: [400, 'A value is outside the allowed range.'],
  '40P01': [409, 'The request conflicted with another one. Please try again.'],
};

export function createApp({
  db,
  // SCRUM-94: refund approval emails, started by index.js like invoiceEmails.
  refundEmails = null,
  // Wishlist discount emails (requirement 11), started the same way.
  discountEmails = null,
  allowedOrigins = [
    'http://127.0.0.1:5173',
    'http://localhost:5173',
    'http://127.0.0.1:5174',
    'http://localhost:5174',
  ],
  // SCRUM-61: started by index.js; tests may leave it out (no email is sent).
  invoiceEmails = null,
  // SCRUM-103: where support chat attachments are kept and how large they
  // may be. backend/data/ is ignored by Git.
  supportAttachments = {},
} = {}) {
  if (!db) throw new Error('A database is required.');
  // Express 5 forwards rejected promises from async handlers to the error
  // handler below, so services can simply throw fail(...).
  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  // SCRUM-61: once a checkout has succeeded (the order is committed before
  // the response), start sending its invoice email. The customer does not
  // wait for it and a mail failure cannot undo the order.
  app.post('/api/orders', (_req, res, next) => {
    if (invoiceEmails)
      res.on('finish', () => {
        if (res.statusCode === 200) invoiceEmails.kick();
      });
    next();
  });
  // SCRUM-94: after a refund approval has committed, send its email. The sales
  // manager does not wait for it and a mail failure cannot undo the refund.
  app.post('/api/sales/returns/:id/approve', (_req, res, next) => {
    if (refundEmails)
      res.on('finish', () => {
        if (res.statusCode === 200) refundEmails.kick();
      });
    next();
  });
  // After a discount campaign has committed, email the customers who saved the
  // products. A mail failure cannot undo the discount.
  app.post('/api/sales/discounts', (_req, res, next) => {
    if (discountEmails)
      res.on('finish', () => {
        if (res.statusCode === 200) discountEmails.kick();
      });
    next();
  });
  app.get('/api/health', (_req, res) =>
    res.json({ status: 'ok', service: 'takistir-api' }),
  );
  app.use('/api', (req, _res, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      if (req.get('X-Takistir-Request') !== '1')
        return next(
          Object.assign(new Error('Missing request protection header.'), {
            status: 403,
          }),
        );
      if (req.get('Origin') && !allowedOrigins.includes(req.get('Origin')))
        return next(
          Object.assign(new Error('Untrusted request origin.'), {
            status: 403,
          }),
        );
      if (req.get('Sec-Fetch-Site') === 'cross-site')
        return next(
          Object.assign(new Error('Cross-site requests are not permitted.'), {
            status: 403,
          }),
        );
    }
    next();
  });
  app.use(express.json({ limit: '100kb' }));
  async function sessionUser(sessionHash) {
    if (!sessionHash) return null;
    const { rows } = await db.query(
      `SELECT u.id, u.name, u.email, u.home_address, u.tax_id, u.role
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.expires_at > now()`,
      [sessionHash],
    );
    return rows[0] ?? null;
  }
  app.use('/api', async (req, _res, next) => {
    const session = readCookie(req, cookieName);
    req.sessionHash = session ? tokenHash(session) : null;
    const cart = readCookie(req, cartCookieName);
    req.cartTokenHash = cart ? tokenHash(cart) : null;
    req.user = await sessionUser(req.sessionHash);
    next();
  });
  function supportGuestHash(req) {
    const token = readCookie(req, supportCookieName);
    return /^[0-9a-f]{64}$/.test(token ?? '') ? tokenHash(token) : null;
  }
  mountSupportChat(app, {
    db,
    sessionUser,
    guestHash: supportGuestHash,
    issueGuestCookie(res) {
      const token = randomBytes(32).toString('hex');
      res.cookie(supportCookieName, token, cookieOptions);
      return tokenHash(token);
    },
  });
  mountSupportAttachments(app, {
    db,
    principalFor: (req) => ({
      user: req.user,
      guestTokenHash: supportGuestHash(req),
    }),
    dir:
      supportAttachments.dir ??
      fileURLToPath(new URL('../data/support-attachments', import.meta.url)),
    maxBytes:
      supportAttachments.maxBytes ??
      (process.env.SUPPORT_ATTACHMENT_MAX_BYTES
        ? Number(process.env.SUPPORT_ATTACHMENT_MAX_BYTES)
        : undefined),
  });
  // The state is read in one REPEATABLE READ snapshot so all lists agree.
  const snapshot = (user) => db.tx((c) => view(c, user), { readOnly: true });
  const bumpRevision = () => db.query("SELECT nextval('state_revision')");
  const send = async (req, res, result = null) =>
    res.json({ data: result, state: await snapshot(req.user) });
  async function newSession(req, res, user) {
    if (req.sessionHash)
      await db.query('DELETE FROM sessions WHERE token_hash = $1', [
        req.sessionHash,
      ]);
    await db.query('DELETE FROM sessions WHERE expires_at <= now()');
    const token = randomBytes(32).toString('hex');
    await db.query(
      `INSERT INTO sessions (token_hash, user_id, expires_at)
       VALUES ($1, $2, now() + interval '8 hours')`,
      [tokenHash(token), user.id],
    );
    res.cookie(cookieName, token, { ...cookieOptions, maxAge: 8 * 3600000 });
    req.user = user;
  }
  // SCRUM-52: after a customer signs in or registers, the guest cart from
  // this browser is moved into their account cart and the guest cookie is
  // removed. Returns { cart: summary } for the response's `data`, or null.
  async function adoptGuestCart(req, res) {
    if (req.user?.role !== 'customer' || !req.cartTokenHash) return null;
    const summary = await db.tx((c) =>
      mergeGuestCart(c, req.cartTokenHash, req.user.id),
    );
    res.clearCookie(cartCookieName, cookieOptions);
    req.cartTokenHash = null;
    return { cart: summary };
  }
  const attempts = new Map();
  app.post('/api/auth/login', async (req, res) => {
    const now = Date.now();
    for (const [key, row] of attempts)
      if (row.until < now) attempts.delete(key);
    const key = req.ip;
    const attempt = attempts.get(key) || { count: 0, until: now + 60000 };
    if (attempt.count >= 15)
      fail(429, 'Too many login attempts. Try again in one minute.');
    attempt.count += 1;
    attempts.set(key, attempt);
    const email = text(req.body?.email, 'Email', 254).toLowerCase();
    const password = text(req.body?.password, 'Password', 128);
    const user = await findUser(db, 'email', email);
    if (!user || !passwordMatches(password, user.password_hash))
      fail(401, 'Email or password is incorrect.');
    attempts.delete(key);
    delete user.password_hash;
    await newSession(req, res, user);
    await send(req, res, await adoptGuestCart(req, res));
  });
  app.post('/api/auth/register', async (req, res) => {
    const body = req.body || {};
    const email = text(body.email, 'Email', 254).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      fail(400, 'Enter a valid email address.');
    const password = text(body.password, 'Password', 128);
    if (password.length < 8)
      fail(400, 'Password must contain at least 8 characters.');
    if (body.role && body.role !== 'customer')
      fail(403, 'Self-registration creates customer accounts only.');
    const name = text(body.name, 'Name');
    const taxId = taxIdText(body.taxId ?? '');
    const { rows } = await db.query(
      `INSERT INTO users (id, email, name, role, password_hash, tax_id)
       VALUES ($1, $2, $3, 'customer', $4, $5)
       ON CONFLICT (email) DO NOTHING
       RETURNING id, name, email, home_address, tax_id, role`,
      [`CU-${randomUUID()}`, email, name, passwordHash(password), taxId],
    );
    if (!rows.length) fail(409, 'This email is already registered.');
    await bumpRevision();
    await newSession(req, res, rows[0]);
    await send(req, res, await adoptGuestCart(req, res));
  });
  app.post('/api/auth/logout', async (req, res) => {
    if (req.sessionHash)
      await db.query('DELETE FROM sessions WHERE token_hash = $1', [
        req.sessionHash,
      ]);
    req.user = null;
    res.clearCookie(cookieName, cookieOptions);
    await send(req, res);
  });
  app.get('/api/state', (req, res) => send(req, res));
  app.get('/api/categories', async (_req, res) => {
    res.json({ data: await listCategories(db) });
  });
  app.get('/api/products', async (req, res) => {
    res.json({ data: await listProducts(db, req.query) });
  });
  app.get('/api/products/:id', async (req, res) => {
    res.json(await getProduct(db, req.params.id));
  });
  // Every state change: role check → one transaction → revision bump → snapshot.
  function mutation(path, role, fn, method = 'post') {
    app[method](path, async (req, res) => {
      role(req.user);
      const result = await db.tx((c) => fn(c, req));
      await bumpRevision();
      if (req.user) req.user = await findUser(db, 'id', req.user.id);
      if (req.user) delete req.user.password_hash;
      res.json({ data: result ?? null, state: await snapshot(req.user) });
    });
  }
  mutation(
    '/api/profile',
    (u) => {
      if (!u) fail(401, 'Sign in first.');
    },
    (c, req) => updateProfile(c, req.user, req.body),
    'patch',
  );
  mutation('/api/manager/products', manager, (c, r) =>
    saveProduct(c, r.body || {}),
  );
  mutation(
    '/api/manager/products/:id',
    manager,
    (c, r) => saveProduct(c, r.body || {}, r.params.id),
    'put',
  );
  mutation(
    '/api/manager/products/:id',
    manager,
    (c, r) => archiveProduct(c, r.params.id),
    'delete',
  );
  mutation(
    '/api/manager/products/:id/stock',
    manager,
    (c, r) => setStock(c, r.params.id, r.body?.stock, r.body?.expectedStock),
    'patch',
  );
  mutation(
    '/api/manager/seasonal-picks',
    manager,
    (c, r) => setSeasonalPicks(c, r.body?.productIds),
    'put',
  );
  mutation('/api/manager/looks', manager, (c, r) => createLook(c, r.body));
  mutation(
    '/api/manager/looks/:id',
    manager,
    (c, r) => updateLook(c, r.params.id, r.body),
    'put',
  );
  mutation(
    '/api/manager/looks/:id',
    manager,
    (c, r) => deleteLook(c, r.params.id),
    'delete',
  );
  mutation('/api/manager/categories', manager, (c, r) =>
    addCategory(c, r.body?.name),
  );
  mutation(
    '/api/manager/categories/:name',
    manager,
    (c, r) => removeCategory(c, r.params.name),
    'delete',
  );
  mutation(
    '/api/manager/orders/:id/status',
    manager,
    (c, r) => updateStatus(c, r.params.id, r.body?.status),
    'patch',
  );
  mutation(
    '/api/manager/reviews/:id',
    manager,
    (c, r) => moderateReview(c, r.params.id, r.body?.status),
    'patch',
  );
  // SCRUM-58: the mock bank decides before anything is saved. A declined card
  // is recorded in its own transaction and the request ends with 402, so the
  // order, stock and cart stay exactly as they were.
  app.post('/api/orders', async (req, _res, next) => {
    customer(req.user);
    const body = req.body || {};
    const card = readCard(body.payment);
    if (!card.approved) {
      const done = await db.query(
        'SELECT 1 FROM orders WHERE customer_id = $1 AND checkout_key = $2',
        [req.user.id, typeof body.key === 'string' ? body.key.trim() : ''],
      );
      // A checkout that already succeeded is answered by the handler below.
      if (!done.rowCount) {
        await db.tx((c) => recordDeclinedPayment(c, req.user, body, card.key));
        fail(402, 'The bank declined this card. No charge was made.');
      }
    }
    req.paymentKey = card.key;
    req.cardLast4 = card.last4;
    next();
  });
  // SCRUM-55: the order, the stock decrease and the cart update are one
  // transaction; if any step fails, none of them is saved.
  mutation('/api/orders', customer, async (c, r) => {
    const id = await placeOrder(c, r.user, r.body || {}, {
      paymentKey: r.paymentKey,
      cardLast4: r.cardLast4,
    });
    await removeOrderedItems(c, r.user.id, id);
    return id;
  });
  mutation('/api/orders/:id/cancel', customer, (c, r) =>
    cancelOrder(c, r.user, r.params.id),
  );
  mutation('/api/orders/:id/returns', customer, (c, r) =>
    requestReturn(c, r.user, r.params.id, r.body?.selected),
  );
  mutation('/api/reviews', customer, (c, r) =>
    submitReview(c, r.user, r.body || {}),
  );
  mutation(
    '/api/sales/products/:id/pricing',
    salesManager,
    (c, r) => setPricing(c, r.params.id, r.body || {}),
    'patch',
  );
  mutation('/api/sales/discounts', salesManager, (c, r) =>
    applyDiscount(c, r.user, r.body || {}),
  );
  mutation('/api/sales/returns/:id/:action', salesManager, (c, r) =>
    resolveReturn(c, r.user, r.params.id, r.params.action, r.body || {}),
  );
  app.get('/api/sales/workspace', async (req, res) => {
    salesManager(req.user);
    res.json(
      await db.tx((c) => salesWorkspace(c, req.query), { readOnly: true }),
    );
  });
  mutation(
    '/api/wishlist/items/:id',
    customer,
    (c, r) => saveWishlist(c, r.user, r.params.id, true),
    'put',
  );
  mutation(
    '/api/wishlist/items/:id',
    customer,
    (c, r) => saveWishlist(c, r.user, r.params.id, false),
    'delete',
  );
  mutation(
    '/api/notifications/:id/read',
    customer,
    (c, r) => readNotification(c, r.user, r.params.id),
    'patch',
  );
  // SCRUM-49: cart for guests (cookie) and signed-in customers (account).
  // Every endpoint returns the cart as { items, total }.
  const guestCartMaxAge = GUEST_CART_DAYS * 24 * 3600000;
  function keepGuestCookie(req, res, { create = false } = {}) {
    if (req.user) return;
    let token = readCookie(req, cartCookieName);
    if (!token) {
      if (!create) return;
      token = randomBytes(32).toString('hex');
      req.cartTokenHash = tokenHash(token);
    }
    // Sliding expiry: the cookie lives 30 days after the last change.
    res.cookie(cartCookieName, token, {
      ...cookieOptions,
      maxAge: guestCartMaxAge,
    });
  }
  function cartRoute(method, path, change, { createsCart = false } = {}) {
    app[method](path, async (req, res) => {
      cartOwner(req.user, null); // staff accounts are rejected before any cookie is set
      if (createsCart && !req.user && !req.cartTokenHash)
        await deleteExpiredGuestCarts(db);
      keepGuestCookie(req, res, { create: createsCart });
      const owner = cartOwner(req.user, req.cartTokenHash);
      res.json(
        await db.tx(async (c) => {
          await change(c, owner, req);
          return readCart(c, owner);
        }),
      );
    });
  }
  app.get('/api/cart', async (req, res) => {
    const owner = cartOwner(req.user, req.cartTokenHash);
    res.json(await db.tx((c) => readCart(c, owner), { readOnly: true }));
  });
  cartRoute(
    'put',
    '/api/cart/items/:id',
    (c, owner, req) => setCartItem(c, owner, req.params.id, req.body?.qty),
    { createsCart: true },
  );
  cartRoute('delete', '/api/cart/items/:id', (c, owner, req) =>
    removeCartItem(c, owner, req.params.id),
  );
  cartRoute('delete', '/api/cart', (c, owner) => clearCart(c, owner));
  // SCRUM-61: the same stored invoice as a PDF download, for the owning
  // customer or a manager (same rule as the JSON invoice below).
  app.get('/api/orders/:id/invoice.pdf', async (req, res) => {
    if (!req.user) fail(401, 'Sign in first.');
    const invoice = await db.tx(
      async (c) => {
        await orderFor(c, req.user, req.params.id);
        const snapshot = await loadInvoice(c, req.params.id);
        if (!snapshot) fail(404, 'Invoice not found.');
        return { id: req.params.id, ...snapshot };
      },
      { readOnly: true },
    );
    const pdf = await renderInvoicePdf(invoice);
    res
      .type('application/pdf')
      .set(
        'Content-Disposition',
        `attachment; filename="${invoice.invoiceNumber}.pdf"`,
      )
      .send(pdf);
  });
  app.get('/api/orders/:id/invoice', async (req, res) => {
    if (!req.user) fail(401, 'Sign in first.');
    res.json(
      await db.tx((c) => invoiceFor(c, req.user, req.params.id), {
        readOnly: true,
      }),
    );
  });
  // SCRUM-64: order history and the Product Manager's delivery list.
  // Read-only; status changes stay on PATCH /api/manager/orders/:id/status.
  const read = (fn) => async (req, res) =>
    res.json(await db.tx((c) => fn(c, req), { readOnly: true }));
  app.get(
    '/api/orders',
    read((c, req) => customerOrders(c, req.user, req.query)),
  );
  app.get(
    '/api/orders/:id',
    read((c, req) => orderDetail(c, req.user, req.params.id)),
  );
  app.get(
    '/api/manager/deliveries',
    read((c, req) => deliveryList(c, req.user, req.query)),
  );
  app.use((_req, res) => res.status(404).json({ error: 'Route not found.' }));
  app.use((error, _req, res, _next) => {
    if (res.headersSent) return _next(error);
    if (error.type === 'entity.parse.failed')
      return res.status(400).json({ error: 'Invalid JSON body.' });
    if (error.type === 'entity.too.large')
      return res.status(413).json({ error: 'Request body too large.' });
    if (!error.status && pgErrors[error.code])
      [error.status, error.message] = pgErrors[error.code];
    if (!error.status) console.error(error);
    res
      .status(error.status || 500)
      .json({ error: error.status ? error.message : 'Internal server error.' });
  });
  return app;
}
