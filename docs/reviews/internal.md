# P1-INT · Internal architecture review

Codex, GPT-6.3 Astra xhigh, Phase 1. Design walkthrough on 2026-12-27. Reviewed competing domain, database, transport, security, infrastructure and contract proposals. This is a same-family review. Corrections are in the proposed documents. All executable validation is pending.

| Severity and decision | Concrete failure | Correction adopted | Future proof |
| --- | --- | --- | --- |
| Critical · checkout and messages | Compensating only known side effects permits a delayed authorization to charge a failed order. | Require both durable fences even on rejection. No terminal cleanup based on silence. | T12–T16 with reverse delivered first |
| Critical · data | Allowing shrinkage below held quantity makes an otherwise legal commit produce negative stock. | Refuse conflicting deltas. Serialize after reservation, sort SKU locks, expire one reservation per transaction. | T04, T10, T11 |
| High · HTTP | A key based only on quote ID permits two quotes for one cart revision. Checking expiry first changes a lost 202 into a false refusal. | Persist request fingerprint and replay before time checks. Enforce separate revision uniqueness. | T06, T07 |
| High · delivery | A publisher ACK can follow a routing return. Replaying the identical message ID after loss of a result may hit the inbox forever. | Check both routing and confirm. Repair with fresh transport ID and stable operation ID, with durable retry counts and escalation despite parked work. | T15–T17 |
| High · security | A single shared writable exchange permits forged payment facts from another publisher. | Isolate producer exchanges, verify actual source and payload. Restrict topology and default-exchange writes. | T02, T13 |
| Medium · clocks | Comparing an Inventory deadline in Payment uses a second clock. Conflicting proposal TTLs make results irreproducible. | Quote 120 s, hold 60 s, saga 90 s. Each owner enforces its deadline after locking. Refund when expiry wins. | T06, T11 |
| Medium · scope | An offer projection, independent cart, separate notification delivery and a remote payment emulator add failure modes before a single checkout works. | One live quote call, collocated cart and history, local mock ledger. Document trade-offs and extraction triggers. | T03, T08, T12 |
| Low · telemetry | Raw idempotency keys in traces would expose replay material. | Server correlation identifiers and redaction tests. | T01, T19 |

**Remaining objection.** Identity availability now gates protected HTTP. Public browsing and accepted sagas survive. Measure this dependency before considering a short-lived signed access token. A single host cannot establish high availability. The planned fault tests target recovery with intact volumes.
