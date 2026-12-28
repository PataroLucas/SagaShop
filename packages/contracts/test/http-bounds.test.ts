import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { decodeRequest, readResponse, validResponse, type HttpOperation } from '../src/index.js'
import { authorization, body, examples, hints, json, line, offers, order, orderId, product, quote, sku } from './http.fixtures.js'

function accepts(name: HttpOperation, value: unknown) {
  const [access, input] = examples[name]
  return decodeRequest(name, { ...input, body: body(value) }, Array.isArray(access) ? access[0] : undefined) !== null
}
function response(name: HttpOperation, value: unknown) {
  const [access, input, reply] = examples[name]
  const request = decodeRequest(name, input, Array.isArray(access) ? access[0] : undefined)
  if (!request) throw Error('Invalid request fixture')
  return validResponse(request, { ...reply, body: value })
}

for (const [name, key, values] of [
  ['POST /internal/v1/prices', 'offers', offers],
  ['POST /internal/v1/availability', 'items', hints],
] as const) {
  it(name + ' requires exactly one result per requested SKU in any order', () => {
    expect(response(name, { [key]: [...values].reverse() })).toBe(true)
    for (const batch of [[], values.slice(1), [values[0], values[0]],
      [values[0], { ...values[1], sku: 'EXTRA' }], [...values, { ...values[1], sku: 'EXTRA' }]]) {
      expect(response(name, { [key]: batch })).toBe(false)
    }
    expect(response(name, { [key]: values, extra: true })).toBe(false)
  })
}

it('bounds batches and rejects duplicate SKUs even with different quantities', () => {
  for (const skus of [[], ['A', 'A'], Array.from({ length: 21 }, (_, i) => String(i))]) {
    expect(accepts('POST /internal/v1/prices', { skus })).toBe(false)
    expect(accepts('POST /internal/v1/availability', { items: skus.map((sku, i) => ({ sku, qty: i + 1 })) })).toBe(false)
  }
  expect(response('GET /internal/v1/products/{sku}', { sku: 'B', active: true })).toBe(false)
})

it('rejects malformed UTF-8, non-JSON, overlong raw bodies and wrong media types', () => {
  const operation = 'POST /v1/orders/{id}/cancel'
  const [, input] = examples[operation]
  const padded = Buffer.from('{}' + ' '.repeat(32766))
  expect(decodeRequest(operation, { ...input, body: padded })).not.toBeNull()
  for (const bytes of [Buffer.from('{'), Buffer.from([255]), Buffer.concat([padded, Buffer.from(' ')])]) {
    expect(decodeRequest(operation, { ...input, body: bytes })).toBeNull()
  }
  for (const extra of [{ 'Content-Type': 'application/json' }, { 'content-type': 'text/plain' },
    { authorization: 'Basic invalid' }, { 'idempotency-key': 'broken' }]) {
    expect(decodeRequest(operation, { ...input, headers: { ...input.headers, ...extra } })).toBeNull()
  }
  expect(decodeRequest('POST /internal/v1/prices', {
    headers: { ...json, authorization }, body: body({ skus: [sku] }),
  }, 'ordering')).toBeNull()
})

it('limits credentials and rejects unsolicited grants without logging the submitted values', () => {
  const email = 'buyer@example.invalid'
  const password = '🔒'.repeat(128)
  expect(accepts('POST /v1/users', { email, password })).toBe(true)
  for (const input of [{ email, password: 'x'.repeat(14) }, { email, password: password + 'x' },
    { email: 'invalid', password }, { email: 'a'.repeat(253) + '@b', password },
    { email, password, permissions: ['catalog.write'] }]) expect(accepts('POST /v1/users', input)).toBe(false)
  for (const name of ['POST /v1/sessions', 'GET /v1/cart', 'GET /v1/orders/{id}'] as const) {
    const [, input, reply] = examples[name]
    const request = decodeRequest(name, input)
    if (!request) throw Error('Invalid example')
    expect(validResponse(request, { ...reply, headers: json })).toBe(false)
  }
})

