# P2-VAL · Independent design validation

**Status.** PASS at design level on 2026-12-27. P2-RECHECK closed A1–A6 after the initial HOLD. No Critical, High or Medium design issue remains open. Gate 2 awaits the owner’s decision on S1. Implementation is unauthorized.

**Gate 1.** On 2026-12-27 the owner approved the five-service architecture and authorized Phase 2 only. No sprint was opened. The owner separately permitted sharing project Markdown with Claude Opus 5.5 and Gemini Neon through Antigravity for this review and the correction checks. These permissions cover no implementation or operational work.

## Scope and method

The baseline is the uncommitted design in the main worktree. Commit `428b015a9227d9c53476890662ec625908a0c9d6` alone contains only the original README. Use [project state](../../PROJECT_STATE.md) and preserve every local file. The primary questions were whether each prior correction actually addresses its failure scenario, whether the contracts determine one outcome for each retry, and whether the recovery guide and foundation plan are executable within their eventual authority.

- **Lead.** Codex GPT-6.3 Astra xhigh performed the local design walkthrough and consolidated all changes. The primary internal objections were ambiguous evidence after restart, timers losing automatic repair at escalation, and bootstrap coupling all workers to broker health.
- **P2-WIRE.** A separate Codex reviewer on inherited Astra xhigh inspected 21 public HTTP operations, four private reads and 14 messages against transaction, security, operational, recovery and verification rules. This supplies a non-Claude check on the Sonnet contribution. It remains internal to the Codex-led architecture.

- **P2-CHECK.** Antigravity confirmed `claude-opus-5-5-high`. This separate pass found W1–W4 and L1–L2 resolved at the design level, with no remaining Critical or High finding in that scope. It traced conflicting and equivalent results across restart, expiry before reserve, undo publication after escalation, broker-independent startup, price batches and adjustment replay.

- **P2-ARCH interruption.** Antigravity reported a five-hour third-party usage limit for `claude-opus-5-5-high`. That attempt returned no general verdict. The [recovery brief](../handoffs/P2-ARCH.md) transferred the remaining review to Gemini Neon at xhigh. P2-CHECK stands within its narrower scope.
- **P2-ARCH general review.** Antigravity reported `gemini-4-neon-xhigh`. The reviewer covered all 26 Markdown files at checkpoint `07af11e1141c06d5` and returned HOLD with one High, three Medium and two Low findings. No Critical finding. The reviewer examined R1–R7, C1–C4, T07/T11/T14/T15, all ten ADRs, recovery and S1. The five boundaries, two fences, lock order and ownership were retained. The stale reassignment note observed during the pass was corrected in the [handoff](../handoffs/P2-VAL.md).
- **P2-RECHECK.** A fresh reviewer on Antigravity, requested Gemini Neon xhigh and reported as `gemini-4-neon-xhigh`, checked the A1–A6 corrections against ADR-006, both contracts, data and checkout rules, operations, authorization, recovery, T01–T20 and the F2–F4 plan. The verdict applies to the design only.
- **Independence boundary.** Gemini models contributed early infrastructure, backend and test suggestions. A new Gemini reviewer provides a different family and provider from the Codex design lead. Treat same-family checks on those early suggestions as internal. Codex checked the resulting resource budget, authority boundaries and test preconditions. The separate Opus review covered the corrections to startup independence, compensation scheduling and result handling.

## Document identification

The repository contains uncommitted Markdown, so a commit hash cannot identify the reviewed text. These short fingerprints are the first 16 hex digits of the SHA-256 digest of the concatenated `sha256sum` output for the architecture, ADR, contract, security, testing and runbook Markdown files, then ROADMAP.md. Paths within each group use ascending byte order. Review logs and state files are outside this scope.

| Checkpoint | Fingerprint |
| --- | --- |
| Gate 1 documents before approval annotations | `2548503b1b2de6b2` |
| Independent review requested after the ADR status change | `a315cf9e76b5c752` |
| Corrected documents submitted for P2-CHECK | `fec31f81de437e20` |
| After C1–C4 clarifications, P2-ARCH handoff | `07af11e1141c06d5` |
| A1–A6 response reviewed by P2-RECHECK · PASS | `4a94f4419aa754d5` |
| Lead clarification of the two S4 notes below, same design | `acb966cd100a1355` |

## Prior review dispositions

The original scenarios and rejected optimization are in the [preliminary review](preliminary.md). All validation here is by document inspection. The T identifiers below remain future integration or acceptance scenarios.

