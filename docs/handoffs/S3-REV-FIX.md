# Handoff · S3-REV High Findings Remediation (`S3-REV-1` & `S3-REV-2`)

- **Task ID:** `S3-REV-FIX` (mandatory High findings blocking merge from [docs/reviews/s3.md](../reviews/s3.md#s3-rev-independent-review))
- **Sprint / Phase:** Phase 4 · S3 remediation (unblocking S3–S5 merge; public checkout stays **CLOSED**; no S8 work)
- **Authorized implementation route:** OpenAI Codex · `gpt-6.3-astra` · `reasoningEffort: xhigh` (explicitly authorized by owner on 2026-12-29 `America/Sao_Paulo` with remote checkpoint pushes for cross-PC continuity)
- **Implementation and checkpoint pushes:** OpenAI Codex · executed model `gpt-6.3-astra` · requested effort `xhigh` (`1A`–`3A` commits + `3B` code); Antigravity · Gemini Neon captured/verified untouched `3B` files after Codex hit usage limit at `2026-12-29 00:27:59 -03` (reset reported at `01:49 AM`) and pushed to `origin/fix/s3-rev-high`.
- **Branch:** `fix/s3-rev-high` (branched from `main` at `181b723`)
- **Remote:** `origin` (`git@github.com:PataroLucas/SagaShop.git`)
- **Status:** `IMPLEMENTED_PENDING_REVIEW` · All 6 checkpoints (`1A`–`3B`) + `pnpm check`, `pnpm test:s2-s3`, `pnpm test:s3`, `pnpm test:s4` and `pnpm test:s5` passed and pushed on `origin/fix/s3-rev-high`. Ready for `docs/reviews/s3.md` local summary and independent `S3-RECHECK` before merge.

## Ordered stages

| Stage | Scope | Target files | Required checks | Status |
| --- | --- | --- | --- | --- |
| **Stage 1 · `S3-REV-1`** | Port `S2-F1` pre-body admission into `@shop/service-io` (`onRequest` mTLS peer SAN, `active >= 32`, `Cookie`/`Content-Encoding`/duplicate-header/URL/bodyless-route/Bearer checks), add RFC 9457 `frameworkErrors`, add loopback `127.0.0.1:8080` probe listener and restrict `/live`, `/ready`, `/workers/ready` on `8443` to authorized callers only, plus regressions. | `packages/service-io/src/index.ts`, `packages/service-io/test/*`, `tests/s3/*` | `pnpm check`, `bash tests/s3/check.sh` | `IMPLEMENTED_PENDING_REVIEW` |
| **Stage 2 · `S3-REV-2a`** | Fix `@shop/runtime` & `apps/proxy` S2↔S3 wire/header/error/trace gaps: forward/validate `Idempotency-Key` and `Location`, preserve `422 invalid_quantity` on `PUT /v1/cart/items/{sku}`, unify trace propagation (`traceparent` across S2↔S3 hops while preserving S2 tests), add B3/B4/B5 routes to `apps/proxy/src/main.ts` while keeping S4/S5 checkout routes **CLOSED**. | `packages/runtime/src/{server,transport}.ts`, `apps/proxy/src/main.ts`, `packages/service-io/src/{index,peer}.ts`, unit tests | `pnpm check`, `pnpm test:s2` | `IMPLEMENTED_PENDING_REVIEW` |
| **Stage 3 · `S3-REV-2b`** | Align Compose cert provisioning (`ordering`/`inventory` `serverAuth,clientAuth`), loopback `127.0.0.1:8080` probes, checksummed `002.sql` migrations, and add a live end-to-end S2↔S3 integration test (`proxy` → `identity` + `catalog` + `inventory` + `ordering` for B3/B4/B5, verifying public `/v1/orders` stays `404`). | `infrastructure/compose/{prepare.mjs,init-core.sh}`, `compose.s2.yaml` (or joint overlay), `tests/integration/*` | `pnpm check`, `pnpm test:s2`, `pnpm test:s3`, joint S2+S3 test, `pnpm test:s4` / `pnpm test:s5` regression | `IMPLEMENTED_PENDING_REVIEW` |

## Completed checkpoints

- **1A** (from `f0ca85a`) · Moved service and route SAN checks, header validation, bearer checks and the 32-request limit ahead of parsing. Sanitized router failures, isolated loopback probes and restricted mTLS probes to the proxy. Readiness checks draining again after SQL. Five targeted mTLS regressions failed before the fix and passed after it. The GET body fixture now declares its length. After correcting Fastify reply typing, `pnpm check` passed with 180 tests in 16 files, strict types, lint and nine builds. Files include `packages/service-io/src/index.ts`.
- **1B tests** (from `f190c22`) · Added five mTLS regression cases covering withheld bodies, caller restrictions, saturation and recovery, header hygiene and malformed paths. Both services now have executable loopback checks. `pnpm check` passed with 180 tests, lint, strict types and nine builds. `bash -n tests/s3/lab.sh` passed. The full S3 suite is pending. Files include `tests/s3/admission.mjs`, `tests/s3/lab.sh`, `tests/s3/suite.mjs`, `tests/s3/support.mjs`.
- **1B** (from `20564d0`) · Verified the admission and loopback regressions with real PostgreSQL and mTLS in `shop-s3-97c441e237bbbb56`. `bash tests/s3/check.sh` passed with 171 isolated unit tests, 22 integration tests and one advisory test. Both loopback checks passed. Container, network and volume inventories matched the starting snapshot. The separate skills commit `20564d0` was already on the remote.
- **2A** (from `039e8d0`) · Validated and forwarded keyed requests and single contract-approved Location headers. Shared the cart error classifier and W3C parser across both adapters. The edge resets incoming traces. The joint Compose lab must set `SHOP_TRUST_PROXY_TRACE=1` for authenticated proxy hops. Private fixtures retain their existing trace boundary. The isolated HTTPS probe went from five 400s to 201, 400, 400, 422 and 422 for valid, duplicate, malformed keys and quantities 0 and 100. All eight targeted tests and `pnpm check` passed (186 tests in 17 files, lint, strict types and nine builds). Files include `packages/contracts/src/index.ts`, `packages/contracts/src/validation.ts`, `packages/contracts/src/trace.ts`, `packages/runtime/src/server.ts`, `packages/runtime/src/transport.ts`, `packages/runtime/test/forward.test.ts`, `packages/service-io/src/index.ts`, `packages/service-io/src/peer.ts`, `packages/service-io/src/traces.ts`, `packages/service-io/test/traces.test.ts`.
- **2B routes** (from `f56eb82`) · Exposed six B3–B5 operations, added bounded Inventory and Ordering upstreams and closed their agents on shutdown. The Ordering entry point remains unchanged. `pnpm check` passed (186 tests, lint, strict types and nine builds). An isolated HTTPS check against the built proxy changed the six protected paths from 404 to 401 without a bearer. All five order and notification paths still returned 404. Files include `apps/proxy/src/main.ts`.
- **2B** (from `4fe00bb`) · Verified all nine S2 check groups against the expanded proxy in `shop-s2-test-a1dc789ec6`, including Identity races, Catalog, HTTPS, limits, redaction and cross-service correlation. An offline install lacked cached registry metadata. A clean `pnpm install --frozen-lockfile` and `pnpm test:s2` passed. The disposable copy, containers, networks and database volume were removed.
- **3A** (from `2476369`) · Added the opt-in `shopping` profile for `shop-s2-s3` and its disposable test projects. The launcher selects S3 services and checksum migrations together. Ordering runs only `dist/api.js`. Both owners use their own DB credentials, dual-purpose mTLS certificates and loopback readiness checks. The isolated provisioning check initially rejected the new lab name. It now verifies four S2 services versus six joint services, one published loopback port, exact certificate SAN and both EKUs, password pairing and the probe definitions. Shell syntax and `pnpm check` passed with 186 tests, lint, strict types and nine builds. Live migrations are pending. Files include `infrastructure/compose/prepare.mjs`, `infrastructure/compose/init-core.sh`, `infrastructure/compose/s2.sh`, `compose.s2.yaml`.
- **3B live S2↔S3 E2E** (`9c717bc`, from `2f8a158`) · Codex wrote `package.json` (`test:s2-s3`), `tests/integration/s2.mjs` (`--shopping` runner with full volume/dir cleanup) and `tests/integration/shopping.mjs` (full live proxy→identity+catalog+inventory+ordering suite), then hit OpenAI's usage limit at `00:27:59 -03` (reset `01:49 AM`) as `pnpm check` started. Antigravity safety-net verified Codex's untouched files with `pnpm check` (186 tests in 17 files, lint `--max-warnings 0`, strict types, 9 builds) and `pnpm test:s2-s3` (`shop-s2-s3-test-28c7cd21a3`, 5/5 check groups passed, clean teardown of containers, volume, networks and `.local/shop-s2-s3-test-*`), then committed and pushed to `origin/fix/s3-rev-high`.
- **3B regressions** (from `9c717bc`) · Executed `pnpm test:s3` (fresh copy: 171 unit tests + 22 integration + 1 advisory + `ordering`/`inventory` loopback probes), `pnpm test:s4` (27 DB/HTTP/relay + 1 offline + 1 AMQPS transport = 29/29) and `pnpm test:s5` (6 payment + 18 saga + 1 offline + 3 AMQPS transport = 28/28) — all passed with zero leftover Docker containers (`docker ps` empty). Standalone `pnpm test:s2` passed 9/9 groups in `2B` (`shop-s2-test-a1dc789ec6`; re-verify in `S3-RECHECK`). Remaining before merge: record local correction summary in `docs/reviews/s3.md` and run independent `S3-RECHECK` on a non-Codex model family.

## Resume instructions on another computer

1. Run:
   ```bash
   git fetch origin
   git switch fix/s3-rev-high
   git merge --ff-only origin/fix/s3-rev-high
   git log -n 5 --stat
   ```
2. Read `HANDOFF.md` and `docs/handoffs/S3-REV-FIX.md` (this file).
3. Ensure Node `26.15.1`, `pnpm@11.29.1`, `openssl` and Docker Compose are available, then run `pnpm install --frozen-lockfile`.
4. Continue on **OpenAI Codex `gpt-6.3-astra` (`xhigh`)** from the first stage whose status is `PARTIAL` or `PENDING` above.
5. After all 3 stages pass locally, run independent re-check (`S3-RECHECK` on a non-Codex model family) before merging `fix/s3-rev-high` into `main`.

## Non-goals & preserved constraints

- Do **NOT** open public checkout (`POST /v1/orders`, `GET /v1/orders*`, `POST /v1/orders/{id}/cancel`, `GET /v1/notifications`) on `apps/proxy/src/main.ts` or `apps/ordering/src/api.ts`.
- Do **NOT** modify existing `.local/*` lab volumes, `shop-s1`, `shop-s2`, or unrelated working-tree files.
- Never copy or commit secrets, keys, bearer tokens or credentials.
