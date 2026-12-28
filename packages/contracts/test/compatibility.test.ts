import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import {
  decodeRequest, httpContracts, messageSchema, problemSchema, readResponse, routes, validResponse,
  type HttpOperation, type MessageType,
} from '../src/index.js'
import { examples, offers, order, product } from './http.fixtures.js'

// Compare this project's v1 schema vocabulary only. Optional additions are safe for
// tolerant readers. Required lists, closed enums and all existing constraints stay fixed.
function compatible(before: unknown, after: unknown, path: string, additive = false) {
  if (!before || typeof before !== 'object') {
    assert.equal(after, before, path)
    return
  }
  assert.ok(after && typeof after === 'object' && Array.isArray(before) === Array.isArray(after), path)
  if (!additive || !path.endsWith('.properties')) {
    assert.deepEqual(Object.keys(after).sort(), Object.keys(before).sort(), path)
  }
  for (const [key, value] of Object.entries(before)) {
    const next: unknown = Reflect.get(after, key)
    if ((key === 'enum' || key === 'required') && Array.isArray(value) && Array.isArray(next)) {
      assert.deepEqual([...next].sort(), [...value].sort(), path + '.' + key)
    } else {
      compatible(value, next, path + '.' + key, additive)
    }
  }
}

interface Baseline {
  http: Record<HttpOperation, unknown>
  messages: Record<MessageType, unknown>
  problems: unknown
}
const v1: Baseline = JSON.parse(readFileSync(new URL('./fixtures/v1.json', import.meta.url), 'utf8'))

it('preserves every v1 HTTP operation, grant, status, field, limit and problem', () => {
  expect(Object.keys(httpContracts).sort()).toEqual(Object.keys(v1.http).sort())
  for (const name of Object.keys(v1.http) as HttpOperation[]) {
    compatible(v1.http[name], httpContracts[name], name, name.includes(' /v1/'))
  }
  compatible(v1.problems, problemSchema, 'problems')
})

it('preserves all v1 message bindings and payloads', () => {
  expect(Object.keys(routes).sort()).toEqual(Object.keys(v1.messages).sort())
  for (const type of Object.keys(v1.messages) as MessageType[]) {
    compatible(v1.messages[type], { route: routes[type], schema: messageSchema(type) }, type, true)
  }
})

it('rejects a new required field, removed field, grant change, range change and closed enum expansion', () => {
  const baseline = v1.http['GET /v1/orders/{id}']
  const contract = httpContracts['GET /v1/orders/{id}']
  const candidate = structuredClone(contract)
  const schema = candidate.responses[200] as {
    properties: { status: { enum: string[] }, version: { minimum: number } }
    required: string[]
  }
  Object.assign(schema.properties, { extension: { type: 'string' } })
  expect(() => compatible(baseline, candidate, 'order', true)).not.toThrow()
  expect(() => compatible(baseline, candidate, 'order')).toThrow()
  schema.required.push('extension')
  expect(() => compatible(baseline, candidate, 'order', true)).toThrow()
  schema.required.pop()
  schema.properties.status.enum.push('NEW_STATUS')
  expect(() => compatible(baseline, candidate, 'order', true)).toThrow()
  schema.properties.status.enum.pop()
  schema.properties.version.minimum = 2
  expect(() => compatible(baseline, candidate, 'order', true)).toThrow()
  schema.properties.version.minimum = 1
  Reflect.deleteProperty(schema.properties, 'reason')
  expect(() => compatible(baseline, candidate, 'order', true)).toThrow()
  expect(() => compatible(baseline, { ...contract, access: 'public' }, 'order', true)).toThrow()
})

it('projects public extensions without modifying the input and keeps producers strict', () => {
  const name = 'GET /v1/products'
  const [, input, reply] = examples[name]
  const request = decodeRequest(name, input)
  if (!request) throw Error('Invalid input fixture')
  const original = { ...reply, body: { items: [{ ...product, extension: true }], nextCursor: null, future: 1 } }
  expect(validResponse(request, original)).toBe(false)
  expect(readResponse(request, original)?.body).toEqual(reply.body)
  expect(original.body.items[0]?.extension).toBe(true)
})

it('rejects unknown order states, leaked fields in private replies and partial price responses', () => {
  const get = 'GET /v1/orders/{id}'
  const prices = 'POST /internal/v1/prices'
  const request = decodeRequest(get, examples[get][1])
  const batch = decodeRequest(prices, examples[prices][1], 'ordering')
  if (!request || !batch) throw Error('Invalid input fixture')
  expect(readResponse(request, { ...examples[get][2], body: { ...order, status: 'NEW_STATUS' } })).toBeNull()
  for (const body of [{ offers: offers.slice(1) }, { offers, token: 'private' }]) {
    expect(readResponse(batch, { ...examples[prices][2], body })).toBeNull()
  }
})
