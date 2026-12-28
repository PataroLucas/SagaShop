files+=(-f tests/s7/compose.yaml)
(
  cd "$LAB_DIR"
  openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -subj /CN=collector \
    -keyout checks/collector.key -out collector.csr 2>/dev/null
  openssl x509 -req -in collector.csr -CA ca.crt -CAkey ca.key -days 1 -out checks/collector.crt \
    -extfile <(echo 'subjectAltName=DNS:collector') 2>/dev/null
)
start_workers
lab run --rm --use-aliases --no-deps checks node --test --test-timeout=40000 tests/s7/traces.mjs
lab logs --no-log-prefix ordering inventory payment > "$LAB_DIR/events/services.log"
node tests/s7/logs.mjs "$LAB_DIR/events"
