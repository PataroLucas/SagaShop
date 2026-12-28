\set app payment
\set version 3
\set label 003
\i /run/recovery/001-start.sql
\if :applied
\else

CREATE FUNCTION payment.allow_repair(target_id uuid, op uuid, route_key text, intent text)
RETURNS boolean LANGUAGE sql AS $$
  SELECT intent='RESUME' AND route_key IN ('PaymentApproved.v1','PaymentDeclined.v1','PaymentReversed.v1')
    AND EXISTS (SELECT FROM payment.outcomes WHERE order_id=target_id AND op_id=op
      AND (result_type || '.v1'=route_key))
$$;

\i /run/recovery/001-finish.sql
\endif
