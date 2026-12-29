import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { decodeRequest, parseParent, problem, requestError } from '@shop/contracts'
import { forwardHeaders, upstreamResponse, type Context } from '../src/transport.js'

const traceId = 'a'.repeat(32)
const authorization = 'Bearer test'
const key = randomUUID()
const adjustment: Context = {
  operation: 'POST /v1/admin/stock/{sku}/adjustments', params: { sku: 'A' }, query: {},
  body: { delta: 10, reason: 'RECEIPT' }, traceId, authorization, idempotencyKey: key,
}

it('forwards the exact adjustment key but never leaks it to unkeyed operations', () => {
  const body = Buffer.from(JSON.stringify(adjustment.body))
  const headers = forwardHeaders(adjustment, body.toString())
  expect(headers['idempotency-key']).toBe(key)
  expect(decodeRequest(adjustment.operation, { headers, body, params: adjustment.params })).not.toBeNull()
  expect(forwardHeaders({ ...adjustment, operation: 'GET /v1/cart' })).not.toHaveProperty('idempotency-key')
})

it('keeps one trace across hops with distinct W3C span IDs and no user credential on pricing', () => {
  const first = parseParent(forwardHeaders(adjustment).traceparent)
  const prices = forwardHeaders({ ...adjustment, operation: 'POST /internal/v1/prices' })
  const next = parseParent(prices.traceparent)
  expect(first?.traceId).toBe(traceId)
  expect(next?.traceId).toBe(traceId)
  expect(next?.spanId).not.toBe(first?.spanId)
  expect(prices).not.toHaveProperty('authorization')
  expect(prices).not.toHaveProperty('idempotency-key')
})

it('only passes a single contract-matching Location on an accepted keyed operation', () => {
  const orderId = randomUUID()
  const location = '/v1/orders/' + orderId
  const input: Context = { ...adjustment, operation: 'POST /v1/orders', params: {}, body: { quoteId: randomUUID() } }
  const reply = (locations: string[]) => upstreamResponse(input, 202, {
    'content-type': ['application/json'], 'cache-control': ['no-store'], location: locations, 'set-cookie': ['private'],
  }, Buffer.from(JSON.stringify({ orderId, status: 'RESERVING' })))
  expect(reply([location])?.headers).toEqual({ 'content-type': 'application/json', 'cache-control': 'no-store', location })
  expect(reply([location, location])).toBeNull()
  expect(reply(['https://example.invalid/'])).toBeNull()
})

it.each([0, 100, 1.5])('classifies rejected cart quantity %s as 422 without accepting malformed JSON', qty => {
  const operation = 'PUT /v1/cart/items/{sku}'
  const body = Buffer.from(JSON.stringify({ qty, expectedVersion: 0 }))
  const headers = { authorization, 'content-type': 'application/json' }
  expect(decodeRequest(operation, { params: { sku: 'A' }, headers, body })).toBeNull()
  const response = problem(requestError(operation, body), traceId)
  expect(response.status).toBe(422)
  expect(response.body.code).toBe('invalid_quantity')
  expect(requestError(operation, Buffer.from('{"qty":0'))).toBe('invalid_request')
  expect(requestError(operation, Buffer.from('{"qty":"0"}'))).toBe('invalid_request')
})
