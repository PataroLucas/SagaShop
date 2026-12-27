#!/bin/sh
set -eu
mkdir -p /run/tls
cp /run/shop/server.crt /run/shop/server.key /run/tls/
chown postgres:postgres /run/tls/*
chmod 600 /run/tls/*
# The image entry point reads the password and runs init scripts as postgres.
mkdir -p /run/bootstrap
cp /run/shop/* /run/bootstrap/
chown postgres:postgres /run/bootstrap/*
chmod 600 /run/bootstrap/*
exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/run/tls/server.crt \
  -c ssl_key_file=/run/tls/server.key -c hba_file=/etc/shop/pg_hba.conf \
  -c ssl_min_protocol_version=TLSv1.2 -c max_connections=64
