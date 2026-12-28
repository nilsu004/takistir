import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { createDb, migrate } from './db.js';
import { seedDemoData } from './seed.js';
import { startLocalPostgres } from './local-postgres.js';
import { mailerFromEnv } from './mailer.js';
import { startInvoiceEmailWorker } from './invoice-email.js';
import { startRefundEmailWorker } from './refund-email.js';
import { startDiscountEmailWorker } from './discount-email.js';

const port = Number(process.env.PORT ?? 3001);
const host = process.env.HOST ?? '127.0.0.1';
const production = process.env.NODE_ENV === 'production';

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be an integer between 1 and 65535');
}

let connectionString = process.env.DATABASE_URL;
let localPostgres = null;
if (!connectionString) {
  if (production)
    throw new Error('DATABASE_URL is required when NODE_ENV=production.');
  // Development without Docker: a private PostgreSQL kept in backend/data/
  // (or LOCAL_PG_DIR). Delete that folder to start again from demo data.
  const persistentDir = process.env.LOCAL_PG_DIR
    ? resolve(process.env.LOCAL_PG_DIR)
    : fileURLToPath(new URL('../data/postgres', import.meta.url));
  localPostgres = await startLocalPostgres({ persistentDir });
  connectionString = localPostgres.url('takistir');
  console.log(
    `DATABASE_URL not set: using local PostgreSQL in ${persistentDir}`,
  );
}

const db = createDb(connectionString);
const { rows: encoding } = await db.query(
  'SELECT pg_encoding_to_char(encoding) AS enc FROM pg_database WHERE datname = current_database()',
);
if (encoding[0].enc !== 'UTF8')
  console.warn(
    `Warning: database encoding is ${encoding[0].enc}, not UTF8. Text limits count bytes and Turkish characters may break. ` +
      (localPostgres
        ? 'Stop the API, delete backend/data/postgres and start again to recreate it as UTF8.'
        : "Create the database with ENCODING 'UTF8'."),
  );
const applied = await migrate(db);
if (applied.length) console.log(`Applied migrations: ${applied.join(', ')}`);
// Demo accounts have publicly known passwords, so they are never created in
// production.
if (!production && (await seedDemoData(db)))
  console.log('Seeded demo catalogue, orders and test accounts.');

// SCRUM-61: invoice emails. With SMTP_* settings in backend/.env they are sent;
// otherwise they are saved as .eml files in backend/data/outbox.
const mailer = mailerFromEnv(process.env, {
  outboxDir: fileURLToPath(new URL('../data/outbox', import.meta.url)),
});
console.log(`Invoice emails: ${mailer.describe}`);
const invoiceEmails = startInvoiceEmailWorker(db, mailer);
invoiceEmails.kick();
// SCRUM-94: refund approval emails use the same mail settings.
const refundEmails = startRefundEmailWorker(db, mailer);
refundEmails.kick();
// Wishlist discount emails use them too.
const discountEmails = startDiscountEmailWorker(db, mailer);
discountEmails.kick();

const server = createApp({
  db,
  invoiceEmails,
  refundEmails,
  discountEmails,
}).listen(port, host);

server.on('listening', () => {
  console.log(`Takistir API listening at http://${host}:${port}`);
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(
      `Unable to start API: port ${port} on ${host} is already in use. Stop the existing server before running npm run dev again.`,
    );
  } else {
    console.error(`Unable to start API: ${error.message}`);
  }
  process.exit(1);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    invoiceEmails.stop();
    server.close(async () => {
      await db.close();
      await localPostgres?.stop();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 5000).unref();
  });
}
