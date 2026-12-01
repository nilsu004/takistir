-- NUMERIC considers NaN greater than ordinary values, so >= 0 alone accepts it.
-- Do not rewrite historical financial records. Invalid existing values should
-- stop migration and be investigated rather than silently replaced with zero.
BEGIN;
ALTER TABLE order_items ADD CONSTRAINT order_items_unit_price_finite
  CHECK (unit_price <> 'NaN'::numeric);
ALTER TABLE return_requests ADD CONSTRAINT return_requests_amount_finite
  CHECK (amount <> 'NaN'::numeric);
ALTER TABLE refunds ADD CONSTRAINT refunds_amounts_finite
  CHECK (amount <> 'NaN'::numeric AND returned_cost <> 'NaN'::numeric);
COMMIT;
