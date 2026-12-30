# SagaShop

**English** · [Português (Brasil)](README.pt-BR.md)

SagaShop is a TypeScript backend for a shop with one seller and one warehouse. In its **checkout saga**, Ordering coordinates stock reservations with Inventory and simulated charges with Payment. Each service commits changes to its own database.

In the [last-unit exercise](tests/s5/transport.mjs), 50 buyers race to buy the last item in stock. The lab checks that Ordering accepts all 50 orders, confirms exactly one and leaves the other 49 buyers with no charges.

> **Private local labs only.** Public checkout is closed. The payment simulator never collects card data or moves real money. [Independent reviews for S6 and S7](PROJECT_STATE.md) are pending.

## Run a local lab

Use Node.js `26.15.1` and pnpm `11.29.1`. The integration labs also use Linux, Bash, OpenSSL and Docker Compose. From the repository root, install the workspace and run the private checkout exercise.

```sh
pnpm install --frozen-lockfile
pnpm test:s5
```

The [S5 lab](docs/reviews/s5.md#reproduce-locally) covers the last-unit race, payment declines, cancellation and refunds. It creates disposable PostgreSQL and RabbitMQ containers, generates temporary certificates and cleans up on exit.

| Command | What to inspect |
| --- | --- |
| `pnpm test` | Unit tests after building shared packages |
| `pnpm check` | Lint, strict type checks, unit tests and workspace builds |
| `pnpm test:s2-s3` | [HTTPS shopping](docs/reviews/s3.md#s3-recheck) from registration through quotes, with order and notification routes returning 404 |
| `pnpm test:s3` | [Cart edits, quotes and stock adjustments](docs/reviews/s3.md#reproduce) in isolation |
| `pnpm test:s4` | [Order acceptance, reservations and message delivery](docs/reviews/s4.md#reproduce-locally) with a test consumer |
| `pnpm test:s6` | [Recovery exercises](docs/reviews/s6.md#reproduce-locally) covering a short broker outage, audited repairs, process loss and offline restore |
| `pnpm test:s6:full` | All S6 scenarios, including queue pressure, restarts and a five-minute outage |
| `pnpm test:s7` | [Traces, metrics and alerts](docs/reviews/s7.md#local-profile-and-reproduction) during a delayed checkout |

**Follow a delayed order.** Run `pnpm lab:s7` and follow the [Grafana access instructions](docs/reviews/s7.md#local-profile-and-reproduction). The lab publishes no host ports. After the exercise, you have up to 15 minutes to look up the printed trace ID in Grafana. Compare the gap between `POST /v1/orders` and `send ReserveStock` in Jaeger with the rising outbox age in Prometheus during the RabbitMQ outage. Press Enter to clean up early.

## Architecture

In the S2 + S3 lab, buyers can register, browse products, edit a cart and request a quote through the [loopback proxy](apps/proxy/src/main.ts). The proxy has no order or notification routes. The separate checkout lab uses controlled responses for Identity and Catalog. Its client calls Ordering directly over mutual TLS.

```mermaid
flowchart TB
    subgraph shopping["Local shopping (S2 + S3)"]
        direction LR
        Client["Local client"] -->|HTTPS| Proxy["Loopback proxy"]
        Proxy -->|mTLS| Identity
        Proxy -->|mTLS| Catalog
        Proxy -->|mTLS| Cart["Ordering"]
        Proxy -->|mTLS| Stock["Inventory"]
    end
    subgraph checkout["Private checkout (S5–S7)"]
        direction LR
        Lab["Lab client"] -->|mTLS| Ordering
        Ordering <-->|AMQPS| Broker["RabbitMQ"]
        Broker <--> Inventory
        Broker <--> Payment["Simulated Payment"]
    end
    shopping ~~~ checkout
```

Each of the five services owns a PostgreSQL database. Ordering saves each checkout command in an outbox in the same transaction as the state change. A relay publishes the command to RabbitMQ. Consumers reuse stored results to avoid repeating a charge or stock movement on redelivery.

| Service | Responsibility |
| --- | --- |
| [Identity](apps/identity/) | Users, staff permissions and opaque sessions |
| [Catalog](apps/catalog/) | Categories, offers and prices in BRL centavos |
| [Ordering](apps/ordering/) | Carts, quotes, order history, notifications and checkout coordination |
| [Inventory](apps/inventory/) | Stock counts, reservations, expiry and stock movements |
| [Payment](apps/payment/) | Simulated charge decisions and refunds |

## What happens after a timeout?

If the response to `POST /v1/orders` is lost in the private lab, retry with the same `quoteId` and `Idempotency-Key`. If Ordering already accepted the order, the [replay](docs/contracts/http.md#replays-and-conflicts) returns the original `202 Accepted` with status `RESERVING`, even if the order has since been confirmed. **Use GET on the URL in the `Location` header to read the current state.**

A quote fixes prices for 120 seconds without reserving stock. Acceptance consumes one cart revision and starts a 90-second deadline for confirmation. Inventory holds stock for up to 60 seconds. Ordering confirms the purchase only after it records both a simulated charge for the quoted total and a matching stock commitment.

```mermaid
stateDiagram-v2
    [*] --> RESERVING: Order accepted
    RESERVING --> AUTHORIZING: StockReserved
    AUTHORIZING --> COMMITTING: PaymentApproved
    COMMITTING --> CONFIRMED: StockCommitted

    RESERVING --> COMPENSATING: StockRejected
    AUTHORIZING --> COMPENSATING: PaymentDeclined
    COMMITTING --> COMPENSATING: StockCommitRejected
    CONFIRMED --> COMPENSATING: Full cancellation
    COMPENSATING --> FAILED: Effects undone after failure
    COMPENSATING --> CANCELLED: Effects undone after cancellation
```

An expired hold, a missed deadline or an eligible cancellation can also interrupt any step before confirmation. On failure or cancellation, Ordering sends both `UndoStock` and `ReversePayment`, even if the original commands are still in transit. The order stays in `COMPENSATING` until both services show that no allocation or charge remains and late commands cannot recreate either effect. Conflicting evidence blocks completion pending review.

## Further reading

- [System design and C4 diagrams](docs/architecture/proposal.md) · [Architecture decisions](docs/adr/decisions.md) · [Data model](docs/architecture/data.md)
- [Checkout protocol](docs/architecture/checkout.md) · [HTTP contracts](docs/contracts/http.md) · [Message contracts](docs/contracts/messages.md)
- [Threat model](docs/security/threat-model.md) · [Operations](docs/architecture/operations.md) · [Recovery runbook](docs/runbooks/recovery.md)
- [Verification matrix](docs/testing/verification.md) · [Lab reviews](docs/reviews/) · [Roadmap](ROADMAP.md) · [Task ledger](TASKS.md)
