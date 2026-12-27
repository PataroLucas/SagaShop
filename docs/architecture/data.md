# Data ownership and transaction boundaries

Proposed logical schemas only. UUID identifiers, UTC `timestamptz` instants, integer quantities and versions, constrained text states. Fields are required unless marked `?`. PK means primary key, U unique constraint, FK references a local table. Cross-service IDs are immutable values. No cross-database joins, foreign keys, grants, shared repositories or distributed locks.

## Domain values

- SKU is an immutable uppercase token matching `[A-Z0-9_-]{1,32}`. Sort bytewise. A line is a unique SKU with 1–99 whole units. A cart contains at most 20 distinct lines. Reject duplicate batch entries, empty checkout, unknown or inactive offers.
- Money is positive BRL centavos. `unitCents` ranges from 1 to 100,000,000. Max total is 198,000,000,000. Compute with checked integer arithmetic (TypeScript `bigint`, PostgreSQL `bigint`), convert to JSON integers only after bounds checks. Reject fractional inputs, unsafe values and other currencies. No rounding in v1. Future tax or discount rounding requires a scoped decision and fixtures.
- Aggregate version starts at 1 and advances on change. Optimistic comparison protects human edits. No global event sequence or shared version counter. Write timestamps come from the owning DB. For a deadline decision call `clock_timestamp()` after all relevant locks are acquired. Never use `now()`, `CURRENT_TIMESTAMP` or the start of the locking statement for a post-wait decision. Equality with expiry means expired.

## Identity

| Relation | Fields and constraints | Lookup or lifecycle |
| --- | --- | --- |
| users | subject PK, email_normalized U, password_hash, credential_version, status, role_version, created_at | Trim and lowercase email per product policy. No role in signup. Disable instead of deleting referenced subjects. |
| grants | subject FK, permission, granted_at, PK(subject, permission) | Allowlisted permissions. Role mutation locks user first and revokes sessions atomically. |
| sessions | token_digest PK, subject FK, issued_at, last_seen_at, absolute_end, revoked_at? | Index subject for revocation and absolute_end for cleanup. Check user state and both expiries on every use. Coalesce activity updates as defined in the [session policy](../security/threat-model.md). |
| login_limits | bucket_digest PK, window_start, attempts, blocked_until? | Bound cardinality and expire inactive buckets. Never store attempted passwords. |

## Catalog

| Relation | Fields and constraints | Lookup or lifecycle |
| --- | --- | --- |
| categories | id PK, name, slug U, version | Stable IDs. Renames preserve product references. |
| products | sku PK, category_id FK, title, description, unit_cents, currency, active, version, updated_at | Price bounds and BRL check. Active partial indexes on sku and (category_id, sku). Prefix search over normalized title using a matching index if plans require it. |

One statement reads all requested offers consistently. Quote lines retain the exact title, price and source version. No hard deletes. Inventory is permitted to adjust existing inactive SKUs.

## Ordering

| Relation | Fields and constraints | Lookup or lifecycle |
| --- | --- | --- |
| carts / cart_lines | id PK, subject U, version, updated_at / cart_id FK, sku, qty, PK(cart_id, sku) | Create lazily on first edit. Absence reads as empty version 0. Parent lock protects line count and version. |
| quotes / quote_lines | id PK, subject, cart_id FK, cart_version, total_cents, currency, issued_at, expires_at / quote_id FK, sku, title, qty, unit_cents, offer_version, advisory, PK(quote_id, sku) | Immutable snapshot. Index expires_at. Keep referenced quotes, retain unconsumed expired quotes for 24 h for explicit expiry errors. |
| orders / order_lines | id PK, subject, quote_id U FK, cart_id FK, cart_version, total_cents, currency, state, version, created_at, updated_at, reason?, U(cart_id, cart_version) / order_id FK, sku, title, qty, unit_cents, offer_version, PK(order_id, sku) | History index (subject, created_at DESC, id DESC). Copy lines and sum from locked quote. Never reprice an order. |
| sagas | order_id PK FK, deadline, target?, reserve_op, charge_op?, commit_op?, undo_op?, reverse_op?, stock_safe, payment_safe, compensation_started_at?, next_check_at?, undo_reissues, reverse_reissues, escalation_at?, review_required | Unique operation IDs. Partial index (next_check_at, order_id) for non-null next_check_at. Lock order before saga. Set target once. Terminal failure or cancellation requires both safe flags. |
| observations | order_id FK, op_id, family, result_type, semantic_fields, first_message_id, observed_at, PK(order_id, op_id, family) | Immutable business evidence for the lifetime of the order. Families REPLY and EXPIRY separate StockReserved from StockExpired on the same operation. Include the stock undo effect and the presence and value of priorState. An uncorroborated legacy NONE is stored evidence but cannot set stock_safe. |
| transitions | order_id FK, version, state, reason?, cause_id, at, PK(order_id, version) | Append within transition transaction, also records initial state. |
| notices | id PK, order_id FK, kind, order_version, created_at, U(order_id, kind) | Read through owner-filtered orders. Index (created_at DESC, id DESC). Same transaction as observed transition. |

