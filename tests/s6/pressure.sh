files+=(-f tests/s6/pressure.yaml)
cp "$fixtures/checks/ordering.amqp" "$LAB_DIR/checks/ordering.amqp"
cp "$fixtures/ca.crt" "$LAB_DIR/checks/broker-ca.crt"
node --input-type=module - "$fixtures/broker/definitions.json" <<'JS'
import { readFileSync, writeFileSync } from 'node:fs'
const path = process.argv[2]
const config = JSON.parse(readFileSync(path))
config.queues.find(q => q.name === 'payment.in').arguments['x-max-length'] = 1
writeFileSync(path, JSON.stringify(config))
JS
start_workers
lab run --rm --use-aliases --no-deps checks node --test --test-timeout=410000 tests/s6/pressure.mjs &
runner=$!
barrier block 50
lab stop payment
# Make only the receiver's database unavailable, preserving the other two stores.
lab exec -T -u postgres db psql -X -v ON_ERROR_STOP=1 -U postgres -c 'ALTER DATABASE payment ALLOW_CONNECTIONS false'
signal_test blocked
barrier reopen 330
lab exec -T -u postgres db psql -X -v ON_ERROR_STOP=1 -U postgres -c 'ALTER DATABASE payment ALLOW_CONNECTIONS true'
lab start payment
wait "$runner"
