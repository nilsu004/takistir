-- SCRUM-72: data consistency checks for catalogue, orders, stock and returns.
--
-- Read-only. Returns one row per problem found; an empty result means the
-- database is consistent. These rules span several tables, so table
-- constraints alone cannot enforce them.
--
-- Run before a demo, after seeding, or after manual SQL changes:
--   docker compose exec -T db psql -U takistir -d takistir < backend/db/checks/consistency.sql
-- The automated test (backend/test/consistency.test.js) runs the same file.

-- 1. An active product must not sit in an archived (deleted) category,
--    otherwise it is sold but cannot be browsed by category.
SELECT 'active_product_in_archived_category' AS check_name,
       p.code AS ref,
       'category ' || c.name || ' is archived' AS detail
FROM products p
JOIN categories c ON c.id = p.category_id
WHERE NOT p.archived AND c.archived

UNION ALL
-- 2. Every order must contain at least one item (invoice, delivery list).
SELECT 'order_without_items', o.id, 'order has no items'
FROM orders o
WHERE NOT EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = o.id)

UNION ALL
-- 3. Orders belong to customers only; staff accounts never buy.
SELECT 'order_by_non_customer', o.id, 'customer_id ' || u.id || ' has role ' || u.role
FROM orders o
JOIN users u ON u.id = o.customer_id
WHERE u.role <> 'customer'

UNION ALL
-- 4. Returns are only possible for delivered orders (requirement 14/16).
SELECT 'return_for_undelivered_order', r.id, 'order ' || o.id || ' is ' || o.status
FROM return_requests r
JOIN orders o ON o.id = r.order_id
WHERE o.status <> 'Delivered'

UNION ALL
-- 5. A returned product must be part of that order, and no more units may be
--    returned than were bought.
SELECT 'return_item_not_in_order_or_too_many', ri.return_id,
       'product ' || ri.product_id || ': returned ' || ri.quantity ||
       ', bought ' || COALESCE(oi.quantity::TEXT, 'none')
FROM return_request_items ri
JOIN return_requests r ON r.id = ri.return_id
LEFT JOIN order_items oi
       ON oi.order_id = r.order_id AND oi.product_id = ri.product_id
WHERE oi.product_id IS NULL OR ri.quantity > oi.quantity

UNION ALL
-- 5a. All requests, including rejected ones, count toward the purchased
--     quantity even when each request is individually within the limit.
SELECT 'return_quantity_exceeds_purchase', order_id,
       'product ' || product_id || ': purchased ' || purchased_quantity
       || ', remaining ' || remaining_quantity
FROM order_item_return_availability
WHERE remaining_quantity < 0

UNION ALL
-- 6. Approved returns have exactly one refund and only approved returns do,
--    so stock is restored and money refunded together.
SELECT 'approved_return_without_refund', r.id, 'status Approved, no refund row'
FROM return_requests r
WHERE r.status = 'Approved'
  AND NOT EXISTS (SELECT 1 FROM refunds f WHERE f.return_id = r.id)

UNION ALL
SELECT 'refund_without_approved_return', f.return_id, 'return status ' || r.status
FROM refunds f
JOIN return_requests r ON r.id = f.return_id
WHERE r.status <> 'Approved'

UNION ALL
-- 7. The refund equals the price paid at purchase (possibly discounted) for
--    the returned units, never today's catalogue price (requirement 16).
SELECT 'refund_amount_mismatch', f.return_id,
       'refund ' || f.amount || ', paid for returned units ' || paid.amount
FROM refunds f
JOIN return_requests r ON r.id = f.return_id
JOIN LATERAL (
    SELECT COALESCE(SUM(oi.unit_price * ri.quantity), 0) AS amount
    FROM return_request_items ri
    JOIN order_items oi
      ON oi.order_id = r.order_id AND oi.product_id = ri.product_id
    WHERE ri.return_id = r.id
) paid ON TRUE
WHERE f.amount <> paid.amount

UNION ALL
-- 8. A review written by an account needs a delivered purchase of that
--    product (requirement 5). Imported reviews have no account (NULL).
SELECT 'review_without_delivered_purchase', rv.id,
       'customer ' || rv.customer_id || ', product ' || rv.product_id
FROM reviews rv
WHERE rv.customer_id IS NOT NULL
  AND NOT EXISTS (
      SELECT 1
      FROM orders o
      JOIN order_items oi ON oi.order_id = o.id
      WHERE o.customer_id = rv.customer_id
        AND oi.product_id = rv.product_id
        AND o.status = 'Delivered'
  )

UNION ALL
-- 9. The sale price equals the list price minus the discount percentage.
SELECT 'price_does_not_match_discount', p.code,
       'price ' || COALESCE(p.price::text, 'none')
       || ', list price ' || p.list_price
       || ', discount ' || p.discount_percent || '%'
FROM products p
WHERE p.list_price IS NOT NULL
  AND p.price IS DISTINCT FROM
      ROUND(p.list_price * (100 - p.discount_percent) / 100, 2)

UNION ALL
-- 10. A product without a list price cannot have a discount.
SELECT 'discount_without_list_price', p.code,
       'discount ' || p.discount_percent || '%'
FROM products p
WHERE p.list_price IS NULL AND p.discount_percent > 0

ORDER BY 1, 2;