| Ref | Design argument after review | Required future evidence |
| --- | --- | --- |
| R1 | A disconnected or blocked relay cannot spend an individual row's parking budget. A returned unroutable message still fails publication even if confirmed. After reconnect, unsent work and due timers remain live. | T15, T16 and N4. Separate a clean outage from a bad binding and lost safe reply. |
| R2 | Every authorization uses a fresh snapshot. Activity updates are conditional on the 60 s threshold and rechecked on races. Identity gates new protected requests. Already accepted work continues independently. | T01 and T18 including same-session contention, revocation and p95 timing. |
| R3 | The concurrency invariant is one consumed revision, one order and one initial ReserveStock intent. Admission failures and deterministic conflicts have distinct response expectations. | T07 with normal and higher isolated budgets. |
| R4 | Retain both fences, including a no-op payment reversal after shortage. The reversal guard is durable even when a forward request was never seen. The additional messages are an explicit cost. | T09 and T14. Count no-op reversals, verify no charge or refund row for them. |
| R5 | A deadline that wins while processing cancellation commits the target and the keyed 409 together. Another key cannot flip a FAILED target. | T14 across restart, before and after terminal status. |
| R6 | Notices are historical observations. Confirmation writes a pair, a real refund adds one, cancellation adds one. FAILED alone adds none. | T08, T09, T13 and T14 including delayed duplicates. |
| R7 | next_check_at drives an indexed scan. Workers lock order then saga and recheck. Escalation is independent of remaining reissues. | T16 and T18 with two scanners and overdue unsent work. |

## Adversarial walkthroughs

1. **T07, two quotes.** Both requests can obtain different key claims. The winner locks the cart, commits the immutable order, outbox and 202, and advances the revision. The waiting request sees the purchased revision and conflicts, even if its quote just expired. A lost winning response replays from its key. Admission failures never substitute for an order.
2. **T11, lock wait through expiry.** Commit owns the reservation but cannot yet lock the last SKU. At the post-lock decision, equality is expired. Release the held counts once and reject the commit. If lock timeout wins, the whole attempt rolls back. A subsequent sweeper or retry still competes for the same reservation. A prior valid commit requires RESTOCKED on cancellation.
3. **T14, cancellation before reserve.** Ordering records its immutable target and both undo IDs. Inventory and Payment may each receive undo first. A later forward command sees its guard and cannot create a live hold or charge. If a charge committed first the only compatible reversal is a refund. No repeated cancellation may duplicate a notice.
4. **T15, disconnected for five minutes.** Under the specified healthy database assumptions, the oldest unsent forward row closes admission at 30 s. The forward deadline is 90 s from each acceptance. The escalation timer starts at compensation entry. Neither timer consumes a publish attempt. On reconnection retained reserve and undo messages can arrive in either order. Acknowledged cancellations end CANCELLED and the other affected orders end FAILED with DEADLINE once both participants are safe. The 120 s recovery target is a future measurement.

## Additional findings and disposition

| Ref, severity | Evidence and failure | Design correction | Future proof |
| --- | --- | --- | --- |
| W1 High | [Message handling](../contracts/messages.md) could miss PaymentReversed with NONE after a previously observed approval when the process restarted and the result had a new message ID. | [Ordering](../architecture/data.md) retains immutable business facts keyed by order, operation and result family. Check consistency before flags. Conflicts stop completion and enter [reconciliation](../runbooks/recovery.md). Expiry is independent of the reserve decision. | T13, T14, T16 with restart and both arrival orders |
| W2 Medium | [HTTP batches](../contracts/http.md) could confuse missing offers and malformed partial successes. | Require exact SKU coverage. Distinguish explicit 422 from malformed 502, pricing timeout 503 and degraded stock hints. | T03, T06 |
| W3 Medium | A repeated stock adjustment could lose a stored conflict during a Catalog outage or hold a DB claim across HTTP. | Replay locally, read Catalog outside locks, recheck claim atomically before applying the result. | T04 and T02 |
| W4 Low | [C4 containers](../architecture/proposal.md) omitted the SKU lookup. | Add the Inventory to Catalog dependency and restrict the caller. | T02, T04 |
| L1 High | A blocked publication could reach escalation before its first send. Clearing the scheduled check then strands a lost reply after recovery. | Keep pending timers until per-operation budgets are consumed or the operation completes. Continue accepting replies. | T16, T18 |
| L2 Medium | A broker-dependent bootstrap could suppress deadlines, expiry and reads on restart. | Check AMQP readiness independently of HTTP and local timers. Limit S1 evidence to foundation behavior. | T15, T19 |

## Operational feasibility cross-check

The lead compared the infrastructure and test proposals with the [operating targets](../architecture/operations.md). These are arithmetic checks on assumptions, not performance results.

- The listed core budgets add up to 3,840 MiB. With the optional 2 GiB telemetry allowance the total is 5,888 MiB. The remaining space beneath N7 must cover overhead. The five service pools allow 40 connections in aggregate, with at least 20 additional connections budgeted for operational work. S1 can exercise isolation and pool release on one process only.
- At 25 public reads/s the load generator sends 1,500 requests/minute. With 16 evenly used source addresses this averages 93.75 per address, below the 120/minute limit. Verify which addresses the proxy actually sees. A shared source address can turn the throughput exercise into a rate-limit test. Keep the throttling run separate.
- At five attempts/s, a five-minute broker outage offers 1,500 attempts. About 150 can arrive before the 30-second age limit closes new admission. Transactions in flight can change the actual count. Measure recovery against the set of durable acceptances, report refusals separately and verify that recovery included real accepted orders. A run rejecting every attempt cannot establish N4.

