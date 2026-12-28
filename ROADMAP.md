# Roadmap and implementation estimates

The architecture passed Gate 1 on 2026-12-27. The owner approved S1 at Gate 2 and subsequently authorized S2 on 2026-12-27. The owner approved local S3 implementation on 2026-12-28. S4 requires a separate decision. Sprint names describe reviewable increments. Estimates are rough focused engineering days for one developer familiar with TypeScript and Docker, including documentation and verification. They exclude approval waits, learning time and external outages.

| Phase | Sprint | Increment, dependency and exit | Effort | Learning exercise at closeout |
| --- | --- | --- | --- | --- |
| 0 Discovery | — | Repository, environment, provider and scope record | Planning | Identify an unknown that would change the architecture. |
| 1 System design | — | Design, internal challenge and preliminary independent review. Stop at Gate 1. | Planning | Explain how a 202 survives a lost response. |
| 2 Independent validation | — | After architecture approval validate corrections and remaining review scope. Stop at Gate 2. | Review | Demonstrate the strongest remaining counterexample on paper. |
| 3 Foundation | S1 | After implementation and sprint approval, deliver reproducible tooling, isolated data and transport and a working health path. | 4–7 | Remove one broker binding and distinguish a return from an ACK. |
| 4 Core | S2 | Identity sessions, roles and public catalog on S1. | 5–8 | Revoke a staff role mid-request and explain the authorization boundary. |
| 4 Core | S3 | Inventory adjustments, cart and server quote. [Isolated checks](docs/reviews/s3.md) passed, review pending. | 5–8 | Block a price response while editing the cart. |
| 5 Distributed checkout | S4 | Durable ordering and all-or-none reservation with safe undo, internal fixtures only. | 6–10 | Make competing buyers request the same two SKUs in reverse order. |
| 5 Distributed checkout | S5 | Simulated ledger, approval, decline, confirmation, compensation, cancellation, notices. Open checkout only when the complete path passes. | 7–12 | Lose a charge reply, deliver reversal first and explain the final ledger. |
| 6 Resilience | S6 | Exercise crash windows, backoff, quarantine, recovery and restore on complete checkout. | 4–7 | Terminate a consumer between commit and ACK. |
| 7 Observability | S7 | Extend baseline logs, metrics and traces into dashboards and alerts. | 3–5 | Trace one delayed order with no payload logs. |
| 8 Security | S8 | Validate baseline security across all trust boundaries and key rotation. | 3–6 | Diagnose denial from a valid identity with the wrong grant. |
| 9 QA and performance | S9 | Run full regression, stress, load, compatibility and clean boot measurements. | 4–8 | Separate pool starvation from event-loop saturation. |
| 10 Documentation | S10a | Verify reproducible lab guide, ADR outcomes, failures and measured limits. | 2–4 | Have a fresh operator explain a failed saga from the guide. |
| 11 Final review | S10b | Independent review, regression after corrections and final portfolio report. | 2–4 | Defend each service split with an observed failure or measured cost. |

**Overall complexity is high.** Adding the ranges gives 45–79 focused days. The largest uncertainty is deterministic failure reproduction and safe recovery across three databases. Re-estimate after S1 and S5. Security, tests, documentation and observability start in each slice. Later phases deepen coverage. No production rollout is included.

## Dependencies

```mermaid
flowchart LR
    D[P0 discovery] --> A[P1 design and review]
    A --> G1{Architecture approved?}
    G1 -->|Yes| V[P2 validation]
    V --> G2{Implementation and S1 approved?}
    G2 -->|Yes| F1[F1 tooling]
    F1 --> F2[F2 local topology]
    F1 --> F3[F3 wire and quality baseline]
    F2 & F3 --> F4[F4 health and shutdown]
    F4 --> B1[B1 identity]
    F4 --> B2[B2 catalog]
    B1 & B2 --> B3[B3 inventory]
    B1 & B2 --> B4[B4 cart]
    B3 & B4 --> B5[B5 quotes]
    B5 --> C1[C1 order acceptance]
    B5 --> C2[C2 reservation]
    C1 & C2 --> C3[C3 payment]
    C3 --> C4[C4 saga and notices]
    C4 --> R1[R1 resilience]
    R1 --> O1[O1 telemetry]
    R1 --> H1[H1 security]
    O1 & H1 --> Q1[Q1 verification]
    Q1 --> W1[W1 guide]
    W1 --> V1[V1 final review]
```

Edges show technical dependencies. Each sprint still has its own approval gate. Parallel work within an approved sprint requires disjoint ownership and agreed contracts. A missing decision stops dependent work.

## Approved S1 foundation scope

- **Entry.** Record Phase 2 disposition and explicit owner authorization for S1, approved runtime, dependency and infrastructure scope. Check host compatibility and subscription availability again. Identify the smallest supported version set and record it before installation.
- **F1.** Establish isolated Node and pnpm versions, strict workspace boundaries, repeatable local checks and a CI plan with no remote writes. No empty service fleet.
- **F2.** Make one minimal local topology with private network, certificates, owner databases, restricted logins, publisher exchanges and actual consumer bindings. Prove denial and restart behavior with isolated topology fixtures. Use dedicated test identities and a separate test virtual host or isolated broker. Never bind fixture queues to the application exchanges. Verify the pinned queue declaration, overflow handling and redelivery policy. Keep dashboards optional.
- **F3.** Encode only approved initial wire schemas and safe error fixtures. Define independent compatibility and redaction checks. Include one accepted and one invalid message per route, plus the StockUndone compatibility cases with and without priorState. Keep domain logic out of shared packages.
- **F4.** Connect one Ordering process through a health-only vertical slice. Demonstrate pool admission limits with synthetic contention and reserved probe capacity. Separate liveness, worker readiness and degraded dependency reporting. Exercise bounded shutdown, migration bookkeeping, broker disconnect and startup twice from a clean checkout. With the broker unavailable, demonstrate that probes and the DB remain reachable while AMQP readiness fails.
- **Evidence boundary.** F2–F4 cover only the applicable protocol and infrastructure parts of T02, T13, T15 and T17–T19. Exercise real broker routing with synthetic fixtures and private test queues. No customer data, order flow, business migration or mock payment behavior is needed. On the first version record that prior-version upgrade evidence is inapplicable. Require it as soon as a predecessor exists. Full saga and fault cases remain pending through S5 and S6.
- **Exit.** Present reproducible evidence, resource observations, remaining risks, independent review of security-sensitive work and revised estimates. No cart, payment or checkout behavior in S1. Stop for S2 approval.
