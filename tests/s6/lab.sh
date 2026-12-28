# Sourced inside the disposable project, never against a developer's running stack.
source tests/s5/prepare-broker.sh
files+=(-f tests/s6/compose.yaml)
mkdir "$LAB_DIR/events"
if [[ "$suite" == s6-repair || "$suite" == s6-restore ]]; then source tests/s6/migrate.sh; fi

# File barriers let the host control only its Compose project. The test process
# receives neither a Docker socket nor host credentials.
barrier() {
  local limit=$((SECONDS + $2))
  while [[ ! -f "$LAB_DIR/events/$1" ]]; do
    if ! kill -0 "$runner" 2>/dev/null; then wait "$runner"; return 1; fi
    if (( SECONDS >= limit )); then echo "Timed out waiting for $1" >&2; return 1; fi
    sleep 0.1
  done
}
signal_test() { touch "$LAB_DIR/events/$1"; }
start_workers() {
  lab up -d --wait --wait-timeout 50 broker
  lab up -d inventory ordering payment
}

outage() {
  start_workers
  lab run --rm --use-aliases --no-deps -e "OUTAGE_SECONDS=$1" checks \
    node --test --test-timeout=500000 tests/s6/outage.mjs &
  runner=$!
  barrier ready 40
  lab stop -t 15 broker
  signal_test offline
  barrier restore "$(($1 + 40))"
  lab up -d --wait --wait-timeout 50 broker
  wait "$runner"
  if lab logs ordering inventory payment | grep '"operation":"relay","outcome":"\(returned\|parked\)"'; then
    echo 'Unexpected routing alarm during broker outage' >&2
    return 1
  fi
}
case "$suite" in
  s6-short) outage 20 ;;
  s6-long) outage 300 ;;
  s6-restore) source tests/s6/restore.sh ;;
  s6-repair) source tests/s6/repair.sh ;;
  s6-pressure) source tests/s6/pressure.sh ;;
  s6-restart) source tests/s6/restart.sh ;;
  s6-faults) source tests/s6/faults.sh ;;
esac