it('keeps pagination and URL inputs bounded without coercing JSON strings', () => {
  const operation = 'GET /v1/products'
  expect(decodeRequest(operation, {})?.query.limit).toBe(20)
  for (const query of [{ limit: '0' }, { limit: '51' }, { limit: '2e1' }, { q: 'q'.repeat(81) },
    { categoryId: 'invalid' }, { cursor: '' }]) expect(decodeRequest(operation, { query })).toBeNull()
  for (const sku of ['lower', 'A'.repeat(33), 'A/B']) {
    expect(decodeRequest('GET /v1/products/{sku}', { params: { sku } })).toBeNull()
  }
  for (const qty of [0, 100, '1', 2.5]) expect(accepts('PUT /v1/cart/items/{sku}', { qty, expectedVersion: 0 })).toBe(false)
  expect(response('GET /v1/cart', { version: 0, items: [] })).toBe(true)
  expect(response('GET /v1/cart', { version: 1, items: [{ sku, qty: 1 }, { sku, qty: 2 }] })).toBe(false)
})

it('checks signed adjustments and reported stock bounds', () => {
  const operation = 'POST /v1/admin/stock/{sku}/adjustments'
  expect(accepts(operation, { delta: -1_000_000, reason: 'CORRECTION' })).toBe(true)
  expect(accepts(operation, { delta: -1, reason: 'RECEIPT' })).toBe(false)
  for (const delta of [0, 1.2, -1_000_001, 1_000_001]) expect(accepts(operation, { delta, reason: 'CORRECTION' })).toBe(false)
  expect(response('GET /v1/admin/stock/{sku}', { sku, onHand: 2, reserved: 3, available: 0, version: 1 })).toBe(false)
  expect(response('GET /v1/admin/stock/{sku}', { sku, onHand: 3, reserved: 2, available: 2, version: 1 })).toBe(false)
})

it('checks BRL snapshots at maximum size and rejects contradictory or unsafe amounts', () => {
  const lines = Array.from({ length: 20 }, (_, i) => ({
    ...line, sku: String(i), qty: 99, unitCents: 100_000_000, lineCents: 9_900_000_000,
  }))
  expect(response('GET /v1/orders/{id}', { ...order, lines, totalCents: 198_000_000_000 })).toBe(true)
  for (const unitCents of [0, 1.25, 100_000_001, Number.MAX_SAFE_INTEGER + 1]) {
    expect(response('GET /v1/products/{sku}', { ...product, unitCents })).toBe(false)
  }
  for (const change of [{ currency: 'USD' }, { totalCents: 701 }, { lines: [] }, { lines: [line, line] },
    { lines: [{ ...line, qty: 1 }] }, { lines: quote.lines }, { orderId: randomUUID() }]) {
    expect(response('GET /v1/orders/{id}', { ...order, ...change })).toBe(false)
  }
  expect(response('POST /v1/quotes', { ...quote, lines: [line] })).toBe(false)
  expect(response('GET /v1/products/{sku}', { ...product, active: false })).toBe(false)
  expect(response('POST /v1/orders/{id}/cancel', { orderId, target: 'FAILED' })).toBe(false)
})

it('rejects fractional JSON even when parsing would round to a valid integer', () => {
  const operation = 'PUT /v1/admin/products/{sku}'
  const input = examples[operation][1]
  const raw = Buffer.from(input.body ?? []).toString()
  for (const amount of ['350.000000000000001', '349999999999999999e-15', '1.01']) {
    const bytes = Buffer.from(raw.replace('"unitCents":350', '"unitCents":' + amount))
    expect(decodeRequest(operation, { ...input, body: bytes })).toBeNull()
  }
  for (const amount of ['350.0', '35e1', '3500e-1']) {
    const bytes = Buffer.from(raw.replace('"unitCents":350', '"unitCents":' + amount))
    expect(decodeRequest(operation, { ...input, body: bytes })?.body?.unitCents).toBe(350)
  }
})

