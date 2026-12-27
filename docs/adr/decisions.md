# Architecture decision records

ADR-001 through ADR-010 form the architecture baseline approved at Gate 1 on 2026-12-27. Implementation remains subject to a separate decision. Tests referenced here are [future exercises](../testing/verification.md). Each record includes a failure to reproduce and the principle worth explaining in an interview.

## ADR-001 · Size services around independent invariants

**Problem.** A single transaction over one schema would hide the distributed failure modes the portfolio needs to demonstrate. Eight services would distribute even cart consumption and in-app messaging.

**Decision.** Five service-owned databases as [proposed](../architecture/proposal.md). Apply DDD where terms differ, especially quoted, held, charged and confirmed. Use small use cases with domain rules separated from HTTP, SQL and AMQP adapters. Invert dependencies at transaction, clock, transport and simulator boundaries. Apply single responsibility and narrow interfaces without a generic repository per entity. Simpler catalog reads can use direct query adapters. A modular monolith remains a lower-cost alternative if independent failure stops being a goal.

**Cost and proof.** Five deployments, schema evolution and eventual outcomes. Extract notifications with an external channel or Customer with an independent lifecycle. Stop Catalog after order acceptance and explain why no distributed join or remote call blocks completion (T03, T08).

## ADR-002 · Runtime and workspace

