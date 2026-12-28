# Sourced only in the disposable S4 broker lab. Reuse the approved S1 bindings and roles.
files+=(-f tests/s4/broker.yaml)
prepare="$PWD/infrastructure/compose/prepare.mjs"
(cd "$LAB_DIR" && LAB=shop-s1-s4 node "$prepare")
fixtures="$LAB_DIR/.local/shop-s1-s4"
# Deliberately omit just the rejection binding in this disposable broker to test mandatory returns.
node --input-type=module - "$fixtures/broker/definitions.json" <<'JS'
import { readFileSync, writeFileSync } from 'node:fs'
const file = process.argv[2]
const config = JSON.parse(readFileSync(file))
config.bindings = config.bindings.filter(b => b.routing_key !== 'StockRejected.v1')
writeFileSync(file, JSON.stringify(config))
JS
for service in ordering inventory; do
  cp "$fixtures/checks/$service.amqp" "$LAB_DIR/$service/broker"
  cp "$fixtures/ca.crt" "$LAB_DIR/$service/broker-ca.crt"
done
cp "$fixtures/checks/ordering.amqp" "$LAB_DIR/checks/ordering.amqp"
cp "$fixtures/ca.crt" "$LAB_DIR/checks/broker-ca.crt"
lab up -d inventory ordering
lab run --rm --use-aliases --no-deps checks node --test --test-timeout=15000 tests/s4/offline.mjs
lab up -d --wait --wait-timeout 50 broker
lab run --rm --use-aliases --no-deps checks node --test --test-timeout=40000 tests/s4/transport.mjs
