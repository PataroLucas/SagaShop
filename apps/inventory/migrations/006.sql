\set app inventory
\set version 6
\set label 006
\i /run/recovery/003-metrics.sql
\if :applied
\else
CREATE VIEW inventory.domain_metrics AS
SELECT (SELECT count(*) FROM inventory.outbox WHERE route='StockExpired.v1') AS expirations_total,
  (SELECT count(*) FROM inventory.reservations
    WHERE state='HELD' AND held_until < statement_timestamp()) AS overdue_holds,
  count(*) FILTER (WHERE s.on_hand <> coalesce(a.units,0) + coalesce(m.units,0)
    OR s.reserved <> coalesce(m.reserved,0) OR s.reserved <> coalesce(h.held,0)) AS invariant_mismatches
FROM inventory.stock s
LEFT JOIN (SELECT sku, sum(delta) AS units FROM inventory.adjustments GROUP BY sku) a USING (sku)
LEFT JOIN (SELECT sku, sum(on_hand_delta) AS units, sum(reserved_delta) AS reserved
           FROM inventory.movements GROUP BY sku) m USING (sku)
LEFT JOIN (SELECT sku, sum(qty) AS held FROM inventory.reservations JOIN inventory.reservation_lines
           USING (order_id) WHERE state='HELD' GROUP BY sku) h USING (sku);
GRANT SELECT ON inventory.transport_metrics, inventory.domain_metrics TO inventory;
INSERT INTO foundation.migrations(version, checksum) VALUES (:version, :'checksum');
COMMIT;
\endif
