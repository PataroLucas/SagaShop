# Sourced by the isolated S7 lab. The runner reaches both stores through Grafana.
files+=(-f infrastructure/telemetry/compose.yaml --profile telemetry)
(
  cd "$LAB_DIR"
  mkdir samples dashboard-data
  for name in collector prometheus grafana jaeger; do
    mkdir "$name"
    cp ca.crt "checks/$name.crt" "checks/$name.key" "$name/"
    rm "checks/$name.key"
  done
  # Separate client identities reserve store queries for Grafana and Jaeger writes for the Collector.
  for name in grafana collector; do
    openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 1 \
      -subj "/CN=$name-client" -addext extendedKeyUsage=clientAuth \
      -keyout "$name/client.key" -out "$name/client.crt" 2>/dev/null
  done
  cat ordering/server.crt inventory/server.crt payment/server.crt > collector/senders.crt
  cp grafana/client.crt prometheus/reader.crt
  cp grafana/client.crt jaeger/reader.crt
  cp collector/client.crt jaeger/writer.crt
  openssl rand -hex 32 > grafana/grafana-password
  cp grafana/grafana-password checks/
)
lab run --rm --no-deps --entrypoint /bin/promtool prometheus check config /etc/shop/prometheus.yaml
lab run --rm --no-deps --entrypoint /bin/promtool -v "$PWD/tests/s7:/tests:ro" prometheus test rules /tests/rules.test.yaml
lab up -d jaeger collector prometheus grafana
start_workers
lab run --rm --use-aliases --no-deps -e NODE_EXTRA_CA_CERTS=/run/shop/ca.crt checks \
  node --test --test-timeout=125000 tests/s7/stack.mjs &
runner=$!
barrier stop-collector 55
lab stop collector
signal_test sink-down
barrier stop-broker 30
lab stop -t 15 broker
lab up -d collector
signal_test broker-down
barrier resume 65
lab up -d --wait --wait-timeout 50 broker
signal_test broker-up
wait "$runner"
if [[ "$suite" == s7-demo ]]; then
  address=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$(lab ps -q grafana)")
  printf 'Private Grafana https://grafana:3000/d/shop-checkout (bridge address %s)\n' "$address"
  printf 'Local CA %s/ca.crt, admin password file %s/grafana/grafana-password\n' "$LAB_DIR" "$LAB_DIR"
  read -r -t 900 -p 'Press Enter to remove this lab. Automatic cleanup in 15 minutes. ' || true
fi