it('checks cart, quote and history relationships after validating their shapes', () => {
  expect(response('GET /v1/cart', { version: 0, items: [{ sku, qty: 1 }] })).toBe(false)
  expect(response('POST /v1/quotes', { ...quote, cartVersion: 2 })).toBe(false)
  expect(response('GET /v1/orders', { items: [{ ...order, status: 'FAILED' }], nextCursor: null })).toBe(false)
})

const products = Array.from({ length: 20 }, (_, i) => ({
  ...product, sku: 'SKU_' + String(i).padStart(2, '0'), description: 'x'.repeat(2000),
}))

it('rejects an oversized default page and accepts a shorter page with a continuation cursor', () => {
  const request = decodeRequest('GET /v1/products', {})
  if (!request) throw Error('Invalid page request')
  const full = { status: 200, headers: json, body: { items: products, nextCursor: null } }
  expect(validResponse(request, full)).toBe(false)
  expect(readResponse(request, { ...full, body: body(full.body) })).toBeNull()
  const page = { ...full, body: { items: products.slice(0, 15), nextCursor: 'next' } }
  expect(validResponse(request, page)).toBe(true)
  expect(readResponse(request, { ...page, body: body(page.body) })).toEqual(page)
})

it.each([
  ['a', 32768, true],
  ['á', 32769, false],
  ['"', 32769, false],
] as const)('counts the UTF-8 and JSON encoding of %s in a %i-byte page', (suffix, size, accepted) => {
  const request = decodeRequest('GET /v1/products', {})
  if (!request) throw Error('Invalid page request')
  // The first 15 products leave 179 bytes for the final description.
  const last = { ...product, sku: 'SKU_15', description: 'x'.repeat(178) + suffix }
  const items = [...products.slice(0, 15), last]
  const reply = { status: 200, headers: json, body: { items, nextCursor: null } }
  const bytes = body(reply.body)
  expect(bytes.byteLength).toBe(size)
  expect(validResponse(request, reply)).toBe(accepted)
  expect(readResponse(request, reply)).toEqual(accepted ? reply : null)
  expect(readResponse(request, { ...reply, body: bytes })).toEqual(accepted ? reply : null)
})

it('counts public extensions toward the byte limit before projecting the response', () => {
  const name = 'GET /v1/products/{sku}'
  const [, input, reply] = examples[name]
  const request = decodeRequest(name, input)
  if (!request) throw Error('Invalid product fixture')
  const extended = { ...product, extension: 'x'.repeat(32768) }
  expect(readResponse(request, { ...reply, body: body(extended) })).toBeNull()
  expect(readResponse(request, { ...reply, body: extended })).toBeNull()
})

it('rejects a non-JSON response value without throwing while measuring its size', () => {
  const name = 'GET /v1/products/{sku}'
  const [, input, reply] = examples[name]
  const request = decodeRequest(name, input)
  if (!request) throw Error('Invalid product fixture')
  const invalid = { ...reply, body: { ...product, unitCents: 350n } }
  expect(validResponse(request, invalid)).toBe(false)
  expect(readResponse(request, invalid)).toBeNull()
})

it('validates raw reply bytes before exposing values to an HTTP client', () => {
  const name = 'GET /v1/products/{sku}'
  const [, input, reply] = examples[name]
  const request = decodeRequest(name, input)
  if (!request) throw Error('Invalid product fixture')
  expect(readResponse(request, { ...reply, body: body(product) })?.body).toEqual(product)
  for (const bytes of [Buffer.from([255]), Buffer.alloc(32769, 32),
    Buffer.from(JSON.stringify(product).replace('"unitCents":350', '"unitCents":350.000000000000001'))]) {
    expect(readResponse(request, { ...reply, body: bytes })).toBeNull()
  }
})
