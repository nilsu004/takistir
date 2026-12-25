# Mock payment handling — SCRUM-58

Requirements 4, 15 and 17: the customer enters card details, a mock bank
confirms or declines the payment, and only the last four card digits are stored. Card
verification and limits are out of scope, so the bank only checks the format.
Storage of the results is described in [mock-payment-storage.md](mock-payment-storage.md) (SCRUM-57).

## Request

`POST /api/orders` (signed-in customer) needs a `payment` object next to the
existing checkout fields:

```json
{
  "key": "checkout key, the same for every retry of this purchase",
  "items": [{ "id": "TK-001", "qty": 2 }],
  "address": { "name": "…", "street": "…", "city": "…", "postcode": "…" },
  "payment": {
    "key": "attempt key: a new UUID for each payment attempt",
    "cardholder": "Deniz Yılmaz",
    "number": "4242 4242 4242 4242",
    "expiry": "12/28",
    "cvc": "123"
  }
}
```

- `payment.key`: resend the same key when the same attempt is retried (for
  example after a lost response); create a new key when the customer tries
  again after a decline. Reusing a key for a different result returns 409.
- `number`: 13–19 digits, spaces or dashes allowed, must pass the Luhn check.
- `expiry`: `MM/YY`; a card is valid until the end of that month (UTC).
- `cvc`: 3 or 4 digits.

## Mock bank

| Card                  | Result                                                                                   |
| --------------------- | ---------------------------------------------------------------------------------------- |
| `4000 0000 0000 0002` | Declined: **402**, no order, stock and cart unchanged, failed attempt recorded           |
| Any other valid card  | Approved: **200** `{ data: orderId, state }`, order and payment saved in one transaction |
| Invalid details       | **400**, nothing is stored                                                               |

Order of checks: customer account (401/403) → payment details (400) → bank
decision. A declined attempt is committed in its own transaction before the
402 response; its amount is calculated from current database prices, never from
the client. If the items can no longer be bought, the request returns 409 and
nothing is recorded. Invalid item lists (including duplicate product IDs or
more than 100 lines) return 400 for either bank decision and create no payment
attempt. An approved payment reuses the existing checkout
(`placeOrder`): order, stock decrease, cart update, payment record and invoice
are one transaction. A retry of a checkout that already succeeded returns the
same order, including when simultaneous requests carry different cart snapshots.
Only the snapshot that created the order consumes stock. Use a new checkout
key for a different purchase.

## Card data

The card number, expiry date, security code, card type and hashes of them are
not stored, logged or returned. Error messages do not repeat them.

An order keeps only the last four digits in `orders.card_last4` (SCRUM-150,
migration 020; the course instructor confirmed on 17 December 2026 that these
may be stored in plain text). They are taken from the validated card number and
shown as `**** 1234` on the invoice screen, the invoice PDF and the refund
approval email. Orders placed before the migration have no digits, and the line
is left out. A declined card stores nothing about the card.

## Verification

`backend/test/mock-bank.test.js`: accepted and declined test cards, invalid
details, the expiry month boundary, card number and code never stored, a declined card
changing nothing, retry after a decline, attempt-key reuse, unavailable items
and role checks. Existing order tests send an approved test card
(`backend/test/payment.js`). `backend/test/card-last4.test.js` checks that only
four digits reach the database, that nothing reaches the logs, and where the
digits are shown.
