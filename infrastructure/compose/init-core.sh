#!/bin/sh
set -eu
operator_password=$(cat /run/bootstrap/identity_operator)
export operator_password
psql -X -v ON_ERROR_STOP=1 -U postgres -d identity <<'SQL'
\getenv operator_password operator_password
CREATE ROLE identity_operator LOGIN PASSWORD :'operator_password' CONNECTION LIMIT 1;
GRANT CONNECT ON DATABASE identity TO identity_operator;
SQL
unset operator_password
for service in identity catalog; do
  psql -X -v ON_ERROR_STOP=1 -U postgres -d "$service" -f "/migrations/$service/002.sql"
done
if [ "${SHOP_S3:-0}" = 1 ]; then
  for service in inventory ordering; do
    migration="/migrations/$service/002.sql"
    checksum=$(sha256sum "$migration")
    PGOPTIONS="-c role=${service}_migrator" psql -X -v ON_ERROR_STOP=1 -U postgres -d "$service" \
      -v checksum="${checksum%% *}" -f "$migration"
  done
fi
