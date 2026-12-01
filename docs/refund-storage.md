# Refund records and safe restocking (SCRUM-93)

Owner Mahmut, reviewer Ezgi, parent SCRUM-33. Requirements 16–18.
The Sales Manager implementation already provides receipt, evaluation and
approval. This DB task documents that contract and adds an injected-failure
test covering the complete refund/restock/notification transaction.

```mermaid
erDiagram
    return_requests ||--o| refunds : refunded_once
    users ||--o{ refunds : authorizes
    return_requests ||--|{ return_request_items : restocks
    users ||--o{ demo_notifications : receives
```

| Column                         | Type / default                | Rule                                             |
| ------------------------------ | ----------------------------- | ------------------------------------------------ |
| refunds.return_id              | VARCHAR(60)                   | PK and request FK, one refund per return         |
| refunds.amount                 | NUMERIC(12,2)                 | Nonnegative finite total at original paid prices |
| refunds.returned_cost          | NUMERIC(12,2)                 | Nonnegative finite purchase cost reversal        |
| refunds.approved_at            | TIMESTAMPTZ, now()            | Refund reporting date                            |
| refunds.actor_id               | VARCHAR(60)                   | Required authorizing user FK                     |
| demo_notifications.id          | UUID                          | Notification PK                                  |
| demo_notifications.customer_id | VARCHAR(60)                   | Owning customer FK, deletion cascades            |
| demo_notifications.event_key   | TEXT                          | Unique with customer_id; refund:{return ID}      |
| demo_notifications.message     | TEXT                          | Approval and paid amount message                 |
| created_at / read_at           | TIMESTAMPTZ, now() / nullable | Notification time / read acknowledgement         |

Migrations 006 and 011 define this model. Receipt and decision audit fields
are listed in the [return dictionary](return-request-model.md).
`resolveReturn` is called only behind the Sales Manager API guard. It locks the
return row, requires Received plus a physical `received_at` record, joins each
selected return line to its order-time unit_price/unit_cost, inserts the unique
ledger record, restores quantities by ascending product ID, records the decision
and inserts one private notification, all within one `db.tx`.

Approved retries return without additional effects. Pending/rejected returns
cannot refund. Current catalogue prices/costs and amounts in request bodies are
never used for the refund total. Partial returns restore only selected units.
Rejection requires a reason and notifies without refund/restock. Ledger rows
prevent deletion of referenced return history through their FK.

`backend/test/refund-atomicity.test.js` buys TK-001/TK-002, selects one unit of
each, confirms receipt, injects a notification-write failure and verifies that
the ledger, both stock updates and approval all roll back. A retry after later
catalogue repricing produces one original-price refund, one restock per item,
one audit actor and one private notification. Existing sales tests additionally
cover role gates, rejection and cost/date accounting.

This is a stored demo refund and in-app notification. Real card settlement and
outbound notification delivery are separate integration tasks. See
[Sales Manager accounting](sales-manager.md) for reporting rules.
