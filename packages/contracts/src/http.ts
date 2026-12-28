import { amount, array, currency, id, instant, integer, oneOf, quantity, record, sku, text } from './schema.js'

export interface HttpContract {
  access: 'public' | 'self' | 'catalog.write' | 'inventory.write' | readonly ('ordering' | 'catalog' | 'inventory')[]
  key?: true
  noStore?: true
  location?: true
  params?: object
  query?: object
  body?: object
  responses: Readonly<Record<number, object | null>>
}

function define<K extends string>(operations: Record<K, HttpContract>) {
  return operations
}

const version = integer(1)
const expectedVersion = integer(0)
const bySku = record({ sku })
const byId = record({ id })
const title = text(160)
const unitCents = integer(1, 100_000_000)
const boolean = { type: 'boolean' }
const opaque = { type: 'string', minLength: 1 }
const pageQuery = { cursor: opaque, limit: { ...integer(1, 50), default: 20 } }
const optionalQuery = (fields = {}) => {
  const properties = { ...pageQuery, ...fields }
  return record(properties, Object.keys(properties))
}
const page = (item: object) => record({
  items: array(item, 50, 0), nextCursor: { anyOf: [opaque, { type: 'null' }] },
})

const credentials = record({
  email: { ...text(254), pattern: '^[^\\s@]+@[^\\s@]+$' },
  password: text(128, 15),
})
const principal = record({
  subject: id, permissions: { ...array(oneOf('catalog.write', 'inventory.write'), 2, 0), uniqueItems: true },
  absoluteExpiresAt: instant,
})
const session = record({
  accessToken: { ...opaque, pattern: '^[A-Za-z0-9._~+/-]+=*$' },
  tokenType: { const: 'Bearer' }, absoluteExpiresAt: instant, idleSeconds: { const: 1800 },
})

const categoryFields = { name: text(80), slug: { type: 'string', pattern: '^[a-z0-9-]{1,64}$' } }
const category = record({ id, ...categoryFields, version })
const productFields = { categoryId: id, title, description: text(2000, 0), active: boolean, unitCents, currency }
const product = record({ sku, ...productFields, version })
const activeProduct = record({ ...product.properties, active: { const: true } })
const stock = { sku, onHand: integer(0), reserved: integer(0), version }
const adjustment = record({
  delta: { ...integer(-1_000_000, 1_000_000), not: { const: 0 } }, reason: oneOf('RECEIPT', 'CORRECTION'),
})

const item = record({ sku, qty: quantity })
const cart = record({ version: expectedVersion, items: array(item, 20, 0) })
const snapshot = { quoteId: id, currency, totalCents: amount }
const line = { sku, title, qty: quantity, offerVersion: version, unitCents, lineCents: integer(1, 9_900_000_000) }
const quote = record({
  ...snapshot, cartVersion: version, expiresAt: instant,
  lines: array(record({ ...line, advisory: oneOf('AVAILABLE', 'INSUFFICIENT', 'UNKNOWN') })),
})
const status = oneOf('RESERVING', 'AUTHORIZING', 'COMMITTING', 'CONFIRMED', 'COMPENSATING', 'CANCELLED', 'FAILED')
const reason = oneOf('STOCK_REJECTED', 'STOCK_EXPIRED', 'STOCK_COMMIT_REJECTED',
  'PAYMENT_DECLINED', 'DEADLINE', 'BUYER_CANCELLED')
const order = record({
  ...snapshot, orderId: id, version, status, reason: { anyOf: [reason, { type: 'null' }] },
  createdAt: instant, updatedAt: instant, lines: array(record(line)),
})
const notice = record({
  id, orderId: id, orderVersion: version, createdAt: instant,
  kind: oneOf('PAYMENT_CONFIRMED', 'ORDER_CONFIRMED', 'REFUNDED', 'ORDER_CANCELLED'),
})

