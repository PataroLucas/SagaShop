import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { call, newBuyer } from '../s3/support.mjs'

export async function prepare(sku = 'APRICOT', token = newBuyer()) {
  const { body: cart } = await call('ordering', '/v1/cart', { token })
  const edit = await call('ordering', '/v1/cart/items/' + sku, {
    token, method: 'PUT', body: { qty: 1, expectedVersion: cart.version },
  })
  assert.equal(edit.status, 200)
  const quote = await call('ordering', '/v1/quotes', { token, body: { cartVersion: edit.body.version } })
  assert.equal(quote.status, 201)
  const { quoteId } = quote.body
  return { quoteId, token, key: randomUUID() }
}
export async function place({ token, key, quoteId }) {
  const accepted = await call('ordering', '/v1/orders', { token, key, body: { quoteId } })
  if (accepted.status === 503) return null
  assert.equal(accepted.status, 202)
  return { token, key, quoteId, id: accepted.body.orderId, location: accepted.location }
}
export async function buy(sku, token) {
  const order = await place(await prepare(sku, token))
  assert.ok(order, 'checkout unavailable')
  return order
}
export const cancel = ({ token, location }, key = randomUUID()) =>
  call('ordering', location + '/cancel', { token, key, body: {} })
export const get = ({ token, location }) => call('ordering', location, { token })
export const notices = ({ token }, query = '') => call('ordering', '/v1/notifications' + query, { token })
