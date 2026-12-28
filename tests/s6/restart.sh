start_workers
lab run --rm --use-aliases --no-deps checks node --test --test-timeout=300000 tests/s6/restart.mjs &
runner=$!
barrier hold 55
lab stop payment
signal_test held
barrier disconnect 85
# Stop the application in place to keep the quorum queues, including the
# already confirmed authorizations, on the live container's ephemeral disk.
broker_app() { lab exec -T broker su-exec rabbitmq rabbitmqctl -q "$1"; }
broker_app stop_app
lab restart ordering inventory
signal_test restarted
barrier recover 105
broker_app start_app
lab start payment
barrier repeat 95
broker_app stop_app
signal_test disconnected
barrier reconnect 20
broker_app start_app
wait "$runner"
