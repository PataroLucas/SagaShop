# Break one route per producer. Restore each binding only after its sender has parked.
node --input-type=module - "$fixtures/broker" <<'JS'
import { readFileSync, writeFileSync } from 'node:fs'
const base = process.argv[2]
const config = JSON.parse(readFileSync(base + '/definitions.json'))
for (const route of ['ReserveStock', 'StockReserved', 'PaymentApproved']) {
  const match = b => b.routing_key === route + '.v1'
  writeFileSync(base + '/' + route + '.json', JSON.stringify({ bindings: config.bindings.filter(match) }))
  config.bindings = config.bindings.filter(b => !match(b))
}
writeFileSync(base + '/definitions.json', JSON.stringify(config))
JS
start_workers
lab run --rm --use-aliases --no-deps checks node --test --test-timeout=55000 tests/s6/repair.mjs &
runner=$!
for route in ReserveStock StockReserved PaymentApproved; do
  barrier "bind-$route" 45
  lab exec -T broker su-exec rabbitmq rabbitmqctl import_definitions "/run/tls/$route.json"
  signal_test "bound-$route"
done
wait "$runner"
