#!/bin/sh
set -eu
# Runs inside the database container as postgres, then authenticates as the restricted operator.
test "$#" -eq 3
export PGSSLMODE=verify-full PGSSLROOTCERT=/run/bootstrap/ca.crt
PGPASSWORD=$(cat /run/bootstrap/identity_operator)
export PGPASSWORD
exec psql -Xq -v ON_ERROR_STOP=1 -h db -U identity_operator -d identity \
  -v subject="$1" -v permission="$2" -v action="$3" <<'SQL'
CALL auth.change_grant(:'subject', :'permission', :'action');
SQL
