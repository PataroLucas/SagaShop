\set app payment
\set version 4
\set label 004
\i /run/recovery/002-tracing.sql
\if :applied
\else
INSERT INTO foundation.migrations(version, checksum) VALUES (:version, :'checksum');
COMMIT;
\endif
