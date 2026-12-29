# Task ledger

Task IDs here refer to work. FR1–FR7 inside the architecture proposal are functional requirements. Future paths describe ownership only. Preferred model aliases resolve through [routing](MODEL_ROUTING.md). [Verification](docs/testing/verification.md) defines T01–T20. No implementation task may begin from this table alone.

## Planning work

Coordinator writes all Markdown. Contributors own analysis in their replies only. P0 inspection precedes all P1 work. The state file records gate status.

| ID | Objective and dependency | Criticality, role and preferred route | Owned output | Acceptance and check | Status |
| --- | --- | --- | --- | --- | --- |
| P0 | Inspect clean baseline, environment and model access | Medium · lead A | discovery, routing | Separate measured, reported and unknown facts | Recorded |
| P1-DDD | Boundaries and capacity after P0 | High · domain and performance A | proposal, operations | Map all buyer outcomes to owners and budgets | Incorporated |
| P1-TX | Atomic effects after P0 | Critical · distributed systems and DB A | checkout, data | Trace expiry, undo-before-forward and ambiguous commits | Incorporated |
| P1-SEC | Trust model after P0 | Critical · security A | threat model | Map authority and failures to negative cases | Incorporated |
| P1-INF | Local topology after P0 | Medium · infrastructure N | operations | Host budget, CI and degraded paths | Incorporated |
| P1-API | Specify HTTP and messaging after consolidation | High · contracts S | contracts | Replay, error, route and version consistency | Incorporated with lead corrections |
| P1-DB | Challenge transaction proposal after P1-TX | Critical · backend C | data consistency notes | Resolve lock order and shrinkage policy | Incorporated selectively |
| P1-QA | Acceptance and fault schedules after consolidation | High · QA H | verification | Cover ambiguous commit, replay, timing and resource evidence | Incorporated |
| P1-INT | Challenge consolidated proposal | Critical · internal reviewer A | internal review | Findings, fixes and future proof | Recorded |
| P1-REV | Challenge P1-INT independently | Critical · independent reviewer O | preliminary review | Evidence and disposition, final validation deferred | Preliminary review received, dispositions recorded |
| P1-DOC | Organize approved scope and recovery | Low · technical writer D and lead A | README, index and guidance | Reading path and exercises | Incorporated |
| P1-CHECK | Inspect corrected specifications after P1-REV | High · QA H | detailed test assertions | Check outages, session writes, replay codes and notice counts | Incorporated |
| P1-GATE | Consolidate planning record and stop | High · lead A | roadmap, tasks, state, handoff | Owner decision on design | Approved 2026-12-27 |
| P2-WIRE | Reconcile HTTP and message contracts after P1-API | High · separate non-Claude reviewer A | contract findings in Phase 2 review | Trace operation identity, access, retry and error behavior | W1–W4 addressed in design |
| P2-ARCH | Revisit R1–R7, ADRs, operations and recovery | Critical · independent reviewer O → N | architecture findings in Phase 2 review | Challenge the approved design and disposition serious findings | Initial HOLD, A1–A6 resolved by P2-RECHECK |
| P2-CHECK | Independently check W1–W4 and L1–L2 | Critical · independent reviewer O | correction verdict in Phase 2 review | Detect contradictory replies across restarts and ensure escalation retains retries | Resolved in design, four Low clarifications incorporated |
| P2-RECHECK | Check A1–A6 and supporting fixtures after P2-ARCH | Critical · independent reviewer N | correction check in Phase 2 review | Verify missing-hold detection, operational limits, clocks, pool and session controls | PASS on Gemini Neon xhigh, both S4 reminders documented |
| P2-VAL | Validate independent findings and changes after Gate 1 | Critical · independent reviewers O and N, lead A | reviews and state | No open Critical or High findings, document verdict and request Gate 2 | Complete at design level, Gate 2 approved for S1 |

## Implementation backlog