Set next_check_at to the forward deadline on acceptance. At compensation entry persist its start time and schedule a check in 15 s. After each check, use the earlier of the next 15 s check for pending operations with budget and the outstanding 90 s escalation instant. Anchor escalation to compensation entry. Duplicate results and sent marks never postpone it. An unsent or parked row delays a reissue without spending its budget. An issued attempt needs at least 15 s from its confirmed sent_at before reissue. Keep publication evidence for pending operations, including during prolonged outages. Once escalated, **keep scheduling** for missing responses with unused budget. Clear at confirmation or terminal failure/cancellation. For unresolved compensation, clear only after escalation and when no missing result can still use automatic repair. Keep checking parked undo attempts until repaired or answered. An inconclusive legacy NONE is answered but unsafe. Keep its escalation deadline until resolved or alerted and re-evaluate on related evidence even after escalation. Late valid replies still apply. Select due IDs via a nonlocking indexed scan, then lock order before saga and recheck due status. This avoids a scanner taking locks in reverse order.

Checkout locks in order of HTTP claim, cart then quote, and creates order plus saga. Cart mutation and quote issue also lock the parent and verify the expected version. Read a consistent cart snapshot before network I/O, recheck version under lock afterwards. A conflicting first cart insert must load the winning row before comparing version. No workflow restores lines into a later cart.

## Inventory

| Relation | Fields and constraints | Lookup or lifecycle |
| --- | --- | --- |
| stock | sku PK, on_hand bigint, reserved bigint, version | Check `0 ≤ reserved ≤ on_hand`. Available = on_hand − reserved. Missing row means zero available. |
| adjustments | id PK, sku FK, delta, actor, reason, at, key_digest, U(actor, key_digest) | Nonzero signed delta up to 1,000,000 units in magnitude. Never set an absolute count from a stale read. |
| reservations | order_id PK, line_digest, reserve_op?, state, held_until?, version, updated_at | HELD, REJECTED, EXPIRED, COMMITTED or UNDONE. Index (held_until, order_id) for HELD rows. An early undo stores the digest without requiring a hold. |
| reservation_lines | order_id FK, sku, qty, PK(order_id, sku) | Immutable requested lines. Missing SKUs may be recorded on rejection. No SKU deletion. |
| movements | order_id FK, sku FK stock, effect, on_hand_delta, reserved_delta, at, PK(order_id, sku, effect) | Audit HOLD, COMMIT, RELEASE or RESTOCK. One effect per line. |

Use a transaction-local initial state PENDING for a new reservation or payment. Every successful handler must replace it with a valid outcome in that same transaction. A failed handler rolls back the insert. Serialize by inserting a reservation guard on first command with conflict handling, then reading it for update in the next statement. A pre-existing row always wins. After acquiring the reservation lock, read `outcomes` for this order and verb before interpreting the reservation state. A duplicate waiting on this lock must see and replay the first transaction’s matching outcome, even if a lookup before the wait found nothing. Check the operation ID and fingerprint before replay. For a new UndoStock decision retain whether this transaction created the guard. Store ABSENT for that case, otherwise the actual locked prior state, in the immutable outcome before marking UNDONE. Match the immutable line digest. Lock all affected stock rows in ascending SKU order before deciding. No partial holds. Missing row can reject even if a concurrent adjustment subsequently creates stock. Staff lock only the SKU, initialize at zero on first positive adjustment, enforce the same check and increment version. Negative correction cannot consume held units. Record delta and idempotency response atomically. Audit equation per SKU, from zero opening balance, is `on_hand = sum(adjustments) − commits + restocks` and `reserved = sum(HELD quantities)`.

## Payment

