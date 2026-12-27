# Checkout protocol

**Safety first.** A 202 from order creation means the order and first command were durably accepted. A cancellation 202 acknowledges cancellation intent. Only `CONFIRMED` means a matching simulated charge and a committed allocation were observed. Even after failure, clients can see `COMPENSATING` while a participant is unavailable. Liveness assumes durable storage survives, workers resume and quarantined problems are repaired. No exactly-once delivery claim.

## Successful purchase

```mermaid
sequenceDiagram
    actor B as Buyer
    participant O as Ordering
    participant C as Catalog
    participant I as Inventory
    participant P as Payment
    B->>O: Request quote for current cart version
    par Batch reads without locks
        O->>C: Price active SKUs
        C-->>O: Prices and versions
    and
        O->>I: Advisory availability
        I-->>O: Availability or unknown
    end
    O->>O: Lock cart, recheck, persist quote for 120 s
    O-->>B: 201 quote
    B->>O: Create order with key and quoteId
    O->>O: Claim key, consume revision, save order and outbox
    O-->>B: 202 and Location
    Note over O,P: All inter-service arrows below use outboxes and RabbitMQ
    O-)I: ReserveStock
    I->>I: Hold all units for 60 s
    I--)O: StockReserved
    O-)P: AuthorizePayment
    P->>P: Commit simulated charge once
    P--)O: PaymentApproved
    O-)I: CommitStock
    I->>I: Check deadline after locking, consume hold
    I--)O: StockCommitted
    O->>O: Confirm and append notices
    B->>O: Read order
    O-->>B: CONFIRMED
```

## Cancellation, expiry and late effects

```mermaid
sequenceDiagram
    actor B as Buyer
    participant O as Ordering
    participant I as Inventory
    participant P as Payment
    O-)P: AuthorizePayment
    P->>P: Commit charge and result
    Note over P,O: Result delayed
    I->>I: Expire hold once
    I--)O: StockExpired
    O->>O: Set COMPENSATING with FAILED target
    B->>O: Request cancellation
    O-->>B: 409 already failing
    par Independent commands
        O-)I: UndoStock
        I--)O: StockUndone, NONE with priorState EXPIRED
    and
        O-)P: ReversePayment
        P->>P: Refund once and fence future charges
        P--)O: PaymentReversed, refunded
    end
    O->>O: Both safe, finalize FAILED
    P--)O: Delayed PaymentApproved
    O->>O: Record late result, never advance
```

If eligible cancellation locks the order before both the deadline and a competing failure, the target is `CANCELLED`. A delayed forward command may briefly succeed before the participant receives its undo. A terminal result therefore waits for both fences.

## Ordering transition contract

For an existing order, serialize every state-changing HTTP action, timer and result on the same order row, then the saga. A keyed mutation claims its request first. Ordinary reads require no write lock. Record transition, notice, inbox (where applicable) and outgoing intents atomically. One saga per order. No retry creates a new payment attempt. Failure reason records the first decisive cause.

| Current state | Trigger and guard | Next state and durable work |
| --- | --- | --- |
| New | Authorized checkout, unused cart revision, matching quote and DB time strictly before expiry | RESERVING. Copy lines, clear cart, advance version, store replay response and ReserveStock. Set overall deadline at acceptance + 90 s. |
| RESERVING | Matching StockReserved | AUTHORIZING. Save hold identity and dispatch AuthorizePayment. |
| AUTHORIZING | Matching PaymentApproved for exact total | COMMITTING. Save decision and dispatch CommitStock. |
| COMMITTING | Matching StockCommitted | CONFIRMED. Append PAYMENT_CONFIRMED and ORDER_CONFIRMED together. |
| Any forward state | StockRejected, StockExpired, PaymentDeclined or StockCommitRejected for an issued step, or deadline reached | COMPENSATING targeting FAILED. Persist UndoStock and ReversePayment together even when neither effect is known. |
| Forward or CONFIRMED | Eligible owner cancellation | COMPENSATING targeting CANCELLED. Same two commands. |
| COMPENSATING | Matching StockUndone or PaymentReversed | Set each safe flag once after verifying sufficient compatible evidence. If evidence arrives in either order, evaluate the full set of observations before deciding. Reconsider an inconclusive stock undo when its corroborating fact arrives, even if the fact itself is late. Append REFUNDED if a charge was refunded. On both flags and no unresolved contradiction transition to target and append ORDER_CANCELLED for cancellation. |
| COMPENSATING, FAILED or CANCELLED | Consistent delayed result | Record duplicate or late evidence. Do not issue forward work or change target. |
| CONFIRMED | Duplicate success | No change. A contradictory authoritative outcome requires reconciliation and an alert. |

