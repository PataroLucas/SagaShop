import { randomBytes, randomUUID } from 'node:crypto'
import type { HttpOperation, HttpRequest, HttpResponse } from '../src/index.js'

export const authorization = 'Bearer ' + randomBytes(32).toString('base64url')
export const json = { 'content-type': 'application/json' }
export const privateJson = { ...json, 'cache-control': 'no-store' }
export const body = (value: unknown) => Buffer.from(JSON.stringify(value))
export const orderId = 'c77cd7ec-d441-4100-8212-000000000001'
export const quoteId = '2cb84279-e960-4434-8b52-000000000001'
export const location = '/v1/orders/' + orderId
export const keyed = { ...json, authorization, 'idempotency-key': randomUUID() }

const id = randomUUID()
const now = '2026-12-27T15:00:00Z'
const credentials = { email: 'buyer@example.invalid', password: randomBytes(24).toString('base64url') }
const principal = { subject: id, permissions: ['catalog.write', 'inventory.write'], absoluteExpiresAt: now }
const token = { tokenType: 'Bearer', accessToken: authorization.slice(7), absoluteExpiresAt: now, idleSeconds: 1800 }
const category = { id, name: 'Books', slug: 'books', version: 1 }
export const sku = 'BOOK_1'
const productInput = { categoryId: id, title: 'Book', description: '', unitCents: 350, currency: 'BRL', active: true }
export const product = { ...productInput, sku, version: 1 }
const stock = { sku, onHand: 5, reserved: 3, version: 2 }
const item = { sku, qty: 2 }
export const cart = { version: 1, items: [item] }
export const line = { ...item, title: 'Book', offerVersion: 1, unitCents: 350, lineCents: 700 }
export const quote = { quoteId, cartVersion: 1, currency: 'BRL', totalCents: 700, expiresAt: now,
  lines: [{ ...line, advisory: 'UNKNOWN' }] }
export const order = { orderId, quoteId, version: 1, status: 'RESERVING', reason: null, createdAt: now,
  updatedAt: now, currency: 'BRL', totalCents: 700, lines: [line] }
const notice = { id, orderId, kind: 'PAYMENT_CONFIRMED', orderVersion: 4, createdAt: now }
const offer = { title: 'Book', unitCents: 350, version: 1, currency: 'BRL' }
export const offers = [{ ...offer, sku: 'B' }, { ...offer, sku }]
export const hints = [{ sku: 'B', available: false }, { sku, available: true }]

const self = { headers: { authorization } }
const bySku = { params: { sku } }
const byOrder = { params: { id: orderId } }
const page = (value: unknown) => ({ items: [value], nextCursor: null })
const send = (value: unknown, headers: Record<string, string> = json) => ({ headers, body: body(value) })
const ok = (value: unknown, status = 200) => ({ status, headers: privateJson, body: value })
const accepted = (value: unknown) => ({ ...ok(value, 202), headers: { ...privateJson, location } })
type Fixture = [access: string | string[], input: HttpRequest, reply: HttpResponse]

// Consumer examples stay independent of the producer's schema definitions.
export const examples: Record<HttpOperation, Fixture> = {
  'POST /v1/users': ['public', send(credentials), ok({}, 202)],
  'POST /v1/sessions': ['public', send(credentials), ok(token, 201)],
  'GET /v1/sessions/current': ['self', self, ok(principal)],
  'DELETE /v1/sessions/current': ['self', self, { status: 204 }],
  'GET /v1/categories': ['public', { query: { limit: '50' } }, ok(page(category))],
  'PUT /v1/categories/{id}': ['catalog.write',
    { params: { id }, ...send({ name: 'Books', slug: 'books', expectedVersion: 0 }, { ...json, authorization }) },
    ok(category, 201)],
  'GET /v1/products': ['public', { query: { q: 'Bo', categoryId: id, cursor: 'next' } }, ok(page(product))],
  'GET /v1/products/{sku}': ['public', bySku, ok(product)],
  'GET /v1/admin/products/{sku}': ['catalog.write', { ...self, ...bySku }, ok({ ...product, active: false })],
  'PUT /v1/admin/products/{sku}': ['catalog.write',
    { ...bySku, ...send({ ...productInput, expectedVersion: 0 }, { ...json, authorization }) }, ok(product, 201)],
  'GET /v1/admin/stock/{sku}': ['inventory.write', { ...self, ...bySku }, ok({ ...stock, available: 2 })],
  'POST /v1/admin/stock/{sku}/adjustments': ['inventory.write',
    { ...bySku, ...send({ delta: 5, reason: 'RECEIPT' }, keyed) }, ok({ ...stock, adjustmentId: id }, 201)],
  'GET /v1/cart': ['self', self, ok(cart)],
  'PUT /v1/cart/items/{sku}': ['self',
    { ...bySku, ...send({ qty: 2, expectedVersion: 0 }, { ...json, authorization }) }, ok(cart)],
  'DELETE /v1/cart/items/{sku}': ['self',
    { ...self, ...bySku, query: { expectedVersion: '1' } }, ok({ version: 2, items: [] })],
  'POST /v1/quotes': ['self', send({ cartVersion: 1 }, { ...json, authorization }), ok(quote, 201)],
  'POST /v1/orders': ['self', send({ quoteId }, keyed), accepted({ orderId, status: 'RESERVING' })],
  'GET /v1/orders': ['self', { ...self, query: { status: 'RESERVING' } }, ok(page(order))],
  'GET /v1/orders/{id}': ['self', { ...self, ...byOrder }, ok(order)],
  'POST /v1/orders/{id}/cancel': ['self', { ...byOrder, ...send({}, keyed) }, accepted({ orderId, target: 'CANCELLED' })],
  'GET /v1/notifications': ['self', self, ok(page(notice))],
  'POST /internal/v1/introspect': [['ordering', 'catalog', 'inventory'], self, ok(principal)],
  'POST /internal/v1/prices': [['ordering'], send({ skus: [sku, 'B'] }), ok({ offers })],
  'GET /internal/v1/products/{sku}': [['inventory'], bySku, ok({ sku, active: false })],
  'POST /internal/v1/availability': [['ordering'], send({ items: [item, { sku: 'B', qty: 1 }] }), ok({ items: hints })],
}
