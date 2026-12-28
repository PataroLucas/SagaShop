# Break routes for all three producers. Restore each binding only after its sender has parked.
node --input-type=module - "$fixtures/broker" <<'JS'
import { readFileSync, writeFileSync } from 'node:fs'
const base = process.argv[2]
const config = JSON.parse(readFileSync(base + '/definitions.json'))
for (const route of ['UndoStock', 'ReserveStock', 'StockReserved', 'PaymentApproved']) {
  const match = b => b.routing_key === route + '.v1'
  writeFileSync(base + '/' + route + '.json', JSON.stringify({ bindings: config.bindings.filter(match) }))
  config.bindings = config.bindings.filter(b => !match(b))
}
writeFileSync(base + '/definitions.json', JSON.stringify(config))
JS
start_workers
lab run --rm --use-aliases --no-deps checks node --test --test-timeout=55000 tests/s6/repair.mjs &
runner=$!
for route in UndoStock ReserveStock StockReserved PaymentApproved; do
  barrier "bind-$route" 45
  lab exec -T broker su-exec rabbitmq rabbitmqctl import_definitions "/run/tls/$route.json"
  signal_test "bound-$route"
done
wait "$runner"
# Two reserve commands and one each for undo, reservation and approval.
# Ten returns per publication series must raise nine warnings and one park.
lab logs ordering inventory payment | awk '
  /"operation":"relay","outcome":"returned"/ { returned++ }
  /"operation":"relay","outcome":"parked"/ { parked++ }
  /"operation":"compensation","outcome":"escalated"/ { escalated++ }
  END { if (returned != 45 || parked != 5 || escalated != 2) {
    print "Unexpected counts", returned, parked, escalated > "/dev/stderr"
    exit 1
  } }'
