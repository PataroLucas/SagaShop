\set app ordering
\set version 7
\set label 007
\i /run/recovery/003-metrics.sql
\if :applied
\else
CREATE VIEW ordering.domain_metrics AS
SELECT count(*) FILTER (WHERE o.state='COMPENSATING') AS compensating,
  coalesce(extract(epoch FROM statement_timestamp() - min(s.compensation_started_at)
    FILTER (WHERE o.state='COMPENSATING')), 0) AS compensation_oldest_seconds,
  coalesce(extract(epoch FROM statement_timestamp() - min(o.created_at)
    FILTER (WHERE o.state IN ('RESERVING','AUTHORIZING','COMMITTING','COMPENSATING'))), 0) AS saga_oldest_seconds,
  count(*) FILTER (WHERE s.review_required OR s.order_id IS NULL OR
    (o.state IN ('CANCELLED','FAILED') AND NOT (s.stock_safe AND s.payment_safe))) AS invariant_mismatches
FROM ordering.orders o LEFT JOIN ordering.sagas s ON o.id=s.order_id;
GRANT SELECT ON ordering.transport_metrics, ordering.domain_metrics TO ordering;
INSERT INTO foundation.migrations(version, checksum) VALUES (:version, :'checksum');
COMMIT;
\endif