export const httpContracts = define({
  'POST /v1/users': { access: 'public', body: credentials, responses: { 202: record({}) } },
  'POST /v1/sessions': { access: 'public', body: credentials, noStore: true, responses: { 201: session } },
  'GET /v1/sessions/current': { access: 'self', noStore: true, responses: { 200: principal } },
  'DELETE /v1/sessions/current': { access: 'self', responses: { 204: null } },

  'GET /v1/categories': { access: 'public', query: optionalQuery(), responses: { 200: page(category) } },
  'PUT /v1/categories/{id}': {
    access: 'catalog.write', params: byId, body: record({ ...categoryFields, expectedVersion }),
    responses: { 200: category, 201: category },
  },
  'GET /v1/products': {
    access: 'public', query: optionalQuery({ q: text(80), categoryId: id }), responses: { 200: page(activeProduct) },
  },
  'GET /v1/products/{sku}': { access: 'public', params: bySku, responses: { 200: activeProduct } },
  'GET /v1/admin/products/{sku}': { access: 'catalog.write', params: bySku, responses: { 200: product } },
  'PUT /v1/admin/products/{sku}': {
    access: 'catalog.write', params: bySku, body: record({ ...productFields, expectedVersion }),
    responses: { 200: product, 201: product },
  },
  'GET /v1/admin/stock/{sku}': {
    access: 'inventory.write', params: bySku, responses: { 200: record({ ...stock, available: integer(0) }) },
  },
  'POST /v1/admin/stock/{sku}/adjustments': {
    access: 'inventory.write', key: true, params: bySku, body: adjustment,
    responses: { 201: record({ adjustmentId: id, ...stock }) },
  },

  'GET /v1/cart': { access: 'self', noStore: true, responses: { 200: cart } },
  'PUT /v1/cart/items/{sku}': {
    access: 'self', noStore: true, params: bySku, body: record({ qty: quantity, expectedVersion }),
    responses: { 200: cart },
  },
  'DELETE /v1/cart/items/{sku}': {
    access: 'self', noStore: true, params: bySku, query: record({ expectedVersion }), responses: { 200: cart },
  },
  'POST /v1/quotes': {
    access: 'self', noStore: true, body: record({ cartVersion: expectedVersion }), responses: { 201: quote },
  },
  'POST /v1/orders': {
    access: 'self', key: true, noStore: true, location: true,
    body: record({ quoteId: id }), responses: { 202: record({ orderId: id, status: { const: 'RESERVING' } }) },
  },
  'GET /v1/orders': {
    access: 'self', noStore: true, query: optionalQuery({ status }), responses: { 200: page(order) },
  },
  'GET /v1/orders/{id}': { access: 'self', noStore: true, params: byId, responses: { 200: order } },
  'POST /v1/orders/{id}/cancel': {
    access: 'self', key: true, noStore: true, location: true, params: byId,
    body: record({}), responses: { 202: record({ orderId: id, target: { const: 'CANCELLED' } }) },
  },
  'GET /v1/notifications': { access: 'self', noStore: true, query: optionalQuery(), responses: { 200: page(notice) } },

  'POST /internal/v1/introspect': {
    access: ['ordering', 'catalog', 'inventory'], noStore: true, responses: { 200: principal },
  },
  'POST /internal/v1/prices': {
    access: ['ordering'], body: record({ skus: { ...array(sku), uniqueItems: true } }),
    responses: { 200: record({ offers: array(record({ sku, title, version, unitCents, currency })) }) },
  },
  'GET /internal/v1/products/{sku}': {
    access: ['inventory'], params: bySku, responses: { 200: record({ sku, active: boolean }) },
  },
  'POST /internal/v1/availability': {
    access: ['ordering'], body: record({ items: array(item) }),
    responses: { 200: record({ items: array(record({ sku, available: boolean })) }) },
  },
})
export type HttpOperation = keyof typeof httpContracts

export interface HttpResponse {
  status: number
  headers?: Record<string, string>
  body?: unknown
}

export function normalizeHeaders(headers: Record<string, string> = {}) {
  const values = new Map<string, string>()
  for (const [name, value] of Object.entries(headers)) {
    const key = name.toLowerCase()
    if (values.has(key) || typeof value !== 'string' || /[\r\n]/.test(value)) return null
    values.set(key, value)
  }
  return values
}
