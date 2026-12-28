files+=(-f tests/s6/faults.yaml)
cp "$fixtures/checks/ordering.amqp" "$LAB_DIR/checks/ordering.amqp"
cp "$fixtures/ca.crt" "$LAB_DIR/checks/broker-ca.crt"
start_workers
lab run --rm --use-aliases --no-deps checks node --test --test-timeout=45000 tests/s6/faults.mjs &
runner=$!
for phase in before-commit before-ack during-ack after-confirm; do
  barrier "killed-$phase" 55
  container=$(lab ps -aq payment)
  result=$(timeout 10 docker wait "$container")
  echo "$phase exit $result"
  [[ "$result" == 137 ]]
  signal_test "stopped-$phase"
  barrier "resume-$phase" 15
  lab start payment
  signal_test "started-$phase"
done
wait "$runner"
