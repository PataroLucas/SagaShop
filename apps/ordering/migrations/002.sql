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
CREATE SCHEMA ordering;
CREATE TABLE ordering.carts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject uuid UNIQUE NOT NULL,
  UNIQUE (id, subject),
  version bigint NOT NULL DEFAULT 0 CHECK (version BETWEEN 0 AND 9007199254740991),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE ordering.cart_lines (
  cart_id uuid NOT NULL REFERENCES ordering.carts,
  sku text COLLATE "C" NOT NULL CHECK (sku ~ '^[A-Z0-9_-]{1,32}$'),
  qty smallint NOT NULL CHECK (qty BETWEEN 1 AND 99),
  PRIMARY KEY (cart_id, sku)
);
CREATE TABLE ordering.quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject uuid NOT NULL,
  cart_id uuid NOT NULL,
  cart_version bigint NOT NULL CHECK (cart_version BETWEEN 1 AND 9007199254740991),
  currency text NOT NULL CHECK (currency = 'BRL'),
  total_cents bigint NOT NULL CHECK (total_cents BETWEEN 1 AND 198000000000),
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (expires_at = issued_at + interval '120 seconds'),
  FOREIGN KEY (cart_id, subject) REFERENCES ordering.carts (id, subject)
);
CREATE INDEX quotes_expiry ON ordering.quotes (expires_at);
CREATE TABLE ordering.quote_lines (
  quote_id uuid NOT NULL REFERENCES ordering.quotes,
  sku text COLLATE "C" NOT NULL CHECK (sku ~ '^[A-Z0-9_-]{1,32}$'),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 160),
  qty smallint NOT NULL CHECK (qty BETWEEN 1 AND 99),
  unit_cents bigint NOT NULL CHECK (unit_cents BETWEEN 1 AND 100000000),
  offer_version bigint NOT NULL CHECK (offer_version BETWEEN 1 AND 9007199254740991),
  advisory text NOT NULL CHECK (advisory IN ('AVAILABLE','INSUFFICIENT','UNKNOWN')),
  PRIMARY KEY (quote_id, sku)
);
GRANT SELECT, INSERT ON ordering.quotes, ordering.quote_lines TO ordering;
GRANT USAGE ON SCHEMA ordering TO ordering;
GRANT SELECT, INSERT, UPDATE (version, updated_at) ON ordering.carts TO ordering;
GRANT SELECT, INSERT, UPDATE (qty), DELETE ON ordering.cart_lines TO ordering;
INSERT INTO foundation.migrations (version, checksum) VALUES (2, :'checksum');
\endif
COMMIT;
