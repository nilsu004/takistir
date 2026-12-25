# Cross-feature database guarantees (SCRUM-105)

Owner Mahmut, reviewer Ezgi, parent SCRUM-37. Requirements 17 and 18.
The PostgreSQL stack is established. This task adds financial finite-value
checks in migration 011 and documents the DB/service transaction boundaries
across the existing features, with regression tests for failure recovery.

## Constraint and transaction map

| Feature             | SQL guarantees                                                                             | Service / transaction guarantees                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| Accounts/profile    | Unique lowercase email, role enum, required password hash                                  | Session identity; no role/password overwrite through profile body                                                     |
| Cart/wishlist       | Owner/item keys, FKs, positive cart quantities, cart owner XOR                             | Customer/guest isolation, stock validation, guest merge in one transaction                                            |
| Checkout            | Unique customer/checkout key, positive quantities, nonnegative finite prices/costs, FKs    | Sorted product locks, stock recheck, exact paid snapshots, stock/order/payment/invoice/cart commit together           |
| Delivery            | Unique delivery ID, status enum, optional validated phone                                  | Order row lock, manager-only sequential status changes                                                                |
| Cancellation        | Positive stored quantities, nonnegative stock                                              | Owner Processing-only guard, order lock then sorted product locks, one restoration, imported stock exemption          |
| Return requests     | Unique order/request, selected-line PK/FKs, positive quantities, nonnegative finite amount | Owner Delivered-only, UTC 0–30-day window, purchased membership and quantity limit, atomic full selection             |
| Refunds             | Return PK/FK, nonnegative finite amount/cost, unique customer/event notice                 | Sales Manager receipt gate, return lock then sorted product updates, original-price refund/restock/notice commit once |
| Support attachments | Owner XOR, state CHECK, private digest metadata, FKs, retry/object uniqueness              | Trusted participant identity, exclusive claim, authorized reads/writes, locked closure/retry handling                 |

No cross-table rule is implied by a simple FK: a valid product ID alone does
not prove that it was purchased in the returned order. API callers must go
through the service guards; migrations and administrator SQL are trusted.
Queries use bound parameters. Credentials use salted hashes and opaque session
tokens are stored as hashes. See the linked dictionaries for deletion rules.

## Financial hardening

PostgreSQL NUMERIC treats NaN as greater than finite values, so `amount >= 0`
does not reject it. Migration 011 adds explicit `<> 'NaN'::numeric` checks to
order_items.unit_price, return_requests.amount and both refunds monetary
columns. Existing nonnegative checks stay in force. Zero remains valid, as do
explicit zero costs and free discounted products. NUMERIC(12,2) already rejects
out-of-range infinities. Products, invoice snapshots, payments and order costs
already have finite-value protections in their existing migrations.

Valid historical rows are not rewritten. An existing invalid row stops the
migration so the team can investigate its origin and correct it explicitly;
there is no fabricated zero-value replacement. Files 011/012 follow current
main's 001–010. The existing runner records each filename and takes an advisory
lock to serialize application starts. Coordinate future migration numbers
before merging other schema branches.

## Locks and retries

Checkout locks products ascending by internal ID. Cancellation locks its order
then products in that same order. Refund approval locks its return then updates
products ordered by ID. This avoids inconsistent ordering within multi-product
stock updates. All helpers receive a transaction client, never perform their
own commit, and propagate errors to `db.tx` for rollback.

Checkout keys, cart applied-order markers, return/order uniqueness, refund PKs,
notification event keys and attachment retry keys prevent repeated effects.
Support mutations lock one conversation before claims/files/closure. Database
constraints and row locks complement service validation; they do not substitute
for role guards or for real multi-session concurrency testing.

## Evidence and model index

- [Delivery (SCRUM-63)](delivery-model.md) — delivery-model.test.js
- [Profiles/wishlists (SCRUM-78)](profile-wishlist-model.md) — profile-wishlist-model.test.js
- [Cancellation (SCRUM-87)](cancellation-model.md) — cancellation-model.test.js
- [Returns (SCRUM-90)](return-request-model.md) — return-model.test.js
- [Refunds (SCRUM-93)](refund-storage.md) — refund-atomicity.test.js
- [Attachments (SCRUM-102)](support-attachment-storage.md) — support-storage.test.js
- Financial hardening — financial-constraints.test.js
- Permissions (SCRUM-106) — permissions.test.js calls every API route as a guest,
  two customers and each staff role. A new route needs a rule in its table.
- Mixed roles at once (SCRUM-106) — concurrent-roles.test.js runs purchases,
  cancellations, refunds, product edits, campaigns and chat claims together.

New tests use accessory fixtures and throwaway databases. They verify SQL
constraints and injected failure rollback, including failure after an earlier
product restock and after a refund ledger/stock write. Existing API, cart,
payment, invoice and sales tests remain regression coverage. No production DB,
live customer file or existing demo inventory is reset.

The local embedded PostgreSQL startup currently fails with `shmget: No space
left on device` due to the machine's shared memory limit. A temporary external
PostgreSQL 17.5 WASM/PGlite fixture can validate migrations, resulting rows and
rollback, but serializes connections and cannot prove native lock scheduling
or TCP reconnection. The unmodified native suite remains required for final
team acceptance. `.github/workflows/database-check.yml` runs that complete
`npm run check` against an isolated native PostgreSQL 17 service on pull requests
to main and on main pushes, including the TCP reconnect test. It uses a
throwaway test database credential, read-only repository permissions and no
production secrets. The workflow must pass before claiming native validation.
The work remains reviewable through a PR before Jira Done.
