import { httpContracts, normalizeHeaders, type HttpOperation, type HttpResponse } from './http.js'
import { id, record, validator } from './schema.js'

// Only fixed, public copy can reach title and detail. No error objects or request text.
const definitions = {
  invalid_request: [400, 'Invalid request', 'Check the request fields.'],
  body_too_large: [413, 'Body too large', 'Limit the request to 32 KiB.'],
  unsupported_media: [415, 'Unsupported media type', 'Send JSON encoded as UTF-8.'],
  unauthorized: [401, 'Unauthorized', 'Sign in again.'],
  forbidden: [403, 'Forbidden', 'This operation requires permission.'],
  not_found: [404, 'Not found', 'The requested resource was not found.'],
  version_conflict: [409, 'Version conflict', 'Read the current version before editing.'],
  revision_consumed: [409, 'Revision consumed', 'Read the existing order.'],
  key_conflict: [409, 'Key conflict', 'Check the input of the original request.'],
  already_failing: [409, 'Order failure in progress', 'Read the current order.'],
  stock_conflict: [409, 'Stock conflict', 'Check the current stock level.'],
  slug_conflict: [409, 'Slug conflict', 'Choose a different slug.'],
  quote_expired: [410, 'Quote expired', 'Request a new quote.'],
  empty_cart: [422, 'Empty cart', 'Add an item before requesting a quote.'],
  invalid_quantity: [422, 'Invalid quantity', 'Check the requested quantity.'],
  offer_unavailable: [422, 'Offer unavailable', 'Check the current offers.'],
  invalid_amount: [422, 'Invalid amount', 'Check the amount in BRL centavos.'],
  rate_limited: [429, 'Rate limited', 'Wait before retrying.'],
  retry_later: [503, 'Retry later', 'Retry the original request later.'],
  dependency_unavailable: [503, 'Dependency unavailable', 'Retry the original request later.'],
  unexpected: [500, 'Unexpected error', 'Check the outcome before retrying.'],
} as const

export type ProblemCode = keyof typeof definitions
const isRetryable = (status: number) => status === 429 || status === 503
const typeOf = (code: string) => 'urn:shop:problem:' + code.replaceAll('_', '-')
const codes = Object.keys(definitions) as ProblemCode[]

export const problemSchema = {
  oneOf: codes.map(code => {
    const [status, title, detail] = definitions[code]
    return record({
      code: { const: code }, type: { const: typeOf(code) }, title: { const: title }, detail: { const: detail },
      status: code === 'unexpected' ? { enum: [500, 502, 504] } : { const: status },
      traceId: { type: 'string', pattern: '^[0-9a-f]{32}$' }, retryable: { const: isRetryable(status) },
      ...(code === 'revision_consumed' ? { orderId: id } : {}),
    })
  }),
}
const validate = validator().compile<{ status: number, code: ProblemCode }>(problemSchema)

interface Options {
  orderId?: string
  retryAfter?: number
  status?: 500 | 502 | 504
}

export function problem(code: ProblemCode, traceId: string, options: Options = {}) {
  const [standard, title, detail] = definitions[code]
  const status = code === 'unexpected' ? options.status ?? standard : standard
  const retryable = isRetryable(status)
  const headers: Record<string, string> = { 'content-type': 'application/problem+json', 'cache-control': 'no-store' }
  if (retryable) headers['retry-after'] = String(options.retryAfter)
  const body = {
    type: typeOf(code), title, status, code, detail, traceId, retryable,
    ...(code === 'revision_consumed' ? { orderId: options.orderId } : {}),
  }
  const response = { status, headers, body }
  if (!validProblem(response)) throw new Error('Invalid problem metadata')
  return response
}

function applies(code: ProblemCode, operation: HttpOperation) {
  switch (code) {
    case 'key_conflict': return httpContracts[operation].key === true
    case 'version_conflict':
      return operation.startsWith('PUT ') || operation === 'DELETE /v1/cart/items/{sku}' ||
        operation === 'POST /v1/quotes' || operation === 'POST /v1/orders'
    case 'invalid_amount':
      return operation === 'PUT /v1/admin/products/{sku}' || operation === 'POST /v1/quotes'
    case 'invalid_quantity':
      return operation === 'PUT /v1/cart/items/{sku}' || operation === 'POST /v1/quotes' ||
        operation === 'POST /v1/admin/stock/{sku}/adjustments'
    case 'revision_consumed':
    case 'quote_expired': return operation === 'POST /v1/orders'
    case 'already_failing': return operation === 'POST /v1/orders/{id}/cancel'
    case 'stock_conflict': return operation === 'POST /v1/admin/stock/{sku}/adjustments'
    case 'slug_conflict': return operation === 'PUT /v1/categories/{id}'
    case 'empty_cart': return operation === 'POST /v1/quotes'
    case 'offer_unavailable': return operation === 'POST /v1/quotes' || operation === 'POST /internal/v1/prices'
    default: return true
  }
}

export function validProblem(response: HttpResponse, operation?: HttpOperation): boolean {
  const headers = normalizeHeaders(response.headers)
  if (!headers || !/^application\/problem\+json(?:\s*;\s*charset=utf-8)?$/i.test(headers.get('content-type') ?? '')) return false
  const { body, status } = response
  if (!validate(body) || status !== body.status) return false
  if (body.code === 'revision_consumed' && headers.get('cache-control') !== 'no-store') return false
  if (isRetryable(status)) {
    const seconds = headers.get('retry-after') ?? ''
    if (!/^\d+$/.test(seconds) || !Number.isSafeInteger(Number(seconds))) return false
  }
  return operation === undefined || applies(body.code, operation)
}
