# Everything, including inconsistent copies, belongs to this fresh lab project.
# No command accepts a source database, external host or archive from the caller.
pg_lab() { lab exec -T -u postgres db "$@"; }
dump_store() { pg_lab pg_dump -U postgres -Fc -d "$1" > "$LAB_DIR/$2.dump"; }
restore_copy() {
  local app=$1 copy=$2
  pg_lab psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 \
    -v db="$copy" -v owner="${app}_migrator" -v app="$app" <<'SQL'
CREATE DATABASE :"db" OWNER :"owner" TEMPLATE template0 ALLOW_CONNECTIONS false;
REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"db" TO :"app";
ALTER DATABASE :"db" ALLOW_CONNECTIONS true;
SQL
  pg_lab pg_restore -U postgres -d "$copy" --exit-on-error --single-transaction < "$LAB_DIR/$copy.dump"
}

dump_store payment stale_payment
dump_store inventory stale_inventory
start_workers
lab run --rm --use-aliases --no-deps checks node --test --test-timeout=95000 tests/s6/seed.mjs &
runner=$!
barrier pause-payment 55
lab stop payment
signal_test payment-offline
barrier pause-inventory 25
lab stop inventory
signal_test inventory-offline
barrier partial-snapshot 25
dump_store ordering partial_ordering
lab start inventory payment
signal_test resume
wait "$runner"
lab stop ordering inventory payment

# A topology snapshot suffices only when every expected queue is drained.
# RabbitMQ samples queue statistics asynchronously. Require fresh idle samples
# after the clients have stopped and bound the wait for outstanding messages.
broker_report() {
  lab exec -T broker su-exec rabbitmq rabbitmqctl -q "$@" --formatter json
}
queue_report() {
  broker_report list_queues -p shop name messages_ready messages_unacknowledged > "$LAB_DIR/${1:-queues}"
}
idle=0
for attempt in {1..12}; do
  queue_report
  if node tests/s6/topology.mjs "$LAB_DIR/queues"; then
    idle=$((idle + 1))
    if (( idle == 2 )); then break; fi
  else
    idle=0
  fi
  sleep 1
done
if (( idle != 2 )); then
  echo 'Broker still has unaccounted deliveries' >&2
  exit 1
fi
broker_report list_bindings -p shop source_name destination_name routing_key > "$LAB_DIR/bindings"
node tests/s6/topology.mjs "$LAB_DIR/queues" "$LAB_DIR/bindings"
for app in ordering inventory payment; do dump_store "$app" "copy_$app"; done
(
  cd "$LAB_DIR"
  sha256sum ./*.dump queues bindings .local/shop-s1-s4/broker/definitions.json > manifest
  sha256sum -c manifest
)
for app in ordering inventory payment; do restore_copy "$app" "copy_$app"; done
restore_copy payment stale_payment
restore_copy inventory stale_inventory
restore_copy ordering partial_ordering
# Recreate only the drained ephemeral broker. Verify the restored routes before
# running any replay probes. No worker or public ingress is started.
lab up -d --no-deps --force-recreate --wait --wait-timeout 50 broker
queue_report restored-queues
broker_report list_bindings -p shop source_name destination_name routing_key > "$LAB_DIR/restored-bindings"
node tests/s6/topology.mjs "$LAB_DIR/restored-queues" "$LAB_DIR/restored-bindings"
lab run --rm --no-deps checks node --test --test-timeout=25000 tests/s6/restore.mjs
