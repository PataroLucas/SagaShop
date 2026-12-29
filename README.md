# E-commerce Backend

**S7 · Private observability lab.** Run `pnpm test:s7` to follow a delayed order through real Collector, Jaeger, Prometheus and Grafana containers. Use `pnpm lab:s7` to inspect the dashboard and trace locally. The [S7 guide](docs/reviews/s7.md) covers access, alerts, failure reproduction and [recovery checkpoints](docs/reviews/s7.md#recovery-checkpoints). Public checkout stays closed.

**S6 · Resilience lab.** Run `pnpm test:s6` for short outages, audited repair, process loss and offline restore. Use `pnpm test:s6:full` to include queue pressure, service restarts and a real five-minute outage. The [S6 guide](docs/reviews/s6.md) records the measurements and [recovery checkpoints](docs/reviews/s6.md#recovery-checkpoints). Public checkout stays closed.

**S5 · Private checkout lab.** Run `pnpm test:s5` for simulated payment, order confirmation, cancellation, compensation and buyer notifications. The [S5 guide](docs/reviews/s5.md) covers verification and recovery. Identity and Catalog use controlled fixtures.

The [S4 internal fixtures](docs/reviews/s4.md#reproduce-locally) exercise acceptance and reservations separately. Run `pnpm test:s5:payment` for the [simulated payment ledger](docs/reviews/s5.md#c3).

The [S2 HTTPS lab](docs/handoffs/S2.md), [S3 cart and stock lab](docs/reviews/s3.md) and [S1 foundation](docs/reviews/s1.md#technical-closeout) remain available separately. Independent critical review is pending.

For a regression, compare the [S1 and S2 recovery checkpoints](docs/reviews/s1-s2-checkpoints.md), [S3 recovery checkpoints](docs/reviews/s3.md#recovery-checkpoints), [S4 recovery checkpoints](docs/reviews/s4.md#recovery-checkpoints) or [S5 recovery checkpoints](docs/reviews/s5.md#recovery-checkpoints).

The central question is what a buyer can safely conclude after a timeout. An accepted order consumes one cart revision. Inventory may still reject it, a simulated charge may need a refund, and cancellation can arrive before reservation. The proposed protocol makes each of these outcomes observable and recoverable.

## Review the approved design

| Read in this order | What to look for |
| --- | --- |
| [Discovery and risks](docs/architecture/discovery.md) → [System and C4 views](docs/architecture/proposal.md) | Assumptions, scope and why there are five services |
| [Decisions](docs/adr/decisions.md) → [Data model](docs/architecture/data.md) | Alternatives, ownership, constraints and lock order |
| [Checkout](docs/architecture/checkout.md) → [HTTP](docs/contracts/http.md) → [Messages](docs/contracts/messages.md) | Acceptance vs confirmation, operation identity and compensation |
| [Threat model](docs/security/threat-model.md) → [Operations](docs/architecture/operations.md) → [Recovery](docs/runbooks/recovery.md) | Access boundaries, local resource targets and what can fail |
| [Verification matrix](docs/testing/verification.md) → [Internal](docs/reviews/internal.md), [preliminary](docs/reviews/preliminary.md) and [Phase 2 review](docs/reviews/phase-2.md) | Counterexamples, decisions and evidence still required |
| [Roadmap](ROADMAP.md) → [Task ledger](TASKS.md) → [Current state](PROJECT_STATE.md) | Dependencies, estimates, sprint limits and approval gates |

## System at a glance

The S2 Docker Compose project publishes only the HTTPS proxy on loopback. Identity and Catalog use mutual TLS and separate PostgreSQL databases. The S1 project exercises Ordering probes and synthetic RabbitMQ deliveries. The table includes future responsibilities. Business performance targets remain unverified.

| Service | Owns | Must never do |
| --- | --- | --- |
| Identity | Users, permissions and opaque sessions | Let registration grant staff access |
| Catalog | Active offers, prices and categories | Promise stock |
| Ordering | Cart, binding quote, order, saga and in-app history | Confirm from a payment response alone |
| Inventory | Counts, holds, expiration and stock movements | Allocate a held unit twice |
| Payment | Simulated decisions and reversal ledger | Accept card data or process real money |

**Approved scope.** One seller, warehouse and BRL currency. A quote fixes prices for 120 seconds. A reservation lasts 60 seconds. The forward saga has 90 seconds from acceptance. Full cancellation remains eligible after confirmation. A cancellation in progress is visible until both participants are safe.

## Two design exercises

1. Drop the approval message after Payment commits. Follow the order through expiry and refund, then deliver the original approval. Identify which IDs survive replay and which transaction prevents a second charge.
2. Deliver cancellation before Inventory receives the first reserve command. Compare the stock and ledger histories with a cancellation after confirmation. Explain why both histories can end at the same net totals.

Follow the [local lab instructions](docs/handoffs/S1.md#run-ordering-and-repeat-the-f4-checks) to start Ordering and exercise its private health endpoints. Business endpoints remain outside S1. See [engineering instructions](AGENTS.md), [provider routing](MODEL_ROUTING.md) and [current state](PROJECT_STATE.md) for continuation.
