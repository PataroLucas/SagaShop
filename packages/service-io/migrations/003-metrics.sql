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
    DO $$ BEGIN RAISE EXCEPTION 'Metrics migration checksum mismatch'; END $$;
  \endif
\endif

-- Give the runtime aggregate access only. Payloads and quarantine details stay private.
CREATE VIEW :"app".transport_metrics AS
SELECT count(*) AS outbox_pending,
  coalesce(extract(epoch FROM statement_timestamp() - min(created_at)), 0) AS outbox_oldest_seconds,
  count(*) FILTER (WHERE parked_at IS NOT NULL) AS outbox_parked,
  (SELECT count(*) FROM :"app".quarantine WHERE resolved_at IS NULL) AS quarantine
FROM :"app".outbox WHERE sent_at IS NULL AND retired_at IS NULL;
