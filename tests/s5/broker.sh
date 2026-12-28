source tests/s5/prepare-broker.sh
lab up -d inventory ordering payment
lab run --rm --use-aliases --no-deps checks node --test --test-timeout=15000 tests/s5/offline.mjs
lab up -d --wait --wait-timeout 50 broker
lab run --rm --use-aliases --no-deps checks node --test --test-timeout=60000 tests/s5/transport.mjs
