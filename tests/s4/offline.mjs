import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { buyer, call, observer, staff } from '../s3/support.mjs'

const orders = observer('ordering')
test('a cold start without messaging accepts a durably queued order and replays it', async () => {
  for (const service of ['ordering', 'inventory']) {
    assert.equal((await call(service, '/workers/ready')).status, 503)
  }
  const receipt = await call('inventory', '/v1/admin/stock/LAB/adjustments',
    { token: staff, key: randomUUID(), body: { delta: 3, reason: 'RECEIPT' } })
  assert.equal(receipt.status, 201)
  const cart = await call('ordering', '/v1/cart/items/LAB',
    { token: buyer, method: 'PUT', body: { qty: 2, expectedVersion: 0 } })
  assert.equal(cart.status, 200)
  const quote = await call('ordering', '/v1/quotes', { token: buyer, body: { cartVersion: 1 } })
  const request = { token: buyer, key: randomUUID(), body: { quoteId: quote.body.quoteId } }
  const accepted = await call('ordering', '/v1/orders', request)
  assert.equal(accepted.status, 202)
  assert.deepEqual(await call('ordering', '/v1/orders', request), accepted)
  const { rows } = await orders.query('SELECT sent_at, attempts, parked_at FROM ordering.outbox')
  assert.deepEqual(rows, [{ sent_at: null, attempts: 0, parked_at: null }])
})
