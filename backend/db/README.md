# Product and category database (SCRUM-42)

The migrations target **PostgreSQL 17**, matching the Docker Compose configuration on
`SCRUM-39-database-setup`. The API applies them automatically on startup
(`backend/src/db.js`), recording each file in `schema_migrations`; see the
[backend README](../README.md#database). Manual application below remains possible. SQL files can be applied with `psql` or
through the database container after that setup branch is integrated.

## Apply

From the repository root, against an empty local development database:

```sh
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f backend/db/migrations/001_create_categories_and_products.sql
```

`DATABASE_URL` must be exported in the shell. The backend's `.env` file is not
automatically read by `psql`. Use the connection settings from the database setup.
Apply the file once. It runs in a transaction and deliberately fails if the tables
already exist rather than silently accepting a different schema. There is no
migration history runner yet; future schema changes need new numbered migrations.

With Ceylin's Compose setup available and the `db` service running, the equivalent is:

```sh
docker compose exec -T db psql -U takistir -d takistir -v ON_ERROR_STOP=1 < backend/db/migrations/001_create_categories_and_products.sql
```

## Seed data

Mahmut owns `migrations/`; Ceylin owns `seeds/` (SCRUM-39). Create tables first,
then seed categories before products. Insert categories with `RETURNING id` and
use those IDs for products. Omit identity IDs when possible. Explicit seed IDs do
not advance PostgreSQL identity sequences and require separate sequence handling.

Use exactly these column names:

```text
categories(id, name)
products(id, category_id, name, model, serial_number, description,
         stock_quantity, price, cost, warranty_status, distributor)
```

The seed branch currently contains an empty `001_products_seed.sql`; this change
does not invent or overwrite Ceylin's data. See the data dictionary and example
seed contract in [the schema document](../../docs/product-category-schema.md).

## Verify

Use a disposable test database. Apply the migration there, then run:

```sh
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f backend/db/tests/001_product_category_constraints.sql
```

For the Compose database, replace the migration path in the Compose command above
with `backend/db/tests/001_product_category_constraints.sql`.

The test rejects duplicate serial numbers, invalid categories, missing required
values, blank names/serials, negative stock/prices/costs and numeric NaN values.
It also verifies zero stock/price, default stock, exact decimals, nullable/zero/
explicit cost, leading zeros in serial numbers, category deletion protection and
multiple products per category. Test rows are rolled back; identity sequences may
still advance, so do not run this on production data.

## Cost reporting

`cost` has no default value. For a current catalogue preview:

```sql
SELECT id, price, cost,
       ROUND(COALESCE(cost, price * 0.50), 2) AS effective_cost
FROM products;
```

Financial reports must use the relevant sale-time price when applying the 50%
fallback, rather than a later catalogue price. Order price/cost snapshots belong
to the order schema, outside SCRUM-42. An explicit zero cost stays zero.

## Consistency checks (SCRUM-72)

`checks/consistency.sql` is a read-only query that lists data problems the
table constraints cannot catch on their own: active products in deleted
categories, orders without items or placed by staff, returns for undelivered
orders or for more units than were bought, approved returns without a refund
(or refunds without an approved return), refunds that differ from the price
paid, reviews without a delivered purchase, prices that do not match the
discount percentage, and discounts on products without a list price.
An empty result means the data is consistent. Run it before a demo or after
changing data by hand:

```sh
docker compose exec -T db psql -U takistir -d takistir < backend/db/checks/consistency.sql
```

`backend/test/consistency.test.js` runs the same file on a fresh seeded
database, after a full buy → cancel → deliver → return → review flow (checking
that stock equals seed stock − sold + cancelled + approved returns), and once
per check with a deliberately broken row. It also checks that migration files
are numbered 001, 002, … without duplicates.

## Sales report queries and cost data (SCRUM-84)

Files in `queries/` (each one is a single query; `$1` = start date, `$2` = end date, both included):

| File                     | What it returns                                                                 |
| ------------------------ | ------------------------------------------------------------------------------- |
| `sales_invoices.sql`     | Invoices in the date range, newest first (cancelled orders are still listed).   |
| `sales_daily_profit.sql` | Gross, cost, refunds, returned cost and profit per day, for the chart.          |
| `product_costs.sql`      | Each product's entered cost and the cost a new sale would save (no parameters). |

Rules (the same as `salesWorkspace()` in `backend/src/sales.js`):

1. Sales use the price and cost saved on the order, never today's values.
2. An empty product cost means 50% of the sale price. An entered `0` stays `0`.
3. Cancelled orders are not counted.
4. A refund counts on the day it was approved (UTC) and its cost comes back:
   `profit = gross - refunds - cost + returned_cost`.

Demo costs live in `backend/src/seed-costs.js` (backend only, so customers never
receive them). Only the development seed uses them; there is no migration, so
existing products are never changed. To get them in an older local database,
reset it. TK-021..TK-023 have no cost on purpose to show the 50% rule.
`backend/test/sales-report-query.test.js` runs these files and checks them
against the Sales Manager report.
