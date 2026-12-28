# Invoice PDF and email — SCRUM-61

Requirement 4: after the payment is confirmed, the invoice is shown on screen
and a PDF copy is emailed to the customer. The invoice data is the snapshot
stored at checkout ([invoice-storage.md](invoice-storage.md), SCRUM-60), so
later profile, price or catalogue changes never alter an invoice.

## PDF

`backend/src/invoice-pdf.js` draws the PDF with `pdfkit`. PDF standard fonts
cannot draw Turkish letters (ş, ğ, ı, İ …), so DejaVu Sans
(`dejavu-fonts-ttf`) is embedded. Long invoices continue on the next page.

| Method | Path                          | Who                                                      |
| ------ | ----------------------------- | -------------------------------------------------------- |
| GET    | `/api/orders/:id/invoice.pdf` | Owning customer or a manager; others get 404, guests 401 |

The response is `application/pdf` with
`Content-Disposition: attachment; filename="TK-F-1001.pdf"`. The frontend can
link to it from the invoice page (SCRUM-62); the JSON invoice
(`GET /api/orders/:id/invoice`) is unchanged.

## Email

Checkout queues one email in `invoice_emails` in the same transaction as the
order. After the order is committed, the API starts the sender
(`backend/src/invoice-email.js`); the customer does not wait for it and an
email failure never undoes the order. For each queued email the sender:

1. claims it in a short transaction (`claimInvoiceEmail`),
2. reads the stored snapshot, draws the PDF and sends it to the snapshot's
   customer email with the PDF attached,
3. records `sent` or `failed` (`finishInvoiceEmail`).

Failed emails are retried every 30 seconds, up to 5 attempts; after that they
stay `failed` for a person to look at. Two senders never send the same
invoice twice, and every email has the stable id `<TK-F-…@takistir.local>`.

### Where emails go

| Setting                       | Result                                                                                       |
| ----------------------------- | -------------------------------------------------------------------------------------------- |
| `SMTP_HOST` not set (default) | Saved as `backend/data/outbox/TK-F-….eml` (open it in any mail program; the PDF is attached) |
| `SMTP_HOST` and login set     | Really sent with SMTP                                                                        |

The startup log shows which one is used (`Invoice emails: …`). Settings go in
`backend/.env` (see `.env.example`), which Git ignores. For Gmail: turn on
2-step verification, create an app password and use

```
SMTP_HOST=smtp.gmail.com
SMTP_PORT=465
SMTP_USER=your.address@gmail.com
SMTP_PASS=your-app-password
MAIL_FROM=Takıştır <your.address@gmail.com>
```

The email goes to the customer's account email, so for a live demo register a
customer with a real inbox.

Inspect the queue:

```sql
SELECT order_id, status, attempt_count, sent_at FROM invoice_emails ORDER BY updated_at DESC;
```

## Verification

`backend/test/invoice-email.test.js`: Turkish text and line totals, a valid
PDF with an embedded font that covers Turkish letters, multi-page invoices,
one email per invoice with the PDF attached, failed sends kept and retried up
to the limit, two senders at once, the outbox file, choosing SMTP only when
configured, sending after checkout, and who may download the PDF.

## Refund approval email (SCRUM-94)

Requirement 16 asks that the customer is told, ideally by email, that their
refund was approved and how much was refunded. When a Sales Manager approves a
received return, `resolveReturn` adds a row to `refund_emails` in the same
transaction as the refund, the restock and the in-store notification. After the
approval is saved, `backend/src/refund-email.js` sends the email with the same
mail settings and the same retry rules as invoice emails (5 attempts, one email
per refund, never sent twice). A mail failure never undoes the refund.

The email lists the order, each returned item with the price the customer
actually paid (a discount at purchase time stays applied after the campaign
ends) and the refunded total. Without SMTP it is saved as
`backend/data/outbox/refund-R-….eml`.

```sql
SELECT return_id, status, attempt_count, sent_at FROM refund_emails ORDER BY updated_at DESC;
```

`backend/test/refund-email.test.js` covers one queued email per approval (none
for receiving, rejecting, repeats or a failed approval), the email content and
discounted price, sending once, retries up to the limit, two senders at once,
and approval through the API writing the email to the outbox.

## Wishlist discount email

Requirement 11 asks that customers are notified when a product on their
wishlist is discounted; the Final Demo expects this by email. `applyDiscount`
adds one row per customer to `discount_emails` in the same transaction as the
new prices and the in-app notifications. After the campaign is saved,
`backend/src/discount-email.js` sends the emails with the same mail settings
and retry rules as above. A mail failure never undoes the discount.

- One email per customer and campaign: it lists every saved product whose price
  decreased, with its new price and its price just before the campaign. The list
  price is added when an earlier discount was still active.
- No email when the price does not decrease, for example when the same
  percentage is applied again or a discount is removed.
- Without SMTP it is saved as `backend/data/outbox/discount-….eml`.

```sql
SELECT customer_id, status, attempt_count, sent_at FROM discount_emails ORDER BY updated_at DESC;
```

`backend/test/discount-email.test.js` covers who gets an email, its content,
retries, two senders at once, rollback and applying a discount through the API.
