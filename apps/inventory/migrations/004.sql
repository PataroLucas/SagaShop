\set app inventory
\set version 4
\set label 004
\i /run/recovery/001-start.sql
\if :applied
\else

CREATE FUNCTION inventory.allow_repair(target_id uuid, op uuid, route_key text, intent text)
RETURNS boolean LANGUAGE sql AS $$
  SELECT intent='RESUME' AND route_key IN ('StockReserved.v1','StockRejected.v1','StockCommitted.v1','StockCommitRejected.v1','StockUndone.v1','StockExpired.v1')
    AND EXISTS (SELECT FROM inventory.outcomes WHERE order_id=target_id AND op_id=op
      AND (result_type || '.v1'=route_key OR (route_key='StockExpired.v1' AND result_type='StockReserved')))
$$;

\i /run/recovery/001-finish.sql
\endif
