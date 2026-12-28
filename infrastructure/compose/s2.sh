#!/bin/sh
set -eu
export LAB="${LAB:-shop-s2}"
case "$LAB" in
  shop-s2) export HTTPS_PORT=8443 ;;
  shop-s2-test-*) export HTTPS_PORT=9443 ;;
  *) exit 2 ;;
esac
printf '%s\n' "$LAB" | grep -Eq '^shop-s2(-test-[a-f0-9]{10})?$'
test -f ".local/$LAB/proxy/server.key"
exec sh infrastructure/compose/lab.sh -p "$LAB" -f compose.s2.yaml "$@"
