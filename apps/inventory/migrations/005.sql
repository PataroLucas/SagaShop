\set app inventory
\set version 5
\set label 005
\i /run/recovery/002-tracing.sql
\if :applied
\else
INSERT INTO foundation.migrations(version, checksum) VALUES (:version, :'checksum');
COMMIT;
\endif
