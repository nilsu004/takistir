# Final Demo web rehearsal

Use Node 24 and run `npm ci`, then `npm run dev` from the project root. Open
[the local storefront](http://127.0.0.1:5173/). Use separate browser profiles
for each role in the [demo account list](customer-roles-and-cart-merge.md).
Incognito windows can share cookies with each other. Keep a guest profile
separate from the four signed-in roles.

For a fresh local rehearsal, stop any running development server and run
`LOCAL_PG_DIR="$(mktemp -d)/postgres" npm run dev` on macOS with DATABASE_URL
unset, including in backend/.env. This leaves the existing local database
intact. Use demo payment data and the local mail outbox only.

## Walkthrough

| Role                         | Action                                                                                                                                           | Verify                                                                                                                                  |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| Guest                        | Open All accessories, choose a category, sort by price and filter by availability. Search for a nonexistent name, then remove the search filter. | The current category is underlined. Search clears, remaining filters still apply and the grid fits a phone.                             |
| Guest                        | Open a product, inspect its details and photos, then add two available pieces.                                                                   | Stock and price are visible. Sold-out pieces remain searchable and cannot be added.                                                     |
| Customer                     | Sign in from checkout, save an item and complete checkout with the [demo payment](mock-payment-handling.md).                                     | The cart survives login. Check the invoice, PDF and local outbox. Record the order ID.                                                  |
| Product Manager              | Open Orders & deliveries and advance the order through transit to delivery.                                                                      | Order history reflects each transition. Check the stock change and verify cancellation is limited to processing orders.                 |
| Customer and Product Manager | Rate the delivered piece and submit a comment. Moderate it in Review moderation.                                                                 | The rating is public immediately. A pending comment appears publicly only after approval.                                               |
| Sales Manager                | Discount a saved product and inspect sales and invoices for the order date.                                                                      | Only interested customers receive the discount notice. The previously paid price stays unchanged.                                       |
| Customer and Sales Manager   | Request a partial return within 30 days. Confirm receipt before approving.                                                                       | Check customer notification, original-price refund, stock and reports.                                                                  |
| Guest and Support Agent      | Send a message and a test PDF. Claim the request in Support inbox. Close the chat while the guest keeps it open.                                 | No guest account data appears. The guest sees Chat closed and Start new chat without sending anything. Old attachments remain readable. |
| Customer and Support Agent   | Start another conversation, then dismiss the customer dialog. Inspect profile, orders, cart and wishlist as the agent and close the chat.        | Reopening the dialog shows the closed state. Start new chat restores the message and attachment controls.                               |
| Two agents                   | Attempt to claim the same waiting chat from two distinct agent accounts in the isolated test environment.                                        | Only one owner can access the conversation. The automated concurrency tests cover this when only one demo agent is available.           |

## Before presenting

- Check phone and desktop layouts, keyboard focus, long names, empty carts and no-result searches. Tables may scroll inside their own area.
- Temporarily block the initial GET /api/state request in a test browser. Confirm the error, unblock it and retry without reloading.
- Run `npm run check` and the [API rehearsal](final-demo-api.md). The API suite covers checkout, invoice, refund and campaign scenarios. Confirm actual mail delivery separately only if the team has configured it.
- Review the [R1–R18 checklist](requirements.md) with the team. Confirm sprint totals for additional unit tests, real bug reports, backlog items and individual contributions against Jira and Git history before the presentation.
