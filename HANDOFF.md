# SagaShop · Cross-PC Session Handoff

- **Date / Time:** 2026-12-29 00:35 (`America/Sao_Paulo`)
- **Branch:** `fix/s3-rev-high` (tracking `origin/fix/s3-rev-high`, branched from `main` at `181b723`)
- **Working tree status at shutdown:** 100% clean (`git status` empty; all S3 remediation checkpoints, `S5-REV` review + ledger updates, and default project skills/rules committed and pushed to `origin/fix/s3-rev-high`)
- **Phase / Status:** Phase 4–7 · `S3-REV-FIX` `IMPLEMENTED_PENDING_REVIEW` (all 6 checkpoints `1A`–`3B` complete & verified); `S1-REV`, `S2-REV`, `S4-REV`, `S5-REV` recorded (`PASS WITH FINDINGS`); `S3-RECHECK`, `S6-REV` and `S7-REV` pending before merge

## Current state (verified before shutdown)

1. **`S3-REV-1` & `S3-REV-2` remediation complete (`1A`–`3B`):**
   - `pnpm check`: **PASS** (ESLint `--max-warnings 0`, strict TypeScript, **186** Vitest tests in 17 files, 9 package builds).
   - `pnpm test:s2-s3`: **PASS** (6 live containers healthy in isolated `shopping` profile, **5/5** E2E groups: `002.sql` checksums & schema owners, sessions/grants/`Idempotency-Key` replay & `409` conflict, cart isolation/`422 invalid_quantity`/exact pricing/`AVAILABLE` & `INSUFFICIENT` advisories, 5 checkout & notification routes closed at `404`, and W3C `traceparent` correlation across `proxy` + `identity` + `catalog` + `ordering` + `inventory` with edge trace reset and log redaction).
   - `pnpm test:s3`: **PASS** (fresh copy: **171** unit tests + **23** integration tests `22+1` + `127.0.0.1:8080` loopback probe checks on `ordering` and `inventory`).
   - `pnpm test:s4`: **PASS** (**29/29**: 27 DB/HTTP/relay + 1 offline + 1 AMQPS transport).
   - `pnpm test:s5`: **PASS** (**28/28**: 6 payment + 18 saga + 1 offline + 3 AMQPS transport).
   - `pnpm test:s2`: **PASS** (**9/9** standalone S2 groups verified in Checkpoint `2B`).
2. **Reviews & project ledgers synced:** `S5-REV` (`docs/reviews/s5.md#s5-rev-independent-review`, 0 Critical, 0 High, 0 Medium, 4 Low `S5-REV-1`–`S5-REV-4`, Phase 2 Reminder #2 verified) and ledger updates in `PROJECT_STATE.md`, `TASKS.md`, `MODEL_ROUTING.md` are committed on `fix/s3-rev-high`.
3. **Project skills & cross-PC workflow synced:** `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.agent/`, `.agents/`, `.claude/`, `.codex/`, `.spec/`, `onpspec.config.json` committed (with `.claude/settings.json` hooks guarded if `graphify` CLI is absent on the target PC).

## Next steps (6:00 AM session)

1. **Record local remediation summary in `docs/reviews/s3.md`** (on authorized Codex `gpt-6.3-astra` `xhigh` route; optional defensive nit: guard `release()` in `packages/service-io/src/index.ts` with a per-request `released` boolean).
2. **Run independent `S3-RECHECK`** on a non-Codex model family (e.g. Antigravity Gemini Neon XHigh / Claude Opus High), re-executing `pnpm check`, `pnpm test:s2`, `pnpm test:s2-s3` and `pnpm test:s3` to close `S3-REV-1` and `S3-REV-2`.
3. **Remaining merge prerequisites:** Owner disposition on open Medium findings (`S1-REV`–`S4-REV`, notably `S4-REV-1`, `S3-REV-3`, `S3-REV-4`) and independent reviews **`S6-REV`** and **`S7-REV`**. Keep public checkout **CLOSED** (`404`) and do not start S8 without separate authorization.

## Files in focus

- `@shop/service-io` & `@shop/runtime` & `@shop/contracts`: `packages/service-io/src/{index,peer,traces}.ts`, `packages/runtime/src/{server,transport}.ts`, `packages/contracts/src/{validation,trace,index}.ts`
- Proxy & Compose provisioning: `apps/proxy/src/main.ts`, `compose.s2.yaml`, `infrastructure/compose/{prepare.mjs,init-core.sh,s2.sh}`
- Regressions & live S2↔S3 suite: `tests/s3/{admission.mjs,lab.sh,support.mjs}`, `packages/runtime/test/forward.test.ts`, `tests/integration/{s2,shopping}.mjs`
- Governance & reviews: `docs/handoffs/S3-REV-FIX.md`, `docs/reviews/s3.md`, `docs/reviews/s5.md`, `PROJECT_STATE.md`, `TASKS.md`, `MODEL_ROUTING.md`

## Technical decisions preserved

- **Opt-in `shopping` Compose profile:** `LAB=shop-s2` keeps the exact 4-service S2 topology; `LAB=shop-s2-s3*` activates `SHOP_S3=1` and `--profile shopping` (`inventory` + `ordering` running `dist/api.js` only, dual-EKU `serverAuth,clientAuth` certs, `127.0.0.1:8080/ready` loopback healthchecks, `SHOP_TRUST_PROXY_TRACE=1`, and checksummed `002.sql` migrations under `*_migrator`).
- **Closed checkout boundary:** `apps/proxy/src/main.ts` routes only B3 (`stock`), B4 (`cart`) and B5 (`quotes`); all 5 order/notification routes remain `404`.
- **Unified W3C correlation:** `proxy` resets untrusted public `traceparent`/`x-trace-id` at the edge and propagates W3C `traceparent` across all internal mTLS hops.

## Environment setup on the other PC (zero secrets stored in Git)

- `.local/` (ephemeral lab CAs, certs, DB passwords) and `.tools/` (local Node/pnpm binaries) are gitignored by design; every test suite (`pnpm test:s2`, `pnpm test:s2-s3`, `pnpm test:s3`, `pnpm test:s4`, `pnpm test:s5`) generates fresh ephemeral credentials automatically via `prepare.mjs` / `lab.sh`.
- **Required tools:** Git, Docker + Docker Compose, OpenSSL, Node `26.15.1` and `pnpm@11.29.1`.
- **Bootstrap on the other PC:**
  ```bash
  git fetch origin
  git switch fix/s3-rev-high && git pull --ff-only origin fix/s3-rev-high
  # Optional on Linux x64 if Node 26.15.1 / pnpm 11.29.1 are not installed globally:
  # npm install --prefix .tools node-linux-x64@26.15.1 pnpm@11.29.1
  # export PATH="$PWD/.tools/node_modules/.bin:$PATH"
  pnpm install --frozen-lockfile
  pnpm check
  ```
- **Optional CLI:** `uv tool install graphifyy` (only needed if generating/querying `graphify-out/`; Claude hooks degrade gracefully if absent).
- When starting the 6:00 AM chat, say **"retomar sessão"** so the agent pulls, reads `HANDOFF.md` + `git log -1 --stat`, summarizes state, and waits for your confirmation before editing code.