**Decision.** Target [Node.js 26 LTS](https://nodejs.org/en/about/previous-releases), strict TypeScript, pnpm workspaces and one repository. Recheck exact supported patch and dependency compatibility before pinning. Isolate package exports, compile independently and use one reviewed lockfile. Prefer direct [Fastify](https://fastify.dev/docs/latest/Reference/Validation-and-Serialization/) with trusted request and response schemas. Do not compile client-provided schemas. [NestJS can use a Fastify adapter](https://docs.nestjs.com/http/performance). Its modules, decorators and dependency injection offer useful conventions for larger teams. Here direct composition makes lifecycle, transactions and backpressure easier to inspect. No speed claim.

**Cost and proof.** The team must enforce module boundaries, shutdown and uniform error mapping. A polyrepo isolates releases but burdens one owner with coordinated contract changes. Rebuild one service independently, fail a cross-app import and terminate under load (T18–T19). Explain how CPU work delays unrelated requests on the event loop.

## ADR-003 · PostgreSQL, explicit SQL and no cache initially

**Problem.** Inventory decisions depend on row locks, transaction scope and unique conflicts. Choose PostgreSQL with parameterized [node-postgres](https://node-postgres.com/features/transactions), small typed row mappers, reviewed SQL migrations and one connection per transaction. A typed builder such as Kysely can reduce mapping errors if query composition grows. Prisma or TypeORM can reduce CRUD repetition but still require careful control of lock-sensitive SQL and schema changes. One cluster with private databases reduces local resource use but couples outages.

**Cost and proof.** Maintain migration order, parameter types, lock budgets and query plans. No Redis for reservations, dedupe, sessions or catalog initially. Durable SQL is already required. A cache adds invalidation, eviction and outage semantics. Consider shared rate limits for multiple replicas or read caching after measured bottlenecks. Race two adjustments and two purchases, inspect lock waits and replay after disconnect (T04, T09–T11). Explain why absent-row races need a unique guard.

## ADR-004 · HTTP for reads and RabbitMQ for durable coordination

**Decision.** REST and OpenAPI for client operations and small private reads. Synchronous quotes trade dependency availability for fresh, explicit prices. gRPC would add generation and transport requirements with little demonstrated benefit. [RabbitMQ queues](https://www.rabbitmq.com/docs/queues) fit directed commands, bounded consumers and explicit routing. [Kafka](https://kafka.apache.org/intro/) becomes attractive for replayable history, multiple independent projections or partitioned event streams. It would still require business idempotency and partition discipline. HTTP-only workflows would require durable retry workers on each caller.

**Cost and proof.** Version both wire surfaces, maintain broker topology, ACLs and dead-letter handling. Preserve compatibility across rolling upgrades. Disconnect a consumer, remove a binding and inspect returns versus confirms (T15, T17, T19). Explain why broker acceptance says nothing about a committed consumer decision.

## ADR-005 · Orchestrated saga, outbox and idempotent consumers

**Problem.** A crash can separate a local commit from publication. A response timeout cannot distinguish rollback from success.

**Decision.** Ordering records the next command with its state. Every participant has inbox, domain guard and outbox. Reconcile using stable operation identities. Prefer explicit transitions and full compensation over choreography because deadlines, cancellation ownership and explanations have a single home. Two-phase commit would hold resources across failures and require participating coordinators. Best-effort publish loses work. A relay based on change data capture adds another operator burden.

**Cost and proof.** Polling, duplicate publication, accumulated history and potential orchestrator downtime. Bound retries with jitter and retain failed intent. Cancel before either forward command arrives, crash after commit and delay a refund (T12–T17). Explain the difference between at-least-once delivery, one effective business mutation and a reversible action.

## ADR-006 · Optimistic carts and pessimistic stock

**Decision.** Version carts and offers. Lock the cart only for short local validation and consumption. Lock reservation then ordered SKUs for all-or-none holds. Inventory alone adjudicates 60 s expiry. Both services sample their own PostgreSQL `clock_timestamp()` after obtaining all decision locks. This includes the 120 s quote cutoff and the 90 s forward deadline in Ordering. A single conditional decrement is attractive for one item. Multi-line rollback, cancellation and expiry still need coordination. Optimistic retries alone amplify contention on the last item. Serializable isolation still needs abort handling.

**Cost and proof.** Hot SKUs queue, short lock deadlines can reject valid work. Keep network calls outside transactions. Block acceptance, stock commit and cancellation across their respective deadlines and compare transaction-start time with the wall clock after locking (T06, T10–T11, T14). Explain linearization at the guarded decision and visibility at commit.

## ADR-007 · Identity and authorization

**Decision.** Opaque server sessions with online introspection and explicit owner predicates. Immediate revocation on the next check is valuable for staff. Signed JWT access tokens reduce lookup dependency but introduce stale permissions, key rotation, audience validation and refresh/reuse handling. If adopted later, require short lifetimes and single-use rotating refresh families with reuse detection.

**Cost and proof.** Identity is a synchronous dependency. Fail closed with a deadline, keep accepted workflows autonomous. Expire a session mid-order, attempt a foreign resource and stop Identity (T01–T02). Explain the difference between credential validity and object authorization. See [trust boundaries](../security/threat-model.md).

## ADR-008 · Exact totals and bounded payment simulation

**Decision.** One server-priced BRL snapshot, integer centavos and a single atomic mock authorization with charge. A second capture step and independent fake provider would demonstrate another uncertain boundary, at the cost of a second reconciliation protocol. A real provider is out of scope. Immediate simulated charge can require a refund after stock expiry.

**Cost and proof.** Never claim this covers remote settlement. Charge then lose the approval, expire stock and replay the original command (T05, T12, T14). Explain why one local unique constraint cannot by itself guard an external processor.

## ADR-009 · Local delivery and observability

**Decision.** Docker Compose and optional rootless Podman verification. Local JSON logs and OpenTelemetry across boundaries, optional Prometheus, Grafana and trace storage. A full telemetry stack on every boot increases the memory floor. No Kubernetes, service mesh or paid deployment. Start with bounded concurrency, deadlines and backoff. Add circuit breaking only with evidence of repeated slow failures and explicit half-open tests.

**Cost and proof.** Operate certificates and dependency probes, budget pools and preserve useful telemetry under pressure. Stop the exporter and then the broker, compare resource curves and follow an order through recovery (T15, T18). Explain why restarting healthy dependents during a shared outage amplifies the outage.

## ADR-010 · Evidence before tuning

**Decision.** Vitest for pure tests and integration orchestration, Testcontainers for real PostgreSQL and AMQP, Compose for cross-service tests, k6 for open arrival load once stable. Jest is a viable alternative if required tooling favors it. Maintaining two runners would duplicate configuration. SQLite, mocks and closed-loop benchmarks alone cannot establish PostgreSQL lock behavior, broker redelivery or sustained arrival capacity.

**Cost and proof.** Slower suites need isolated fixtures, repeatable seeds and deadlines. Inject an ACK loss and then rerun the same schedule. Compare HTTP acceptance and completion percentiles (T17–T20). Explain how measuring only completed requests can hide dropped work.
