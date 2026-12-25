# Profile and wishlist models (SCRUM-78)

Owner Mahmut, reviewer Ezgi, parent SCRUM-28. Requirements 11, 14 and 17.
Use the existing accounts migration 004 and wishlist migration 006 rather than
create duplicate tables. The [account data dictionary](customer-roles-and-cart-merge.md)
defines the full user record, password hash and role constraints.

```mermaid
erDiagram
    users ||--o{ wishlist_items : saves
    products ||--o{ wishlist_items : references
    users ||--o{ orders : owns
```

| Column                     | Type / default             | Rule                                                   |
| -------------------------- | -------------------------- | ------------------------------------------------------ |
| users.id                   | VARCHAR(60)                | Account PK; profile ownership comes from the session   |
| users.name                 | VARCHAR(160)               | Required nonblank profile name                         |
| users.email                | VARCHAR(254)               | Required lowercase unique email                        |
| users.home_address         | VARCHAR(500), empty string | Displayed and editable profile address                 |
| users.tax_id               | VARCHAR(40), empty string  | Optional; the customer enters it (SCRUM-154)           |
| users.password_hash        | TEXT                       | Salted scrypt; never returned by publicUser/view       |
| users.role                 | VARCHAR(30)                | Four-role CHECK; no role change through profile input  |
| users.created_at           | TIMESTAMPTZ, now()         | Account creation audit                                 |
| wishlist_items.customer_id | VARCHAR(60)                | FK users, composite PK, cascade on owner deletion      |
| wishlist_items.product_id  | INTEGER                    | FK products, composite PK, cascade on product deletion |

`PATCH /api/profile` calls `updateProfile(c, req.user, body)` in a transaction.
It changes only name, normalized email, home address and, for customers, the tax
ID (`taxId`, at most 40 characters) of that authenticated user. Without `taxId`
the saved one is kept; an empty string clears it. `POST /api/auth/register` also
accepts `taxId`. Duplicate emails fail with 409 and do not partially change the
profile. Password and role fields in that body are ignored. Profile changes do
not rewrite historical invoices or delivery addresses: an invoice keeps the tax
ID from the time of purchase.

`PUT/DELETE /api/wishlist/items/:id` require a customer. `saveWishlist` resolves
the product code server-side, rejects missing/archived products and inserts
with ON CONFLICT DO NOTHING or deletes only the owning customer's line.
Repeated saves are harmless. `view` reads only the session owner's saved codes;
guests/staff receive no account wishlist. Guest favourites remain browser-local
as already agreed in the Sales Manager implementation.

```sql
SELECT p.code, p.name
FROM wishlist_items w JOIN products p ON p.id = w.product_id
WHERE w.customer_id = $1 AND NOT p.archived
ORDER BY p.id;
```

Sample accessory relation is CU-001 → TK-001. Test-only second customers use
synthetic email addresses; the shared demo seed is not reset or duplicated.
`backend/test/profile-wishlist-model.test.js` checks private-field preservation,
atomic duplicate-email failure, duplicate wishlist/FK rejection, profile/wishlist
independence and owner-specific deletion. Existing sales HTTP tests cover
cross-session persistence and guest/staff guards.
