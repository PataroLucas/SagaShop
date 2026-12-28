# HTTP contract · v1

Design baseline for [OpenAPI 3.1.1](https://spec.openapis.org/oas/v3.1.1.html). All public paths below are prefixed with `/v1`. HTTPS JSON, UTF-8, UTC RFC 3339 timestamps, UUID IDs and positive integer versions unless stated. Request fields are required except `?`, unknown write fields rejected. No arbitrary URLs, HTML or customer-supplied totals. Responses with user data or credentials use `Cache-Control: no-store`. No payment endpoint.

Request and response bodies may contain at most 32 KiB (32,768 UTF-8 bytes), including JSON escapes and optional fields. The contract helpers measure compact JSON for object values. Adapters must enforce the limit on the actual bytes sent and pass the original bytes to readers. A page may contain fewer items than requested to fit the limit. Include `nextCursor` when more items remain and count it within the same budget.

## Access and operations

`Public` has no credentials. `Self` authenticates a bearer session and derives subject from Identity. `Catalog` and `Stock` require the corresponding independent permission. Cross-owner resources return 404. Standard page is `{items, nextCursor}` with opaque cursor or null. Query `limit` defaults to 20, range 1–50. Bind cursors to validated filter, sort and subject where applicable. Order by SKU ascending for products, slug ascending for categories and (createdAt, id) descending for history. No snapshot guarantee between pages.

| Operation | Access | Input | Successful response |
| --- | --- | --- | --- |
| POST /users | Public | email (max 254), password (15–128 characters, max 512 bytes) | 202 generic registration acknowledgment, same for existing account. New account gets buyer access only. |
| POST /sessions | Public | email, password | 201 {accessToken, tokenType: Bearer, absoluteExpiresAt, idleSeconds} |
| GET /sessions/current | Self | — | 200 {subject, permissions, absoluteExpiresAt} |
| DELETE /sessions/current | Self | — | 204 revoked. Invalid subsequent use returns 401. |
| GET /categories | Public | cursor?, limit? | 200 page of Category |
| PUT /categories/{id} | Catalog | name, slug, expectedVersion | 201 create or 200 update Category |
| GET /products | Public | q? title prefix, categoryId?, cursor?, limit? | 200 page of active Product |
| GET /products/{sku} | Public | — | 200 active Product |
| GET /admin/products/{sku} | Catalog | — | 200 Product including inactive |
| PUT /admin/products/{sku} | Catalog | categoryId, title, description, unitCents, currency, active, expectedVersion | 201 create or 200 replace Product |
| GET /admin/stock/{sku} | Stock | — | 200 {sku, onHand, reserved, available, version} or 404 if uninitialized |
| POST /admin/stock/{sku}/adjustments | Stock + key | delta, reason | 201 {adjustmentId, sku, onHand, reserved, version} |
| GET /cart | Self | — | 200 Cart |
| PUT /cart/items/{sku} | Self | qty, expectedVersion | 200 Cart with absolute quantity |
| DELETE /cart/items/{sku} | Self | expectedVersion in query | 200 Cart without line, 404 if absent |
| POST /quotes | Self | cartVersion | 201 Quote. A second request may issue a new quote. |
| POST /orders | Self + key | quoteId | 202 {orderId, status: RESERVING} and Location pointing to /v1/orders/{id} |
| GET /orders | Self | cursor?, limit?, status? | 200 page of Order |
| GET /orders/{id} | Self | — | 200 Order with current state |
| POST /orders/{id}/cancel | Self + key | empty object | 202 {orderId, target: CANCELLED} with order Location |
| GET /notifications | Self | cursor?, limit? | 200 page of {id, orderId, kind, orderVersion, createdAt} |

- **Category** contains id, name (1–80 characters), unique lowercase ASCII slug (1–64 alphanumerics or hyphens), version. **Product** contains sku, categoryId, title (1–160), description (0–2,000), active boolean, unitCents, currency and version. Normalize prefix searches, cap `q` at 80 and escape wildcard characters. Staff create with expectedVersion 0 and edit with the current version. Check existing category. No SKU rename.
- **Cart** contains version (0 if absent) and items of {sku, qty}. Enforce [value bounds](../architecture/data.md). Edits validate syntax and quantities. Unknown, inactive and changed offers are resolved at quote time. A cart's priced view is a Quote.
- **Quote** contains quoteId, cartVersion, expiresAt, currency, totalCents, lines of {sku, title, qty, offerVersion, unitCents, lineCents, advisory}. Advisory is AVAILABLE, INSUFFICIENT or UNKNOWN. It never binds Inventory. Missing stock is INSUFFICIENT. Timeout is UNKNOWN. A successful checkout accepts the exact stored quote, including during a later price change.
- **Order** contains orderId, version, quoteId, status, reason (nullable), createdAt, updatedAt, currency, totalCents and snapshot lines without advisory. Status values follow the [saga](../architecture/checkout.md), including COMPENSATING, CANCELLED and FAILED. Reasons include STOCK_REJECTED, STOCK_EXPIRED, STOCK_COMMIT_REJECTED, PAYMENT_DECLINED, DEADLINE and BUYER_CANCELLED. Notices use the four kinds in the saga.
- **Adjustment** reason is an allowlisted RECEIPT or CORRECTION. RECEIPT requires positive delta. Check the authorized local key first, including stored 409s. If absent, read Catalog existence **outside** any write transaction. In the final transaction claim or recheck the key before applying the result, so two concurrent callers cannot both adjust stock. An existing response takes precedence even if Catalog failed in the meantime. For a genuinely new key, an unknown SKU returns 404 and an unavailable Catalog returns 503 without committing a claim. A known inactive SKU is still eligible. Commit either the adjustment and 201 or a guarded stock conflict and 409 with its key.

## Replays and conflicts

Require `Idempotency-Key` as a client-generated UUID on all three marked operations. Scope by subject and action (create order, cancel order, adjust stock). Fingerprint normalized method, route including target, API version and validated content. Reauthenticate and authorize first. Compare key and fingerprint before time-sensitive checks. If committed, return the original status, body and Location, even after expiry or completion. Persist the keyed result of committed business conflicts, including a 409 when deadline processing wins against cancellation. Never cache credentials, malformed input errors, authentication failures or transient capacity errors. Same key with different input gives 409 `key_conflict`. An unresolved competing transaction yields 503 `retry_later` after the lock budget. Retry the original key following a timeout. A new request that loses admission rolls its claim back. Use the [replay and admission budgets](../security/threat-model.md).

While the quote remains known, a different key against a purchased cart revision returns 409 `revision_consumed` with the owner's existing orderId. Check this under the cart lock before expiry and stale-version errors. A winning quote is retained. An unconsumed sibling quote purged after the 24-hour retention interval yields 404 for a new key. Previously committed keyed responses remain replayable. Distinct keys cannot consume two quotes on the same revision. New cancellation keys for an existing CANCELLED target receive the same 202 without another transition. FAILED or targeting FAILED returns 409 `already_failing`. Read the Location for current state. New cancellation requires a valid session and reachable Identity. Retry the same key after a 503. Cancellation wins only under the [transition guards](../architecture/checkout.md).

```http
POST /v1/orders HTTP/1.1
Content-Type: application/json
Authorization: Bearer <opaque-session>
Idempotency-Key: 8b87e3aa-8a56-4902-9d9b-000000000001

{"quoteId":"2cb84279-e960-4434-8b52-000000000001"}
```

```http
HTTP/1.1 202 Accepted
Location: /v1/orders/c77cd7ec-d441-4100-8212-000000000001
Content-Type: application/json
Cache-Control: no-store

{"orderId":"c77cd7ec-d441-4100-8212-000000000001","status":"RESERVING"}
```

## Errors and private HTTP

Use [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457.html) `application/problem+json` with type, title, status, code, traceId, retryable and safe detail. No database, stack, session or foreign-resource details.

```json
{"type":"urn:shop:problem:quote-expired","title":"Quote expired","status":410,"code":"quote_expired","detail":"Request a new quote.","traceId":"59bea0ea3a8e4093acd0bb2f50c65b10","retryable":false}
```

| Status | Contract | Client behavior |
| --- | --- | --- |
| 400, 413, 415 | invalid_request, body_too_large, unsupported_media | Correct input. Missing required key is 400. |
| 401, 403, 404 | unauthorized, forbidden, not_found | Reauthenticate, check grants or stop. |
| 409 | version_conflict, revision_consumed, key_conflict, already_failing, stock_conflict, slug_conflict | Refresh state. Never silently replace a key for an uncertain order. |
| 410 | quote_expired | Requote. A purged unknown quote returns 404. |
| 422 | empty_cart, invalid_quantity, offer_unavailable, invalid_amount | Correct business input. |
| 429, 503 | rate_limited, retry_later, dependency_unavailable | Retry-After in seconds with jitter, bounded by client deadline. |
| 500, 502, 504 or lost response | unexpected or unknown outcome | Reconcile state, retry only a safe read or the identical keyed mutation. |

Private paths use service identity, strict request and response validation and no public routes. Internal POST reads are side-effect free except session activity. The caller maps an invalid success response to 502 `unexpected` and never uses partial data. Only the named callers qualify.

| Caller → owner | Path | Input → 200 result |
| --- | --- | --- |
| Ordering, Catalog, Inventory → Identity | POST `/internal/v1/introspect` | Bearer header → {subject, permissions, absoluteExpiresAt} or 401 |
| Ordering → Catalog | POST `/internal/v1/prices` | {skus} → {offers: [{sku, title, version, unitCents, currency}]} for all requested SKUs or 422 offer_unavailable if any is missing or inactive |
| Inventory → Catalog | GET `/internal/v1/products/{sku}` | path → {sku, active} even if inactive, 404 if absent |
| Ordering → Inventory | POST `/internal/v1/availability` | {items: [{sku, qty}]} → {items: [{sku, available}]} for every SKU, available is a boolean |

Batches take 1–20 unique items. On 200 require exactly one valid item per requested SKU and no others, independent of response order. For an uninitialized SKU, Inventory returns available false. Catalog timeout, connection refusal or upstream 5xx returns 503 `dependency_unavailable` for both quote pricing and a new adjustment lookup. Keep the explicit SKU lookup 404 and price batch 422 mappings. Inventory timeout or unavailability gives UNKNOWN for each line. A malformed 200 from either service fails the quote with 502. Only an explicit 422 from Catalog becomes offer_unavailable.

Public v1 additions must preserve existing semantics. Reject breaking changes, including new closed-enum values, until an approved versioned migration. Later freeze examples and schemas per operation with authorization, response and incompatibility fixtures.
