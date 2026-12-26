# Final Demo backend verification

Use Node.js 24 and run `npm ci` from the repository root. To rehearse manually,
run `npm run dev` and open <http://127.0.0.1:5173>. The API migrates and seeds
its local development database at startup. Use an isolated PostgreSQL database
for a clean rehearsal if the existing local database contains demo activity.
The [backend setup guide](../backend/README.md) describes the database options.

From the root, run the focused demo checks followed by the full project check:

```sh
node --test backend/test/final-demo.test.js backend/test/mock-bank.test.js
npm run check
```

Each integration test starts with its own freshly migrated and seeded database.
The demo smoke tests use real HTTP sessions for the customer, Product Manager
and Sales Manager. They exercise the purchase, delivery and return flows without
changing database records to skip workflow steps.

## API rehearsal

Use separate browser profiles or cookie jars for each role. Sign in with the
local accounts in the [customer and staff setup](customer-roles-and-cart-merge.md).
The API uses HTTP-only cookies. Send `Content-Type: application/json` with JSON
bodies and `X-Takistir-Request: 1` on write requests. For mutation endpoints that
return `{ data, state }`, `data` is the operation result and `state` is the
caller's current storefront snapshot. API errors return `{ error }`.

| Step                           | Request                                                                                                                              | Verify                                                                                                                                                                                                                      |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browse as a guest              | `GET /api/products/:id`                                                                                                              | The product has a price and enough stock for two units.                                                                                                                                                                     |
| Add to the guest cart          | `PUT /api/cart/items/:id` with `{ "qty": 2 }`                                                                                        | The response contains two units. Keep the guest cookie in the same browser for login.                                                                                                                                       |
| Sign in as the customer        | `POST /api/auth/login` with `{ email, password }`, then `GET /api/cart`                                                              | The two units are present in the account cart. Guest checkout returns `401`.                                                                                                                                                |
| Pay for the order              | `POST /api/orders` with the [mock payment contract](mock-payment-handling.md)                                                        | The order ID is in `data`. Replaying the paid checkout returns the same ID. Stock decreases once and the two purchased units leave the cart.                                                                                |
| Inspect the invoice            | `GET /api/orders/:id/invoice` and `GET /api/orders/:id/invoice.pdf`                                                                  | The order owner sees the purchase-time total and can download a PDF. The guest receives `401`.                                                                                                                              |
| Deliver the order              | As the Product Manager, `PATCH /api/manager/orders/:id/status` with `{ "status": "In transit" }`, then `{ "status": "Delivered" }`   | The customer sees both transitions through `GET /api/orders/:id`.                                                                                                                                                           |
| Request a partial return       | As the customer, `POST /api/orders/:id/returns` with `{ "selected": { "TK-001": 1 } }` for a purchase of `TK-001`                    | Find the return ID in the order's `returnRequests` in the returned state.                                                                                                                                                   |
| Receive and approve the return | As the Sales Manager, `POST /api/sales/returns/:id/receive` with `{ "confirmed": true }`, then `POST /api/sales/returns/:id/approve` | Approving before receipt returns `409`. Approval restores one unit and notifies the customer of the amount paid for that unit. The original invoice keeps its number and total. The `:id` for these calls is the return ID. |

## Wishlist campaign

1. With an account that can receive notifications, save a product with
   `PUT /api/wishlist/items/:id`. Keep a second customer without that product
   saved and a third session signed out.
2. As the Sales Manager, set a list price with
   `PATCH /api/sales/products/:id/pricing` and `{ "price": 39.99 }`. Start a
   campaign with `POST /api/sales/discounts` and
   `{ "ids": ["TK-002"], "percent": 50, "key": "unique-campaign-key" }`.
3. From the guest session, verify the product detail shows `price: 20` and
   `originalPrice: 39.99`. Retry with the same campaign key and payload. In
   `GET /api/state`, the subscriber receives one notification for the campaign
   and the other customer receives zero. Mark it read with
   `PATCH /api/notifications/:id/read` and verify that `readAt` is populated.

For date-filtered invoices, profit and refund totals, see the
[Sales Manager API guide](sales-manager.md). For support sessions, message
replay and uploads, see [realtime chat](support-realtime.md) and
[attachment transport](support-attachments.md).

The automated demo uses the mock bank and generates a real PDF response.
Actual email delivery requires the SMTP setup and a separate check using the
[invoice email guide](invoice-pdf-email.md). The sprint backlog, defect reports,
commit totals and team rehearsal are tracked on the Final Demo parent issue.