Ordering samples `clock_timestamp()` after locking the cart and quote for acceptance, and after locking the order and saga for every forward decision, cancellation and deadline scan. Never use the transaction start time. Equality is expired. Check stored replays and a consumed revision before rejecting an expired unused quote. At or after deadline a still-forward order starts failure compensation, including on a new cancellation attempt. Commit that change and the keyed 409 response together. Scan due orders every second in bounded batches. A timer for an already confirmed order is obsolete. A legitimate expiry can precede StockReserved and must be matched by the reserve operation ID in any forward state. Never compare unrelated participant sequence numbers. Quarantine contradictory or unissued results without declaring success.

**Business evidence.** A transport inbox cannot detect a changed answer under a fresh message ID. In the same transaction as inbox processing, lock the order and saga, match the issued operation, compare [durable observations](data.md) using the [compatibility rules](../contracts/messages.md) and store the first consistent fact even if late. Record each semantic result once. An equivalent result neither advances the order twice nor creates another notice. On contradiction, quarantine and alert, flag the order for review and do not use the offending result. Withhold all new forward work and prevent final state transitions while flagged. Deadlines, accepted cancellation and both undo operations still run. If the contradiction arrives after a terminal transition, preserve the history and escalate for reconciliation. Do not invent a corrective charge or reopen a sale.

**Customer semantics.** A charge is provisional to the buyer until the order confirms. Confirmation notices are historical, never a promise of current state. A charge refunded before confirmation creates a refund notice only. A new cancellation needs reachable Identity and Ordering. Eligibility has no fulfillment cutoff. An unavailable dependency can delay admission. A full cancellation of a confirmed order returns stock and refunds the charge. A rejected or timed-out order cannot be reopened. FAILED has no dedicated notice. Its reason is available in order history. Resolving ambiguity by cancellation can sacrifice a sale after both effects committed. This is intentional.

The uniform two-fence rule intentionally pays for a no-op reversal after a shortage. This removes a dependency on proving that no payment command was ever issued across all retry, replay and restore paths. An optimization may skip a proven absent operation only after a separate invariant review.

## Participant rules

For each command, acquire the guard described in [data design](data.md). Compare the request fingerprint and operation ID. Replay a stored outcome for the same command without reapplying its effect, even if the resource later changed. New commands obey the current guard. A safe result requires durable protection against a later forward step.

| Command or timer | Decision under lock | Result |
| --- | --- | --- |
| ReserveStock | Fence present or any shortage → reject all. Otherwise increment reserved for every line and persist HELD until Inventory DB time + 60 s. | StockRejected or StockReserved |
| CommitStock | Lock reservation then sorted stock rows. At the decision point read `clock_timestamp()`. HELD and strictly before deadline → subtract qty from on_hand and reserved, mark COMMITTED. If expired release once, mark EXPIRED. Missing, rejected or undone guard never commits. Return EXPIRED for an expired hold, FENCED for an undone or rejected one and ABSENT for a missing guard. Fence a missing guard as UNDONE. Ordering starts compensation on ABSENT and flags the missing acknowledged hold for reconciliation before finalization. | StockCommitted or StockCommitRejected. A transition to EXPIRED additionally produces StockExpired tied to reserve. |
| Inventory sweep | Every second run a bounded loop. Claim one due HELD row per transaction with skip-locked selection, then lock its SKUs in canonical order and recheck the deadline. Expiry subtracts only reserved. | StockExpired once per actual expiry |
| UndoStock | HELD → release reserved. COMMITTED → restore on_hand. Otherwise no counter change. Capture the [pre-undo state](../contracts/messages.md) under lock, then mark UNDONE, including on a missing reservation. | StockUndone with original priorState and effect |
| AuthorizePayment | Guard reversed → reject. Otherwise decide once under lock. APPROVED writes one charge. DECLINED writes none. | PaymentApproved or PaymentDeclined |
| ReversePayment | Refund exactly one existing charge or record no charge. Mark REVERSED even if no prior command. | PaymentReversed |

