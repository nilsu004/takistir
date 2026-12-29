# Backend

The Express API connects the storefront and Product Manager workspace to **PostgreSQL 17**. Run Node.js 24+ and `npm run dev` from the repository root. Vite proxies `/api` to `http://127.0.0.1:3001`.

## Database

The API always uses PostgreSQL. It picks the server like this:

| Situation                 | Database used                                                                                                                   |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL` is set     | That server, for example the team Docker database: `postgres://takistir:takistir@127.0.0.1:5432/takistir`                       |
| `DATABASE_URL` is not set | A private PostgreSQL 17 started by the `embedded-postgres` dev dependency, stored in `backend/data/postgres` (no Docker needed) |
| `NODE_ENV=production`     | `DATABASE_URL` is required; demo accounts are never created                                                                     |

Set `DATABASE_URL` in `backend/.env` (see `.env.example`) or the shell. `LOCAL_PG_DIR` changes the embedded data folder. The built-in server and every database it creates use UTF8 (the startup log warns if a database is not UTF8; a `backend/data/postgres` folder created before this fix is SQL_ASCII and should be deleted once). To start again from demo data, stop the API and delete `backend/data/postgres` (or empty the Docker database). The data folder is ignored by Git.

On startup the API:

1. Applies every `db/migrations/NNN_*.sql` file that is not yet recorded in `schema_migrations`, in file-name order. A database where `001` was already applied by hand with `psql` is detected and adopted.
2. Outside production, loads the demo catalogue and orders into an empty database, and adds missing local test accounts without resetting existing data (`src/seed.js`).

| Role            | Email                  | Password        |
| --------------- | ---------------------- | --------------- |
| Customer        | deniz@example.com      | CustomerDemo!24 |
| Product Manager | manager@takistir.local | ManagerDemo!24  |
| Sales Manager   | sales@takistir.local   | SalesDemo!24    |
| Support Agent   | support@takistir.local | SupportDemo!24  |

The [account model and merge rules](../docs/customer-roles-and-cart-merge.md)
describe SCRUM-51, including the four local test roles and existing database
backfill. Enter the Sales Manager/Support Agent credentials in the login form.
The [Sales Manager workspace](../docs/sales-manager.md) supports sales operations.

Use **My account → Local test accounts** or enter these credentials. Use an incognito window or a different browser profile to run both roles simultaneously; ordinary tabs share cookies.

### Schema

Mock payment records and the SCRUM-58 storage contract are documented in
[mock-payment-storage.md](../docs/mock-payment-storage.md). The payment request,
test cards and responses are in [mock-payment-handling.md](../docs/mock-payment-handling.md).

Invoice snapshots and the SCRUM-61 email worker storage contract are documented in
[invoice-storage.md](../docs/invoice-storage.md). The invoice PDF and email
(SCRUM-61) are described in [invoice-pdf-email.md](../docs/invoice-pdf-email.md).

`001` (Mahmut) creates `categories` and `products` and is unchanged. `003` adds the store fields the API needs: a public product `code` (such as `TK-001`; the integer `id` stays the internal key), image, material, collection, popularity, imported rating, an `archived` flag, case-insensitive unique category names, and a nullable `price` because sales managers set prices (requirement 11). Rows inserted without these columns get defaults, so plain catalogue seeds keep working. `004` adds `users`, `sessions`, `orders`, `order_items`, `return_requests`, `return_request_items` and `reviews`. Order items copy the product name, image and paid unit price at purchase time. Number `002` is left for the search-index migration on `SCRUM-45-search-queries`.

Deleting a product or category archives it, because past orders still reference them. Re-adding an archived category name restores it.

`010` adds the optional `orders.delivery_phone` field for the number provided at checkout. It is stored on the order and returned as `deliveryPhone` in order data visible to the owning customer and Product Manager. Orders placed without a phone number omit the field.

