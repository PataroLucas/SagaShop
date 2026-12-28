# Reuse the S4 broker image with the complete S1 route set.
files+=(-f tests/s4/broker.yaml -f tests/s5/broker.yaml)
prepare="$PWD/infrastructure/compose/prepare.mjs"
(cd "$LAB_DIR" && LAB=shop-s1-s4 node "$prepare")
fixtures="$LAB_DIR/.local/shop-s1-s4"
for service in ordering inventory payment; do
  cp "$fixtures/checks/$service.amqp" "$LAB_DIR/$service/broker"
  cp "$fixtures/ca.crt" "$LAB_DIR/$service/broker-ca.crt"
done
