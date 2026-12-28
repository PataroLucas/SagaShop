import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { call, newBuyer, observer, peers, staff } from '../s3/support.mjs'
import { buy, cancel, get, notices, prepare, place } from './buyer.mjs'

const ordering = observer('ordering')
const inventory = observer('inventory')
const payment = observer('payment')
async function until(check) {
  const end = performance.now() + 30000
  while (performance.now() < end) {
    if (await check()) return
    await delay(100)
  }
  assert.fail('Timed out waiting for ' + check.name)
}
async function receive(sku) {
  const result = await call('inventory', '/v1/admin/stock/' + sku + '/adjustments',
    { token: staff, key: randomUUID(), body: { delta: 1, reason: 'RECEIPT' } })
  assert.equal(result.status, 201)
}
async function balance(id) {
  const { rows } = await payment.query('SELECT effect, amount_cents::int AS cents FROM payment.ledger WHERE order_id=$1 ORDER BY effect', [id])
  return rows
}

test('the offline order drains automatically after AMQPS recovers', async () => {
  for (const service of ['ordering', 'payment', 'inventory']) {
    await until(async function ready() { return (await call(service, '/workers/ready')).status === 200 })
  }
  await until(async function failed() {
    return (await ordering.query("SELECT 1 FROM ordering.orders WHERE state='FAILED' AND reason='DEADLINE'")).rowCount
  })
  assert.equal((await payment.query('SELECT 1 FROM payment.ledger')).rowCount, 0)
  assert.equal((await ordering.query('SELECT 1 FROM ordering.outbox WHERE attempts>0')).rowCount, 0)
})

test('buyer confirms, pages history, cancels and receives one refund and one restock', async () => {
  await receive('APRICOT')
  const order = await buy()
  peers.prices = 'offline'
  await until(async function confirmed() { return (await get(order)).body.status === 'CONFIRMED' })
  assert.deepEqual(await balance(order.id), [{ effect: 'CHARGE', cents: 123 }])
  const history = path => call('ordering', '/v1/orders' + path, { token: order.token })
  assert.deepEqual((await history('?status=CONFIRMED')).body.items, [(await get(order)).body])
  const page = await notices(order, '?limit=1')
  const cursor = page.body.nextCursor
  assert.ok(cursor)
  assert.equal((await notices({ token: newBuyer() }, '?cursor=' + cursor)).status, 400)
  assert.equal((await history('?cursor=' + cursor)).status, 400)
  assert.equal((await notices(order, '?cursor=' + cursor + 'x')).status, 400)
  peers.identity = 'offline'
  assert.equal((await cancel(order)).status, 503)
  delete peers.identity
  const requests = await Promise.all([cancel(order), cancel(order)])
  assert.deepEqual(requests.map(r => r.status), [202, 202])
  await until(async function cancelled() { return (await get(order)).body.status === 'CANCELLED' })
  const older = await notices(order, '?cursor=' + cursor)
  assert.equal(older.body.items.length, 1)
  assert.notEqual(older.body.items[0].id, page.body.items[0].id)
  const kinds = (await notices(order)).body.items.map(row => row.kind).sort()
  assert.deepEqual(kinds, ['ORDER_CANCELLED', 'ORDER_CONFIRMED', 'PAYMENT_CONFIRMED', 'REFUNDED'])
  assert.deepEqual(await balance(order.id), [{ effect: 'CHARGE', cents: 123 }, { effect: 'REFUND', cents: 123 }])
  const movements = await inventory.query('SELECT effect FROM inventory.movements WHERE order_id=$1 ORDER BY effect', [order.id])
  assert.deepEqual(movements.rows.map(row => row.effect), ['COMMIT', 'HOLD', 'RESTOCK'])
  assert.equal((await history('?status=CONFIRMED')).body.items.length, 0)
  delete peers.prices
  const other = await buy('EMPTY', order.token)
  const first = await history('?limit=1')
  assert.equal(first.body.items[0].orderId, other.id)
  const next = '?cursor=' + first.body.nextCursor
  assert.equal((await history(next)).body.items[0].orderId, order.id)
  assert.equal((await history(next + '&status=CANCELLED')).status, 400)
})

test('50 distinct buyers compete for one remaining unit through the live workers', async () => {
  await receive('LAST')
  const buyers = []
  for (let i = 0; i < 10; i++) {
    buyers.push(...await Promise.all(Array.from({ length: 5 }, () => prepare('LAST'))))
  }
  // Start all purchases together. A 503 leaves its key available for the same buyer.
  const ids = await Promise.all(buyers.map(async buyer => {
    for (let attempt = 0; attempt < 5; attempt++) {
      const order = await place(buyer)
      if (order) return order.id
      await delay(1000)
    }
    assert.fail('checkout did not recover capacity')
  }))
  assert.equal(new Set(ids).size, 50)
  await until(async function settled() {
    return (await ordering.query(`SELECT 1 FROM ordering.orders WHERE id=ANY($1)
      AND state IN ('CONFIRMED','FAILED')`, [ids])).rowCount === 50
  })
  const winners = await ordering.query("SELECT id FROM ordering.orders WHERE id=ANY($1) AND state='CONFIRMED'", [ids])
  assert.equal(winners.rowCount, 1)
  assert.deepEqual(await balance(winners.rows[0].id), [{ effect: 'CHARGE', cents: 5 }])
  const losers = ids.filter(id => id !== winners.rows[0].id)
  assert.equal((await ordering.query(`SELECT 1 FROM ordering.sagas s JOIN ordering.orders o ON s.order_id=o.id
    WHERE o.id=ANY($1) AND reason='STOCK_REJECTED' AND stock_safe AND payment_safe`, [losers])).rowCount, 49)
  assert.equal((await payment.query("SELECT 1 FROM payment.payments WHERE order_id=ANY($1) AND state='REVERSED'", [losers])).rowCount, 49)
  assert.equal((await payment.query('SELECT 1 FROM payment.ledger WHERE order_id=ANY($1)', [losers])).rowCount, 0)
  assert.equal((await ordering.query('SELECT 1 FROM ordering.notices WHERE order_id=ANY($1)', [losers])).rowCount, 0)
  assert.equal((await inventory.query("SELECT 1 FROM inventory.stock WHERE sku='LAST' AND on_hand=0 AND reserved=0")).rowCount, 1)
  for (const [name, pool] of Object.entries({ payment, ordering, inventory })) {
    assert.deepEqual((await pool.query(`SELECT reason FROM ${name}.quarantine`)).rows, [])
  }
})
