#!/bin/sh
set -eu
# Run from the workspace root. Limit the rootless API socket to this invocation.
# Match the owner of the 0600 bind mounts without granting DAC override.
if [ "${ENGINE:-docker}" = podman ]; then
  export LAB_USER="${LAB_USER:-0:0}"
  socket_dir=$(mktemp -d)
  export DOCKER_HOST="unix://$socket_dir/podman.sock"
  podman system service -t 0 "$DOCKER_HOST" &
  api=$!
  trap 'kill "$api" 2>/dev/null || true; wait "$api" || true; rm -f "$socket_dir/podman.sock"; rmdir "$socket_dir"' EXIT
  for delay in 1 2 3 4 5; do
    [ -S "$socket_dir/podman.sock" ] && break
    sleep 0.2
  done
else
  export LAB_USER="${LAB_USER:-$(id -u):$(id -g)}"
fi
docker compose "$@"
