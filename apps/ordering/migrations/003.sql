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
CREATE TABLE ordering.requests (
  subject uuid NOT NULL, action text NOT NULL CHECK (action = 'create_order'),
  key_digest bytea NOT NULL, fingerprint bytea NOT NULL,
  status integer CHECK (status IN (202,409)), body jsonb, location text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (subject, action, key_digest),
  CHECK ((status IS NULL) = (body IS NULL)),
  CHECK ((location IS NOT NULL) = (status IS NOT DISTINCT FROM 202))
);

-- The application may lock its own quote for the decision without gaining UPDATE access.
CREATE FUNCTION ordering.lock_quote(owner_id uuid, basket_id uuid, quote_id uuid)
RETURNS SETOF ordering.quotes LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT q.* FROM ordering.quotes q WHERE q.id = quote_id AND q.cart_id = basket_id AND q.subject = owner_id
  FOR SHARE
$$;
REVOKE ALL ON FUNCTION ordering.lock_quote(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ordering.lock_quote(uuid, uuid, uuid) TO ordering;

CREATE TABLE ordering.orders (
  id uuid PRIMARY KEY, subject uuid NOT NULL,
  quote_id uuid UNIQUE NOT NULL REFERENCES ordering.quotes,
  cart_id uuid NOT NULL, cart_version bigint NOT NULL CHECK (cart_version > 0),
  FOREIGN KEY (cart_id, subject) REFERENCES ordering.carts (id, subject),
  UNIQUE (cart_id, cart_version),
  total_cents bigint NOT NULL CHECK (total_cents BETWEEN 1 AND 198000000000),
  currency text NOT NULL CHECK (currency = 'BRL'),
  state text NOT NULL CHECK (state IN ('RESERVING','AUTHORIZING','COMMITTING','CONFIRMED','COMPENSATING','FAILED','CANCELLED')),
  version bigint NOT NULL CHECK (version > 0), reason text,
  created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL
);
CREATE INDEX orders_history ON ordering.orders (subject, created_at DESC, id DESC);
CREATE TABLE ordering.order_lines (
  order_id uuid NOT NULL REFERENCES ordering.orders, sku text COLLATE "C" NOT NULL,
  title text NOT NULL, qty smallint NOT NULL CHECK (qty BETWEEN 1 AND 99),
  unit_cents bigint NOT NULL CHECK (unit_cents BETWEEN 1 AND 100000000),
  offer_version bigint NOT NULL CHECK (offer_version > 0), PRIMARY KEY (order_id, sku)
);
CREATE TABLE ordering.sagas (
  order_id uuid PRIMARY KEY REFERENCES ordering.orders,
  deadline timestamptz NOT NULL, next_check_at timestamptz,
  reserve_op uuid UNIQUE NOT NULL, stock_safe boolean NOT NULL DEFAULT false,
  payment_safe boolean NOT NULL DEFAULT false, review_required boolean NOT NULL DEFAULT false
);
CREATE INDEX sagas_due ON ordering.sagas (next_check_at, order_id) WHERE next_check_at IS NOT NULL;
CREATE TABLE ordering.transitions (
  order_id uuid NOT NULL REFERENCES ordering.orders, version bigint NOT NULL, state text NOT NULL,
  reason text, cause_id text NOT NULL, at timestamptz NOT NULL, PRIMARY KEY (order_id, version)
);
GRANT SELECT, INSERT, UPDATE (status, body, location) ON ordering.requests TO ordering;
GRANT SELECT, INSERT ON ordering.orders, ordering.order_lines, ordering.sagas, ordering.transitions TO ordering;

CREATE TABLE ordering.outbox (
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
CREATE INDEX outbox_due ON ordering.outbox (due_at, message_id)
  WHERE sent_at IS NULL AND parked_at IS NULL AND retired_at IS NULL;
CREATE INDEX outbox_operation ON ordering.outbox (op_id, sent_at DESC);
CREATE INDEX outbox_pending ON ordering.outbox (created_at) WHERE sent_at IS NULL AND retired_at IS NULL;
GRANT SELECT, INSERT, UPDATE (due_at, attempts, lease_token, lease_until, sent_at, parked_at)
  ON ordering.outbox TO ordering;

CREATE TABLE ordering.quarantine (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), source text NOT NULL, message_id uuid,
  digest bytea NOT NULL, reason text NOT NULL, received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  resolved_at timestamptz, operator text
);
GRANT INSERT ON ordering.quarantine TO ordering;
INSERT INTO foundation.migrations (version, checksum) VALUES (3, :'checksum');
\endif
COMMIT;
