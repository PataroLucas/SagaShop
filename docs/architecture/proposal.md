# System design · approved at Gate 1

**Approved baseline, 2026-12-27.** Five independently runnable Node.js services and a local reverse proxy. The portfolio exercise is to make one checkout recoverable across three independently committed databases under duplicate delivery, concurrent orders and cancellation. Identity and Catalog complete the buying journey. A single developer should be able to explain, break and repair it locally.

## Business contract

These scope assumptions formed part of the approved architecture. Changing an assumption can change the design.

| ID | Actor and outcome | Authority and boundary | Future evidence |
| --- | --- | --- | --- |
| FR1 | A visitor registers, signs in, inspects and revokes their session. Staff access is explicitly assigned. | Identity combines Customer and Access. Only a subject, credentials and permissions are needed. | T01, T02 |
| FR2 | A visitor searches active products by text and category, pages through results and sees a BRL price. Staff maintain categories, status and prices. | Catalog owns the offer. One immutable SKU per product, one category per product. | T03 |
| FR3 | Stock staff record signed count adjustments. Buyers see advisory availability. | Inventory alone promises units, expires holds, commits or returns stock. One warehouse. | T04, T09–T12 |
| FR4 | A signed-in buyer adds, replaces or removes quantities and requests a priced view of the cart. | Ordering owns one active cart per subject. A quote freezes an exact revision and price for 120 s, even after an offer changes or is withdrawn. Quoting holds no units. | T05–T07 |
| FR5 | A buyer checks out once per cart revision, polls status, reads their history and requests full cancellation. | Ordering owns the order snapshot, saga, intent and status. Checkout empties and advances the cart immediately. Failed orders remain visible. Reorder requires deliberate new edits. | T07–T16 |
| FR6 | A simulator approves and charges in one local step or declines. A reversal refunds a prior charge once or fences future charges. | Payment has a private mock ledger. No card, gateway, capture API or genuine financial effect. | T12–T16 |
| FR7 | A buyer reads a history of payment and order confirmations, refunds and cancellations. | Ordering writes local in-app notices with state changes. No external delivery. | T08, T14, T16 |

One seller, one currency, whole quantities, no free goods. With a valid session and Identity available, full cancellation is allowed even after confirmation because fulfillment never starts here. No guest checkout, shipping, taxes, discounts, partial refunds, physical returns, multi-region operation, availability SLA, production deployment, paid infrastructure, frontend or application AI. Any real payment integration or fulfillment boundary requires a new decision.

## C4 level 1 · context

```mermaid
flowchart LR
    buyer["Person · buyer or visitor"]
    staff["Person · catalog or inventory operator"]
    ops["Person · developer on call"]
    shop["System · e-commerce backend<br/>Prices, stock, orders and simulated payment"]
    buyer -->|HTTPS JSON · browse, purchase, cancel| shop
    staff -->|HTTPS JSON · manage offers or counts| shop
    ops -->|Local health, traces and audited recovery| shop
```

## C4 level 2 · containers

Arrows show calls or message flow. A database cylinder is a separate PostgreSQL database with a separate owner. The single broker box represents distinct routes. The proxy handles TLS, limits and allowlisted paths only.

```mermaid
flowchart TB
    client["Buyer / operator client"] -->|HTTPS| edge["Reverse proxy"]
    subgraph system["Local backend · private networks"]
      edge -->|Session API| id["Identity · Fastify"]
      edge -->|Products| cat["Catalog · Fastify"]
      edge -->|Stock admin| inv["Inventory · Fastify + worker"]
      edge -->|Cart, checkout, notices| ord["Ordering · Fastify + worker"]
      ord -->|Price batch| cat
      ord -->|Availability batch| inv
      inv -->|SKU existence before adjustment| cat
      ord & inv & cat -->|Introspect protected requests| id
      ord -->|Commands| mq["RabbitMQ"]
      mq -->|Results| ord
      mq -->|Commands| inv & pay["Payment · worker"]
      inv & pay -->|Results| mq
      subgraph pg["Shared PostgreSQL instance"]
        i[("identity")]
        c[("catalog")]
        s[("inventory")]
        o[("ordering")]
        p[("payment")]
      end
      id --> i
      cat --> c
      inv --> s
      ord --> o
      pay --> p
    end
    system -.->|Sanitized telemetry| obs["Optional local telemetry profile"]
```

