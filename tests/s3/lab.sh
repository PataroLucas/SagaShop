#!/usr/bin/env bash
set -euo pipefail
umask 077
export LAB_DIR LAB_USER ADVISORY_HOST=fixtures
LAB_DIR=$(mktemp -d)
LAB_USER="$(id -u):$(id -g)"
suite=${1:-s3}
files=(-f tests/s3/compose.yaml)
case "$suite" in
  s3) ;;
  s4|s4-broker) files+=(-f tests/s4/compose.yaml) ;;
  s5-payment|s5|s5-broker|s6-short|s6-long|s6-repair|s6-faults|s6-pressure|s6-restart|s6-restore|s7-traces|s7-stack|s7-demo) files+=(-f tests/s4/compose.yaml -f tests/s5/compose.yaml) ;;
  *) exit 2 ;;
esac
if [[ "$suite" == s5 || "$suite" == s5-broker || "$suite" == s[67]-* ]]; then files+=(-f tests/s5/ordering.yaml); fi
if [[ "$suite" == s[67]-* ]]; then files+=(-f tests/s6/migrations.yaml); fi
project="shop-$suite-$(openssl rand -hex 8)"
lab() { docker compose -p "$project" "${files[@]}" "$@"; }
finish() {
  local status=$?
  if [[ -n "${runner:-}" ]] && kill -0 "$runner" 2>/dev/null; then
    lab stop -t 2 checks || echo "Test client stop failed" >&2
    wait "$runner" || status=1
  fi
  if [[ "$status" != 0 ]]; then lab logs --tail 30 inventory ordering || echo "Logs unavailable" >&2; fi
  lab down --volumes --timeout 18 || status=1
  rm -rf -- "$LAB_DIR"
  exit "$status"
}
trap finish EXIT
mkdir "$LAB_DIR"/{db,inventory,ordering,payment,checks}
(
  cd "$LAB_DIR"
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 1 \
    -subj /CN=S3-test -keyout ca.key -out ca.crt 2>/dev/null
  for name in db inventory ordering payment proxy identity; do
    sans="DNS:$name"
    if [[ "$name" == identity ]]; then sans="DNS:identity,DNS:catalog,DNS:inventory"; fi
    openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -subj "/CN=$name" \
      -keyout "$name.key" -out request.csr 2>/dev/null
    openssl x509 -req -in request.csr -CA ca.crt -CAkey ca.key -days 1 -out "$name.crt" \
      -extfile <(echo "subjectAltName=$sans") 2>/dev/null
    if [[ -d "$name" ]]; then
      cp ca.crt "$name/"
      cp "$name.crt" "$name/server.crt"
      cp "$name.key" "$name/server.key"
    fi
  done
  cp ca.crt {identity,ordering,proxy}.{key,crt} checks/
  for name in identity catalog ordering inventory payment; do
    openssl rand -hex 32 > "db/$name"
    openssl rand -hex 32 > "db/${name}_migrator"
    if [[ -d "$name" ]]; then
      cp "db/$name" "$name/db"
      cp "db/${name}_migrator" "checks/$name"
    fi
  done
  openssl rand -hex 32 > db/admin
)
lab up -d --wait --wait-timeout 40 db
migrate() {
  lab exec -T -u postgres db sh -c '
    export PGPASSWORD=$(cat "/run/bootstrap/${1}_migrator") PGSSLMODE=verify-full PGSSLROOTCERT=/run/bootstrap/ca.crt
    exec psql -X -v ON_ERROR_STOP=1 -h db -U "${1}_migrator" -d "$1" -v checksum="$2"
  ' sh "$1" "$2" < "apps/$1/migrations/$3.sql"
}
apply_migration() {
  local app=$1 version=$2 checksum
  checksum=$(cat "apps/$app/migrations/$version.sql" "${@:3}" | sha256sum | cut -d' ' -f1)
  migrate "$app" "$checksum" "$version"
  migrate "$app" "$checksum" "$version"
  if migrate "$app" "$(printf '%064d' 0)" "$version" > "$LAB_DIR/drift" 2>&1; then
    echo "Checksum drift accepted in $app" >&2
    exit 1
  fi
  grep -q "Migration $version checksum mismatch" "$LAB_DIR/drift"
}
for app in inventory ordering; do apply_migration "$app" 002; done
if [[ "$suite" != s3 ]]; then
  apply_migration ordering 003
  apply_migration inventory 003
  cp "$LAB_DIR/ordering/db" "$LAB_DIR/checks/ordering.runtime"
  cp "$LAB_DIR/inventory/db" "$LAB_DIR/checks/inventory.runtime"
fi
if [[ "$suite" == s5* || "$suite" == s[67]-* ]]; then
  apply_migration payment 002
  cp "$LAB_DIR/payment/db" "$LAB_DIR/checks/payment.runtime"
fi
if [[ "$suite" == s5 || "$suite" == s5-broker || "$suite" == s[67]-* ]]; then
  apply_migration ordering 004
  openssl rand 32 > "$LAB_DIR/ordering/cursor"
fi
if [[ "$suite" == s[67]-* ]]; then
  source tests/s6/lab.sh
  exit 0
fi
if [[ "$suite" == s5-broker ]]; then
  source tests/s5/broker.sh
  exit 0
fi
if [[ "$suite" == s4-broker ]]; then
  source tests/s4/broker.sh
  exit 0
fi
lab up -d inventory ordering
lab run --rm --use-aliases --no-deps checks
if [[ "$suite" != s3 ]]; then exit 0; fi

for service in ordering inventory; do
  lab exec -T "$service" node --input-type=module -e '
    import assert from "node:assert/strict"
    for (const [path, status] of [["/live", 200], ["/ready", 200], ["/workers/ready", 503], ["/v1/cart", 404]]) {
      const response = await fetch("http://127.0.0.1:8080" + path, { signal: AbortSignal.timeout(3000) })
      assert.equal(response.status, status, path)
    }'
  echo "PASS $service loopback probes and no application routes"
done

# Substitute a malicious or slow stock peer without exposing test hooks in the services.
lab stop inventory
ADVISORY_HOST=inventory lab run --rm --use-aliases --no-deps -e FAKE_STOCK=1 checks \
  node --test --test-timeout=15000 tests/s3/advisory.mjs
