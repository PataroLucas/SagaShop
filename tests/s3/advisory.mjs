import assert from 'node:assert/strict'
import { test } from 'node:test'
import { call, newBuyer, observer, peers } from './support.mjs'

const db = observer('ordering')

test('only unavailable stock may degrade to UNKNOWN, malformed successes fail closed', async () => {
  const token = newBuyer()
  for (const [expectedVersion, sku] of ['S', 'T'].entries()) {
    const result = await call('ordering', '/v1/cart/items/' + sku, { token, method: 'PUT', body: { qty: 1, expectedVersion } })
    assert.equal(result.status, 200)
  }
  const quote = () => call('ordering', '/v1/quotes', { token, body: { cartVersion: 2 } })
  const count = async () => (await db.query('SELECT count(*) FROM ordering.quotes')).rows[0].count
  const before = await count()
  for (const bad of [
    items => items.slice(1),
    ([first]) => [first, first],
    items => [...items, { sku: 'X', available: true }],
    items => items.map(item => ({ ...item, available: 1 })),
  ]) {
    peers.availability = bad
    assert.equal((await quote()).status, 502)
  }
  assert.equal(await count(), before)
  peers.availability = items => items.reverse()
  assert.deepEqual((await quote()).body.lines.map(line => line.advisory), ['AVAILABLE', 'INSUFFICIENT'])
  for (const fault of ['offline', () => new Promise(() => {})]) {
    peers.availability = fault
    const result = await quote()
    assert.equal(result.status, 201)
    assert.deepEqual(result.body.lines.map(line => line.advisory), ['UNKNOWN', 'UNKNOWN'])
  }
})