P2-VAL is complete. Gate 2 approved F1–F4 and the owner later authorized [S2](docs/handoffs/S2.md) after the [S1 technical closeout](docs/handoffs/S1.md). The owner authorized B3–B5 locally on 2026-12-28. The owner authorized S4 C1 and C2 for internal fixtures on 2026-12-28. The owner authorized local S5 C3 and C4 on 2026-12-28. The owner authorized local R1 on 2026-12-28. The owner authorized local O1 on 2026-12-28. S8 and later sprints remain **BLOCKED** pending owner authorization. Listed tests are minimum targeted checks. Apply the general [definition of done](AGENTS.md) to every row. S1–S7 use applicable subsets and controlled fixtures until the full flow exists. The owner of an API or event must approve changes to their section of the contract before concurrent consumer work.

| ID / sprint | Depends on | Criticality · owner / preferred route | Exclusive future scope | Acceptance and required evidence |
| --- | --- | --- | --- | --- |
| F1 / S1 | P2-VAL, Gate 2 | Medium · A-xhigh | root manifests, CI, workspace config | Frozen clean install, independent type/lint/build checks, reject cross-app import, T19 · [IMPLEMENTED_PENDING_REVIEW](docs/handoffs/S1.md#progress) |
| F2 / S1 | F1 | Critical · A-xhigh | infrastructure, Compose, local role setup, integration checks | TLS and least privilege, unroutable message alarm, persistence, T02/T15/T19 · [IMPLEMENTED_PENDING_REVIEW](docs/reviews/s1.md) |
| F3 / S1 | F1 | High · A-xhigh | packages/contracts and contract fixtures | Validate initial examples, fail breaking change, T13/T19 · [IMPLEMENTED_PENDING_REVIEW](docs/reviews/s1.md#f3--wire-contracts) |
| F4 / S1 | F2, F3 | Medium · A-xhigh | Ordering bootstrap, probes, baseline logging, integration checks | Clean start, graceful close, degraded worker, no secret logs, T17–T19 · [IMPLEMENTED_PENDING_REVIEW](docs/reviews/s1.md#f4--ordering-health) |
| S1-INT / S1 | F1–F4 | High · lead A-xhigh | Local implementation review and reproduction evidence | [Corrections I1–I3 verified internally](docs/reviews/s1.md#s1-implementation-review) |
| I1 / S1 | F3, S1-INT | High · A-xhigh | HTTP body validation and regression tests | Producer and readers agree at 32,768 and 32,769 UTF-8 bytes · [IMPLEMENTED_PENDING_REVIEW](docs/reviews/s1.md#i1-correction) |
| I2 / S1 | F4, S1-INT | Medium · A-xhigh | Ordering admission and regression tests | Admit a cancellation during a lookup burst, preserve lookup progress and enforce the existing limits · [IMPLEMENTED_PENDING_REVIEW](docs/reviews/s1.md#i2-correction) |
| I3 / S1 | F1, S1-INT | Medium · A-xhigh | Workspace lint rule and regression tests | Reject private type imports while allowing local types and the public contracts entry point · [IMPLEMENTED_PENDING_REVIEW](docs/reviews/s1.md#i3-correction) |
| S1-REV / S1 | F1–F4 | Critical · independent reviewer | Implementation and security assessment | [PASS WITH FINDINGS](docs/reviews/s1.md#s1-rev-independent-review) (0 Critical, 0 High, 3 Medium, 4 Low) · verified 2026-12-28 on Antigravity (O-high → N-xhigh) |
| S1-CLOSE / S1 | F1–F4, I1–I3 | High · lead A-xhigh | Evidence, risks and S2 estimates | [Local closeout recorded](docs/reviews/s1.md#technical-closeout) · S1-REV passed with findings (no Critical/High blockers); owner disposition on Medium findings and S2–S7 reviews pending before merge |
| HTTPS / S2 | F4, S2 approval | Critical · lead A-xhigh | Local proxy, certificates and transport | T02 · [IMPLEMENTED_PENDING_REVIEW](docs/reviews/s2.md) · `S2-F1` and `S2-F2` verified in [S2-REV](docs/reviews/s2.md#s2-rev-independent-review) |
| B1 / S2 | HTTPS | Critical · lead A-xhigh | identity service and own migrations | Register, login, revoke, separate grants, T01–T02 · [IMPLEMENTED_PENDING_REVIEW](docs/reviews/s2.md) · `S2-F3` verified in [S2-REV](docs/reviews/s2.md#s2-rev-independent-review) |
| B2 / S2 | HTTPS, B1 for staff access | High · lead A-xhigh | catalog and price contract | Stable filter pages, version conflicts, enforce B1 before staff access, T02–T03 · [IMPLEMENTED_PENDING_REVIEW](docs/reviews/s2.md) · `S2-F4` verified in [S2-REV](docs/reviews/s2.md#s2-rev-independent-review) |
| S2-INT / S2 | HTTPS, B1, B2 | Critical · C-high (owner-authorized reroute) | Technical implementation review and isolated reproductions | [Request changes: S2-F1–S2-F4 recorded](docs/reviews/s2.md#s2-technical-review) · [S2-F1–S2-F4 verified locally](docs/reviews/s2.md#local-corrections) · resolved in [S2-REV](docs/reviews/s2.md#s2-rev-independent-review) |
| S2-REV / S2 | HTTPS, B1, B2, S2-INT fixes | Critical · independent reviewer O / N | Independent security and implementation assessment | [PASS WITH FINDINGS](docs/reviews/s2.md#s2-rev-independent-review) (0 Critical, 0 High, 1 Medium, 4 Low; `S2-F1`–`S2-F4` resolved) · verified 2026-12-28 on Antigravity (N-xhigh) |
| B3 / S3 | B1, B2 | Critical · Inventory A-high | stock and adjustments | Deltas idempotent, owner check, held floor, T04 · [IMPLEMENTED_PENDING_REVIEW](docs/reviews/s3.md) · blocked by `S3-REV-1`/`S3-REV-2` |
| B4 / S3 | B1, B2 | High · Ordering S | cart module | Race edit, bounded lines and owner isolation, T02/T05 · [IMPLEMENTED_PENDING_REVIEW](docs/reviews/s3.md) · blocked by `S3-REV-1`/`S3-REV-2` |
| B5 / S3 | B3, B4 | High · Ordering S | quotes and private read adapters | Exact snapshots and expiry, advisory degradation, T03/T05/T06 · [IMPLEMENTED_PENDING_REVIEW](docs/reviews/s3.md) · blocked by `S3-REV-1`/`S3-REV-2` |
| S3-REV / S3 | B3–B5 | Critical · independent reviewer | Security, SQL concurrency and integration assessment | [FAIL](docs/reviews/s3.md#s3-rev-independent-review) (0 Critical, 2 High, 2 Medium, 3 Low) · verified 2026-12-28 on Antigravity (N-xhigh) · merge blocked; live S2↔S3 compatibility **UNVERIFIED** |
| C1 / S4 | B5 | Critical · distributed O | Ordering acceptance, request store, outbox | One order per revision, rollback and recovery, T06–T07/T15 · [IMPLEMENTED_PENDING_REVIEW](docs/reviews/s4.md#c1) · [recovery and admission](docs/reviews/s4.md#c1-recovery-and-admission) · verified in [S4-REV](docs/reviews/s4.md#s4-rev-independent-review) (merge blocked by `S3-REV-1`/`S3-REV-2`) |
| C2 / S4 | B5 | Critical · Inventory A-high | reservation, movement and expiry | Last-unit, undo-first, duplicate undo and commit races, T09–T11/T13–T14/T16 · [IMPLEMENTED_PENDING_REVIEW](docs/reviews/s4.md#c2) · verified in [S4-REV](docs/reviews/s4.md#s4-rev-independent-review) (merge blocked by `S3-REV-1`/`S3-REV-2`) |
| S4-INT / S4 | C1, C2 | Critical · lead A-xhigh | Internal AMQPS lab, relay and expiry worker | [IMPLEMENTED_PENDING_REVIEW](docs/reviews/s4.md#internal-message-delivery) · verified in [S4-REV](docs/reviews/s4.md#s4-rev-independent-review) (`S4-REV-1` Medium; merge blocked by `S3-REV-1`/`S3-REV-2`) |
| S4-REV / S4 | C1, C2, S4-INT | Critical · independent reviewer | Acceptance, lock order, replay, fencing and transport | [PASS WITH FINDINGS](docs/reviews/s4.md#s4-rev-independent-review) (0 Critical, 0 High, 1 Medium `S4-REV-1`, 3 Low) · verified 2026-12-28 on Antigravity (N-xhigh) · merge remains blocked by `S3-REV-1`/`S3-REV-2` |
| C3 / S5 | C1, C2 | Critical · Payment S | simulator, ledger, outcomes | One charge, decline, at most one refund, T12/T14/T17 · [IMPLEMENTED_PENDING_REVIEW](docs/reviews/s5.md#c3) · verified in [S5-REV](docs/reviews/s5.md#s5-rev-independent-review) (merge blocked by `S3-REV-1`/`S3-REV-2`) |
| C4 / S5 | C3 | Critical · distributed O | orchestration, timers, status, notices | Both safe results required, buyer journeys and full compensation, T08–T17 · [IMPLEMENTED_PENDING_REVIEW](docs/reviews/s5.md#c4) · S2 integration excluded · verified in [S5-REV](docs/reviews/s5.md#s5-rev-independent-review) (merge blocked by `S3-REV-1`/`S3-REV-2`) |
| S5-REV / S5 | C3, C4 | Critical · independent reviewer | Payment effects, evidence, clocks, authorization, timers and transport | [PASS WITH FINDINGS](docs/reviews/s5.md#s5-rev-independent-review) (0 Critical, 0 High, 0 Medium, 4 Low: `S5-REV-1`–`S5-REV-4`) · verified 2026-12-28 on Antigravity (N-xhigh) · Phase 2 Reminder #2 verified · merge remains blocked by `S3-REV-1`/`S3-REV-2` |
| R1 / S6 | C4 | Critical · reliability O | retry, repair and recovery suite | Recovery within N4, no silent loss, T13–T17/T20 · [IMPLEMENTED_PENDING_REVIEW](docs/reviews/s6.md) in the private lab |
| S6-REV / S6 | R1 | Critical · independent reviewer | Rollback classification, ACK races, repair privileges, replay and restore evidence | [Independent verdict](docs/reviews/s6.md#verification-and-review-scope) **UNVERIFIED** · required before merge |
| O1 / S7 | R1 | Medium · operations N | telemetry profile and dashboards | Trace continuity, redaction and bounded exporter, T15/T18 · [IMPLEMENTED_PENDING_REVIEW](docs/reviews/s7.md) · private dashboard and alert checks passed |
| S7-REV / S7 | O1 | Independent reviewer | Trace privacy, exported signals, migration privileges, store isolation and failure behavior | [Independent verdict](docs/reviews/s7.md#verification-and-review-scope) **UNVERIFIED** |
| H1 / S8 | R1 | Critical · security A | hardening and security suite | Negative matrix, key rotation, audit, T01–T02/T13/T19 |
| Q1 / S9 | O1, H1 | High · QA H + performance N | tests, measurement reports | T01–T20, N1–N8 evidence and disposition |
| W1 / S10a | Q1 | Low · writer D | user guide and ADR results | Reproduce from clean clone, T19–T20 |
| V1 / S10b | W1 | Critical · independent reviewer per author | final reviews, evidence | Inspect scope and corrections, rerun relevant checks, reject missing evidence |
