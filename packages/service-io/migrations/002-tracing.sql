BEGIN;
SET LOCAL lock_timeout = '500ms';
SET LOCAL statement_timeout = '2s';
LOCK TABLE foundation.migrations IN EXCLUSIVE MODE;
SELECT current_database() = :'app' AND current_user = :'app' || '_migrator'
  AND EXISTS (SELECT FROM foundation.migrations WHERE version = :version - 1)
  AND :'checksum' ~ '^[a-f0-9]{64}$' AS valid_input,
  EXISTS (SELECT FROM foundation.migrations WHERE version = :version) AS applied \gset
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
    DO $$ BEGIN RAISE EXCEPTION 'Trace migration checksum mismatch'; END $$;
  \endif
\endif

-- Only transport references live here. Never rewrite an immutable envelope.
ALTER TABLE :"app".outbox ADD COLUMN traceparent text
  CHECK (traceparent ~ '^00-[0-9a-f]{32}-[0-9a-f]{16}-0[01]$');
