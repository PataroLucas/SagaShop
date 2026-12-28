\set app ordering
\set version 5
\set label 005
\i /run/recovery/001-start.sql
\if :applied
\else

CREATE FUNCTION ordering.allow_repair(target_id uuid, op uuid, route_key text, intent text)
RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE
  o ordering.orders%ROWTYPE;
  s ordering.sagas%ROWTYPE;
  stock boolean := route_key IN ('ReserveStock.v1','CommitStock.v1','UndoStock.v1');
BEGIN
  SELECT * INTO o FROM ordering.orders WHERE id=target_id FOR UPDATE;
  SELECT * INTO s FROM ordering.sagas WHERE order_id=target_id FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF route_key IN ('UndoStock.v1','ReversePayment.v1') THEN
    RETURN o.state='COMPENSATING' AND op=CASE WHEN stock THEN s.undo_op ELSE s.reverse_op END
      AND NOT EXISTS (SELECT FROM ordering.observations WHERE order_id=o.id AND op_id=op)
      AND (intent='RESUME' OR (intent='REISSUE' AND s.escalation_at IS NOT NULL
        AND CASE WHEN stock THEN s.undo_reissues ELSE s.reverse_reissues END=5));
  END IF;
  IF s.review_required OR op IS DISTINCT FROM (CASE route_key
      WHEN 'ReserveStock.v1' THEN s.reserve_op WHEN 'AuthorizePayment.v1' THEN s.charge_op
      WHEN 'CommitStock.v1' THEN s.commit_op END) THEN RETURN false; END IF;
  IF intent='RETIRE' THEN
    RETURN s.target IS NOT NULL AND CASE WHEN stock THEN s.stock_safe ELSE s.payment_safe END
      AND EXISTS (SELECT FROM ordering.observations WHERE order_id=o.id
        AND op_id=CASE WHEN stock THEN s.undo_op ELSE s.reverse_op END
        AND result_type=CASE WHEN stock THEN 'StockUndone' ELSE 'PaymentReversed' END);
  END IF;
  RETURN intent='RESUME' AND s.target IS NULL AND clock_timestamp()<s.deadline AND
    o.state=CASE route_key WHEN 'ReserveStock.v1' THEN 'RESERVING'
      WHEN 'AuthorizePayment.v1' THEN 'AUTHORIZING' WHEN 'CommitStock.v1' THEN 'COMMITTING' END;
END $$;

\i /run/recovery/001-finish.sql
\endif
