import { expect, it } from 'vitest'
import { decodeRequest, problem, validProblem, validResponse, type ProblemCode } from '../src/index.js'
import { examples, orderId, privateJson } from './http.fixtures.js'

const traceId = '59bea0ea3a8e4093acd0bb2f50c65b10'
const expected = {
  invalid_request: 400, body_too_large: 413, unsupported_media: 415,
  unauthorized: 401, forbidden: 403, not_found: 404, version_conflict: 409, revision_consumed: 409,
  key_conflict: 409, already_failing: 409, stock_conflict: 409, slug_conflict: 409, quote_expired: 410,
  empty_cart: 422, invalid_quantity: 422, offer_unavailable: 422, invalid_amount: 422,
  rate_limited: 429, retry_later: 503, dependency_unavailable: 503, unexpected: 500,
} satisfies Record<ProblemCode, number>

for (const code of Object.keys(expected) as ProblemCode[]) {
  it('keeps the status, media type and retry policy of ' + code, () => {
    const reply = problem(code, traceId, { orderId, retryAfter: 3 })
    expect(validProblem(reply)).toBe(true)
    expect(reply.status).toBe(expected[code])
    expect(reply.headers['content-type']).toBe('application/problem+json')
    expect(reply.body.code).toBe(code)
    expect(reply.body.retryable).toBe([429, 503].includes(expected[code]))
    if (reply.body.retryable) {
      expect(reply.headers['retry-after']).toBe('3')
      expect(validProblem({ ...reply, headers: { ...reply.headers, 'retry-after': 'soon' } })).toBe(false)
    }
    if (code === 'revision_consumed') expect(reply.body).toHaveProperty('orderId', orderId)
    else expect(reply.body).not.toHaveProperty('orderId')
    expect(validProblem({ ...reply, status: 200 })).toBe(false)
    expect(validProblem({ ...reply, headers: privateJson })).toBe(false)
    for (const replacement of [{ stack: 'private' }, { title: 'private' }, { detail: 'private' },
      { type: 'https://example.invalid' }, { traceId: 'private' }, { code: 'unknown' }, { status: 200 }]) {
      expect(validProblem({ ...reply, body: { ...reply.body, ...replacement } })).toBe(false)
    }
  })
}

it('matches the documented expiry problem and distinguishes unknown outcomes', () => {
  const reply = problem('quote_expired', traceId)
  expect(reply.body).toEqual({ type: 'urn:shop:problem:quote-expired', title: 'Quote expired', status: 410,
    code: 'quote_expired', detail: 'Request a new quote.', traceId, retryable: false })
  for (const status of [502, 504] as const) {
    const upstream = problem('unexpected', traceId, { status })
    expect(upstream.status).toBe(status)
    expect(validProblem(upstream)).toBe(true)
  }
  expect(() => problem('revision_consumed', traceId)).toThrow()
  expect(() => problem('unauthorized', 'untrusted')).toThrow()
  expect(() => problem('rate_limited', traceId)).toThrow()
})

it('limits conflict evidence to the appropriate operation', () => {
  const order = decodeRequest('POST /v1/orders', examples['POST /v1/orders'][1])
  const cancel = decodeRequest('POST /v1/orders/{id}/cancel', examples['POST /v1/orders/{id}/cancel'][1])
  if (!order || !cancel) throw Error('Invalid order fixtures')
  const revision = problem('revision_consumed', traceId, { orderId })
  expect(validResponse(order, revision)).toBe(true)
  expect(validResponse(cancel, revision)).toBe(false)
  expect(validResponse(cancel, problem('already_failing', traceId))).toBe(true)
  expect(validResponse(order, problem('already_failing', traceId))).toBe(false)
})

it('only accepts the documented price-batch 422 and rejects unrelated conflicts', () => {
  const name = 'POST /internal/v1/prices'
  const request = decodeRequest(name, examples[name][1], 'ordering')
  if (!request) throw Error('Invalid price fixture')
  expect(validResponse(request, problem('offer_unavailable', traceId))).toBe(true)
  expect(validResponse(request, problem('invalid_amount', traceId))).toBe(false)
  expect(validResponse(request, problem('version_conflict', traceId))).toBe(false)
})
