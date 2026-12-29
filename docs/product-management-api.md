# Product management APIs — SCRUM-76

Implements the backend acceptance for SCRUM-27 (requirements R8, R9, R12).
The custom management pages are tracked separately in SCRUM-77.

| Method | Path                              | Operation                                                                                |
| ------ | --------------------------------- | ---------------------------------------------------------------------------------------- |
| POST   | `/api/manager/products`           | Create an unpriced product                                                               |
| PUT    | `/api/manager/products/:id`       | Edit required fields; product code is immutable                                          |
| DELETE | `/api/manager/products/:id`       | Archive without deleting purchase history                                                |
| PATCH  | `/api/manager/products/:id/stock` | Set stock with `{ "stock": 3, "expectedStock": 5 }`                                      |
| POST   | `/api/manager/categories`         | Create/restore a category with `{ "name": "Anklets" }`                                   |
| DELETE | `/api/manager/categories/:name`   | Archive an empty category                                                                |
| POST   | `/api/manager/looks`              | Create a look with `{ "name": "Pearl set", "ids": ["TK-001", "TK-002"] }` (2–5 products) |
| PUT    | `/api/manager/looks/:id`          | Replace the name and products of a look                                                  |
| DELETE | `/api/manager/looks/:id`          | Delete a look                                                                            |

All mutations require a signed-in Product Manager, the session cookie and
`X-Takistir-Request: 1`. Guests receive 401; customer and Sales Manager sessions
receive 403. Successful mutations return the existing `{ data, state }` contract.
Clients URL-encode product codes/category names in paths.

Required product fields are `id`, `name`, `category`, `model`, `serial`,
`description`, `warranty`, `distributor`, `material`, `stock`, `image`.
Codes allow 1–40 letters, digits or hyphens. Model, serial and warranty allow
100 characters; description allows 2000, and other text fields allow 160.
Stock must be an integer from 0 through 1,000,000. Images use the existing
preview-image allowlist. Active categories are required. Removed product IDs
and serials remain reserved. Price, discount and role fields are rejected (403);
pricing belongs to the Sales Manager. Invalid fields receive 400 without writes.

`expectedStock` is the stock the Product Manager saw before the change
(SCRUM-152). `PUT` and the stock `PATCH` lock the product row and compare it with
the stored stock, so a sale made while the form was open is never overwritten:

- `stock` equals `expectedStock` (stock not edited): the other fields are saved
  and the current stock is kept.
- `stock` was edited and the stored stock is still `expectedStock`: it is saved.
- `stock` was edited but the stored stock is different: `409` with
  `Stock changed to 8. Review it and save again.`, and nothing is saved.

The manager panel always sends it. Without `expectedStock` the API sets the
absolute stock without this check. Creating a product ignores the field.

The product save holds a shared row lock on its selected category until commit.
Category removal locks the category for update before checking active products.
If removal commits first, a waiting save rechecks the category and receives 400.
If saving commits first, removal sees the active product and receives 409.
This applies to new products and product moves between categories.

Removing a product archives its row. Public catalog/detail queries hide it;
stock changes subsequently receive 404. Existing orders retain their purchased
lines, and stored invoice JSON/PDF remains available to its authorized customer.
Category names can be restored after all their products have been archived.

`backend/test/product-management.test.js` covers database-compatible field limits
(including Turkish characters), both category-lock orderings, all six mutation
role gates, rejected input rollback, immutable purchase snapshots and PDF access.
Existing API/PostgreSQL tests additionally cover CRUD, duplicate IDs/serials,
category restoration and stock changes. Run `npm run check` before merge.
