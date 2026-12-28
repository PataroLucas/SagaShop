import { expect, it } from 'vitest'
import { decodeRequest, httpContracts, validResponse } from '../src/index.js'
import type { HttpOperation } from '../src/index.js'
import { authorization, body, examples, json, keyed, location, orderId, privateJson, quoteId } from './http.fixtures.js'

it('preserves the order example, key requirement, acceptance and exact Location', () => {
  const operation = 'POST /v1/orders'
  expect(httpContracts[operation].access).toBe('self')
  const request = decodeRequest(operation, { headers: keyed, body: body({ quoteId }) })
  expect(request?.body).toEqual({ quoteId })
  if (!request) throw Error('Request rejected')
  const reply = { status: 202, headers: { ...privateJson, location }, body: { orderId, status: 'RESERVING' } }
  expect(validResponse(request, reply)).toBe(true)
  expect(validResponse(request, { ...reply, status: 201 })).toBe(false)
  expect(validResponse(request, { ...reply, headers: privateJson })).toBe(false)
  expect(validResponse(request, { ...reply, headers: { ...privateJson, location: location + 'x' } })).toBe(false)
  expect(decodeRequest(operation, { headers: { ...json, authorization }, body: body({ quoteId }) })).toBeNull()
  expect(decodeRequest(operation, { headers: keyed, body: body({ quoteId, totalCents: 1 }) })).toBeNull()
})

it('covers the approved public and private surface exactly', () => {
  expect(Object.keys(httpContracts).sort()).toEqual(Object.keys(examples).sort())
  expect(Object.keys(examples).filter(name => name.includes(' /v1/'))).toHaveLength(21)
  expect(Object.keys(examples).filter(name => name.includes(' /internal/'))).toHaveLength(4)
})

for (const name of Object.keys(examples) as HttpOperation[]) {
  const [access, input, reply] = examples[name]
  const caller = Array.isArray(access) ? access[0] : undefined
  it(name + ' preserves the access policy and v1 success example', () => {
    expect(httpContracts[name].access).toEqual(access)
    const request = decodeRequest(name, input, caller)
    if (!request) throw Error('Expected a valid v1 request')
    expect(validResponse(request, reply)).toBe(true)
    expect(validResponse(request, { ...reply, status: 299 })).toBe(false)
    expect(validResponse(request, { ...reply, body: { ...reply.body as object, internal: 'redact' } })).toBe(false)
    if (reply.body !== undefined) {
      expect(validResponse(request, { ...reply, headers: { ...reply.headers, 'content-type': 'text/plain' } })).toBe(false)
    }
    if (reply.status === 201 && name.startsWith('PUT ')) expect(validResponse(request, { ...reply, status: 200 })).toBe(true)
  })

  it(name + ' rejects unexpected input and missing credentials', () => {
    expect(decodeRequest(name, { ...input, query: { ...input.query, subject: orderId } }, caller)).toBeNull()
    const fields = input.body ? JSON.parse(Buffer.from(input.body).toString()) : {}
    expect(decodeRequest(name, { ...input, body: body({ ...fields, subject: orderId }) }, caller)).toBeNull()
    if (input.params) expect(decodeRequest(name, { ...input, params: {} }, caller)).toBeNull()
    for (const header of Object.keys(input.headers ?? {})) {
      const headers = { ...input.headers }
      delete headers[header]
      expect(decodeRequest(name, { ...input, headers }, caller)).toBeNull()
    }
    if (Array.isArray(access)) {
      for (const peer of [undefined, 'identity', 'payment', 'inventory', 'catalog', 'ordering']) {
        expect(Boolean(decodeRequest(name, input, peer))).toBe(peer !== undefined && access.includes(peer))
      }
    }
  })
}
