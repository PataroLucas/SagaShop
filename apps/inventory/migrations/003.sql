BEGIN;
SET LOCAL lock_timeout = '500ms';
SET LOCAL statement_timeout = '2s';
LOCK TABLE foundation.migrations IN EXCLUSIVE MODE;
SELECT EXISTS (SELECT FROM foundation.migrations WHERE version = 2)
       AND :'checksum' ~ '^[a-f0-9]{64}$' AS valid_input,
       EXISTS (SELECT FROM foundation.migrations WHERE version = 3) AS applied \gset
\if :valid_input
\else
  DO $$ BEGIN RAISE EXCEPTION 'Migration 002 or checksum missing'; END $$;
\endif
\if :applied
  SELECT checksum IS NOT DISTINCT FROM :'checksum' AS matches FROM foundation.migrations WHERE version = 3 \gset
  \if :matches
    \echo Migration 003 verified
  \else
    DO $$ BEGIN RAISE EXCEPTION 'Migration 003 checksum mismatch'; END $$;
  \endif
\else
CREATE TABLE inventory.inbox (
  consumer text NOT NULL CHECK (consumer = 'inventory.in'), message_id uuid NOT NULL,
  fingerprint bytea NOT NULL, processed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (consumer, message_id)
);
CREATE TABLE inventory.reservations (
  order_id uuid PRIMARY KEY, line_digest text NOT NULL CHECK (line_digest ~ '^[a-f0-9]{64}$'),
  reserve_op uuid UNIQUE, held_until timestamptz, state text NOT NULL,
  version bigint NOT NULL DEFAULT 0, updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (state IN ('PENDING','HELD','COMMITTED','EXPIRED','REJECTED','UNDONE')),
  CHECK (state NOT IN ('HELD','COMMITTED','EXPIRED') OR (reserve_op IS NOT NULL AND held_until IS NOT NULL))
);
CREATE INDEX reservations_due ON inventory.reservations (held_until, order_id) WHERE state = 'HELD';
CREATE TABLE inventory.reservation_lines (
  order_id uuid NOT NULL REFERENCES inventory.reservations, sku text COLLATE "C" NOT NULL,
  qty smallint NOT NULL CHECK (qty BETWEEN 1 AND 99), PRIMARY KEY (order_id, sku)
);
CREATE TABLE inventory.movements (
  order_id uuid NOT NULL, sku text NOT NULL REFERENCES inventory.stock,
  FOREIGN KEY (order_id, sku) REFERENCES inventory.reservation_lines,
  effect text NOT NULL, on_hand_delta integer NOT NULL, reserved_delta integer NOT NULL,
  at timestamptz NOT NULL, PRIMARY KEY (order_id, sku, effect),
  CHECK ((effect = 'HOLD' AND on_hand_delta = 0 AND reserved_delta > 0)
      OR (effect = 'COMMIT' AND on_hand_delta < 0 AND reserved_delta = on_hand_delta)
      OR (effect = 'RELEASE' AND on_hand_delta = 0 AND reserved_delta < 0)
      OR (effect = 'RESTOCK' AND on_hand_delta > 0 AND reserved_delta = 0))
);
CREATE TABLE inventory.outcomes (
  order_id uuid NOT NULL REFERENCES inventory.reservations, verb text NOT NULL,
  op_id uuid UNIQUE NOT NULL, fingerprint bytea NOT NULL, result_type text NOT NULL,
  result_payload jsonb NOT NULL, decided_at timestamptz NOT NULL, PRIMARY KEY (order_id, verb)
);
CREATE TABLE inventory.delivery_failures (
  consumer text NOT NULL, message_id uuid NOT NULL, count integer NOT NULL CHECK (count > 0),
  last_error_class text NOT NULL, last_at timestamptz NOT NULL, PRIMARY KEY (consumer, message_id)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON inventory.delivery_failures TO inventory;
GRANT SELECT, INSERT ON inventory.inbox, inventory.reservation_lines, inventory.outcomes TO inventory;
GRANT INSERT ON inventory.movements TO inventory;
GRANT SELECT, INSERT, UPDATE (state, reserve_op, held_until, version, updated_at) ON inventory.reservations TO inventory;
GRANT UPDATE (reserved) ON inventory.stock TO inventory;

CREATE TABLE inventory.outbox (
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
CREATE INDEX outbox_due ON inventory.outbox (due_at, message_id)
  WHERE sent_at IS NULL AND parked_at IS NULL AND retired_at IS NULL;
CREATE INDEX outbox_operation ON inventory.outbox (op_id, sent_at DESC);
CREATE INDEX outbox_pending ON inventory.outbox (created_at) WHERE sent_at IS NULL AND retired_at IS NULL;
GRANT SELECT, INSERT, UPDATE (due_at, attempts, lease_token, lease_until, sent_at, parked_at)
  ON inventory.outbox TO inventory;

CREATE TABLE inventory.quarantine (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), source text NOT NULL, message_id uuid,
  digest bytea NOT NULL, reason text NOT NULL, received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  resolved_at timestamptz, operator text
);
GRANT INSERT ON inventory.quarantine TO inventory;
INSERT INTO foundation.migrations (version, checksum) VALUES (3, :'checksum');
\endif
COMMIT;