For [S1](../../ROADMAP.md), distinguish a working health path and synthetic broker fixtures from a completed purchase. The latter first becomes eligible for end-to-end acceptance in S5. Defer all execution until the owner separately approves the relevant sprint.

## P2-CHECK follow-up

The lead incorporated four Low clarifications after this pass. Their runtime assertions remain pending.

| Issue | Decision and rationale | Future proof |
| --- | --- | --- |
| C1 · Partial result compatibility table | Specify reserve and commit rejection pairings explicitly. A RESTOCKED result can legitimately precede StockCommitted if the commit was issued. RELEASED after an expired commit contradicts the expiry. Treat a missing previously acknowledged hold as an incident requiring reconciliation. | T13, T16 in both arrival orders |
| C2 · Reissue immediately after a delayed send | Require 15 s from the most recent confirmed publication before reissuing. A scheduled scan alone cannot spend a retry. | T15, T16 with a backlog |
| C3 · Unmapped Catalog failures | Treat refused connections and upstream 5xx as 503 dependency_unavailable on new requests. Preserve committed adjustment replays. | T04, T06 |
| C4 · Parked undo checks | Continue cheap 15 s checks until repair or a valid result, without repeated alerts or additional publications. | T16, T18 |

## General review findings and lead response

The initial review found residual issues in R1, R2, R5, R7 and C1. It supported R3 and R6, the intentional trade-off in R4 and the changes in C2–C4. The [recovery runbook](../runbooks/recovery.md) and S1 boundaries were judged coherent. The reviewer warned that the S1 estimate is optimistic. Keep it provisional and re-estimate against actual tooling and fixture work. The review establishes no measured time or capacity bound.

| ID and severity | Counterexample | Change and evidence to require |
| --- | --- | --- |
| A1 High | A hold was acknowledged, Inventory lost its reservation row and replied NONE to undo. Ordering could assume expiry and finalize despite the missing hold. The reverse arrival order could conceal a broken fence. | [StockUndone](../contracts/messages.md) adds optional priorState and records it at the first locked decision. A known hold and ABSENT conflict in either direction. Bare NONE requires independent corroboration. No change to existing effects or required v1 fields. T13, T16 and T20 cover both directions, replay and legitimate expiry. |
| A2 Medium | Queue overflow can yield more than ten negative publisher confirms while the connection remains healthy. Parking valid undo rows would recreate R1. | [Relay](../architecture/checkout.md) counts only unroutable returns. A naked nack is backpressure. Verify queue bounds, isolation and repeated redelivery on the pinned image in F2 and T15/T17. |
| A3 Medium | A cart or order lock wait can cross expiry while the transaction start timestamp remains valid. | [ADR-006](../adr/decisions.md) and the transaction rules use post-lock database wall time for both owners. T06, T11 and T14 straddle the boundary. |
| A4 Medium | A prefetch of eight could exhaust eight database connections and starve cancellations and probes. | [Operations](../architecture/operations.md) limits consumer transactions independently and reserves HTTP, readiness, relay and timer capacity. Verify class waits and protected traffic in F4 and T15/T18. |
| A5 Low | Under saga locks an unindexed lookup of retained outbox attempts could delay safe replies. | [Data model](../architecture/data.md) specifies an Ordering index over op_id and sent_at, including pending rows. Inspect plans with representative history in T18. |
| A6 Low | An administrator could disable the user during password verification while the credential version stayed unchanged. | [Identity](../security/threat-model.md) rechecks ACTIVE and credential version under the user lock before inserting the session. T01 requires no new session on either race. |

The lead chose additive evidence for A1 to preserve the approved v1 surface. Inventory always records the cause of a new undo. An old uncorroborated result can require manual reconciliation. This favors a pending order over an unsupported assertion that cleanup succeeded. F2 test bindings must remain isolated from application exchanges.

## Final disposition

P2-RECHECK accepted the stock evidence rules in both arrival orders, including legacy replies and conflicts discovered after cancellation. It also accepted the distinction between returns and negative confirms, post-lock deadlines, reserved pool capacity, the outbox lookup index and the locked login check. The reviewer confirmed the plan for isolated broker fixtures, old and new message examples and synthetic probe contention.

The reviewer raised two non-blocking S4 reminders. The lead made those rules explicit after the reviewed checkpoint and recorded the corresponding [future checks](../testing/verification.md). They preserve the reviewed lock order, event format and decision rules.

1. Read the stored operation outcome **after** obtaining the [reservation lock](../architecture/data.md). Race two fresh deliveries of the same undo. The waiting handler must replay the first result without releasing stock twice or failing on a duplicate outcome key.
2. A matching [NONE with EXPIRED](../contracts/messages.md) establishes expiry even before StockExpired arrives. A legacy NONE without a prior state still needs supporting evidence. Check both schedules and compare the stock flag before and after the delayed event.

**Decision.** The lead accepts the independent design verdict and requests owner approval for [S1, F1–F4 only](../../ROADMAP.md). The implementation gate remains closed until that approval. All application behavior, broker settings, runtime compatibility and N1–N8 objectives remain UNVERIFIED.
