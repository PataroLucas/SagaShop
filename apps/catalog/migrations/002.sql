BEGIN;
SET LOCAL ROLE catalog_migrator;
CREATE SCHEMA store;
REVOKE ALL ON SCHEMA store FROM PUBLIC;

CREATE TABLE store.categories (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  slug text COLLATE "C" NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9-]{1,64}$'),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0)
);
CREATE TABLE store.products (
  sku text COLLATE "C" PRIMARY KEY CHECK (sku ~ '^[A-Z0-9_-]{1,32}$'),
  category_id uuid NOT NULL REFERENCES store.categories,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  description text NOT NULL CHECK (length(description) <= 2000),
  unit_cents integer NOT NULL CHECK (unit_cents BETWEEN 1 AND 100000000),
  currency text NOT NULL CHECK (currency = 'BRL'),
  active boolean NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX products_active ON store.products(sku) WHERE active;
CREATE INDEX products_by_category ON store.products(category_id, sku) WHERE active;

CREATE TABLE store.audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor uuid NOT NULL,
  action text NOT NULL,
  resource text NOT NULL,
  decision text NOT NULL CHECK (decision IN ('accepted', 'denied', 'conflict')),
  request_id text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

GRANT USAGE ON SCHEMA store TO catalog;
GRANT SELECT, INSERT(id, name, slug), UPDATE(name, slug, version) ON store.categories TO catalog;
GRANT SELECT, INSERT(sku, category_id, title, description, unit_cents, currency, active),
  UPDATE(category_id, title, description, unit_cents, currency, active, version, updated_at)
  ON store.products TO catalog;
GRANT INSERT(actor, action, resource, decision, request_id) ON store.audit TO catalog;
INSERT INTO foundation.migrations(version) VALUES (2);
COMMIT;
