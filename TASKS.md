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

P2-VAL is complete. Gate 2 approved F1–F4. See [S1 status and next steps](docs/handoffs/S1.md). The owner authorized B3–B5 locally on 2026-12-28. S4 and later sprints remain **BLOCKED** pending owner authorization. Listed tests are minimum targeted checks. Apply the general [definition of done](AGENTS.md) to every row. S1–S4 use applicable subsets and controlled fixtures until the full flow exists. The owner of an API or event must approve changes to their section of the contract before concurrent consumer work.

| ID / sprint | Depends on | Criticality · owner / preferred route | Exclusive future scope | Acceptance and required evidence |
| --- | --- | --- | --- | --- |
| F1 / S1 | P2-VAL, Gate 2 | Medium · A-xhigh | root manifests, CI, workspace config | Frozen clean install, independent type/lint/build checks, reject cross-app import, T19 |
| F2 / S1 | F1 | Critical · A-xhigh | infrastructure, Compose, local role setup | TLS and least privilege, unroutable message alarm, persistence, T02/T15/T19 |
| F3 / S1 | F1 | High · A-xhigh | packages/contracts and contract fixtures | Validate initial examples, fail breaking change, T13/T19 |
| F4 / S1 | F2, F3 | Medium · A-xhigh | Ordering bootstrap, probes, baseline logging | Clean start, graceful close, degraded worker, no secret logs, T17–T19 |
| B1 / S2 | F4 | Critical · Identity S + security A | identity service and own migrations | Register, login, revoke, separate grants, T01–T02 |
| B2 / S2 | F4 | High · Catalog S | catalog and price contract | Stable filter pages, version conflicts, enforce B1 before staff access, T02–T03 |
| B3 / S3 | B1, B2 | Critical · Inventory A-high | stock and adjustments | Deltas idempotent, owner check, held floor, T04 · [IMPLEMENTED_PENDING_REVIEW](docs/reviews/s3.md) |
| B4 / S3 | B1, B2 | High · Ordering S | cart module | Race edit, bounded lines and owner isolation, T02/T05 · [IMPLEMENTED_PENDING_REVIEW](docs/reviews/s3.md) |
| B5 / S3 | B3, B4 | High · Ordering S | quotes and private read adapters | Exact snapshots and expiry, advisory degradation, T03/T05/T06 · [IMPLEMENTED_PENDING_REVIEW](docs/reviews/s3.md) |
| S3-REV / S3 | B3–B5 | Critical · independent reviewer | Security, SQL concurrency and integration assessment | Independent verdict and real service compatibility **UNVERIFIED** |
| C1 / S4 | B5 | Critical · distributed O | Ordering acceptance, request store, outbox | One order per revision, rollback and recovery, T06–T07/T15 |
| C2 / S4 | B5 | Critical · Inventory A-high | reservation, movement and expiry | Last-unit, undo-first, duplicate undo and commit races, T09–T11/T13–T14/T16 |
| C3 / S5 | C1, C2 | Critical · Payment S | simulator, ledger, outcomes | One charge, decline, at most one refund, T12/T14/T17 |
| C4 / S5 | C3 | Critical · distributed O | orchestration, timers, status, notices | Both safe results required, buyer journeys and full compensation, T08–T17 |
| R1 / S6 | C4 | Critical · reliability O | retry, repair and recovery suite | Recovery within N4, no silent loss, T13–T17/T20 |
| O1 / S7 | R1 | Medium · operations N | telemetry profile and dashboards | Trace continuity, redaction and bounded exporter, T15/T18 |
| H1 / S8 | R1 | Critical · security A | hardening and security suite | Negative matrix, key rotation, audit, T01–T02/T13/T19 |
| Q1 / S9 | O1, H1 | High · QA H + performance N | tests, measurement reports | T01–T20, N1–N8 evidence and disposition |
| W1 / S10a | Q1 | Low · writer D | user guide and ADR results | Reproduce from clean clone, T19–T20 |
| V1 / S10b | W1 | Critical · independent reviewer per author | final reviews, evidence | Inspect scope and corrections, rerun relevant checks, reject missing evidence |
