# Cancellation and stock consistency (SCRUM-87)

Owner Mahmut, reviewer Ezgi, parent SCRUM-31. Requirements 14 and 18.
Tables already exist in migration 004. This change makes cancellation acquire
product row locks in ascending product ID order, matching checkout and refunds.

```mermaid
erDiagram
    users ||--o{ orders : owns
    orders ||--|{ order_items : restores
    products ||--o{ order_items : referenced_by
```

| Field                             | Type                      | Cancellation rule                                 |
| --------------------------------- | ------------------------- | ------------------------------------------------- |
| orders.id / customer_id           | VARCHAR(40) / VARCHAR(60) | PK / required owner FK                            |
| orders.status                     | VARCHAR(20)               | Only Processing can become Cancelled              |
| orders.inventory_reserved         | BOOLEAN, true             | Restore stock only if checkout reserved it        |
| order_items.order_id / product_id | VARCHAR(40) / INTEGER     | Composite PK prevents duplicate restoration lines |
| order_items.quantity              | INTEGER                   | Positive purchased quantity, not a caller value   |
| products.stock_quantity           | INTEGER                   | Required and nonnegative                          |

`POST /api/orders/:id/cancel` requires a customer. In `db.tx`, `cancelOrder`
locks the owner's order (`FOR UPDATE`), checks Processing, marks it Cancelled,
locks its products ordered by ID and adds each stored purchased quantity.
The order lock makes a second cancellation wait and then fail with 409.
An unrelated owner gets 404. Staff cannot invoke the customer endpoint.
In transit/Delivered orders cannot cancel; returns are a separate workflow.

Imported demo orders have `inventory_reserved=false` because their quantities
were not removed from today's seed inventory. Cancelling those changes only
status. Existing order items, payment records and invoices remain available for
audit. Cancellation is a demo operation and does not call a payment provider.

Example lock query, after the order lock and eligibility check:

```sql
SELECT p.id, i.quantity FROM products p
JOIN order_items i ON i.product_id = p.id
WHERE i.order_id = $1 ORDER BY p.id FOR UPDATE OF p;
```

`backend/test/cancellation-model.test.js` purchases TK-001 and TK-002 in opposite
line orders and cancels concurrently, checks repeat protection, verifies that
a failure on the second product rolls back the first restock and status, and
checks shipped/imported orders and a simultaneous shipment/cancellation race.
Run these tests on native PostgreSQL
to validate actual multi-session lock scheduling; a serialized WASM fixture
only validates resulting data and rollback behavior.
