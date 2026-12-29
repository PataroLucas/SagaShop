\set app payment
\set version 5
\set label 005
\i /run/recovery/003-metrics.sql
\if :applied
\else
CREATE VIEW payment.domain_metrics AS
SELECT count(*) AS invariant_mismatches
FROM payment.payments p LEFT JOIN payment.ledger c ON p.order_id=c.order_id AND c.effect='CHARGE'
LEFT JOIN payment.ledger r ON p.order_id=r.order_id AND r.effect='REFUND'
WHERE p.state='PENDING' OR (p.decision_id IS NOT NULL) <> (c.entry_id IS NOT NULL)
   OR (p.state='REVERSED' AND c.entry_id IS NOT NULL) <> (r.entry_id IS NOT NULL)
   OR coalesce(c.amount_cents,0) - coalesce(r.amount_cents,0)
      <> CASE WHEN p.state='APPROVED' THEN p.amount_cents ELSE 0 END;
GRANT SELECT ON payment.transport_metrics, payment.domain_metrics TO payment;
INSERT INTO foundation.migrations(version, checksum) VALUES (:version, :'checksum');
COMMIT;
\endif
