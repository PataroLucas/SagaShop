#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."

if [[ -x "$PWD/.tools/node_modules/.bin/node" ]]; then
  export PATH="$PWD/.tools/node_modules/.bin:$PATH"
fi

# Keep this validation independent of other sprints and their running labs.
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cp package.json pnpm-{workspace,lock}.yaml tsconfig.base.json eslint.config.js "$work/"
for unit in apps/ordering apps/inventory packages/contracts packages/service-io; do
  mkdir -p "$work/$unit"
  cp -r "$unit"/{package.json,tsconfig*.json,src} "$work/$unit/"
  for folder in migrations test; do
    if [[ -d "$unit/$folder" ]]; then cp -r "$unit/$folder" "$work/$unit/"; fi
  done
done
mkdir -p "$work/tests" "$work/infrastructure/compose"
cp -r tests/{s3,unit} "$work/tests/"
cp infrastructure/compose/{init.sh,start-db.sh,pg_hba.conf} "$work/infrastructure/compose/"
cd "$work"
pnpm install --frozen-lockfile
pnpm exec eslint apps packages tests --max-warnings 0
pnpm -r run build
pnpm -r run typecheck
pnpm exec vitest run apps packages tests/unit
bash tests/s3/lab.sh
