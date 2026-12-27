#!/bin/sh
set -eu
# Run from the workspace root. Limit the rootless API socket to this invocation.
if [ "${ENGINE:-docker}" = podman ]; then
  socket_dir=$(mktemp -d)
  export DOCKER_HOST="unix://$socket_dir/podman.sock"
  podman system service -t 0 "$DOCKER_HOST" &
  api=$!
  trap 'kill "$api" 2>/dev/null || true; wait "$api" || true; rm -f "$socket_dir/podman.sock"; rmdir "$socket_dir"' EXIT
  for delay in 1 2 3 4 5; do
    [ -S "$socket_dir/podman.sock" ] && break
    sleep 0.2
  done
fi
docker compose "$@"
