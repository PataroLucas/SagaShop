import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buyer, call, newBuyer, other, peers } from './support.mjs'

const cart = token => call('ordering', '/v1/cart', { token })
const remove = (sku, version) => call('ordering', '/v1/cart/items/' + sku + '?expectedVersion=' + version,
  { token: buyer, method: 'DELETE' })
const put = (sku, qty, expectedVersion, extra = {}) => call('ordering', '/v1/cart/items/' + sku, {
  token: buyer, method: 'PUT', body: { qty, expectedVersion, ...extra },
})

test('the first cart edit is serialized per subject, later edits compare the locked version', async () => {
  const empty = { version: 0, items: [] }
  assert.deepEqual((await cart(buyer)).body, empty)
  peers.lookup = 'offline'
  const pair = await Promise.all([put('C', 2, 0), put('D', 5, 0)])
  assert.deepEqual(pair.map(r => r.status).sort(), [200, 409])
  const winner = pair.find(r => r.status === 200).body
  assert.deepEqual((await cart(buyer)).body, winner)
  assert.deepEqual((await cart(other)).body, empty)
  const sku = winner.items[0].sku
  assert.equal((await remove(sku, 0)).body.code, 'version_conflict')
  assert.equal((await remove('UNKNOWN', 1)).status, 404)
  assert.deepEqual((await put(sku, 99, 1)).body, { version: 2, items: [{ sku, qty: 99 }] })
  assert.deepEqual((await remove(sku, 2)).body, { version: 3, items: [] })
})

test('the last slot cannot be claimed twice, invalid edits leave the cart intact', async () => {
  const token = newBuyer()
  const set = (sku, qty, expectedVersion) => call('ordering', '/v1/cart/items/' + sku, {
    token, method: 'PUT', body: { qty, expectedVersion },
  })
  for (let i = 0; i < 19; i++) assert.equal((await set('SKU' + i, 1, i)).status, 200)
  const pair = await Promise.all([set('Y', 2, 19), set('Z', 2, 19)])
  assert.deepEqual(pair.map(r => r.status).sort(), [200, 409])
  assert.equal((await set('OVER', 1, 20)).body.code, 'invalid_quantity')
  assert.equal((await set('SKU0', 99, 20)).status, 200)
  const full = (await cart(token)).body
  assert.equal(full.items.length, 20)
  assert.deepEqual((await set('SKU0', 99, 21)).body, full)
  for (const qty of [0, 100]) assert.equal((await set('SKU0', qty, 21)).status, 422)
  assert.deepEqual((await cart(token)).body, full)
})

test('rejects owner and price injection, malformed quantities, oversized requests and missing sessions', async () => {
  assert.equal((await put('A', 1, 0, { unitCents: 1 })).status, 400)
  assert.equal((await put('A', 1, 0, { subject: 'another' })).status, 400)
  assert.equal((await put('A', '2', 0)).status, 400)
  assert.equal((await put('A', 1, 0, { fill: ' '.repeat(32768) })).status, 413)
  assert.equal((await cart('Bearer invalid')).status, 401)
  assert.equal((await cart('Basic invalid')).status, 401)
  assert.equal((await call('ordering', '/v1/cart/items/A', {
    token: other, method: 'PUT', body: 'anything', headers: { 'content-type': 'text/plain' },
  })).status, 415)
  peers.identity = 'offline'
  assert.equal((await cart(other)).status, 503)
})

test('per-subject edit limits preserve reads and capacity for a second buyer', async () => {
  const token = newBuyer()
  const set = (who, version) => call('ordering', '/v1/cart/items/RATE', {
    token: who, method: 'PUT', body: { qty: version + 1, expectedVersion: version },
  })
  for (let i = 0; i < 60; i++) assert.equal((await set(token, i)).status, 200)
  assert.equal((await set(token, 60)).status, 429)
  assert.equal((await cart(token)).body.version, 60)
  assert.equal((await set(newBuyer(), 0)).status, 200)
})
