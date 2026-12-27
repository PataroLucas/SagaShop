#!/bin/sh
set -eu

for service in identity catalog ordering inventory payment; do
  runtime_password=$(cat "/run/bootstrap/$service")
  owner_password=$(cat "/run/bootstrap/${service}_migrator")
  export runtime_password owner_password
  psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres -v app="$service" -v owner="${service}_migrator" <<'SQL'
\getenv runtime_password runtime_password
\getenv owner_password owner_password
CREATE ROLE :"owner" LOGIN PASSWORD :'owner_password' NOSUPERUSER NOCREATEDB NOCREATEROLE;
CREATE ROLE :"app" LOGIN PASSWORD :'runtime_password' NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT 8;
CREATE DATABASE :"app" OWNER :"owner";
REVOKE ALL ON DATABASE :"app" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"app" TO :"app";
SQL
  psql -X -v ON_ERROR_STOP=1 -U postgres -d "$service" -v app="$service" -v owner="${service}_migrator" <<'SQL'
BEGIN;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
SET LOCAL ROLE :"owner";
CREATE SCHEMA foundation;
CREATE TABLE foundation.migrations (
  version integer PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO foundation.migrations(version) VALUES (1);
GRANT USAGE ON SCHEMA foundation TO :"app";
GRANT SELECT ON foundation.migrations TO :"app";
COMMIT;
SQL
done
psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres <<'SQL'
REVOKE ALL ON DATABASE postgres FROM PUBLIC;
REVOKE ALL ON DATABASE template1 FROM PUBLIC;
SQL