| Relation | Fields and constraints | Lookup or lifecycle |
| --- | --- | --- |
| payments | order_id PK, amount_cents, currency, state, decision_id? U, updated_at | States APPROVED, DECLINED, REVERSED. Reverse-first creates REVERSED without a charge. Amount and currency immutable. |
| ledger | entry_id PK, order_id FK, effect, amount_cents, currency, at, U(order_id, effect) | Positive amounts. CHARGE and REFUND carry opposite accounting signs. Refund only with matching charge under the same parent lock. |

First writer creates or locks the per-order guard as above. Decision, ledger, inbox, result and outbox commit together. After a lost commit response re-read by order and operation. Never infer decline from timeout. At quiescence net charge equals the confirmed order total or zero for failed/cancelled orders. This validation uses test fixtures or authorized exports, never production cross-service queries.

## Repeated local structures

| Owner | Logical relation | Invariant |
| --- | --- | --- |
| Ordering, Inventory | requests(subject, action, key_digest, fingerprint, status?, body?, location?, created_at), PK(subject, action, key_digest) | Insert unique claim before mutation and finalize status and response before commit in one transaction. On conflict read the committed result, compare fingerprint and recheck ownership. Persist committed business conflicts such as a deadline-triggered 409. Rollback releases claim. |
| Ordering, Inventory, Payment | inbox(consumer, message_id, fingerprint, processed_at), PK(consumer, message_id) | Deduplicate under the same commit as effects. Conflicting reuse is quarantined. |
| Inventory, Payment | outcomes(order_id, verb, op_id U, fingerprint, result_type, result_payload), PK(order_id, verb) | Stable response to a logical command. Repeating a verb with a different op ID is a protocol fault. |
| All saga participants | outbox(message_id PK, op_id, route, envelope, created_at, due_at, attempts, lease_until?, lease_token?, sent_at?, parked_at?, retired_at?) | Partial index (due_at, message_id) where unsent and live. A retired row is excluded from dispatch and backlog, retains its evidence and can never be marked sent. Reclaim expired leases. Only the current token may mark sent. Attempts count correlated unroutable returns only. Negative publisher confirms alone and infrastructure downtime do not count. Index only unparked rows for dispatch. Keep an index on creation time for unsent forward commands. In Ordering add (op_id, sent_at DESC) over all attempts for the pending-attempt and most-recent-confirm lookup. Include parked attempts when checking for unsent work. |
| All saga participants | delivery_failures(consumer, message_id, count, last_error_class, last_at), PK(consumer, message_id) | Increment in a separate short transaction after a handler rollback. Clear on successful handling or quarantine. |
| All saga participants | quarantine(id PK, source, message_id?, digest, reason, received_at, resolved_at?, operator?) | Durable local dead-letter record. Store only validated safe data. Recovery uses original producer history when needed. |
| Privileged writers | audit(id PK, actor, action, resource, outcome, request_id, at) | Append success with the write. Denials use a separate safe path. |

Retain order, observation, operation, tombstone, adjustment and HTTP replay guards for the entire local dataset lifetime. Permit operational replay for 30 days. Retain sent outbox, processed inbox and resolved quarantine for at least 31 days. Never purge unsent or unresolved rows by age. Retain message evidence for any open incident even past normal cleanup. A restore requires coordinated reconciliation before replay. Storage growth is a deliberate local trade-off.

## Transactions and schema changes

Use READ COMMITTED with explicit row locks for guarded read-modify-write and conditional versions for edits. Unique keys handle absent rows that a read cannot lock. Use one checked-out connection from begin through commit or rollback, release in finally, discard broken connections. Bound lock waits to 500 ms and statements to 2 s initially. Retry deadlocks or serialization aborts at most twice with jitter inside the caller budget. For unknown commits, use the durable key. Never retry arbitrary side effects.

Each service owns forward, ordered, checksummed migrations under a separate migrator principal. Serialize migration runs per database. Expand with additive fields, deploy tolerant readers, backfill in bounded batches, verify counts and constraints, switch writers, retire fields only after compatibility and explicit destructive approval. Rehearse empty and previous-version upgrades and restore before contraction. No migration is supplied here.

See [PostgreSQL isolation](https://www.postgresql.org/docs/current/transaction-iso.html), [row locking and deadlocks](https://www.postgresql.org/docs/current/explicit-locking.html) and [database clocks](https://www.postgresql.org/docs/current/functions-datetime.html).
