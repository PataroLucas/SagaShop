BEGIN;
SET LOCAL lock_timeout = '500ms';
SET LOCAL statement_timeout = '2s';
LOCK TABLE foundation.migrations IN EXCLUSIVE MODE;
SELECT current_database() = :'app' AND current_user = :'app' || '_migrator'
  AND EXISTS (SELECT FROM foundation.migrations WHERE version = :version - 1)
  AND :'checksum' ~ '^[a-f0-9]{64}$' AS valid_input,
  EXISTS (SELECT FROM foundation.migrations WHERE version = :version) AS applied,
  :'app' || '_replay' AS replay_role \gset
\if :valid_input
\else
  DO $$ BEGIN RAISE EXCEPTION 'Wrong database, migration order or checksum'; END $$;
\endif
\if :applied
  SELECT checksum IS NOT DISTINCT FROM :'checksum' AS matches FROM foundation.migrations WHERE version = :version \gset
  \if :matches
    \echo Migration :label verified
    COMMIT;
    \quit
  \else
    \echo Migration :label checksum mismatch
    DO $$ BEGIN RAISE EXCEPTION 'Recovery migration checksum mismatch'; END $$;
  \endif
\endif
SET LOCAL search_path = pg_catalog, :"app", pg_temp;
CREATE TABLE :"app".repair_audit (
  request_id uuid PRIMARY KEY, actor name NOT NULL,
  action text NOT NULL CHECK (action IN ('RESUME','RETIRE','REISSUE')),
  old_id uuid NOT NULL, new_id uuid, digest bytea NOT NULL CHECK (octet_length(digest)=32),
  outcome text NOT NULL CHECK (outcome IN ('RESUMED','RETIRED','REISSUED','DENIED')),
  at timestamptz NOT NULL DEFAULT clock_timestamp()
);