## C4 level 3 · where consistency lives

```mermaid
flowchart LR
    subgraph ordering["Ordering"]
      http["HTTP + policy"] --> cart["Cart and quote use cases"]
      cart --> reads["Catalog and stock read ports"]
      http --> checkout["Accept order or cancel"]
      consumer["Result inbox"] --> saga["Order transition rules"]
      clock["Deadline scan"] --> saga
      checkout --> saga
      cart --> store[("Local transaction")]
      saga --> store
      store --> notices["Notice history"]
      store --> relay["Outbox relay"]
    end
    reads --> apis["Private batch endpoints"]
    relay --> broker["RabbitMQ"]
    broker --> consumer
```

```mermaid
flowchart LR
    subgraph inventory["Inventory"]
      command["Inbox"] --> guard["Lock reservation then SKUs"]
      sweep["Expiry scan"] --> guard
      admin["Adjustment use case"] --> sku["Lock single SKU"]
      guard --> mutation["Validate and mutate counters"]
      sku --> mutation
      mutation --> stock[("Stock + reservation + outbox")]
    end
    subgraph payment["Payment"]
      input["Inbox"] --> gate["Lock order payment or create guard"]
      gate --> mock["Deterministic simulator"]
      mock --> ledger[("Decision + ledger + outbox")]
    end
```

## Boundaries and change cost

- **Identity** can change credential policy independently. No customer database joins. A separate Customer service would add a synchronous dependency for a profile with no independent behavior.
- **Catalog** can change search and pricing without acquiring inventory locks. An absent stock record means unavailable. Staff initialize stock after creating a SKU. New adjustment requests require an internal Catalog existence check, outside the write transaction. Products are never hard-deleted or given another SKU.
- **Ordering** groups separate Cart, Quote, Order and Notice modules. Cart consumption and order acceptance need one commit. Notifications need no delivery worker until an external channel appears. Splitting either now would create a second consistency problem without an independent operator.
- **Inventory** serializes scarce-resource decisions, including concurrent adjustments. **Payment** isolates the simulated ledger and retries. Each can fail, recover and deploy independently behind versioned messages. Transactional guarantees stop at each database.
- The quote path deliberately depends on current Catalog prices. An offer projection would require handling lag and withdrawals. Inventory reads may degrade to `UNKNOWN`. No remote business call occurs inside a database transaction. After order acceptance no client session, HTTP chain or Catalog lookup is required for progress.

## Proposed layout after implementation approval

| Future area | Responsibility |
| --- | --- |
| `apps/{identity,catalog,ordering,inventory,payment}` | Each owns its schema history, adapters, component tests and runtime. Payment exposes only private operational probes. |
| `packages/contracts` | Versioned public wire definitions and fixtures, with per-contract owners and compatibility checks. |
| `packages/{observability,testing,configuration}` | Extract only proven reuse. Never export ORM entities, domain policies, secrets or live connections. |
| `infrastructure/{compose,messaging,telemetry}` | Local topology, broker grants and optional dashboards. |
| `tests/{contracts,e2e,performance}` | Cross-process buyer journeys, fault scheduling and workload evidence. |
| `.github/workflows` | Same checks as a clean local checkout when a remote is approved. |

These are proposed names. S1 opens only the foundation subset of these paths. See [decision records](../adr/decisions.md), [data design](data.md), [checkout](checkout.md) and [operational targets](operations.md).
