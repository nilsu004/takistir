# Order history and delivery APIs — SCRUM-64

Requirement 3: orders go to the delivery department and the customer sees
each order's status (processing, in transit, delivered) on the order history
page. Requirement 12: the Product Manager sees the delivery list. Built on the
SCRUM-63 delivery model ([delivery-model.md](delivery-model.md)).

All three endpoints are read-only. Statuses still change only through
`PATCH /api/manager/orders/:id/status` (Processing → In transit → Delivered,
no skipping or going back) and `POST /api/orders/:id/cancel` (customer, while
Processing).

## Endpoints

| Method | Path                      | Who                                       | Returns                 |
| ------ | ------------------------- | ----------------------------------------- | ----------------------- |
| GET    | `/api/orders`             | Customer: only their own orders           | Orders, newest first    |
| GET    | `/api/orders/:id`         | Owning customer, Product or Sales Manager | One order (others: 404) |
| GET    | `/api/manager/deliveries` | Product Manager                           | Delivery list           |

Guests get 401, other roles 403. Both lists accept
`?status=Processing|In transit|Delivered|Cancelled` and
`?completed=true|false`; other values return 400.

### Order (history and detail)

The same order shape as in `/api/state`, plus:

- `total`: sum of the paid lines (`qty × price` at purchase time, in cents, so
  later price changes never change it)
- `completed`: `true` when the status is `Delivered`

`returnRequests` lists every return request of the order, newest first, each
with `id`, `status`, `reason`, `receivedAt`, `items` and `amount`. It is empty
when nothing was requested.

```json
{
  "id": "TK-1025",
  "deliveryId": "DL-TK-1025",
  "customerId": "CU-…",
  "date": "2026-12-01",
  "status": "In transit",
  "completed": false,
  "items": [
    { "id": "TK-001", "name": "…", "image": "…", "qty": 2, "price": 1250 }
  ],
  "total": 2500,
  "address": "Ada Kaya · Çiçek Sok. No: 4, İzmir 35000",
  "deliveryPhone": "+90 555 000 11 22",
  "returnRequests": []
}
```

### Return requests (SCRUM-155)

`POST /api/orders/:id/returns` with `{ "selected": { "TK-001": 1 } }` opens a
request for the owning customer. The order must be Delivered and at most 30
days old (UTC, day 30 included). An order can have several requests, also while
an earlier one is open, but each purchased unit can be requested only once.
This includes rejected requests: a rejected unit stays closed, the other items
of the order do not.

| Selection                                                 | Result |
| --------------------------------------------------------- | ------ |
| Items not in the order, or more units than were purchased | 400    |
| More units than are left after the earlier requests       | 409    |
| Order not Delivered, or purchased more than 30 days ago   | 409    |

One wrong line refuses the whole request. The order row is locked, so two
simultaneous requests cannot return the same unit twice.

### Delivery (Product Manager)

One entry per order with the requirement 12 fields. Open deliveries
(Processing, In transit) come first, oldest first, so they are handled in
order; delivered and cancelled ones follow, newest first.

```json
{
  "deliveryId": "DL-TK-1025",
  "orderId": "TK-1025",
  "customerId": "CU-…",
  "customerName": "Ada Kaya",
  "date": "2026-12-01",
  "status": "Processing",
  "completed": false,
  "address": "Ada Kaya · Çiçek Sok. No: 4, İzmir 35000",
  "phone": "+90 555 000 11 22",
  "items": [
    {
      "productId": "TK-001",
      "name": "…",
      "qty": 2,
      "unitPrice": 1250,
      "total": 2500
    }
  ],
  "total": 2500
}
```

`phone` and `tracking` appear only when stored.

## Verification

`backend/test/order-history.test.js`: own orders only, newest first, totals
and completion, filters and invalid filters, role checks, reading one order
(owner, managers, others 404, guests 401), status changes by the Product
Manager showing in the history (no skipped steps), the delivery list fields,
order and filters, paid totals after a price change, and cancelled orders.
