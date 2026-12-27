# Message contract · v1

Design for [AsyncAPI 3.0](https://www.asyncapi.com/docs/reference/specification/v3.0.0). JSON messages, ≤32 KiB, UUIDs, UTC RFC 3339 timestamps. Durable direct exchanges `ordering.out`, `inventory.out` and `payment.out` each have one authorized writer. Bind exact case-sensitive routing key `<Type>.v1` to the single durable queue in the table. Consumer credentials can read only their queue. No implicit fan-out or publish to the default exchange.

Each row defines a send operation at the producer and a receive operation at the queue owner. Commands are imperatives, events are past facts. Fields are required unless marked `?`. `lines` means sorted unique {sku, qty} pairs as in the [value model](../architecture/data.md). `lineDigest` is a SHA-256 hex fingerprint over UTF-8 compact JSON arrays of [sku,qty] sorted bytewise, using the restricted SKU alphabet. `money` expands to amountCents and currency. No customers, session tokens, raw HTTP keys or card fields.

| Type | Producer → queue | Payload | Purpose |
| --- | --- | --- | --- |
| ReserveStock | ordering → inventory.in | lines, lineDigest | Hold all or none |
| StockReserved | inventory → ordering.in | lineDigest, heldUntil | Hold exists |
| StockRejected | inventory → ordering.in | lineDigest, reason SHORTAGE or FENCED | No new hold |
| StockExpired | inventory → ordering.in | lineDigest, expiredAt | Once per expired hold, uses reserve opId |
| AuthorizePayment | ordering → payment.in | money | One simulated financial decision |
| PaymentApproved | payment → ordering.in | money, decisionId | One persisted charge |
| PaymentDeclined | payment → ordering.in | money, reason DECLINED or FENCED | No new charge |
| CommitStock | ordering → inventory.in | lineDigest, reserveOpId | Consume prior hold |
| StockCommitted | inventory → ordering.in | lineDigest, reserveOpId | Allocation durable |
| StockCommitRejected | inventory → ordering.in | lineDigest, reason EXPIRED, ABSENT or FENCED | Cannot consume |
| UndoStock | ordering → inventory.in | lineDigest | Release, restock or prevent hold |
| StockUndone | inventory → ordering.in | lineDigest, effect RELEASED, RESTOCKED or NONE, priorState? | Durable stock fence and evidence of its cause |
| ReversePayment | ordering → payment.in | money | Refund or prevent charge |
| PaymentReversed | payment → ordering.in | money, effect REFUNDED or NONE | Durable payment fence |

## Envelope

```json
{
  "messageId": "5da9b8fb-f432-4fec-92c4-000000000001",
  "type": "PaymentApproved",
  "schemaVersion": 1,
  "producer": "payment",
  "orderId": "c77cd7ec-d441-4100-8212-000000000001",
  "opId": "5129aa55-8f5b-4808-99b9-000000000001",
  "correlationId": "c77cd7ec-d441-4100-8212-000000000001",
  "causationId": "4f46c3b2-62c3-4efb-9a42-000000000001",
  "occurredAt": "2026-12-27T15:00:02Z",
  "payload": {
    "amountCents": 15990,
    "currency": "BRL",
    "decisionId": "d75b0f54-9d97-44ed-b893-000000000001"
  }
}
```

- `messageId` identifies an immutable outbox envelope. Republish after unknown broker outcome with the same ID and bytes. Fingerprint the envelope without transport headers. Treat duplicate IDs with changed bytes as integrity faults.
- `opId` is generated and persisted by Ordering once per (orderId, command type). Responses echo it. Reconciliation may issue a fresh messageId for the same opId. Compare business fingerprints over known semantic fields, excluding changing trace, causation and transport fields. A replayed command receives its stored outcome. No second charge, hold, release or refund.
- `correlationId` equals orderId. `causationId` is the triggering message ID or an opaque server-generated request or timer ID. Carry optional W3C trace context in transport headers. Timestamp describes the fact. It never establishes global ordering.
- Verify producer identity using the actual exchange and grants, then schema, expected source, binding, order, operation and payload (including recomputed digest, amount, currency and referenced reserve ID). No cross-queue FIFO assumption. Ordering checks the [transition table](../architecture/checkout.md). A valid late event is recorded with no forward effect. Quarantine unissued steps and impossible combinations.
- Only additive optional fields with unchanged meaning are compatible. Consumers ignore unknown optional data after enforcing size and shape. Mandatory additions, changed semantics, enum expansions and removals require an approved new major, separate binding and migration fixtures. Upgrade consumers first. Avoid dual execution of commands across versions. Retire old consumers only after pending and replayable messages have a migration path.
- Order confirmation and notices are local records. No unconsumed public event stream in v1. Test every route with old and new fixtures, invalid bounds, wrong sources, reordered results and a duplicate using a different transport ID. A future machine-readable schema is owned by the sender with receiver contract review.

## Inventory undo evidence

`priorState` is an additive optional v1 field. Existing routes, required fields and effect values are unchanged. Inventory includes it on every newly decided StockUndone. Under the reservation lock capture the state **before** applying the first undo. If this command created the guard, record ABSENT. Store the pair with the outcome, fence, movements and reply in one transaction. Replays return that original pair, including any original omission. Never reconstruct it from the current UNDONE row.

| priorState | Only valid effect | Meaning |
| --- | --- | --- |
| HELD | RELEASED | Removed an active hold |
| COMMITTED | RESTOCKED | Returned a committed allocation |
| EXPIRED | NONE | Expiry already released the units |
| REJECTED | NONE | Reservation failed for shortage |
| ABSENT | NONE | Undo created the first guard, preventing a later hold |
| UNDONE | NONE | Pre-existing fence without a stored undo outcome. Reconciliation required. |

Ordering stores the presence and value of this field as semantic evidence. A different pair under a fresh message ID for the same undo is a conflict. Validate each pair and all known results **before** counting the fence. UNDONE without an original outcome is an incident. ABSENT is valid for an early undo only when no hold has been acknowledged and no charge or commit operation has been issued. If the earlier reservation was acknowledged, ABSENT conflicts even when no commit was requested. Conversely, a StockReserved arriving after ABSENT is a conflict, including after terminal cancellation.

A valid `NONE` with `priorState=EXPIRED` proves expiry on its own. Ordering can count this fence before StockExpired arrives, provided all known facts agree.

**Reader compatibility.** Accept an older payload without priorState. RELEASED and RESTOCKED imply HELD and COMMITTED respectively. A bare NONE is inconclusive until matching StockExpired or StockCommitRejected(EXPIRED) proves expiry, or StockRejected(SHORTAGE or FENCED) proves rejection or fencing. Persist the reply and re-evaluate on each related fact under the order lock. Until corroborated, keep stock_safe false, accept late evidence and escalate unresolved cases. Never infer expiry from silence, elapsed time or StockReserved alone. No operator may invent a cause. Upgrade readers before writers.

## Comparing results after a restart

Ordering compares facts under its order lock, using the [observation record](../architecture/data.md). Match source, order and exact issued opId before consulting history. A REPLY is the decision for one command. A StockExpired event is an EXPIRY fact for the original ReserveStock opId. A repeat must have the same result type and all the same v1 business fields, including decisionId, references, amounts, reasons, deadlines and effects as applicable. Compare parsed values, including the presence and value of `priorState` for StockUndone. Ignore transport metadata and unknown optional fields. The participant preserves the original outcome on reissue.

| Known evidence, in either arrival order | Compatible result | Incompatible examples |
| --- | --- | --- |
| PaymentApproved | PaymentReversed with REFUNDED | Reversal NONE, a different decisionId, or PaymentDeclined for this charge |
| PaymentDeclined or no charge operation issued | PaymentReversed with NONE | Any REFUNDED or approval for the same declined operation |
| StockReserved, commit outcome unknown | Undo RELEASED, NONE with proven EXPIRED, or RESTOCKED for an issued commit with delayed success | ABSENT, REJECTED, UNDONE, RESTOCKED without an issued commit, or StockRejected |
| StockCommitRejected with EXPIRED | Undo NONE with EXPIRED, StockExpired | Any other prior state, RELEASED, RESTOCKED or StockCommitted |
| StockCommitRejected with FENCED | Undo RELEASED or NONE with proven EXPIRED on an earlier acknowledged hold | RESTOCKED, ABSENT after a hold or StockCommitted |
| StockCommitRejected with ABSENT | A missing row can only be fenced with no movement. Investigate the missing prior hold. | Any movement or successful commit |
| StockCommitted | StockUndone with RESTOCKED | StockExpired, rejection of the same commit, undo NONE or RELEASED |
| StockExpired | StockReserved may arrive late. Undo must be NONE with EXPIRED. | StockRejected for that reserve operation, RESTOCKED, RELEASED or a successful commit |
| StockRejected with SHORTAGE | Undo NONE with REJECTED | Any other prior state or a successful hold |
| StockRejected with FENCED | Undo NONE with ABSENT | EXPIRED, REJECTED, successful hold or stock movement |

Apply all known facts together. For pairs not listed, use the [participant transition rules](../architecture/checkout.md). A missing guard on a previously acknowledged hold is a reconciliation incident. StockCommitRejected(ABSENT) never establishes that stock is safe. A fresh StockUndone with priorState ABSENT and effect NONE for a never-acknowledged reservation follows the early-undo rule above. REFUNDED requires an issued charge operation and RESTOCKED an issued commit operation. A missing reply alone proves nothing. A matching refund or restock may arrive before its corresponding success. RELEASED is possible for a live hold, NONE for expiry, shortage, a preventive fence or an unresolved prior fence as specified above. Apply these constraints symmetrically even when late successes arrive after a safe result. Quarantine conflicts and follow the [reconciliation procedure](../runbooks/recovery.md). These checks detect inconsistent statements. Trust in a participant's durable ledger is still required.
