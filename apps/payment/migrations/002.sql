BEGIN;
SET LOCAL lock_timeout = '500ms';
SET LOCAL statement_timeout = '2s';
LOCK TABLE foundation.migrations IN EXCLUSIVE MODE;
SELECT EXISTS (SELECT FROM foundation.migrations WHERE version = 1)
         AND :'checksum' ~ '^[a-f0-9]{64}$' AS valid_input,
       EXISTS (SELECT FROM foundation.migrations WHERE version = 2) AS applied \gset
\if :valid_input
\else
  DO $$ BEGIN RAISE EXCEPTION 'Foundation or migration checksum missing'; END $$;
\endif
\if :applied
  SELECT checksum IS NOT DISTINCT FROM :'checksum' AS matches FROM foundation.migrations WHERE version = 2 \gset
  \if :matches
    \echo Migration 002 verified
  \else
    DO $$ BEGIN RAISE EXCEPTION 'Migration 002 checksum mismatch'; END $$;
  \endif
\else
ALTER TABLE foundation.migrations ADD COLUMN IF NOT EXISTS checksum text;
CREATE SCHEMA payment;
CREATE TABLE payment.inbox (
  consumer text NOT NULL CHECK (consumer = 'payment.in'), message_id uuid NOT NULL,
  fingerprint bytea NOT NULL, processed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (consumer, message_id)
);

CREATE TABLE payment.payments (
  order_id uuid PRIMARY KEY, amount_cents bigint NOT NULL CHECK (amount_cents BETWEEN 1 AND 198000000000),
  currency text NOT NULL CHECK (currency = 'BRL'),
  state text NOT NULL CHECK (state IN ('PENDING','APPROVED','DECLINED','REVERSED')),
  decision_id uuid UNIQUE, updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (order_id, amount_cents, currency),
  CHECK (state = 'REVERSED' OR (state = 'APPROVED') = (decision_id IS NOT NULL))
);
CREATE TABLE payment.ledger (
  entry_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_id uuid NOT NULL,
  effect text NOT NULL CHECK (effect IN ('CHARGE','REFUND')),
  amount_cents bigint NOT NULL, currency text NOT NULL, at timestamptz NOT NULL,
  FOREIGN KEY (order_id, amount_cents, currency) REFERENCES payment.payments (order_id, amount_cents, currency),
  UNIQUE (order_id, effect)
);
CREATE TABLE payment.outcomes (
  order_id uuid NOT NULL REFERENCES payment.payments, verb text NOT NULL,
  op_id uuid UNIQUE NOT NULL, fingerprint bytea NOT NULL, result_type text NOT NULL,
  result_payload jsonb NOT NULL, decided_at timestamptz NOT NULL, PRIMARY KEY (order_id, verb)
);
CREATE TABLE payment.delivery_failures (
  consumer text NOT NULL, message_id uuid NOT NULL, count integer NOT NULL CHECK (count > 0),
  last_error_class text NOT NULL, last_at timestamptz NOT NULL, PRIMARY KEY (consumer, message_id)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON payment.delivery_failures TO payment;
GRANT USAGE ON SCHEMA payment TO payment;
GRANT SELECT, INSERT ON payment.inbox, payment.outcomes TO payment;
GRANT SELECT, INSERT, UPDATE (state, decision_id, updated_at) ON payment.payments TO payment;
GRANT SELECT, INSERT ON payment.ledger TO payment;

CREATE TABLE payment.outbox (
  message_id uuid PRIMARY KEY,
  op_id uuid NOT NULL,
  route text NOT NULL,
  envelope text NOT NULL CHECK (octet_length(envelope) BETWEEN 1 AND 32768),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  due_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 10),
  lease_token uuid, lease_until timestamptz, sent_at timestamptz, parked_at timestamptz, retired_at timestamptz,
  CHECK ((lease_token IS NULL) = (lease_until IS NULL)),
  CHECK (sent_at IS NULL OR (retired_at IS NULL AND parked_at IS NULL))
);
CREATE INDEX outbox_due ON payment.outbox (due_at, message_id)
  WHERE sent_at IS NULL AND parked_at IS NULL AND retired_at IS NULL;
CREATE INDEX outbox_operation ON payment.outbox (op_id, sent_at DESC);
CREATE INDEX outbox_pending ON payment.outbox (created_at) WHERE sent_at IS NULL AND retired_at IS NULL;
GRANT SELECT, INSERT, UPDATE (due_at, attempts, lease_token, lease_until, sent_at, parked_at)
  ON payment.outbox TO payment;

CREATE TABLE payment.quarantine (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), source text NOT NULL, message_id uuid,
  digest bytea NOT NULL, reason text NOT NULL, received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  resolved_at timestamptz, operator text
);
GRANT INSERT ON payment.quarantine TO payment;
INSERT INTO foundation.migrations (version, checksum) VALUES (2, :'checksum');
\endif
COMMIT;
