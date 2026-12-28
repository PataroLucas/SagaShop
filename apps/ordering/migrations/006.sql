\set app ordering
\set version 6
\set label 006
\i /run/recovery/002-tracing.sql
\if :applied
\else
ALTER TABLE ordering.requests ADD COLUMN traceparent text
  CHECK (traceparent ~ '^00-[0-9a-f]{32}-[0-9a-f]{16}-0[01]$');
INSERT INTO foundation.migrations(version, checksum) VALUES (:version, :'checksum');
COMMIT;
\endif