Order history and the delivery list (SCRUM-64) are read-only endpoints: `GET /api/orders` (the customer's own orders), `GET /api/orders/:id` (owning customer or a manager) and `GET /api/manager/deliveries` (Product Manager). See [order-history-api.md](../docs/order-history-api.md).

Migration 010 follows payment/invoice migrations 008–009 from PR #19. Review and
merge PR #19 before the delivery-phone PR #17.

## API

All state-changing requests require JSON and `X-Takistir-Request: 1`. Same-origin browser requests go through Vite; no cross-origin CORS access is enabled. Local frontend origins on ports 5173 and 5174 are accepted. Sessions use random opaque HttpOnly/SameSite=Strict cookies, SHA-256 token hashes in the `sessions` table, an eight-hour expiry and server-side logout invalidation. Passwords use salted scrypt hashes. The server assigns roles; self-registration can create only customers.

| Method       | Endpoint                                                    | Access                                                                                                              |
| ------------ | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| GET          | `/api/health`                                               | Public                                                                                                              |
| GET          | `/api/state`                                                | Public catalog; private fields scoped to the current session                                                        |
| POST         | `/api/auth/login`, `/api/auth/register`, `/api/auth/logout` | Session operations                                                                                                  |
| PATCH        | `/api/profile`                                              | Signed-in account; name/email/address/tax ID                                                                        |
| POST         | `/api/manager/products`                                     | Product Manager                                                                                                     |
| PUT / DELETE | `/api/manager/products/:id`                                 | Product Manager                                                                                                     |
| PATCH        | `/api/manager/products/:id/stock`                           | Product Manager                                                                                                     |
| POST         | `/api/manager/categories`                                   | Product Manager                                                                                                     |
| DELETE       | `/api/manager/categories/:name`                             | Product Manager                                                                                                     |
| POST         | `/api/manager/looks`                                        | Product Manager                                                                                                     |
| PUT / DELETE | `/api/manager/looks/:id`                                    | Product Manager                                                                                                     |
| PATCH        | `/api/manager/orders/:id/status`                            | Product Manager                                                                                                     |
| PATCH        | `/api/manager/reviews/:id`                                  | Product Manager                                                                                                     |
| POST         | `/api/orders`                                               | Customer; card checked by the mock bank, then stock-checked checkout ([SCRUM-58](../docs/mock-payment-handling.md)) |
| POST         | `/api/orders/:id/cancel`, `/api/orders/:id/returns`         | Owning customer                                                                                                     |
| POST         | `/api/reviews`                                              | Customer with a delivered purchase                                                                                  |
| GET          | `/api/orders/:id/invoice`                                   | Owning customer or Product Manager                                                                                  |
| GET          | `/api/cart`                                                 | Guest (cookie) or customer; `{ items, total }`                                                                      |
| PUT          | `/api/cart/items/:id`                                       | Guest or customer; body `{ qty }`; adds or sets quantity                                                            |
| DELETE       | `/api/cart/items/:id`, `/api/cart`                          | Guest or customer; removes one product / empties the cart                                                           |

Mutations return `{ data, state }`; the state has a revision and is filtered by role/ownership. No password hashes, session tokens, other customers' orders or unapproved reviews are exposed to public clients. Catalog and order views refresh every three seconds and on window focus. A disconnected UI displays an API error instead of silently switching to independent demo data.

Every change runs in one PostgreSQL transaction (`src/db.js`, `tx`); if any step fails, nothing is saved. Checkout locks the purchased product rows with `SELECT … FOR UPDATE` in id order, so competing buyers cannot oversell and two carts with the same items in a different order cannot deadlock. A `CHECK` constraint also keeps stock non-negative. A checkout key prevents retrying the same purchase from decrementing stock twice. Prices come from the server; client price fields cannot change order totals. Product Manager cannot set price or discount fields. New products await Sales Manager pricing and cannot be purchased yet. Removal archives products, preserving purchase-time order/invoice names, images and paid prices.

## Public catalog

- `GET /api/categories` returns `{ data: [categoryName, ...] }`.
- `GET /api/products` returns `{ data: [product, ...] }`. Optional parameters are `category` (exact category name), `q` (text in the name or description; hyphens, apostrophes and spaces are treated alike, so `gold plated`, `gold-plated` and `goldplated` find the same products), and `sort` (`price-asc`, `price-desc`, or `popularity`). Sold-out products remain searchable with `available: false`.
- `GET /api/products/:id` returns a product directly, including its current stock and availability. It returns 400 for malformed codes and 404 for missing or archived products.

## Cart (SCRUM-49)

The [cart data model and database acceptance checks](../docs/cart-schema.md)
document the SCRUM-48 schema used by this API.

Guests and signed-in customers each have one cart; staff accounts have none (403). Every cart endpoint returns:

```json
{
  "items": [
    {
      "id": "TK-001",
      "name": "Luna Pearl Necklace",
      "image": "necklace-card.svg",
      "price": 1250,
      "qty": 2,
      "stock": 12,
      "available": true
    }
  ],
  "total": 2500
}
```

- Prices, stock and the total come from the database. A price sent by the client is ignored. The total counts only `available` items and is calculated in cents.
- `PUT` checks the product: unknown or removed → 404; not priced yet, out of stock or quantity above stock → 409; quantity not a whole number ≥ 1 → 400. At most 100 different products per cart.
- The cart does not reserve stock; checkout checks stock again. An item that sells out, is removed or loses its price after being added stays in the cart with `available: false`.
- Guests are identified by the `takistir_cart` cookie (random token, HttpOnly, SameSite=Strict, stored only as a SHA-256 hash). It is created on the first `PUT` only; reading the cart sets no cookie. Guest carts expire 30 days after the last change and are deleted when new guest carts are created.
- Customer carts belong to the account, so they follow the customer across sessions and devices.
- **Signing in or registering keeps the guest cart (SCRUM-52).** The guest cart from that browser is moved into the account cart and the guest cookie is removed. A product in both carts gets the sum of the quantities, capped at the current stock when it can be bought. Sold-out, removed or unpriced products are moved too and shown with `available: false`, so nothing is silently lost. The login/register response reports this in `data.cart`, for example `{ "merged": 2, "adjusted": [{ "id": "TK-003", "requested": 9, "qty": 6 }], "skipped": [] }` (`skipped`: products over the 100-line limit); `data` is `null` when there was no guest cart. Failed sign-ins and staff accounts leave the guest cart untouched. After signing out, the browser starts with an empty guest cart.
- **Placing an order updates the cart (SCRUM-55).** In the same transaction as the order and stock decrease, ordered products are removed from the customer's cart (a larger cart quantity is reduced by the ordered amount; other products stay). If the order fails, the cart is unchanged. A retried checkout that returns an existing order does not touch the cart again, so items added afterwards are kept. The frontend's separate `DELETE /api/cart` after checkout is no longer needed but is harmless.
- Tables: `carts` (exactly one of `customer_id` / `guest_token_hash`) and `cart_items` (one row per product, quantity > 0) in `db/migrations/005_create_carts.sql`, following the SCRUM-48 schema agreed with Mahmut.

## Comment moderation (SCRUM-70)

Product Managers read the pending comments from `GET /api/state` and submit
`PATCH /api/manager/reviews/:id` with `{ "status": "Approved" }` or
`{ "status": "Rejected" }`. The response contains the updated role-filtered state.
Guests receive 401 and other roles receive 403 when attempting moderation.
Invalid decisions return 400, unknown review IDs return 404, and an already
moderated review returns 409. Concurrent decisions lock the review row, so only
one decision succeeds. Rating-only submissions are already approved and have
no comment to moderate.

Pending and rejected comment text stays visible to its author and Product
Managers. Other customers and guests receive approved comments only. All
submitted stars contribute to the public rating immediately, so approving or
rejecting a comment preserves the rating count and average.

## Checks and limits

Database ownership, data dictionaries and transaction contracts for delivery,
profiles/wishlists, cancellation, returns/refunds and support files are indexed
in [the database integrity guide](../docs/database-integrity.md). Migrations
011/012 add finite order/refund amount checks and support conversation/file
metadata. The support storage helpers are an internal contract for SCRUM-103;
secure file transport and live chat still need their own API/client integration.

`npm test` runs the HTTP integration, PostgreSQL and shared rule tests; `npm run check` also builds the frontend and checks formatting. Each test gets its own new database on a throwaway embedded PostgreSQL server. Set `TEST_DATABASE_URL` (for example `postgres://takistir:takistir@127.0.0.1:5432/postgres`) to use another server instead; test databases are created and dropped there, so never point it at real data.

The Sales Manager demo workspace is implemented; see [its API/accounting guide](../docs/sales-manager.md). Support Agent workflows, real payments/refunds, delivery-provider calls, password recovery, email verification, production account provisioning and checkout from the server cart (SCRUM-55) remain separate. The frontend still keeps its own cart until the cart page uses this API (SCRUM-50). Return receipt/approval records a demo refund, stock restoration and customer notification atomically. Signed-in customer wishlists are persisted; guest wishlists remain browser-local. Account tax IDs still use demo placeholders.

Star ratings publish immediately, independently of comment moderation. Each product in `/api/state` includes `publishedRating: { count, rating }`, computed from historical seed aggregates plus all submitted ratings. Pending/rejected comment text and customer IDs remain private to the author and Product Manager; public clients receive the aggregate and approved comments only. Approval/rejection does not change the star average. The original historical rating aggregates are seeded demo values.

Sales migration `006` preserves paid price/cost snapshots and adds pricing/discounts, refund audit and private customer notifications. Browser invoice printing supports Save as PDF. See [Sales Manager](../docs/sales-manager.md) for period accounting and API contracts.
