import { products, initialOrders } from '../../shared/seed.js';
import { initialCategories } from '../../shared/catalog-rules.js';
import { passwordHash } from './passwords.js';
import { storeInvoice } from './invoices.js';
import { setSeasonalPicks } from './service.js';
import { seedCosts } from './seed-costs.js';

// Local development/test accounts. Never seeded in production.
export const demoAccounts = [
  {
    id: 'CU-001',
    name: 'Deniz Yılmaz',
    email: 'deniz@example.com',
    home: 'İstanbul',
    taxId: 'DEMO-001',
    role: 'customer',
    password: 'CustomerDemo!24',
  },
  {
    id: 'PM-001',
    name: 'Product Manager',
    email: 'manager@takistir.local',
    home: '',
    taxId: '',
    role: 'product-manager',
    password: 'ManagerDemo!24',
  },
  {
    id: 'SM-001',
    name: 'Sales Manager',
    email: 'sales@takistir.local',
    home: '',
    taxId: '',
    role: 'sales-manager',
    password: 'SalesDemo!24',
  },
  {
    id: 'SA-001',
    name: 'Support Agent',
    email: 'support@takistir.local',
    home: '',
    taxId: '',
    role: 'support-agent',
    password: 'SupportDemo!24',
  },
];

// The date (YYYY-MM-DD, UTC like checkout) this many days before today.
export function dateDaysAgo(days) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

// Backfill missing local test roles without resetting any existing account.
// Conflicting IDs or emails are left alone; never turn an existing user into staff.
async function seedDemoAccounts(c) {
  for (const u of demoAccounts) {
    const existing = await c.query(
      'SELECT 1 FROM users WHERE id = $1 OR email = $2',
      [u.id, u.email],
    );
    if (existing.rowCount) continue;
    await c.query(
      `INSERT INTO users (id, name, email, home_address, tax_id, role, password_hash)
       VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
      [
        u.id,
        u.name,
        u.email,
        u.home,
        u.taxId,
        u.role,
        passwordHash(u.password),
      ],
    );
  }
}

// Earlier seeds stored each product's popularity as its seeded rating count
// (SCRUM-136). Upgrade only rows that still hold exactly that imported value
// for an imported demo product; edited counts and submitted reviews are left alone.
async function upgradeSeedRatingCounts(c) {
  for (const p of products)
    await c.query(
      `UPDATE products SET seed_rating_count = $2
       WHERE code = $1 AND seed_rating_count = $3 AND seed_rating = $4
         AND seed_rating_count <> $2`,
      [p.id, p.ratingCount, p.popularity, p.rating],
    );
}

/**
 * Loads the storefront demo catalogue, accounts, orders and reviews into an
 * empty database (the same data the former SQLite adapter created).
 * Existing databases only get missing local demo accounts and the imported
 * rating-count upgrade; their other catalogue and account values are preserved. Returns true only when the catalogue is seeded.
 */
export async function seedDemoData(db) {
  return db.tx(async (c) => {
    await c.query('LOCK TABLE users IN EXCLUSIVE MODE');
    const populated =
      (await c.query('SELECT 1 FROM users LIMIT 1')).rowCount > 0;
    await seedDemoAccounts(c);
    if (populated) {
      await upgradeSeedRatingCounts(c);
      return false;
    }

    const categoryIds = new Map();
    for (const name of initialCategories) {
      const { rows } = await c.query(
        `INSERT INTO categories (name) VALUES ($1)
         ON CONFLICT ((lower(btrim(name)))) DO UPDATE SET archived = FALSE
         RETURNING id`,
        [name],
      );
      categoryIds.set(name, rows[0].id);
    }

    const productIds = new Map();
    for (const p of products) {
      const { rows } = await c.query(
        `INSERT INTO products (code, category_id, name, model, serial_number,
           description, stock_quantity, price, warranty_status, distributor,
           material, image, detail_image, collection, popularity, list_price,
           seed_rating, seed_rating_count, cost)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
         RETURNING id`,
        [
          p.id,
          categoryIds.get(p.category),
          p.name,
          p.model,
          p.serial,
          p.description,
          p.stock,
          p.price,
          p.warranty ?? '2 years',
          p.distributor ?? 'Takıştır',
          p.material,
          p.image,
          p.detailImage ?? null,
          p.collection,
          p.popularity,
          p.price,
          p.rating,
          p.ratingCount,
          seedCosts[p.id] ?? null, // SCRUM-84: null = 50% rule
        ],
      );
      productIds.set(p.id, rows[0].id);
    }
    await setSeasonalPicks(c, ['TK-001', 'TK-002', 'TK-004']);

    // Inserted oldest-first so the history (newest first) keeps the seed order.
    for (const o of [...initialOrders].reverse()) {
      await c.query(
        `INSERT INTO orders (id, customer_id, delivery_id, order_date, status,
           delivery_address, tracking_number, inventory_reserved)
         VALUES ($1, 'CU-001', $2, $3, $4, $5, $6, FALSE)`,
        [
          o.id,
          `DL-${o.id}`,
          dateDaysAgo(o.daysAgo),
          o.status,
          'Deniz Yılmaz · Örnek Mah. Demo Sok. No: 12, Kadıköy, İstanbul 34710',
          o.tracking ?? null,
        ],
      );
      for (const [position, item] of o.items.entries()) {
        const p = products.find((p) => p.id === item.id);
        await c.query(
          `INSERT INTO order_items (order_id, product_id, position, product_name,
             product_image, quantity, unit_price, unit_cost)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [
            o.id,
            productIds.get(item.id),
            position,
            p.name,
            p.image,
            item.qty,
            item.price,
            // Sale-time cost snapshot. null lets the database use 50% of the price.
            seedCosts[item.id] ?? null,
          ],
        );
      }
    }

    const reviews = [
      [
        'RV-PUBLISHED',
        'TK-001',
        null,
        'A',
        5,
        'Elegant and suitable for everyday wear.',
        'Approved',
      ],
      [
        'RV-DEMO',
        'TK-002',
        'CU-001',
        'Deniz Yılmaz',
        5,
        'Lovely pearl detail and comfortable to wear.',
        'Pending',
      ],
    ];
    for (const [
      id,
      code,
      customerId,
      author,
      rating,
      comment,
      status,
    ] of reviews)
      await c.query(
        `INSERT INTO reviews (id, product_id, customer_id, author_name, rating, comment, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [id, productIds.get(code), customerId, author, rating, comment, status],
      );
    // Older upgrade fixtures can seed before the invoice migration is applied.
    if (
      (await c.query("SELECT to_regclass('public.invoices') AS table_name"))
        .rows[0].table_name
    )
      for (const order of initialOrders)
        await storeInvoice(c, order.id, { queueEmail: false });
    return true;
  });
}
