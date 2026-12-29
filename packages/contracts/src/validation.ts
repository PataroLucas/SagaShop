import { validProblem } from './problems.js'
import { httpContracts, normalizeHeaders, type HttpOperation, type HttpResponse } from './http.js'
import { id, maxWireBodyBytes, parseWireBody, record, validator } from './schema.js'

type Fields = Record<string, unknown>
type Headers = Record<string, string>

export interface HttpRequest {
  params?: Record<string, string>
  query?: Record<string, string>
  headers?: Headers
  body?: Uint8Array
}
export interface CheckedRequest {
  operation: HttpOperation
  params: Record<string, string>
  query: Fields
  body?: Fields
}

const ajv = validator()
const publicReader = validator(true)
const uuid = ajv.compile(id)
const json = /^application\/json(?:\s*;\s*charset=utf-8)?$/i
const empty = record({})
const checks = new Map(Object.entries(httpContracts).map(([name, spec]) => [name, {
  params: ajv.compile(spec.params ?? empty),
  query: ajv.compile(spec.query ?? empty),
  body: spec.body && ajv.compile<Fields>(spec.body),
  responses: new Map(Object.entries(spec.responses).map(([code, schema]) =>
    [Number(code), schema && ajv.compile<Fields>(schema)])),
}]))

/** Caller comes from verified service identity, never a header. The adapter enforces user grants. */
export function decodeRequest(operation: HttpOperation, input: HttpRequest, caller?: string): CheckedRequest | null {
  const check = checks.get(operation)
  const headers = normalizeHeaders(input.headers)
  if (!check || !headers) return null
  const spec = httpContracts[operation]
  if (spec.key && !uuid(headers.get('idempotency-key'))) return null
  const { access } = spec
  if (typeof access !== 'string' && !access.some(peer => peer === caller)) return null
  const bearer = typeof access === 'string' ? access !== 'public' : operation === 'POST /internal/v1/introspect'
  if (bearer && !/^Bearer [A-Za-z0-9._~+/-]+=*$/i.test(headers.get('authorization') ?? '')) return null
  if (!bearer && headers.has('authorization')) return null
  const { params = {}, body } = input
  const query: Fields = { ...input.query }
  for (const key of ['limit', 'expectedVersion']) {
    const value = query[key]
    if (typeof value === 'string' && /^\d+$/.test(value)) query[key] = Number(value)
  }
  if (!check.params(params) || !check.query(query)) return null
  if (spec.query && operation !== 'DELETE /v1/cart/items/{sku}') query.limit ??= 20
  if (!check.body) return body === undefined ? { operation, params, query } : null
  if (!body || !json.test(headers.get('content-type') ?? '')) return null
  const data = parseWireBody(body)
  if (!check.body(data)) return null
  if (operation === 'POST /internal/v1/availability' && !uniqueSkus(data.items)) return null
  if (operation === 'POST /v1/admin/stock/{sku}/adjustments' &&
    data.reason === 'RECEIPT' && Number(data.delta) < 0) return null
  return { operation, params, query, body: data }
}

// Classify rejected cart edits only. Never pass a reparsed value to a handler.
export function requestError(operation: HttpOperation, body?: Uint8Array) {
  if (operation === 'PUT /v1/cart/items/{sku}' && body) {
    const value = parseWireBody(body)
    if (value && typeof value === 'object' && 'qty' in value && typeof value.qty === 'number' &&
        (!Number.isInteger(value.qty) || value.qty < 1 || value.qty > 99)) return 'invalid_quantity'
  }
  return 'invalid_request'
}

// These cross-field checks run only after the operation schema has validated every item.
function skus(items: unknown): string[] {
  return (items as { sku: string }[]).map(item => item.sku)
}

function uniqueSkus(items: unknown): boolean {
  const values = skus(items)
  return new Set(values).size === values.length
}

function matchesBatch(requested: string[], results: unknown) {
  const remaining = new Set(requested)
  return skus(results).every(sku => remaining.delete(sku)) && remaining.size === 0
}

