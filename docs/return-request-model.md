# Return request and item models (SCRUM-90)

Owner Mahmut, reviewer Ezgi, parent SCRUM-32. Requirement 16.
Reuse migrations 004/006. Migration 011 also rejects nonfinite return amounts.

```mermaid
erDiagram
    orders ||--o| return_requests : permits_once
    return_requests ||--|{ return_request_items : selects
    products ||--o{ return_request_items : identifies
    orders ||--|{ order_items : purchased
```

| Column                          | Type / default             | Rule                                                |
| ------------------------------- | -------------------------- | --------------------------------------------------- |
| return_requests.id              | VARCHAR(60)                | PK, server-generated R-UUID                         |
| return_requests.order_id        | VARCHAR(40)                | Required unique order FK, cascade on order deletion |
| return_requests.status          | VARCHAR(30), Awaiting item | Awaiting item, Received, Approved, Rejected         |
| return_requests.amount          | NUMERIC(12,2)              | Required, nonnegative, finite; paid selected total  |
| return_requests.created_at      | TIMESTAMPTZ, now()         | Request audit                                       |
| received_at / received_by       | TIMESTAMPTZ / VARCHAR(60)  | Optional physical-receipt time and user FK          |
| resolved_at / resolved_by       | TIMESTAMPTZ / VARCHAR(60)  | Optional decision time and user FK                  |
| rejection_reason                | VARCHAR(500)               | Required by service when rejecting                  |
| return_request_items.return_id  | VARCHAR(60)                | Request FK, cascade, composite PK                   |
| return_request_items.product_id | INTEGER                    | Product FK, restricted deletion, composite PK       |
| return_request_items.quantity   | INTEGER                    | Required positive selected quantity                 |

`requestReturn(c, req.user, orderId, selected)` runs inside `db.tx` and locks
the owner's order. Only a Delivered order bought 0–30 UTC calendar days ago
qualifies, with day 30 included. The existing unique order FK plus the locked
lookup allows one request per order. A rejected request does not create a
second allowance. Future/older dates, other owners and non-Delivered orders
are rejected.

For `selected={"TK-001":1}`, the service resolves the code against that order's
paid lines. Every selected quantity must be an integer in 1..purchased quantity;
one invalid selection rejects the whole request. SQL FKs/positive quantities
are additional protections; purchase membership, upper quantity limits and
30-day eligibility are service rules, not cross-table CHECK constraints.
The amount is computed in integer cents from purchase snapshots. Requesting a
return does not restock or refund; [refund approval](refund-storage.md) does.

Example selected-item query used by the existing service:

```sql
SELECT p.code, i.product_id, i.quantity, i.unit_price
FROM order_items i JOIN products p ON p.id = i.product_id
WHERE i.order_id = $1;
```

`backend/test/return-model.test.js` checks inclusive day 30, day 31, future dates,
owner isolation, mixed invalid selections, quantity bounds, duplicate requests,
SQL FK/quantity constraints and unchanged stock. Fixtures purchase current
accessory data rather than relying on old hardcoded demo order dates.
