# Discovery record · 2026-12-27

Scope was inspection and design only. Observations were taken in the T3 Code workspace before the reported 21:00 America/Sao_Paulo boundary. The project owner reported ChatGPT Plus and Google AI Pro. Subscription tiers and usage balances are not independently established by a model listing.

| Surface | Observation | Consequence |
| --- | --- | --- |
| Git | 2.43.0, clean main, commit `428b015a9227d9c53476890662ec625908a0c9d6`, only the one-line README tracked, no remote, one worktree | Greenfield. Preserve initial heading and keep review local. No worktree split needed for one documentation writer. |
| Host | Linux Mint 22.3 x86-64, kernel 7.0.0-43-generic, 8 logical processors, 19 GiB RAM, about 303 GiB free on the workspace volume | Single-host resource envelope. Actual availability varies. |
| Runtime | Node v18.19.1, npm 9.2.0. No pnpm, Corepack, tsc or psql found on PATH | Host Node is outside [supported LTS lines](https://nodejs.org/en/about/previous-releases). Plan isolated Node 26 LTS and pinned pnpm in S1. No host change. |
| Containers | Docker client 29.9.3 and Compose v5.7.1 reported. Podman package 4.9.3 from package metadata | Podman version invocation hit a read-only runtime directory. Daemon, rootless socket, network and Compose compatibility unverified. No containers started. |
| Session | Read-only shell sandbox with approval-mediated changes. Markdown writes succeeded through the editor after creation of documentation directories | Coordinator owns all repository edits. Delegates return proposals only. No assumption that provider modes grant file access. |
| Providers | Codex CLI 0.180.0 reports ChatGPT login. T3 catalog exposes Codex and Antigravity with cross-provider children. Antigravity usage query blocked by read-only CLI state initialization. | See [routing](../../MODEL_ROUTING.md). No usable quota readings, grouping or reset evidence. |

**Constraints.** No existing app, package manifests, tests, CI, schema, service configuration or prior architectural commitments were observed. No baseline performance can be inferred. No dependency installation, code generation, network provisioning, Git write, application test or deployment belongs to Phase 1.

**Decision inputs for the owner.** Single seller and warehouse, BRL integer centavos, binding 120-second quote even on later withdrawal, 60-second hold, full cancellation until any future fulfillment boundary, simulated immediate charge and refund, synthetic identities and in-app notices only. These are proposed scope choices.

## Review risks

| Risk | Impact / likelihood in lab | Mitigation and trigger | Owner and evidence |
| --- | --- | --- | --- |
| Duplicate net charge or unpaid confirmation | Critical / medium | Operation guard, durable ledger and both safe results. Block release on any discrepancy. | Payment + Ordering, T12–T16 |
| Oversell or leaked reservation | Critical / medium | Sorted locks, expiry sweep, stock equation. Alert on negative availability or overdue holds. | Inventory, T04, T09–T11 |
| Unauthorized order access or forged facts | Critical / medium | Owner-filtered reads, explicit grants and producer isolation. Investigate denials and any impossible outcome. | Security, T01–T02, T13 |
| Backlog during dependency loss | High / high | Bounded admission, lease recovery and alarms. Escalate parked work. | Operations, T15–T18 |
| Common host or volume loss | High / medium | Coordinated offline restore drill. No independent failover. Stop on irreconcilable data. | Operations, T20 |
| Identity latency and hashing contention | High / medium | Bound verification, monitor pool and event-loop delay, isolate public reads. | Identity, T01, T18 |
| Stale price promise | Medium / medium | Explicit short expiry and immutable snapshot. Revisit before urgent recalls. | Catalog, T03, T06 |
| Solo maintenance cost or provider gap | Medium / high | Vertical slices, versioned documents, runnable local scope, handoffs, defer optional tools. | Lead, S1–S10 |

Requirements and service ownership are in the [proposal](proposal.md). Measurable assumptions are in [operations](operations.md).
