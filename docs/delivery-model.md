# Delivery data and status rules (SCRUM-63)

Owner Mahmut, reviewer Ezgi, parent SCRUM-23. Requirements 3 and 12.
The existing PostgreSQL model in migrations 004 and 010 is reused. Ezgi's
order API already stores delivery snapshots and enforces transitions; this task
documents the DB contract and adds direct database acceptance coverage.

```mermaid
erDiagram
    users ||--o{ orders : owns
    orders ||--|{ order_items : contains
    products ||--o{ order_items : identifies
```

| Delivery field    | Stored source / type                          | Constraint or meaning                                |
| ----------------- | --------------------------------------------- | ---------------------------------------------------- |
| Order ID          | orders.id VARCHAR(40)                         | PK, stable history identifier                        |
| Delivery ID       | orders.delivery_id VARCHAR(50)                | Required, unique                                     |
| Customer ID       | orders.customer_id VARCHAR(60)                | Required FK, deletion restricted                     |
| Product ID        | order_items.product_id INTEGER                | FK to products.id, PK with order_id                  |
| Storefront code   | products.code                                 | External product identifier such as TK-001           |
| Quantity          | order_items.quantity INTEGER                  | Required, positive                                   |
| Unit price        | order_items.unit_price NUMERIC(12,2)          | Paid snapshot, nonnegative, finite after 011         |
| Total price       | sum(quantity * unit_price)                    | Derived from paid lines, never current product price |
| Address           | orders.delivery_address VARCHAR(600)          | Required recipient snapshot                          |
| Phone             | orders.delivery_phone VARCHAR(40)             | Optional, nonblank when present                      |
| Status            | orders.status VARCHAR(20)                     | Processing, In transit, Delivered, Cancelled         |
| Completion        | status = 'Delivered'                          | Derived flag; cancellation remains distinguishable   |
| Date / tracking   | order_date DATE / tracking_number VARCHAR(60) | UTC purchase date / optional provider reference      |
| Stock reservation | inventory_reserved BOOLEAN                    | False for imported seed history only                 |

Use `view(c, user)` for the existing authenticated API projection. Customers
receive their own orders; Product/Sales Managers receive operational history.
`updateStatus` locks the order and allows only Processing → In transit →
Delivered. It rejects repeats, backwards steps, skipped steps and changes to
Cancelled orders with 409. Cancellation has its own customer-only operation.
The SQL enum check rejects unknown states, but allowed transitions and role
checks belong to the service/API, not to arbitrary SQL writers.

Example parameterized DB projection for one customer's delivery lines:

```sql
SELECT o.delivery_id, o.customer_id, i.product_id, p.code,
       i.quantity, i.unit_price * i.quantity AS line_total,
       sum(i.unit_price * i.quantity) OVER (PARTITION BY o.id) AS order_total,
       o.delivery_address, o.delivery_phone, o.status,
       o.status = 'Delivered' AS completed
FROM orders o JOIN order_items i ON i.order_id = o.id
JOIN products p ON p.id = i.product_id
WHERE o.customer_id = $1
ORDER BY o.seq DESC, i.position;
```

`$1` must be the authenticated customer ID. Staff queries require the existing
manager guard; a client-supplied customer ID is not authorization.
The accessory fixture buys two TK-001 pieces at 1,250 TRY each and verifies
the stored 2,500 TRY total survives a later catalogue price change.

Acceptance evidence is in `backend/test/delivery-model.test.js`: required
delivery fields, owner isolation, sequential states, immutable paid totals,
unique delivery IDs and invalid-state SQL rejection. Existing API delivery and
phone tests continue to cover role gates and address validation.
