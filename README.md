# E-commerce Backend

**Gate 2 approved · S1 in progress.** This repository describes a local distributed checkout in Node.js and strict TypeScript. The owner approved Gate 1 on 2026-12-27. Only [the foundation sprint](ROADMAP.md) is authorized. Track runtime evidence in the [S1 checkpoint](docs/handoffs/S1.md).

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

Fastify handles HTTP. Five private PostgreSQL databases share a local instance. RabbitMQ carries durable checkout commands and results. Docker Compose is the reference lab environment. All measurements are future targets.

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

See [engineering instructions](AGENTS.md), [provider routing](MODEL_ROUTING.md) and [current state](PROJECT_STATE.md) for continuation. No application run instructions apply at this stage.
