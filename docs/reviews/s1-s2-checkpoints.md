# S1 and S2 recovery checkpoints

2026-12-28 · Phases 3 and 4 · OpenAI Codex `gpt-6.3-astra` at xhigh

The owner requested separate commits for the outstanding foundation, HTTPS, Identity and Catalog work. The series starts at `0b927b9556fe`, after the [S3 checkpoints](s3.md#recovery-checkpoints). Returning to the start of this series retains the previously published S3 code. The sprint names indicate ownership. The table follows commit order.

## Locate a regression

| Commit | Scope and files to inspect | Verification |
| --- | --- | --- |
| `61526d6be857` | **S1 · Wire validation.** The message decoder and its regression test in [contracts](../../packages/contracts/src/messages.ts) cover fractional centavos. The [HTTP contract](../contracts/http.md) explains the UTF-8 limit and protected responses. | 116 contract tests, lint, strict types and build. |
| `c4e9c8bbf176` | **S1 · Infrastructure.** [Compose](../../compose.yaml), the lab launcher and the RabbitMQ listener settings control file ownership and exposure. [F2](../../tests/integration/f2.mjs), the network client and the broker fixtures check permissions, bindings and persistence. | The F2 restart exercise preserved a durable delivery and five database migration timestamps. |
| `d37dff351a04` | **S1 · Ordering.** The [process entry point](../../apps/ordering/src/main.ts) starts health probes, PostgreSQL and RabbitMQ. Admission reserves queue space for cancellation. The health suite and [F4](../../tests/integration/f4.mjs) exercise overload, outages and shutdown. | 135 staged workspace tests and the F4 fault run, including recovery and shutdown during a blocked probe. |
| `010b7fe49dbc` | **S1 · Import rules.** The [ESLint rule](../../eslint.config.js) and [boundary tests](../../tests/unit/boundaries.test.ts) check type imports. The root lint script includes tests and infrastructure. | Workspace lint and 10 boundary cases. |
| `5f1de2552715` | **S2 · Runtime.** The [shared package](../../packages/runtime/package.json) groups database access, admission permits, server and transport helpers. The workspace manifest, lockfile, lint rule and tests wire in its public exports. | Workspace lint, shared build, runtime typecheck and 13 boundary and permit tests. |
| `481ddc71670b` | **S2 · HTTPS.** The [proxy](../../apps/proxy/src/main.ts) and limit tests cover public access and traffic controls. | Lint, typecheck, build and the proxy limit test. |
| `323798de386b` | **S2 · B1.** The [Identity service](../../apps/identity/src/main.ts), password helper, tests and migration cover accounts, sessions and permissions. | Lint, typecheck, build and two password tests. |
| `62bc99f7593f` | **S2 · B2.** The [Catalog service](../../apps/catalog/src/main.ts), migration, page tests, read and staff modules cover browsing, price batches and edits. | Lint, typecheck, build and two page tests. |
| `a7bebce08275` | **S2 · Integration.** [Compose](../../compose.s2.yaml), certificate preparation, database initialization and grant tooling run the services together. The [integration runner](../../tests/integration/s2.mjs) exercises HTTPS, session races, grants, service identities and Catalog. | Frozen install, lint, strict types, builds, 149 workspace tests, the S2 HTTPS lab and the isolated S3 run (143 Vitest tests and 18 integration tests). |
| `c11a047d922f` | **Sprint records.** The S1 and S2 guides, review records, roadmap, verification matrix and threat model preserve the review scope and local evidence. | Checked relative file targets. |
| `f0fe50c38ad2` | **Project records.** The root documents capture the project handoff, approval scope, model routing, current state and task ledger. | Documentation and scope checks. |

The last commit adds this guide and a README link. For changes shared across several checkpoints, each commit message identifies the part that changed.

**Test scope.** Each row reports the checks run for that stage. The workspace and S3 suites overlap. The complete lab run used the same code, manifests, Compose files and test scripts as the final staged version. No service code was changed to prepare this series.

## Try a previous version safely

Run this from the repository root with Bash, Node 26.15.1, pnpm 11.29.1, OpenSSL and Docker Compose. Choose a revision from the table. The example tests the combined S2 lab in a temporary directory and leaves local edits in place.

```bash
(
  set -euo pipefail
  revision=a7bebce08275
  export PATH="$PWD/.tools/node_modules/.bin:$PATH"
  snapshot=$(mktemp -d)
  trap 'rm -rf -- "$snapshot"' EXIT
  git archive "$revision" apps packages infrastructure tests package.json \
    pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json eslint.config.js 'compose*.yaml' \
    | tar -x -C "$snapshot"
  cd "$snapshot"
  pnpm install --frozen-lockfile
  pnpm check
  if [[ -f compose.s2.yaml ]]; then
    pnpm test:s2
  fi
)
```

To investigate stock or cart behavior, insert `bash tests/s3/check.sh` after `pnpm check` in the example. The temporary directory is removed when the subshell exits. The S3 runner uses controlled Identity and Catalog responses. Passing the separate S2 and S3 labs leaves real S2-to-S3 interoperability **UNVERIFIED**.

## Choose a return point

- For a new integration failure, compare the complete S2 lab with the Catalog checkpoint. The earlier snapshot builds all three services without starting the combined lab.
- For a problem with one service, compare its checkpoint to the preceding row. Use the matching test file to identify the first failure. The [S1 lab guide](../handoffs/S1.md) covers the F2 and F4 scenarios.
- Once the introducing commit is known, preserve uncommitted work. In a clean checkout use `git revert <introducing-commit>` to create an inverse change. Undo dependent steps first, starting with the newest one. Run the checks again before publishing a correction.
- Reverting source leaves persistent data unchanged. Keep applied migrations intact. Use a fresh disposable lab to compare schemas and review any persistent correction separately.

## Review status

The implementation remains **IMPLEMENTED_PENDING_REVIEW**. The [S1 record](s1.md) and [S2 record](s2.md) retain their original evidence. The original series ended with S2-F1 through S2-F4 open. The [subsequent corrections](s2.md#local-corrections) have separate local checks. Independent critical review remains required before merge.

## S2 correction checkpoints

Use the revision immediately before the suspected change in the temporary snapshot example above. Each row retains all earlier fixes. Earlier versions can reproduce the documented failures. Keep those runs isolated.

| Suspected change | Last revision before it | Relevant code and check |
| --- | --- | --- |
| S2-F1 · Request admission | `cb943f38ad56` | [Server hooks](../../packages/runtime/src/server.ts) and [mTLS probes](../../tests/integration/callers.mjs) for unmatched routes and incomplete bodies |
| S2-F2 · Public reads | `7af590af14f8` | [Source limits](../../apps/proxy/src/limits.ts) and [mixed traffic](../../apps/proxy/test/limits.test.ts) |
| S2-F3 · Saturation and lab cleanup | `18c635e1a0fa` | [Password checks](../../apps/identity/test/password.test.ts), [Compose launcher](../../infrastructure/compose/s2.sh) and [signal checks](../../tests/integration/s2-lifecycle.mjs) |
| S2-F4 · Logging and cursor files | `206311c9ed79` | [Runtime log fields](../../packages/runtime/src/log.ts), [Catalog startup](../../apps/catalog/src/main.ts) and [trace checks](../../tests/integration/s2-logs.mjs) |

## File inventory by commit

Paths appear in more than one row when a later step extends a manifest or shared rule.

### 61526d6be857 · S1 · Message decoding

- [docs/contracts/http.md](../../docs/contracts/http.md)
- [packages/contracts/src/messages.ts](../../packages/contracts/src/messages.ts)
- [packages/contracts/test/messages.test.ts](../../packages/contracts/test/messages.test.ts)

### c4e9c8bbf176 · S1 · Database and broker checks

- [compose.yaml](../../compose.yaml)
- [infrastructure/compose/lab.sh](../../infrastructure/compose/lab.sh)
- [infrastructure/compose/rabbitmq.conf](../../infrastructure/compose/rabbitmq.conf)
- [tests/integration/broker.mjs](../../tests/integration/broker.mjs)
- [tests/integration/f2.mjs](../../tests/integration/f2.mjs)
- [tests/integration/run.mjs](../../tests/integration/run.mjs)

### d37dff351a04 · S1 · Ordering health and admission

- [apps/ordering/src/admission.ts](../../apps/ordering/src/admission.ts)
- [apps/ordering/src/broker.ts](../../apps/ordering/src/broker.ts)
- [apps/ordering/src/database.ts](../../apps/ordering/src/database.ts)
- [apps/ordering/src/main.ts](../../apps/ordering/src/main.ts)
- [apps/ordering/test/health.test.ts](../../apps/ordering/test/health.test.ts)
- [docs/architecture/operations.md](../../docs/architecture/operations.md)
- [tests/integration/admission.mjs](../../tests/integration/admission.mjs)
- [tests/integration/f4.mjs](../../tests/integration/f4.mjs)
- [tests/integration/ordering.mjs](../../tests/integration/ordering.mjs)

### 010b7fe49dbc · S1 · Import rules

- [eslint.config.js](../../eslint.config.js)
- [package.json](../../package.json)
- [tests/unit/boundaries.test.ts](../../tests/unit/boundaries.test.ts)

### 5f1de2552715 · S2 · Runtime

- [eslint.config.js](../../eslint.config.js)
- [package.json](../../package.json)
- [packages/runtime/package.json](../../packages/runtime/package.json)
- [packages/runtime/src/database.ts](../../packages/runtime/src/database.ts)
- [packages/runtime/src/index.ts](../../packages/runtime/src/index.ts)
- [packages/runtime/src/permits.ts](../../packages/runtime/src/permits.ts)
- [packages/runtime/src/server.ts](../../packages/runtime/src/server.ts)
- [packages/runtime/src/transport.ts](../../packages/runtime/src/transport.ts)
- [packages/runtime/test/permits.test.ts](../../packages/runtime/test/permits.test.ts)
- [packages/runtime/tsconfig.build.json](../../packages/runtime/tsconfig.build.json)
- [packages/runtime/tsconfig.json](../../packages/runtime/tsconfig.json)
- [pnpm-lock.yaml](../../pnpm-lock.yaml)
- [tests/unit/boundaries.test.ts](../../tests/unit/boundaries.test.ts)

### 481ddc71670b · S2 · Proxy

- [apps/proxy/package.json](../../apps/proxy/package.json)
- [apps/proxy/src/limits.ts](../../apps/proxy/src/limits.ts)
- [apps/proxy/src/main.ts](../../apps/proxy/src/main.ts)
- [apps/proxy/test/limits.test.ts](../../apps/proxy/test/limits.test.ts)
- [apps/proxy/tsconfig.build.json](../../apps/proxy/tsconfig.build.json)
- [apps/proxy/tsconfig.json](../../apps/proxy/tsconfig.json)
- [pnpm-lock.yaml](../../pnpm-lock.yaml)

### 323798de386b · S2 · Identity

- [apps/identity/migrations/002.sql](../../apps/identity/migrations/002.sql)
- [apps/identity/package.json](../../apps/identity/package.json)
- [apps/identity/src/main.ts](../../apps/identity/src/main.ts)
- [apps/identity/src/password.ts](../../apps/identity/src/password.ts)
- [apps/identity/test/password.test.ts](../../apps/identity/test/password.test.ts)
- [apps/identity/tsconfig.build.json](../../apps/identity/tsconfig.build.json)
- [apps/identity/tsconfig.json](../../apps/identity/tsconfig.json)
- [pnpm-lock.yaml](../../pnpm-lock.yaml)

### 62bc99f7593f · S2 · Catalog

- [apps/catalog/migrations/002.sql](../../apps/catalog/migrations/002.sql)
- [apps/catalog/package.json](../../apps/catalog/package.json)
- [apps/catalog/src/main.ts](../../apps/catalog/src/main.ts)
- [apps/catalog/src/pages.ts](../../apps/catalog/src/pages.ts)
- [apps/catalog/src/reads.ts](../../apps/catalog/src/reads.ts)
- [apps/catalog/src/staff.ts](../../apps/catalog/src/staff.ts)
- [apps/catalog/test/pages.test.ts](../../apps/catalog/test/pages.test.ts)
- [apps/catalog/tsconfig.build.json](../../apps/catalog/tsconfig.build.json)
- [apps/catalog/tsconfig.json](../../apps/catalog/tsconfig.json)
- [pnpm-lock.yaml](../../pnpm-lock.yaml)

### a7bebce08275 · S2 · Integrated lab

- [compose.s2.yaml](../../compose.s2.yaml)
- [infrastructure/compose/grant.sh](../../infrastructure/compose/grant.sh)
- [infrastructure/compose/init-core.sh](../../infrastructure/compose/init-core.sh)
- [infrastructure/compose/prepare.mjs](../../infrastructure/compose/prepare.mjs)
- [infrastructure/compose/s2.sh](../../infrastructure/compose/s2.sh)
- [package.json](../../package.json)
- [tests/integration/argon-cost.mjs](../../tests/integration/argon-cost.mjs)
- [tests/integration/callers.mjs](../../tests/integration/callers.mjs)
- [tests/integration/catalog.mjs](../../tests/integration/catalog.mjs)
- [tests/integration/identity-races.mjs](../../tests/integration/identity-races.mjs)
- [tests/integration/s2.mjs](../../tests/integration/s2.mjs)

### c11a047d922f · Sprint evidence

- [ROADMAP.md](../../ROADMAP.md)
- [docs/handoffs/S1.md](../../docs/handoffs/S1.md)
- [docs/handoffs/S2.md](../../docs/handoffs/S2.md)
- [docs/reviews/s1.md](../../docs/reviews/s1.md)
- [docs/reviews/s2.md](../../docs/reviews/s2.md)
- [docs/security/threat-model.md](../../docs/security/threat-model.md)
- [docs/testing/verification.md](../../docs/testing/verification.md)

### f0fe50c38ad2 · Project records

- [AGENTS.md](../../AGENTS.md)
- [HANDOFF.md](../../HANDOFF.md)
- [MODEL_ROUTING.md](../../MODEL_ROUTING.md)
- [PROJECT_STATE.md](../../PROJECT_STATE.md)
- [README.md](../../README.md)
- [TASKS.md](../../TASKS.md)