function consistentSnapshot(snapshot: Fields) {
  const lines = snapshot.lines as { qty: number, unitCents: number, lineCents: number }[]
  if (!uniqueSkus(lines)) return false
  let sum = 0n
  for (const line of lines) {
    if (BigInt(line.qty) * BigInt(line.unitCents) !== BigInt(line.lineCents)) return false
    sum += BigInt(line.lineCents)
  }
  return typeof snapshot.totalCents === 'number' && sum === BigInt(snapshot.totalCents)
}

function consistent(request: CheckedRequest, data: Fields) {
  const { params, operation, body, query } = request
  if (params.sku && data.sku !== undefined && data.sku !== params.sku) return false
  if (params.id && (data.orderId ?? data.id) !== params.id) return false
  if (typeof query.limit === 'number' && Array.isArray(data.items) && data.items.length > query.limit) return false
  switch (operation) {
    case 'POST /internal/v1/prices':
      return Array.isArray(body?.skus) && matchesBatch(body.skus, data.offers)
    case 'POST /internal/v1/availability':
      return Array.isArray(body?.items) && matchesBatch(skus(body.items), data.items)
    case 'GET /v1/cart':
    case 'PUT /v1/cart/items/{sku}':
    case 'DELETE /v1/cart/items/{sku}':
      return uniqueSkus(data.items) && (data.version !== 0 || (data.items as unknown[]).length === 0)
    case 'GET /v1/admin/stock/{sku}':
    case 'POST /v1/admin/stock/{sku}/adjustments': {
      const available = Number(data.onHand) - Number(data.reserved)
      return available >= 0 && (data.available === undefined || data.available === available)
    }
    case 'GET /v1/orders':
      return (data.items as Fields[]).every(order =>
        (query.status === undefined || order.status === query.status) && consistentSnapshot(order))
    case 'GET /v1/orders/{id}':
      return consistentSnapshot(data)
    case 'POST /v1/quotes':
      return body?.cartVersion === data.cartVersion && consistentSnapshot(data)
    default:
      return true
  }
}

function matchesResponse(request: CheckedRequest, response: HttpResponse): boolean {
  if (response.status >= 400) return validProblem(response, request.operation)
  const spec = httpContracts[request.operation]
  const headers = normalizeHeaders(response.headers)
  if (!headers || (spec.noStore && headers.get('cache-control') !== 'no-store')) return false
  const validate = checks.get(request.operation)?.responses.get(response.status)
  if (validate === null) return response.body === undefined
  if (!validate || !json.test(headers.get('content-type') ?? '') || !validate(response.body)) return false
  if (spec.location && headers.get('location') !== '/v1/orders/' + response.body.orderId) return false
  return consistent(request, response.body)
}

function fitsResponseBody(body: unknown): boolean {
  if (body === undefined) return true
  try {
    const encoded = JSON.stringify(body)
    return encoded !== undefined && Buffer.byteLength(encoded) <= maxWireBodyBytes
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) return false
    throw error
  }
}

/** Validate a producer's response using compact UTF-8 JSON. */
export function validResponse(request: CheckedRequest, response: HttpResponse): boolean {
  return matchesResponse(request, response) && fitsResponseBody(response.body)
}

/** Public consumers ignore additive fields. Private responses and problems stay closed. */
export function readResponse(request: CheckedRequest, response: HttpResponse): HttpResponse | null {
  const spec = httpContracts[request.operation]
  const schema = spec.responses[response.status]
  const project = schema && typeof spec.access === 'string'
  let body = response.body
  if (body instanceof Uint8Array) {
    body = parseWireBody(body)
  } else {
    // Measure the complete value before the public reader removes unknown fields.
    if (!fitsResponseBody(body)) return null
    if (project) body = structuredClone(body)
  }
  if (project && !publicReader.compile(schema)(body)) return null
  const candidate = { ...response, body }
  return matchesResponse(request, candidate) ? candidate : null
}
