#!/bin/sh
set -eu
mkdir -p /run/tls
# Keep the CLI and server under the same identity, including across restarts.
if [ -f /var/lib/rabbitmq/.erlang.cookie ]; then
  chown rabbitmq:rabbitmq /var/lib/rabbitmq/.erlang.cookie
  chmod 400 /var/lib/rabbitmq/.erlang.cookie
fi
cp /run/shop/* /run/tls/
chown rabbitmq:rabbitmq /run/tls/*
chmod 600 /run/tls/*
exec docker-entrypoint.sh rabbitmq-server
