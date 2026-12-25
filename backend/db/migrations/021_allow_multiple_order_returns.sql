BEGIN;

ALTER TABLE return_requests DROP CONSTRAINT return_requests_order_id_key;
CREATE INDEX return_requests_order_id_idx ON return_requests (order_id);

-- Awaiting, received and approved requests consume the allowance. Rejections
-- keep their history and release the quantity for a later request.
CREATE VIEW order_item_return_availability AS
SELECT oi.order_id,
       oi.product_id,
       oi.unit_price,
       oi.quantity AS purchased_quantity,
       oi.quantity - COALESCE(reserved.quantity, 0) AS remaining_quantity
FROM order_items oi
LEFT JOIN LATERAL (
    SELECT SUM(ri.quantity) AS quantity
    FROM return_requests r
    JOIN return_request_items ri ON ri.return_id = r.id
    WHERE r.order_id = oi.order_id
      AND ri.product_id = oi.product_id
      AND r.status <> 'Rejected'
) reserved ON TRUE;

COMMIT;
