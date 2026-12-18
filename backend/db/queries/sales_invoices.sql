-- SCRUM-84 / SCRUM-30: invoices in a date range, for the Sales Manager.
-- $1 = start date, $2 = end date (YYYY-MM-DD). Both days are included.
-- Same query as salesWorkspace() in backend/src/sales.js.
-- Cancelled orders are still listed, because their invoice was issued.
SELECT o.id,
       v.order_date AS date,
       o.status,
       v.customer_name AS customer,
       v.number AS "invoiceNumber",
       v.total
FROM invoices v
JOIN orders o ON o.id = v.order_id
WHERE v.order_date BETWEEN $1 AND $2
ORDER BY v.order_date DESC, o.seq DESC;
