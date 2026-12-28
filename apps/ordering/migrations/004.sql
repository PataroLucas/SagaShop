BEGIN;
SET LOCAL lock_timeout = '500ms';
SET LOCAL statement_timeout = '2s';
LOCK TABLE foundation.migrations IN EXCLUSIVE MODE;
SELECT EXISTS (SELECT FROM foundation.migrations WHERE version = 3)
       AND :'checksum' ~ '^[a-f0-9]{64}$' AS valid_input,
       EXISTS (SELECT FROM foundation.migrations WHERE version = 4) AS applied \gset
\if :valid_input
\else
  DO $$ BEGIN RAISE EXCEPTION 'Migration 003 or checksum missing'; END $$;
\endif
\if :applied
  SELECT checksum IS NOT DISTINCT FROM :'checksum' AS matches FROM foundation.migrations WHERE version = 4 \gset
  \if :matches
    \echo Migration 004 verified
  \else
    DO $$ BEGIN RAISE EXCEPTION 'Migration 004 checksum mismatch'; END $$;
  \endif
\else
CREATE TABLE ordering.inbox (
  consumer text NOT NULL CHECK (consumer = 'ordering.in'), message_id uuid NOT NULL,
  fingerprint bytea NOT NULL, processed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (consumer, message_id)
);

CREATE TABLE ordering.delivery_failures (
  consumer text NOT NULL, message_id uuid NOT NULL, count integer NOT NULL CHECK (count > 0),
  last_error_class text NOT NULL, last_at timestamptz NOT NULL, PRIMARY KEY (consumer, message_id)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON ordering.delivery_failures TO ordering;
GRANT SELECT, INSERT ON ordering.inbox TO ordering;
ALTER TABLE ordering.requests DROP CONSTRAINT requests_action_check,
  ADD CHECK (action IN ('create_order','cancel_order'));

ALTER TABLE ordering.sagas
  ADD charge_op uuid UNIQUE, ADD commit_op uuid UNIQUE, ADD undo_op uuid UNIQUE, ADD reverse_op uuid UNIQUE,
  ADD target text CHECK (target IN ('CANCELLED','FAILED')),
  ADD compensation_started_at timestamptz, ADD escalation_at timestamptz,
  ADD undo_reissues smallint NOT NULL DEFAULT 0 CHECK (undo_reissues BETWEEN 0 AND 5),
  ADD reverse_reissues smallint NOT NULL DEFAULT 0 CHECK (reverse_reissues BETWEEN 0 AND 5),
  ADD CHECK ((target IS NULL) = (compensation_started_at IS NULL)
    AND (target IS NULL) = (undo_op IS NULL) AND (target IS NULL) = (reverse_op IS NULL)),
  ADD CHECK (commit_op IS NULL OR charge_op IS NOT NULL);
CREATE TABLE ordering.observations (
  order_id uuid NOT NULL REFERENCES ordering.sagas, op_id uuid NOT NULL,
  family text NOT NULL CHECK (family IN ('REPLY','EXPIRY')),
  result_type text NOT NULL, semantic_fields jsonb NOT NULL, first_message_id uuid NOT NULL,
  observed_at timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY (order_id, op_id, family)
);
CREATE TABLE ordering.notices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_id uuid NOT NULL, order_version bigint NOT NULL,
  kind text NOT NULL CHECK (kind IN ('ORDER_CONFIRMED','PAYMENT_CONFIRMED','ORDER_CANCELLED','REFUNDED')),
  created_at timestamptz NOT NULL, UNIQUE (order_id, kind),
  FOREIGN KEY (order_id, order_version) REFERENCES ordering.transitions (order_id, version)
);
CREATE INDEX notices_history ON ordering.notices (created_at DESC, id DESC);
CREATE INDEX forward_backlog ON ordering.outbox (created_at)
  WHERE sent_at IS NULL AND retired_at IS NULL AND route IN ('ReserveStock.v1','AuthorizePayment.v1','CommitStock.v1');
GRANT SELECT, INSERT ON ordering.observations, ordering.notices TO ordering;
GRANT UPDATE (state, reason, version, updated_at) ON ordering.orders TO ordering;
GRANT UPDATE (charge_op, commit_op, undo_op, reverse_op, target, compensation_started_at,
  stock_safe, payment_safe, review_required, escalation_at, undo_reissues, reverse_reissues, next_check_at)
  ON ordering.sagas TO ordering;
INSERT INTO foundation.migrations (version, checksum) VALUES (4, :'checksum');
\endif
COMMIT;