A fenced-but-missing acknowledged reservation is an incident even without a commit attempt. For any conflicting prior state, quarantine and flag the order as described above. An inconclusive older NONE result stays pending for supporting facts. It counts as a received response for retry purposes, so do not keep requesting the same ambiguous result. The escalation timer and outstanding payment work remain active. When later evidence resolves uncertainty, re-evaluate both flags and the terminal transition in the same transaction.

No second hold or charge is allowed under the same order. An expiry transition is a separate fact from the original reserve outcome. Replaying ReserveStock returns its original result without recreating the hold. The mock always approves in the normal demo. A private, explicitly selected test fixture can decline an identified order or interrupt the result path. Clients cannot select outcomes. A lost database commit response is unknown until the same operation is checked. There is no separate remote payment provider in v1.

## Delivery and repair

1. Persist the event or command with the business change. A relay claims up to 32 live, unparked due rows with a 15 s lease in a short transaction. Publish outside locks with a stable message ID, persistent delivery, mandatory routing and publisher confirms. Mark sent only on positive confirm without return, with matching lease token. A stale, missing or negative confirm leaves the row eligible subject to backoff. Never reclaim retired work or allow a stale lease to mark it delivered. Crash after confirm can duplicate delivery.
2. Use dedicated durable queues, one required destination per routing key. Validate source, route and envelope before dispatch. For identical inbox hits acknowledge without new work. For a fresh message commit inbox, effects, outcome and outbox together **before** manual ACK. A committed outcome survives a lost ACK. A reused ID with different content is quarantined.
3. On brief transient faults retry local transactions within budget. For longer faults pause intake, close the channel to requeue unacked deliveries and reconnect with capped jitter. Do not spin on requeue. Bound repeated per-message failures using a durable failure count by consumer and ID when storage is healthy. Infrastructure downtime never consumes a message’s failure budget. After five isolated handler failures or on a permanent protocol fault commit a local quarantine record before ACK. If storage cannot commit the record, leave unacked and pause. Business declines are normal outcomes.
4. The local quarantine table is the authoritative dead-letter queue. No dependency on best-effort broker forwarding. Configure broker delivery limits to avoid silent drops on outages. Test repeated disconnects against the pinned queue type. Gate the relay on a usable connection and channel. During disconnect, connection blocking, broker-wide pressure or uncertain confirms, pause claims and reconnect or probe with exponential backoff from 250 ms to 30 s and jitter. Retry the same envelope after recovery. These outages **never consume a row’s parking budget**. Schedule each reconnect attempt independently with a timeout and stop the loop on shutdown. Count only a correlated mandatory `basic.return` for an unroutable envelope against the row. Count once per publication even if a confirm follows. Park and alert after ten such returns. A publisher `basic.nack` without a return always retains the row for retry with backoff. Treat it as possible queue pressure even on an otherwise healthy channel. It never consumes the parking budget. Quarantine invalid local envelopes immediately, exclude them from dispatch and retain their unsent intent. Resume parked rows under the [runbook](../runbooks/recovery.md).
5. Every 15 s check outstanding safe replies. For each of UndoStock and ReversePayment allow up to five reissues. Under the order and saga locks, require a missing reply, no unsent attempt for that operation and at least 15 s since the latest confirmed publication (`sent_at` on the Ordering database clock). A scan immediately after a delayed first send cannot consume a retry. Only then atomically increment its counter and enqueue the **same operation** with a new transport ID. Concurrent scanners recheck the next due time before acting. A participant with a stored outcome emits that result again with a fresh transport ID. At 90 s of compensation, even if a pending publication prevents reissue, persist escalation and alert. Continue delivering outstanding intents, scheduling unused reissues and accepting replies after escalation. If the five reissues for a missing reply are exhausted and delivery has drained without a valid reply, require operator recovery. The escalation deadline also covers a legacy response awaiting corroboration. A parked undo remains on the 15 s check schedule until [route repair](../runbooks/recovery.md) or a valid reply. Checks do not republish a parked row or repeat its escalation alert. Fences make any already leased or delayed forward publication safe.
6. Preserve causality using [message contracts](../contracts/messages.md). Conditional convergence depends on recovery of queues, storage and workers. Do not infer business completion from a broker ACK.

See [RabbitMQ confirms and returns](https://www.rabbitmq.com/docs/confirms), [redelivery](https://www.rabbitmq.com/docs/reliability) and [dead-letter safety](https://www.rabbitmq.com/docs/dlx).
