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
CREATE SCHEMA inventory;
CREATE TABLE inventory.stock (
  sku text COLLATE "C" PRIMARY KEY CHECK (sku ~ '^[A-Z0-9_-]{1,32}$'),
  on_hand bigint NOT NULL CHECK (on_hand BETWEEN 0 AND 9007199254740991),
  reserved bigint NOT NULL DEFAULT 0 CHECK (reserved BETWEEN 0 AND on_hand),
  version bigint NOT NULL CHECK (version BETWEEN 1 AND 9007199254740991)
);
CREATE TABLE inventory.requests (
  subject uuid NOT NULL,
  action text NOT NULL CHECK (action = 'adjust_stock'),
  key_digest bytea NOT NULL,
  fingerprint bytea NOT NULL,
  status integer CHECK (status IN (201,409)),
  body jsonb,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (subject, action, key_digest),
  CHECK ((status IS NULL) = (body IS NULL))
);
CREATE TABLE inventory.adjustments (
  id uuid PRIMARY KEY,
  sku text NOT NULL REFERENCES inventory.stock,
  actor uuid NOT NULL,
  key_digest bytea NOT NULL,
  delta integer NOT NULL CHECK (delta BETWEEN -1000000 AND 1000000 AND delta <> 0),
  reason text NOT NULL CHECK (reason = 'CORRECTION' OR (reason = 'RECEIPT' AND delta > 0)),
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (actor, key_digest)
);
GRANT USAGE ON SCHEMA inventory TO inventory;
GRANT SELECT, INSERT, UPDATE (on_hand, version) ON inventory.stock TO inventory;
GRANT SELECT, INSERT, UPDATE (status, body) ON inventory.requests TO inventory;
GRANT INSERT ON inventory.adjustments TO inventory;
INSERT INTO foundation.migrations (version, checksum) VALUES (2, :'checksum');
\endif
COMMIT;
