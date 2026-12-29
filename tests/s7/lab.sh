apply_migration ordering 006 packages/service-io/migrations/002-tracing.sql
apply_migration inventory 005 packages/service-io/migrations/002-tracing.sql
apply_migration payment 004 packages/service-io/migrations/002-tracing.sql
apply_migration ordering 007 packages/service-io/migrations/003-metrics.sql
apply_migration inventory 006 packages/service-io/migrations/003-metrics.sql
apply_migration payment 005 packages/service-io/migrations/003-metrics.sql
files+=(-f tests/s7/compose.yaml)
(
  cd "$LAB_DIR"
  names=(collector prometheus)
  if [[ "$suite" != s7-traces ]]; then names+=(grafana jaeger); fi
  for name in "${names[@]}"; do
    openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -subj "/CN=$name" \
      -keyout "checks/$name.key" -out "$name.csr" 2>/dev/null
    openssl x509 -req -in "$name.csr" -CA ca.crt -CAkey ca.key -days 1 -out "checks/$name.crt" \
      -extfile <(echo "subjectAltName=DNS:$name") 2>/dev/null
  done
)
if [[ "$suite" != s7-traces ]]; then
  source tests/s7/stack.sh
  return
fi
files+=(-f tests/s7/fake.yaml)
start_workers
lab run --rm --use-aliases --no-deps checks node --test --test-timeout=40000 tests/s7/traces.mjs &
runner=$!
barrier disconnect 40
lab stop broker
signal_test disconnected
barrier accepted 20
lab restart ordering
lab up -d --wait --wait-timeout 50 broker
signal_test reconnected
wait "$runner"
lab logs --no-log-prefix ordering inventory payment > "$LAB_DIR/events/services.log"
node tests/s7/logs.mjs "$LAB_DIR/events"
